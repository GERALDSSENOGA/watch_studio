"use client"

import { useEffect, useRef, useCallback, useState, type MutableRefObject } from "react"

// Module-level socket cache shared across all RoomView instances so the
// signaling WebSocket survives page navigation (e.g. leaving a room tab while
// screen sharing is active). Without this, each mount/unmount closes the
// socket and pending WebRTC ICE restarts fail because signaling is unavailable.
let sharedSocketRef: WebSocket | null = null
let sharedSocketAuthenticated = false
let sharedSocketUser: {
  id: string
  name: string | null
  email: string | null
  image: string | null
} | null = null

type SharedListener = {
  token: string
  handlersRef: MutableRefObject<RoomSocketEventHandlers>
  setConnected: (value: boolean) => void
  setAuthenticated: (value: boolean) => void
}

let sharedListeners: SharedListener[] = []

export type RoomSocketEventHandlers = {
  onAuth?: (user: { id: string; name: string | null; email: string | null; image: string | null }) => void
  onPresence?: (users: Array<{ userId: string; userName: string | null; role: string }>) => void
  onPresenceJoined?: (user: { userId: string; userName: string | null; role: string }) => void
  onPresenceLeft?: (user: { userId: string; userName: string | null }) => void
  onChatMessage?: (message: {
    id: string
    userId: string
    userName: string | null
    userImage: string | null
    body: string
    createdAt: string
  }) => void
  onPlaybackState?: (state: {
    roomId: string
    state: string
    positionMs: number
    version: number
    updatedBy: string | null
    updatedAt: string
    media: { id: string; title: string; providerId: string; originalUrl: string }
  }) => void
  onPlaybackError?: (code: string, message?: string) => void
  onPlaybackSync?: (state: {
    roomId: string
    currentTime: number
    isPlaying: boolean
    playbackRate: number
    updatedAt: number
    hostId: string | null
  }) => void
  onWebRTCSignal?: (signal: { type: string; [key: string]: unknown }) => void
  onError?: (code: string, message?: string) => void
  onConnect?: () => void
  onDisconnect?: () => void
}

export function useRoomSocket({
  token,
  ...handlers
}: { token?: string } & RoomSocketEventHandlers) {
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const authenticatedRef = useRef(false)
  const handlersRef = useRef(handlers)
  const connectRef = useRef<(() => void) | null>(null)
  const [connected, setConnected] = useState(false)
  const [authenticated, setAuthenticated] = useState(false)

  useEffect(() => {
    handlersRef.current = handlers
  }, [handlers])

  const baseUrl = (() => {
    if (typeof process !== "undefined" && process.env.NEXT_PUBLIC_WS_URL) {
      return process.env.NEXT_PUBLIC_WS_URL
    }
    if (typeof window !== "undefined" && window.location) {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:"
      return `${protocol}//${window.location.host}`
    }
    return "ws://localhost:3001"
  })()

  const connect = useCallback(() => {
    if (!token) return

    // Register this instance's handlers so incoming messages reach it.
    const listener: SharedListener = {
      token,
      handlersRef,
      setConnected,
      setAuthenticated,
    }
    const listenerIndex = sharedListeners.findIndex((l) => l.token === token)
    if (listenerIndex === -1) {
      sharedListeners.push(listener)
    } else {
      sharedListeners[listenerIndex] = listener
    }

    const each = (fn: (handlers: RoomSocketEventHandlers) => void) => {
      for (const l of sharedListeners) {
        if (l.token === token) fn(l.handlersRef.current)
      }
    }
    const setAll = (value: boolean) => {
      for (const l of sharedListeners) {
        if (l.token !== token) continue
        l.setConnected(value)
        if (!value) l.setAuthenticated(false)
      }
    }

    // Reuse the shared socket if it's open; otherwise create a new one.
    if (sharedSocketRef && sharedSocketRef.readyState === WebSocket.OPEN) {
      wsRef.current = sharedSocketRef
      setConnected(true)
      if (sharedSocketAuthenticated) {
        authenticatedRef.current = true
        setAuthenticated(true)
        // Re-announce the authenticated user so the new room view joins its
        // room (onAuth sends room.join); onConnect alone would leave it
        // connected but not in the room.
        if (sharedSocketUser) each((h) => h.onAuth?.(sharedSocketUser!))
        else each((h) => h.onConnect?.())
      }
      return
    }
    if (sharedSocketRef && sharedSocketRef.readyState === WebSocket.CONNECTING) {
      wsRef.current = sharedSocketRef
      return
    }

    const url = `${baseUrl}/?token=${encodeURIComponent(token)}`
    const ws = new WebSocket(url)
    sharedSocketRef = ws
    sharedSocketAuthenticated = false
    wsRef.current = ws

    ws.onopen = () => {
      setAll(true)
      each((h) => h.onConnect?.())
    }

    ws.onmessage = (event) => {
      let message: unknown
      try {
        message = JSON.parse(event.data)
      } catch {
        return
      }
      const m = message as { type?: string }
      switch (m.type) {
        case "auth.ok": {
          const mm = m as { user: { id: string; name: string | null; email: string | null; image: string | null } }
          sharedSocketAuthenticated = true
          sharedSocketUser = mm.user
          authenticatedRef.current = true
          for (const l of sharedListeners) {
            if (l.token === token) l.setAuthenticated(true)
          }
          each((h) => h.onAuth?.(mm.user))
          break
        }
        case "auth.error": {
          const mm = m as { code: string; message?: string }
          each((h) => h.onError?.(mm.code, mm.message))
          break
        }
        case "room.joined": {
          const mm = m as { presence: Array<{ userId: string; userName: string | null; role: string }> }
          each((h) => h.onPresence?.(mm.presence ?? []))
          break
        }
        case "presence.joined": {
          const mm = m as { userId: string; userName: string | null; role: string }
          each((h) => h.onPresenceJoined?.(mm))
          break
        }
        case "presence.left": {
          const mm = m as { userId: string; userName: string | null }
          each((h) => h.onPresenceLeft?.(mm))
          break
        }
        case "chat.message": {
          const mm = m as { message: { id: string; userId: string; userName: string | null; userImage: string | null; body: string; createdAt: string } }
          each((h) => h.onChatMessage?.(mm.message))
          break
        }
        case "playback.state": {
          const mm = m as {
            roomId: string
            state: string
            positionMs: number
            version: number
            updatedBy: string | null
            updatedAt: string
            media: { id: string; title: string; providerId: string; originalUrl: string }
          }
          each((h) => h.onPlaybackState?.(mm))
          break
        }
        case "playback.error": {
          const mm = m as { code: string; message?: string }
          each((h) => h.onPlaybackError?.(mm.code, mm.message))
          break
        }
        case "playback.sync.state": {
          const mm = m as {
            roomId: string
            currentTime: number
            isPlaying: boolean
            playbackRate: number
            updatedAt: number
            hostId: string | null
          }
          each((h) => h.onPlaybackSync?.(mm))
          break
        }
        case "webrtc.offer":
        case "webrtc.answer":
        case "webrtc.ice-candidate":
        case "webrtc.screen-share.started":
        case "webrtc.screen-share.stopped":
        case "webrtc.screen-share.resume": {
          each((h) => h.onWebRTCSignal?.(m as { type: string; [key: string]: unknown }))
          break
        }
        default:
          break
      }
    }

    ws.onclose = () => {
      setAll(false)
      sharedSocketAuthenticated = false
      sharedSocketUser = null
      if (wsRef.current === ws) wsRef.current = null
      if (sharedSocketRef === ws) sharedSocketRef = null
      each((h) => h.onDisconnect?.())
      if (authenticatedRef.current) {
        reconnectTimerRef.current = setTimeout(() => connectRef.current?.(), 2000)
      }
    }

    ws.onerror = () => {
      ws.close()
    }
    // `handlers` are read through handlersRef, so the socket must not be
    // re-created when a handler callback's identity changes (it does on every
    // render). Re-creating it here used to tear down and reopen the socket
    // continuously, so the room never left "Connecting to room…" and live
    // playback/presence messages never arrived.
  }, [token, baseUrl])

  useEffect(() => {
    connectRef.current = connect
  }, [connect])

  const send = useCallback((payload: unknown) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload))
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    connect()
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current)
      // Remove our handlers from the shared listener list; don't close the
      // shared socket — other RoomView instances may still need it.
      sharedListeners = sharedListeners.filter((l) => l.handlersRef !== handlersRef)
      authenticatedRef.current = false
      setConnected(false)
      setAuthenticated(false)
      wsRef.current = null
      // If no listeners remain, close the shared socket.
      if (sharedListeners.length === 0 && sharedSocketRef) {
        sharedSocketRef.close()
        sharedSocketRef = null
        sharedSocketAuthenticated = false
        sharedSocketUser = null
      }
    }
  }, [connect])

  return {
    send,
    connected,
    authenticated,
  }
}
