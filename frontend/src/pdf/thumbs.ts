/**
 * The overview of a paper, apart from how it is drawn: how large its pages
 * are shown, and so how many go across. See `Overview.tsx`.
 */

/** The room between two pages of the overview, and around them, in pixels. */
export const THUMB_GAP = 14

/** No page of the overview is wider than this, however much room there is. */
export const THUMB_WIDEST = 168
/** Nor narrower than this: below it a page is a grey rectangle, and tells nothing apart. */
export const THUMB_NARROWEST = 84

/**
 * How wide a page of the overview is, in a panel `available` pixels wide.
 *
 * Wide enough to tell one page from another — a figure, a table, where a
 * section starts — and at least three across, which is what a phone held
 * upright has the room for. With more room than that there are more of them
 * across, not larger ones.
 */
export function thumbWidth(available: number): number {
  const threeAcross = Math.floor((available - THUMB_GAP * 4) / 3)
  return Math.max(THUMB_NARROWEST, Math.min(THUMB_WIDEST, threeAcross))
}

/** How many pages go across at that width. */
export function thumbsAcross(available: number): number {
  const width = thumbWidth(available)
  return Math.max(1, Math.floor((available - THUMB_GAP) / (width + THUMB_GAP)))
}
