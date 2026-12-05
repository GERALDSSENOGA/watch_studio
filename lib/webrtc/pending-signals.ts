/**
 * Relay buffer for WebRTC signaling addressed to a room member who is not
 * reachable yet.
 *
 * Signaling is addressed to a user, but the server can only deliver it to a
 * socket that has joined the room. An offer, answer or ICE candidate that
 * arrives during that window — a reconnect racing its `room.join`, a guest
 * joining while the host starts sharing — used to be dropped, and the peer
 * connection then stalled with no candidate pair. Hold those messages briefly
 * and deliver them when the target joins.
 */

export interface PendingSignalOptions {
  /** How long a held message stays deliverable. */
  ttlMs?: number
  /** Per-user cap so a flood cannot grow without bound. */
  maxPerUser?: number
}

interface PendingEntry {
  expiresAt: number
  payloads: unknown[]
}

const DEFAULT_TTL_MS = 10_000
const DEFAULT_MAX_PER_USER = 50

function key(roomId: string, userId: string): string {
  return `${roomId}:${userId}`
}

export class PendingSignalBuffer {
  private entries = new Map<string, PendingEntry>()
  private readonly ttlMs: number
  private readonly maxPerUser: number

  constructor(options: PendingSignalOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.maxPerUser = options.maxPerUser ?? DEFAULT_MAX_PER_USER
  }

  queue(roomId: string, userId: string, payload: unknown, now = Date.now()): void {
    const entry = this.entries.get(key(roomId, userId)) ?? { expiresAt: 0, payloads: [] }
    // Oldest first: a candidate superseded by newer ones is useless anyway,
    // and dropping from the front keeps the newest negotiation intact.
    if (entry.payloads.length >= this.maxPerUser) entry.payloads.shift()
    entry.payloads.push(payload)
    entry.expiresAt = now + this.ttlMs
    this.entries.set(key(roomId, userId), entry)
  }

  /** Removes and returns everything held for this member (empty when expired). */
  take(roomId: string, userId: string, now = Date.now()): unknown[] {
    const k = key(roomId, userId)
    const entry = this.entries.get(k)
    if (!entry) return []
    this.entries.delete(k)
    return entry.expiresAt < now ? [] : entry.payloads
  }

  /** Drops entries nobody collected in time. */
  sweep(now = Date.now()): void {
    for (const [k, entry] of this.entries) {
      if (entry.expiresAt < now) this.entries.delete(k)
    }
  }

  get size(): number {
    return this.entries.size
  }
}
