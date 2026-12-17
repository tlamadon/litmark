/**
 * The overview of a paper: its pages small, side by side, to find one by the
 * look of it — the page with the figure, the table, the start of a section —
 * and go there.
 *
 * Laid over the paper rather than in its place: the pages underneath stay as
 * they were, so putting the overview away without choosing leaves the reader
 * where they were. It opens on the page being read, which is marked.
 *
 * A page is drawn when it comes near the view and kept for as long as the
 * overview is up; what is marked on it and what is drawn on it are shown
 * too, so a page that was worked on can be told from one that was not.
 *
 * It is also where several pages are turned on their sides at once: a paper
 * with its tables set across the page has many of them, and they are turned
 * before it is read. **Select** changes what a press on a page does — it is
 * picked out, not gone to — and the pages picked out are turned together.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { PDFDocumentProxy } from 'pdfjs-dist'

import type { Stroke } from './ink'
import { InkLayer } from './InkLayer'
import { THUMB_GAP } from './thumbs'
import type { PdfMark } from './PdfViewer'
import { NO_TURNS, sideways, turnOf, turnTransform, type Turn, type Turns } from './turn'

/** Sharper than this buys nothing at this size. */
const MAX_DEVICE_PIXEL_RATIO = 2
/** Pages this far outside the view are drawn too, so they are there when scrolled to. */
const DRAW_MARGIN = '400px'

const NO_MARKS: PdfMark[] = []
const NO_STROKES: Stroke[] = []
const nothing = (): void => undefined

export interface OverviewProps {
  pdf: PDFDocumentProxy
  /** Each page's own size, unscaled. */
  sizes: { width: number; height: number }[]
  /** How wide a page is shown, in pixels. */
  width: number
  /** The page being read. */
  current: number
  marksByPage: Map<number, PdfMark[]>
  strokesByPage: Map<number, Stroke[]>
  /** The pages turned on their sides: shown as they are read. */
  turns?: Turns
  /** Turn each of these pages a quarter clockwise. Left out, none can be turned from here. */
  onTurn?: (pages: number[]) => void
  onPick: (page: number) => void
  onClose: () => void
}

export function Overview(props: OverviewProps) {
  const root = useRef<HTMLDivElement | null>(null)
  // The pages that have come near the view: drawn from then on.
  const [near, setNear] = useState<ReadonlySet<number>>(new Set())
  // Picking pages out, to turn them: whether that is what a press does, and
  // the pages picked out so far.
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())
  const turns = props.turns ?? NO_TURNS
  const stopSelecting = (): void => {
    setSelecting(false)
    setPicked(new Set())
  }
  const toggle = (page: number): void =>
    setPicked((before) => {
      const next = new Set(before)
      if (!next.delete(page)) next.add(page)
      return next
    })

  const close = useRef(props.onClose)
  close.current = props.onClose
  const selectingNow = useRef(selecting)
  selectingNow.current = selecting
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target
      if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]')) {
        return
      }
      // Out of picking pages first; out of the overview after.
      if (selectingNow.current) stopSelecting()
      else close.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // It opens on the page being read, in the middle of the view.
  useLayoutEffect(() => {
    root.current
      ?.querySelector<HTMLElement>(`[data-page="${props.current}"]`)
      ?.scrollIntoView({ block: 'center' })
  }, [])

  useEffect(() => {
    const node = root.current
    if (!node) return
    if (typeof IntersectionObserver === 'undefined') {
      // Nothing to say which are near: all of them, then.
      setNear(new Set(props.sizes.map((_size, index) => index + 1)))
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const seen = entries
          .filter((entry) => entry.isIntersecting)
          .map((entry) => Number((entry.target as HTMLElement).dataset.page))
        if (seen.length === 0) return
        setNear((before) => {
          if (seen.every((page) => before.has(page))) return before
          const next = new Set(before)
          for (const page of seen) next.add(page)
          return next
        })
      },
      { root: node, rootMargin: DRAW_MARGIN },
    )
    for (const thumb of node.querySelectorAll('.pdf-thumb')) observer.observe(thumb)
    return () => observer.disconnect()
  }, [props.sizes.length, props.width])

  return (
    <div
      class="pdf-overview"
      ref={root}
      role="dialog"
      aria-label="All the pages of this paper"
      style={{ '--thumb': `${props.width}px`, '--thumb-gap': `${THUMB_GAP}px` }}
      onClick={(event) => {
        // A press between the pages, not on one: nothing was chosen. While
        // pages are being picked out it is a press that missed one.
        if (event.target === event.currentTarget && !selecting) props.onClose()
      }}
    >
      {props.onTurn && (
        <div class="pdf-overview-bar" role="toolbar" aria-label="Rotate pages">
          {selecting ? (
            <>
              <span class="count" role="status">
                {picked.size === 0
                  ? 'Press the pages to rotate'
                  : `${picked.size} page${picked.size === 1 ? '' : 's'}`}
              </span>
              <button
                type="button"
                data-action="overview-all"
                onClick={() =>
                  setPicked(
                    picked.size === props.sizes.length
                      ? new Set()
                      : new Set(props.sizes.map((_size, index) => index + 1)),
                  )
                }
              >
                {picked.size === props.sizes.length ? 'None' : 'All'}
              </button>
              <button
                type="button"
                class="primary"
                data-action="overview-turn"
                disabled={picked.size === 0}
                onClick={() => props.onTurn?.([...picked].sort((a, b) => a - b))}
                title="Rotate the pages picked out a quarter clockwise"
              >
                ⟳ Rotate
              </button>
              <button type="button" data-action="overview-done" onClick={stopSelecting}>
                Done
              </button>
            </>
          ) : (
            <button
              type="button"
              data-action="overview-select"
              onClick={() => setSelecting(true)}
              title="Pick pages out, to turn them on their sides together"
            >
              Select
            </button>
          )}
        </div>
      )}
      {props.sizes.map((size, index) => {
        const page = index + 1
        const turn = turnOf(turns, page)
        // On its side a page is as wide as the others, as it is when read.
        const across = sideways(turn) ? size.height : size.width
        const scale = props.width / across
        return (
          <Thumb
            key={page}
            pdf={props.pdf}
            page={page}
            width={Math.round(size.width * scale)}
            height={Math.round(size.height * scale)}
            scale={scale}
            turn={turn}
            draw={near.has(page)}
            current={page === props.current}
            picked={selecting ? picked.has(page) : null}
            marks={props.marksByPage.get(page) ?? NO_MARKS}
            strokes={props.strokesByPage.get(page) ?? NO_STROKES}
            onPick={selecting ? toggle : props.onPick}
          />
        )
      })}
    </div>
  )
}

interface ThumbProps {
  pdf: PDFDocumentProxy
  page: number
  width: number
  height: number
  scale: number
  /** How the page is turned to be read: `width` and `height` are the upright page's. */
  turn: Turn
  draw: boolean
  current: boolean
  /** Whether it is picked out, while pages are; null while a press goes to the page. */
  picked: boolean | null
  marks: PdfMark[]
  strokes: Stroke[]
  onPick: (page: number) => void
}

function Thumb(props: ThumbProps) {
  const surface = useRef<HTMLSpanElement | null>(null)
  const { width, height } = props

  useEffect(() => {
    if (!props.draw) return
    let cancelled = false
    let task: { cancel: () => void } | null = null
    void (async () => {
      try {
        const page = await props.pdf.getPage(props.page)
        if (cancelled) return
        const viewport = page.getViewport({ scale: props.scale })
        const ratio = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
        canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
        const context = canvas.getContext('2d', { alpha: false })
        if (!context) return
        const render = page.render({
          canvasContext: context,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        })
        task = render
        await render.promise
        if (!cancelled) surface.current?.replaceChildren(canvas)
      } catch {
        // Superseded, or a page that cannot be drawn: it stays a blank page
        // with its number, which is still somewhere to go.
      }
    })()
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [props.pdf, props.page, props.scale, props.draw])

  const marks = useMemo(
    () =>
      props.marks.flatMap((mark) =>
        mark.rects.map((rect, index) => ({
          key: `${mark.referenceId}-${index}`,
          tone: mark.tone,
          rect: rect as [number, number, number, number],
        })),
      ),
    [props.marks],
  )

  return (
    <button
      type="button"
      class={`pdf-thumb${props.current ? ' current' : ''}${props.picked ? ' picked' : ''}`}
      data-page={props.page}
      data-turn={props.turn}
      aria-current={props.current ? 'page' : undefined}
      aria-pressed={props.picked ?? undefined}
      aria-label={`Page ${props.page}`}
      title={props.picked === null ? `Go to page ${props.page}` : `Page ${props.page}`}
      onClick={() => props.onPick(props.page)}
    >
      <span
        class="pdf-thumb-page"
        style={{
          width: `${sideways(props.turn) ? height : width}px`,
          height: `${sideways(props.turn) ? width : height}px`,
        }}
      >
        <span
          class="pdf-thumb-sheet"
          style={{
            width: `${width}px`,
            height: `${height}px`,
            transform: turnTransform(width, height, props.turn),
          }}
        >
        <span class="pdf-thumb-surface" ref={surface} />
        {marks.map(({ key, tone, rect: [x0, y0, x1, y1] }) => (
          <span
            key={key}
            class={`pdf-thumb-mark ${tone}`}
            style={{
              left: `${x0 * 100}%`,
              top: `${y0 * 100}%`,
              width: `${Math.max(0.5, (x1 - x0) * 100)}%`,
              height: `${Math.max(0.5, (y1 - y0) * 100)}%`,
            }}
          />
        ))}
        {/* Only a picture here: nothing is drawn on a page this small. */}
        {props.strokes.length > 0 && (
          <InkLayer
            pageNumber={props.page}
            width={width}
            height={height}
            strokes={props.strokes}
            mode={null}
            color="#000000"
            onDraw={nothing}
            onErase={nothing}
          />
        )}
        </span>
      </span>
      <span class="pdf-thumb-number">{props.page}</span>
    </button>
  )
}
