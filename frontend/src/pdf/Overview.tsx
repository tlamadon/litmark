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
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { PDFDocumentProxy } from 'pdfjs-dist'

import type { Stroke } from './ink'
import { InkLayer } from './InkLayer'
import { THUMB_GAP } from './thumbs'
import type { PdfMark } from './PdfViewer'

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
  onPick: (page: number) => void
  onClose: () => void
}

export function Overview(props: OverviewProps) {
  const root = useRef<HTMLDivElement | null>(null)
  // The pages that have come near the view: drawn from then on.
  const [near, setNear] = useState<ReadonlySet<number>>(new Set())

  const close = useRef(props.onClose)
  close.current = props.onClose
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target
      if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]')) {
        return
      }
      close.current()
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
        // A press between the pages, not on one: nothing was chosen.
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      {props.sizes.map((size, index) => {
        const page = index + 1
        return (
          <Thumb
            key={page}
            pdf={props.pdf}
            page={page}
            width={props.width}
            height={Math.round((props.width * size.height) / size.width)}
            scale={props.width / size.width}
            draw={near.has(page)}
            current={page === props.current}
            marks={props.marksByPage.get(page) ?? NO_MARKS}
            strokes={props.strokesByPage.get(page) ?? NO_STROKES}
            onPick={props.onPick}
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
  draw: boolean
  current: boolean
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
      class={props.current ? 'pdf-thumb current' : 'pdf-thumb'}
      data-page={props.page}
      aria-current={props.current ? 'page' : undefined}
      aria-label={`Page ${props.page}`}
      title={`Go to page ${props.page}`}
      onClick={() => props.onPick(props.page)}
    >
      <span class="pdf-thumb-page" style={{ width: `${width}px`, height: `${height}px` }}>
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
      <span class="pdf-thumb-number">{props.page}</span>
    </button>
  )
}
