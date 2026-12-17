/**
 * A page turned on its side: for a table set across the page, or a figure
 * that reads from the margin.
 *
 * A turn is how the page is shown, by quarters clockwise, and nothing else.
 * Everything kept about a page — its ink, the passages cited on it, its links
 * — stays in the coordinates of the page as the PDF has it: fractions of the
 * page, origin top-left. The page is turned whole, with all of that on it, and
 * only where the window is read — where a pen is, where the words are — is a
 * place turned back before it is used.
 *
 * Kept free of the DOM, so it is tested as it is.
 */

import type { Point, Rect } from './ink'

/** Quarters clockwise, in degrees. */
export type Turn = 0 | 90 | 180 | 270

export const isTurn = (value: unknown): value is Turn =>
  value === 0 || value === 90 || value === 180 || value === 270

/** A quarter further round. */
export const turnedOnce = (turn: Turn): Turn => ((turn + 90) % 360) as Turn

/** Whether the page lies on its side: its width is then what its height was. */
export const sideways = (turn: Turn): boolean => turn === 90 || turn === 270

/** A place on the page, as a place on the page as it is shown. */
export function toView([x, y]: Point, turn: Turn): Point {
  if (turn === 90) return [1 - y, x]
  if (turn === 180) return [1 - x, 1 - y]
  if (turn === 270) return [y, 1 - x]
  return [x, y]
}

/** A place on the page as it is shown, as a place on the page. */
export function fromView([u, v]: Point, turn: Turn): Point {
  if (turn === 90) return [v, 1 - u]
  if (turn === 180) return [1 - u, 1 - v]
  if (turn === 270) return [1 - v, u]
  return [u, v]
}

const spanning = (a: Point, b: Point): Rect => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[0], b[0]),
  Math.max(a[1], b[1]),
]

/** A rectangle on the page as it is shown, as one on the page. */
export const rectFromView = ([x0, y0, x1, y1]: Rect, turn: Turn): Rect =>
  spanning(fromView([x0, y0], turn), fromView([x1, y1], turn))

/** A rectangle on the page, as one on the page as it is shown. */
export const rectToView = ([x0, y0, x1, y1]: Rect, turn: Turn): Rect =>
  spanning(toView([x0, y0], turn), toView([x1, y1], turn))

export interface Size {
  width: number
  height: number
}

/** The room a page of a size takes once turned. */
export const turnedSize = (size: Size, turn: Turn): Size =>
  sideways(turn) ? { width: size.height, height: size.width } : size

/**
 * How much smaller a page is drawn once turned, so that it is as wide on its
 * side as it was upright: the column of pages keeps one width, and a page
 * turned does not run off the edge of the panel.
 */
export const turnedScale = (size: Size, turn: Turn): number =>
  sideways(turn) && size.height > 0 ? size.width / size.height : 1

/**
 * The CSS transform that lays an upright page of `width` by `height`, placed
 * at the top-left of the room it is given, into that room turned.
 */
export function turnTransform(width: number, height: number, turn: Turn): string | undefined {
  if (turn === 90) return `translate(${height}px, 0) rotate(90deg)`
  if (turn === 180) return `translate(${width}px, ${height}px) rotate(180deg)`
  if (turn === 270) return `translate(0, ${width}px) rotate(270deg)`
  return undefined
}

/** Where something is in the window: what `getBoundingClientRect` answers with. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/**
 * The window read as the page: places and rectangles in the window's pixels
 * taken to pixels of the upright page, whose top-left corner is the origin.
 */
export interface PageFrame {
  /** The upright page: `left` and `top` are 0. */
  page: Box
  point: (clientX: number, clientY: number) => Point
  rect: (rect: { left: number; top: number; right: number; bottom: number }) => Rect
}

/**
 * `shown` is where the page is in the window, turned as it is; `width` and
 * `height` are the upright page's, in pixels.
 */
export function frameOf(shown: Box, width: number, height: number, turn: Turn): PageFrame {
  const point = (clientX: number, clientY: number): Point => {
    const [x, y] = fromView(
      [
        shown.width > 0 ? (clientX - shown.left) / shown.width : 0,
        shown.height > 0 ? (clientY - shown.top) / shown.height : 0,
      ],
      turn,
    )
    return [x * width, y * height]
  }
  return {
    page: { left: 0, top: 0, width, height },
    point,
    rect: (rect) => spanning(point(rect.left, rect.top), point(rect.right, rect.bottom)),
  }
}

/** The turns of a paper's pages, by page number. A page not named is upright. */
export type Turns = Readonly<Record<number, Turn>>

export const NO_TURNS: Turns = {}

export const turnOf = (turns: Turns, page: number): Turn => turns[page] ?? 0

/** The turns with one page's set: an upright page is not named. */
export function withTurn(turns: Turns, page: number, turn: Turn): Turns {
  const next: Record<number, Turn> = { ...turns }
  if (turn === 0) delete next[page]
  else next[page] = turn
  return next
}

export function sameTurns(a: Turns, b: Turns): boolean {
  const pages = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const page of pages) if (turnOf(a, Number(page)) !== turnOf(b, Number(page))) return false
  return true
}

/**
 * This window's turns put on what another window saved: a page turned here
 * since the last save keeps its turn, and every other page takes theirs.
 */
export function rebaseTurns(saved: Turns, local: Turns, theirs: Turns): Turns {
  let next = theirs
  const pages = new Set([...Object.keys(saved), ...Object.keys(local)])
  for (const key of pages) {
    const page = Number(key)
    if (turnOf(local, page) !== turnOf(saved, page)) next = withTurn(next, page, turnOf(local, page))
  }
  return next
}

/** Turns as the server sends them — page numbers as text, anything as a turn — made sure of. */
export function readTurns(raw: unknown): Turns {
  let turns: Turns = NO_TURNS
  if (!raw || typeof raw !== 'object') return turns
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const page = Number(key)
    if (Number.isInteger(page) && page >= 1 && isTurn(value)) turns = withTurn(turns, page, value)
  }
  return turns
}
