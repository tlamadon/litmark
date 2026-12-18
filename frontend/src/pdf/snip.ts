/**
 * A piece of a page, cut out as a picture: what was marked off with the
 * rectangle or the lasso, and the page and its ink drawn inside it.
 *
 * An outline is a closed line through points given as fractions of the
 * displayed page, origin top-left — the coordinates a stroke is in. A
 * rectangle is an outline of four corners, so everything after the pen lifts
 * is the same for both tools.
 *
 * The picture is not taken from the page on screen, which is only as sharp as
 * the zoom it is read at. The part of the page inside the outline is drawn
 * again, at a scale chosen for the piece, with the ink over it as the viewer
 * lays it: highlighter under pen, darkening the paper. Outside a lasso's line
 * the picture is white.
 *
 * The geometry is kept free of the DOM, so it is tested as it is.
 */

import type { PDFPageProxy } from 'pdfjs-dist'

import { sideways, type Turn } from './turn'
import {
  HIGHLIGHTER_OPACITY,
  rectsPath,
  strokePath,
  type Point,
  type Rect,
  type Stroke,
} from './ink'

/** A blank page added to the paper: nothing on it but ink. Its size, in points. */
export interface BlankPage {
  width: number
  height: number
}

/** What marks a piece off: two corners, or a line drawn round it. */
export type SnipTool = 'rect' | 'lasso'

export const isSnipTool = (tool: string | null): tool is SnipTool =>
  tool === 'rect' || tool === 'lasso'

/** A piece narrower or shorter than this, as a fraction of the page's width, is a slip of the pen. */
export const MIN_SNIP = 0.01

/** The longer side of the picture, in pixels, that a small piece is drawn up to. */
const TARGET_PX = 1600
/** Pixels to a PDF point: never coarser than the first, never finer than the second. */
const MIN_SCALE = 2
const MAX_SCALE = 6
/** A canvas past this many pixels fails to allocate in some browsers. */
const MAX_PIXELS = 4096 * 4096

const unit = (value: number): number => Math.min(1, Math.max(0, value))

/** A point kept on the page. */
export const onPage = ([x, y]: Point): Point => [unit(x), unit(y)]

/** The four corners of the rectangle between two points, clockwise from the top-left. */
export function rectOutline(from: Point, to: Point): Point[] {
  const [ax, ay] = onPage(from)
  const [bx, by] = onPage(to)
  const x0 = Math.min(ax, bx)
  const x1 = Math.max(ax, bx)
  const y0 = Math.min(ay, by)
  const y1 = Math.max(ay, by)
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ]
}

/** The smallest rectangle that holds an outline. */
export function boundsOf(outline: readonly Point[]): Rect {
  let x0 = 1
  let y0 = 1
  let x1 = 0
  let y1 = 0
  for (const [x, y] of outline) {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }
  return outline.length === 0 ? [0, 0, 0, 0] : [x0, y0, x1, y1]
}

/**
 * Whether an outline marks off anything: three points at least, and room
 * between them both ways. `aspect` is the page's height over its width.
 */
export function worthSnipping(outline: readonly Point[], aspect = 1): boolean {
  if (outline.length < 3) return false
  const [x0, y0, x1, y1] = boundsOf(outline)
  return x1 - x0 >= MIN_SNIP && (y1 - y0) * aspect >= MIN_SNIP
}

const px = (value: number): string => String(Math.round(value * 100) / 100)

/** An outline as an SVG path on a page of the given size, closed. */
export function outlinePath(outline: readonly Point[], width: number, height: number): string {
  if (outline.length === 0) return ''
  const steps = outline.map(([x, y]) => `${px(x * width)} ${px(y * height)}`)
  return `M${steps.join('L')}Z`
}

/**
 * How many pixels to a PDF point the piece is drawn at: enough that a small
 * piece comes out `TARGET_PX` on its longer side, within what a canvas holds.
 * `width` and `height` are the piece's, in points.
 */
export function snipScale(width: number, height: number): number {
  const longer = Math.max(width, height, 1)
  let scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, TARGET_PX / longer))
  const pixels = width * height * scale * scale
  if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels)
  return scale
}

/**
 * The picture of what an outline marks off on a page, as a PNG: the page
 * drawn again inside the outline's bounds, the strokes on that page over it,
 * and white wherever the outline does not reach. A page turned on its side
 * to be read gives a picture turned the same way: what was marked off is
 * pasted as it was seen.
 */
export async function snipImage(
  page: PDFPageProxy | BlankPage,
  strokes: readonly Stroke[],
  outline: readonly Point[],
  turn: Turn = 0,
): Promise<Blob> {
  const blank = !('getViewport' in page)
  const whole = blank ? page : page.getViewport({ scale: 1 })
  const [x0, y0, x1, y1] = boundsOf(outline)
  const scale = snipScale((x1 - x0) * whole.width, (y1 - y0) * whole.height)
  // The whole page's size at that scale, and where the piece starts on it.
  const pageWidth = whole.width * scale
  const pageHeight = whole.height * scale
  const left = x0 * pageWidth
  const top = y0 * pageHeight
  const width = Math.max(1, Math.round((x1 - x0) * pageWidth))
  const height = Math.max(1, Math.round((y1 - y0) * pageHeight))

  const drawn = document.createElement('canvas')
  drawn.width = width
  drawn.height = height
  const context = drawn.getContext('2d', { alpha: false })
  if (!context) throw new Error('This browser gave no canvas to draw on.')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  // A blank page is the white already there.
  if (!blank) {
    await page.render({
      canvasContext: context,
      viewport: page.getViewport({ scale, offsetX: -left, offsetY: -top }),
    }).promise
  }

  // The ink, in the page's own coordinates: highlighter first, as the viewer has it.
  context.setTransform(1, 0, 0, 1, -left, -top)
  context.lineCap = 'round'
  context.lineJoin = 'round'
  for (const tool of ['highlighter', 'pen'] as const) {
    const marker = tool === 'highlighter'
    context.globalCompositeOperation = marker ? 'multiply' : 'source-over'
    context.globalAlpha = marker ? HIGHLIGHTER_OPACITY : 1
    for (const stroke of strokes) {
      if (stroke.tool === 'text') {
        if (!marker) continue
        context.fillStyle = stroke.color
        context.fill(new Path2D(rectsPath(stroke.rects, pageWidth, pageHeight)))
      } else if (stroke.tool === tool) {
        context.strokeStyle = stroke.color
        context.lineWidth = Math.max(0.5, stroke.width * pageWidth)
        context.stroke(new Path2D(strokePath(stroke.points, pageWidth, pageHeight)))
      }
    }
  }
  context.globalCompositeOperation = 'source-over'
  context.globalAlpha = 1

  // White outside the line: a picture pasted elsewhere has no page under it.
  const cut = document.createElement('canvas')
  cut.width = width
  cut.height = height
  const out = cut.getContext('2d', { alpha: false })
  if (!out) throw new Error('This browser gave no canvas to draw on.')
  out.fillStyle = '#ffffff'
  out.fillRect(0, 0, width, height)
  out.translate(-left, -top)
  out.clip(new Path2D(outlinePath(outline, pageWidth, pageHeight)))
  out.setTransform(1, 0, 0, 1, 0, 0)
  out.drawImage(drawn, 0, 0)

  let picture = cut
  if (turn !== 0) {
    picture = document.createElement('canvas')
    picture.width = sideways(turn) ? height : width
    picture.height = sideways(turn) ? width : height
    const turned = picture.getContext('2d', { alpha: false })
    if (!turned) throw new Error('This browser gave no canvas to draw on.')
    turned.translate(picture.width / 2, picture.height / 2)
    turned.rotate((turn * Math.PI) / 180)
    turned.drawImage(cut, -width / 2, -height / 2)
  }

  return new Promise<Blob>((resolve, reject) => {
    picture.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be made.'))),
      'image/png',
    )
  })
}
