/**
 * The links a paper carries in its own pages: a citation that leads to its
 * entry in the references, "Appendix B" that leads to the appendix, a web
 * address in a footnote. A PDF keeps each as a rectangle on the page and
 * where it goes — a place in the same document, or an address.
 *
 * They are not drawn as things of their own over the text. An element over
 * the words would take the press that starts a selection, and a paper typeset
 * with links has one on every citation: the words could then not be selected
 * from there, to be asked about, commented on or marked. A link is instead
 * found under a click on the page, and a drag over it still selects.
 *
 * This is the part that needs no page: which rectangles, which of them a
 * point is in, and where on its page a destination is.
 */

import type { Rect } from './ink'

/** A link on a page: where it is, as fractions of the page, and where it goes. */
export interface PageLink {
  rect: Rect
  /** A place in this document: a name to be looked up, or the place itself. */
  dest?: string | unknown[]
  /** An address elsewhere. */
  url?: string
}

/** What PDF.js says of an annotation, as far as a link goes. */
export interface LinkAnnotation {
  subtype?: string
  rect?: number[]
  dest?: unknown
  url?: string
}

const WEB = /^https?:\/\//i

/**
 * The links among a page's annotations. `toViewport` turns a rectangle of the
 * PDF into one of the page as it is displayed — after its rotation and crop —
 * `width` by `height`.
 */
export function linksOf(
  annotations: readonly LinkAnnotation[],
  toViewport: (rect: number[]) => number[],
  width: number,
  height: number,
): PageLink[] {
  const links: PageLink[] = []
  if (!(width > 0) || !(height > 0)) return links
  for (const annotation of annotations) {
    if (annotation.subtype !== 'Link' || annotation.rect?.length !== 4) continue
    const dest =
      typeof annotation.dest === 'string' || Array.isArray(annotation.dest)
        ? (annotation.dest as string | unknown[])
        : undefined
    // An address of the web only: nothing a PDF names is run or opened here.
    const url = typeof annotation.url === 'string' && WEB.test(annotation.url) ? annotation.url : undefined
    if (dest === undefined && url === undefined) continue
    const [ax, ay, bx, by] = toViewport(annotation.rect) as [number, number, number, number]
    const rect: Rect = [
      Math.min(ax, bx) / width,
      Math.min(ay, by) / height,
      Math.max(ax, bx) / width,
      Math.max(ay, by) / height,
    ]
    if (![...rect].every(Number.isFinite) || rect[2] <= rect[0] || rect[3] <= rect[1]) continue
    links.push(dest !== undefined ? { rect, dest } : { rect, url })
  }
  return links
}

/**
 * The link at a point of the page, in fractions of it. Where one lies within
 * another, the smaller: it is the one that was pointed at.
 */
export function linkAt(links: readonly PageLink[], x: number, y: number): PageLink | null {
  let found: PageLink | null = null
  let size = Infinity
  for (const link of links) {
    const [x0, y0, x1, y1] = link.rect
    if (x < x0 || x > x1 || y < y0 || y > y1) continue
    const area = (x1 - x0) * (y1 - y0)
    if (area < size) {
      found = link
      size = area
    }
  }
  return found
}

/**
 * Where on its page a destination is: the point it names, in the PDF's own
 * coordinates, or null where it names only the page — or the whole of it.
 *
 * A destination is `[page, how, …]`: `XYZ left top zoom` is a point, `FitH
 * top` a height, `FitR left bottom right top` a rectangle. Any of the
 * numbers can be left out, meaning "as it is".
 */
export function pointOf(dest: readonly unknown[]): { x: number; y: number } | null {
  const how = (dest[1] as { name?: unknown } | null | undefined)?.name
  const number = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null
  let x: number | null = null
  let y: number | null = null
  if (how === 'XYZ') [x, y] = [number(dest[2]), number(dest[3])]
  else if (how === 'FitH' || how === 'FitBH') y = number(dest[2])
  else if (how === 'FitR') [x, y] = [number(dest[2]), number(dest[5])]
  return y === null ? null : { x: x ?? 0, y }
}
