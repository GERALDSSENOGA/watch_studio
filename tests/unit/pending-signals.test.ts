import { describe, expect, it } from "vitest"
import { PendingSignalBuffer } from "../../lib/webrtc/pending-signals"

/**
 * Signaling is addressed to a user, but the WebSocket server can only deliver
 * it to a socket that already joined the room. Offers, answers and ICE
 * candidates that arrive in that window must be held, not dropped — a lost
 * candidate stalls the peer connection it belongs to.
 */

describe("PendingSignalBuffer", () => {
  it("1. delivers a held message once the member joins", () => {
    const buffer = new PendingSignalBuffer()
    buffer.queue("room-1", "guest-1", { type: "webrtc.offer", sdp: "v=0" }, 1000)

    expect(buffer.take("room-1", "guest-1", 1001)).toEqual([{ type: "webrtc.offer", sdp: "v=0" }])
  })

  it("2. keeps messages per room and per member", () => {
    const buffer = new PendingSignalBuffer()
    buffer.queue("room-1", "guest-1", "a", 1000)
    buffer.queue("room-1", "guest-2", "b", 1000)
    buffer.queue("room-2", "guest-1", "c", 1000)

    expect(buffer.take("room-1", "guest-1", 1001)).toEqual(["a"])
    expect(buffer.take("room-1", "guest-2", 1001)).toEqual(["b"])
    expect(buffer.take("room-2", "guest-1", 1001)).toEqual(["c"])
  })

  it("3. preserves the order messages arrived in", () => {
    const buffer = new PendingSignalBuffer()
    buffer.queue("room-1", "guest-1", "offer", 1000)
    buffer.queue("room-1", "guest-1", "candidate-1", 1001)
    buffer.queue("room-1", "guest-1", "candidate-2", 1002)

    expect(buffer.take("room-1", "guest-1", 1003)).toEqual([
      "offer",
      "candidate-1",
      "candidate-2",
    ])
  })

  it("4. drops a message nobody collected before its TTL", () => {
    const buffer = new PendingSignalBuffer({ ttlMs: 500 })
    buffer.queue("room-1", "guest-1", "stale", 1000)

    expect(buffer.take("room-1", "guest-1", 1501)).toEqual([])
    expect(buffer.size).toBe(0)
  })

  it("5. caps how much is held for one member, keeping the newest", () => {
    const buffer = new PendingSignalBuffer({ maxPerUser: 2 })
    buffer.queue("room-1", "guest-1", "old", 1000)
    buffer.queue("room-1", "guest-1", "middle", 1001)
    buffer.queue("room-1", "guest-1", "new", 1002)

    expect(buffer.take("room-1", "guest-1", 1003)).toEqual(["middle", "new"])
  })

  it("6. returns nothing for a member that never had a message", () => {
    const buffer = new PendingSignalBuffer()
    expect(buffer.take("room-1", "nobody", 1000)).toEqual([])
  })

  it("7. sweeps expired entries without touching live ones", () => {
    const buffer = new PendingSignalBuffer({ ttlMs: 500 })
    buffer.queue("room-1", "guest-1", "stale", 1000)
    buffer.queue("room-1", "guest-2", "fresh", 1400)

    buffer.sweep(1501)

    expect(buffer.size).toBe(1)
    expect(buffer.take("room-1", "guest-2", 1501)).toEqual(["fresh"])
  })
})
