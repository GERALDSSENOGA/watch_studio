"use client"

import * as React from "react"
import { YouTubeControls } from "@/components/players/youtube-player"
import {
  PlaybackSyncMessage,
  PlaybackSyncState,
  SYNC_DRIFT_THRESHOLD_MS,
  SYNC_HEARTBEAT_INTERVAL_MS,
} from "@/lib/sync/types"

interface UsePlaybackSyncProps {
  playerRef: React.MutableRefObject<YouTubeControls | null>
  roomId: string
  isHost: boolean
  userId: string
  send: (payload: unknown) => void
  /** True once the embedded player is ready to answer commands. */
  ready?: boolean
  /** Guest-only: called when a sync state is received from the host. */
  onSyncState?: (state: PlaybackSyncState) => void
  /** Guest-only: called when the browser blocked the automatic play(). */
  onPlaybackBlocked?: () => void
}

interface UsePlaybackSyncReturn {
  /** Host-only: call immediately when play/pause/seek happens locally. */
  broadcastSync: (state: {
    currentTime: number
    isPlaying: boolean
    playbackRate?: number
  }) => void
  /** Guest-only: call with sync state received from the host/socket. */
  setReceivedSyncState: (state: PlaybackSyncState) => void
  /** Latest sync state received from the host (guests only). */
  syncState: PlaybackSyncState | null
  /** Whether this client is the host. */
  isHost: boolean
}

/**
 * Host-authoritative playback synchronization.
 *
 * Host responsibilities:
 *   - Broadcast sync state immediately on play/pause/seek
 *   - Heartbeat every 2.5s while playing, and whenever the paused position changes
 *
 * Guest responsibilities:
 *   - Apply sync state from host with drift threshold (1.2s)
 *   - Sync play/pause state with host
 *
 * New joiners receive the latest sync state from the server on join.
 */
export function usePlaybackSync({
  playerRef,
  roomId,
  isHost,
  userId,
  send,
  ready = true,
  onSyncState,
  onPlaybackBlocked,
}: UsePlaybackSyncProps): UsePlaybackSyncReturn {
  const [syncState, setSyncState] = React.useState<PlaybackSyncState | null>(null)
  const heartbeatRef = React.useRef<ReturnType<typeof setInterval> | null>(null)
  const lastBroadcastRef = React.useRef<{ currentTime: number; isPlaying: boolean } | null>(null)
  const callbacks = React.useRef({ onSyncState, onPlaybackBlocked })

  // Sync the ref in an effect: refs must not be written during render.
  React.useEffect(() => {
    callbacks.current = { onSyncState, onPlaybackBlocked }
  }, [onSyncState, onPlaybackBlocked])

  // ------------------------------------------------------------------
  // HOST: Broadcast sync state immediately
  // ------------------------------------------------------------------
  const broadcastSync = React.useCallback(
    (state: { currentTime: number; isPlaying: boolean; playbackRate?: number }) => {
      if (!isHost || !ready) return
      const player = playerRef.current
      if (!player) return

      const now = Date.now()
      lastBroadcastRef.current = {
        currentTime: state.currentTime,
        isPlaying: state.isPlaying,
      }
      const payload: PlaybackSyncMessage = {
        type: "playback.sync",
        roomId,
        currentTime: state.currentTime,
        isPlaying: state.isPlaying,
        playbackRate: state.playbackRate ?? player.getPlaybackRate?.() ?? 1,
        updatedAt: now,
        hostId: userId,
      }
      send(payload)
    },
    [isHost, ready, playerRef, roomId, userId, send]
  )

  // ------------------------------------------------------------------
  // HOST: Heartbeat (converges guests, repairs drift)
  // ------------------------------------------------------------------
  React.useEffect(() => {
    if (!isHost || !ready) return

    const tick = () => {
      const player = playerRef.current
      if (!player) return
      const state = player.getState()
      // -1 (unstarted) and null mean there is nothing to sync yet. Paused
      // players are included too, so a host seeking while paused reaches
      // guests on the next tick instead of waiting for a play.
      if (state === null || state === -1) return

      const currentTime = player.getCurrentTime()
      const isPlaying = state === 1 // YT.PlayerState.PLAYING
      const last = lastBroadcastRef.current
      // While paused, only broadcast when something changed (a seek), so an
      // idle room is not sending sync messages every tick.
      if (!isPlaying && last && !last.isPlaying && Math.abs(currentTime - last.currentTime) < 0.5) {
        return
      }

      broadcastSync({
        currentTime,
        isPlaying,
        playbackRate: player.getPlaybackRate?.() ?? 1,
      })
    }

    heartbeatRef.current = setInterval(tick, SYNC_HEARTBEAT_INTERVAL_MS)
    return () => {
      if (heartbeatRef.current) clearInterval(heartbeatRef.current)
      heartbeatRef.current = null
    }
  }, [isHost, ready, playerRef, broadcastSync])

  // Cleanup heartbeat on unmount
  React.useEffect(() => {
    return () => {
      if (heartbeatRef.current) clearInterval(heartbeatRef.current)
    }
  }, [])

  // ------------------------------------------------------------------
  // GUEST: Apply sync state received from host
  // ------------------------------------------------------------------
  const applySyncState = React.useCallback(
    (state: PlaybackSyncState) => {
      setSyncState(state)
      const player = playerRef.current
      if (!player || !ready) return

      const hostTimeMs = state.currentTime * 1000
      const localTimeMs = player.getCurrentTime() * 1000
      const drift = Math.abs(hostTimeMs - localTimeMs)

      const hostPlaying = state.isPlaying
      const current = player.getState()
      const localPlaying = current === 1 // YT.PlayerState.PLAYING

      // Sync play/pause state with host
      if (hostPlaying !== localPlaying) {
        if (hostPlaying) {
          player.play()
          // Autoplay policies can reject a play() that was not triggered by a
          // user gesture. If the player is still not playing shortly after,
          // tell the UI so it can offer the "Tap to sync" action.
          setTimeout(() => {
            if (playerRef.current?.getState() !== 1) callbacks.current.onPlaybackBlocked?.()
          }, 1200)
        } else {
          player.pause()
        }
      }

      // Correct drift only if it exceeds the threshold
      if (drift > SYNC_DRIFT_THRESHOLD_MS) {
        player.seek(state.currentTime)
      }
    },
    [playerRef, ready]
  )

  // Expose sync state to guest consumers via callback
  React.useEffect(() => {
    if (!isHost && syncState && callbacks.current.onSyncState) {
      callbacks.current.onSyncState(syncState)
    }
  }, [isHost, syncState])

  // Store sync state when received externally (wired by RoomView via onPlaybackSync)
  const setReceivedSyncState = React.useCallback((state: PlaybackSyncState) => {
    setSyncState(state)
    applySyncState(state)
  }, [applySyncState])

  return {
    broadcastSync,
    setReceivedSyncState,
    syncState,
    isHost,
  }
}
