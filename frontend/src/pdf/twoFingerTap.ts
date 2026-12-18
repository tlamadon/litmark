/**
 * Two fingers put down together and lifted at once, without moving: a tap
 * with the hand that does not hold the pen. It is how the eraser is taken up
 * and put down again without reaching for the tools.
 *
 * A pen held to a tablet can say more of itself than where its tip is — a
 * tap on its side, a squeeze — but a browser passes none of that on to a
 * page, so the other hand says it. Two fingers that stay down, or move, are
 * a pinch or a scroll and are left to be that.
 *
 * Kept free of the DOM: it is told of fingers by number and says when it has
 * seen a tap, so it is tested as it is.
 */

/** How long after the first finger the second may come down, in ms. */
export const TOGETHER_MS = 250
/** How long after the first finger came down both must be up again, in ms. */
export const TAP_MS = 450
/** How far a finger may slip and still not have moved, in CSS px. */
export const SLIP_PX = 14

interface Finger {
  x: number
  y: number
}

export class TwoFingerTap {
  private fingers = new Map<number, Finger>()
  private since = 0
  private seen = 0
  private spoiled = false

  /** A finger is put down. */
  down(id: number, x: number, y: number, at: number): void {
    if (this.fingers.size === 0) {
      this.since = at
      this.seen = 0
      this.spoiled = false
    }
    this.fingers.set(id, { x, y })
    this.seen += 1
    // A third finger, or a second one come late, is something else.
    if (this.seen > 2 || at - this.since > TOGETHER_MS) this.spoiled = true
  }

  /** A finger moves. */
  move(id: number, x: number, y: number): void {
    const finger = this.fingers.get(id)
    if (finger && Math.hypot(x - finger.x, y - finger.y) > SLIP_PX) this.spoiled = true
  }

  /** A finger is lifted: true if that was the end of a tap with two. */
  up(id: number, at: number): boolean {
    if (!this.fingers.delete(id)) return false
    if (this.fingers.size > 0) return false
    return !this.spoiled && this.seen === 2 && at - this.since <= TAP_MS
  }

  /** The browser took the fingers for itself, to scroll or to pinch. */
  cancel(id: number): void {
    this.spoiled = true
    this.fingers.delete(id)
  }
}
