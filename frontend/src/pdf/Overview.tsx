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
 * It is also where things are done to several pages at once (`pages.ts`): a
 * paper with its tables set across the page has many to turn, and they are
 * turned before it is read. **Select** changes what a press on a page does —
 * it is picked out, not gone to — and the pages picked out are turned
 * together, given a blank page after each to write on, or put out of the
 * way. A page put out of the way is still shown here, faint, to be brought
 * back; the paper itself is read without it.
 *
 * One page needs no picking out: without Select, the same buttons are for
 * the page being read, which is the one marked here. Select is for several.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { PDFDocumentProxy } from 'pdfjs-dist'

import type { Stroke } from './ink'
import { InkLayer } from './InkLayer'
import { THUMB_GAP } from './thumbs'
import type { PdfMark } from './PdfViewer'
import type { Leaf, LeafKey } from './pages'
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
  strokesByPage: Map<LeafKey, Stroke[]>
  /**
   * Every page in the order they are read — the blank ones added among those
   * of the PDF, and the hidden ones, marked. Left out, the pages of the PDF.
   */
  leaves?: readonly Leaf[]
  /** The pages turned on their sides: shown as they are read. */
  turns?: Turns
  /**
   * What can be done to the pages picked out: each turned a quarter
   * clockwise, a blank page added after each, each put out of the way or
   * brought back. Left out, nothing can be done to pages from here.
   */
  onTurn?: (pages: LeafKey[]) => void
  onAddBlank?: (pages: LeafKey[]) => void
  onHide?: (pages: LeafKey[], hide: boolean) => void
  onPick: (page: LeafKey) => void
  onClose: () => void
}

export function Overview(props: OverviewProps) {
  const root = useRef<HTMLDivElement | null>(null)
  // The pages that have come near the view: drawn from then on.
  const [near, setNear] = useState<ReadonlySet<number>>(new Set())
  // Picking pages out, to turn them: whether that is what a press does, and
  // the pages picked out so far.
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<LeafKey>>(new Set())
  const turns = props.turns ?? NO_TURNS
  const leaves = useMemo<readonly Leaf[]>(
    () =>
      props.leaves ??
      props.sizes.map((_size, index) => ({
        key: index + 1,
        page: index + 1,
        blank: false,
        label: String(index + 1),
        hidden: false,
      })),
    [props.leaves, props.sizes],
  )
  // In the order they are read, whatever order they were pressed in; and
  // without what is no longer a page of the paper.
  const pickedNow = leaves.filter((leaf) => picked.has(leaf.key))
  // What the buttons are for: the pages picked out, or — none being picked
  // out — the page being read.
  // That page is the one that was being read when this was opened: taken
  // out, it is no longer read, and it is still the one to bring back.
  const [reading] = useState<LeafKey>(props.current)
  const targets = selecting ? pickedNow : leaves.filter((leaf) => leaf.key === reading)
  const targetKeys = targets.map((leaf) => leaf.key)
  const allHidden = targets.length > 0 && targets.every((leaf) => leaf.hidden)
  const stopSelecting = (): void => {
    setSelecting(false)
    setPicked(new Set())
  }
  const toggle = (page: LeafKey): void =>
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
  }, [leaves.length, props.width])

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
        <div class="pdf-overview-bar" role="toolbar" aria-label="Pages">
          <span class="count" role="status">
            {selecting
              ? pickedNow.length === 0
                ? 'Press the pages'
                : `${pickedNow.length} page${pickedNow.length === 1 ? '' : 's'}`
              : targets.length > 0
                ? `Page ${targets[0]!.label}`
                : ''}
          </span>
          {selecting && (
            <button
              type="button"
              data-action="overview-all"
              onClick={() =>
                setPicked(
                  pickedNow.length === leaves.length ? new Set() : new Set(leaves.map((leaf) => leaf.key)),
                )
              }
            >
              {pickedNow.length === leaves.length ? 'None' : 'All'}
            </button>
          )}
          <button
            type="button"
            class={selecting ? 'primary' : undefined}
            data-action="overview-turn"
            disabled={!targets.some((leaf) => !leaf.blank)}
            onClick={() => props.onTurn?.(targetKeys)}
            title={
              selecting
                ? 'Rotate the pages picked out a quarter clockwise'
                : 'Rotate the page being read a quarter clockwise'
            }
          >
            ⟳ Rotate
          </button>
          {props.onAddBlank && (
            <button
              type="button"
              data-action="overview-blank"
              disabled={targets.length === 0}
              onClick={() => props.onAddBlank?.(targetKeys)}
              title={
                selecting
                  ? 'Add a blank page to write on after each page picked out'
                  : 'Add a blank page to write on after the page being read'
              }
            >
              ＋ Blank after
            </button>
          )}
          {props.onHide && (
            <button
              type="button"
              data-action={allHidden ? 'overview-restore' : 'overview-delete'}
              disabled={targets.length === 0}
              onClick={() => props.onHide?.(targetKeys, !allHidden)}
              title={
                allHidden
                  ? 'Bring back into the paper what was taken out'
                  : 'Take out of the paper as it is read. What is taken out stays here, faint, to be brought back; the PDF is not changed.'
              }
            >
              {allHidden ? 'Restore' : 'Delete'}
            </button>
          )}
          {selecting ? (
            <button type="button" data-action="overview-done" onClick={stopSelecting}>
              Done
            </button>
          ) : (
            <button
              type="button"
              data-action="overview-select"
              onClick={() => setSelecting(true)}
              title="Pick several pages out, to do the same to all of them"
            >
              Select
            </button>
          )}
        </div>
      )}
      {leaves.map((leaf) => {
        // A blank page is the size of the page it comes after.
        const size = props.sizes[Math.max(1, leaf.page) - 1] ?? props.sizes[0]!
        const turn = leaf.blank ? 0 : turnOf(turns, leaf.page)
        // On its side a page is as wide as the others, as it is when read.
        const across = sideways(turn) ? size.height : size.width
        const scale = props.width / across
        return (
          <Thumb
            key={leaf.key}
            pdf={props.pdf}
            leaf={leaf}
            width={Math.round(size.width * scale)}
            height={Math.round(size.height * scale)}
            scale={scale}
            turn={turn}
            draw={near.has(leaf.page) && !leaf.blank}
            current={leaf.key === reading}
            picked={selecting ? picked.has(leaf.key) : null}
            marks={leaf.blank ? NO_MARKS : (props.marksByPage.get(leaf.page) ?? NO_MARKS)}
            strokes={props.strokesByPage.get(leaf.key) ?? NO_STROKES}
            onPick={selecting ? toggle : props.onPick}
          />
        )
      })}
    </div>
  )
}

interface ThumbProps {
  pdf: PDFDocumentProxy
  /** Which page: one of the PDF, drawn from it, or a blank one. */
  leaf: Leaf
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
  onPick: (page: LeafKey) => void
}

function Thumb(props: ThumbProps) {
  const surface = useRef<HTMLSpanElement | null>(null)
  const { width, height, leaf } = props
  const page = leaf.page

  useEffect(() => {
    if (!props.draw) return
    let cancelled = false
    let task: { cancel: () => void } | null = null
    void (async () => {
      try {
        const page = await props.pdf.getPage(leaf.page)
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
  }, [props.pdf, leaf.page, props.scale, props.draw])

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
      class={`pdf-thumb${props.current ? ' current' : ''}${props.picked ? ' picked' : ''}${
        leaf.blank ? ' blank' : ''
      }${leaf.hidden ? ' hidden' : ''}`}
      // The IntersectionObserver reads this to know which page to draw.
      data-page={page}
      data-leaf={leaf.label}
      data-turn={props.turn}
      aria-current={props.current ? 'page' : undefined}
      aria-pressed={props.picked ?? undefined}
      aria-label={`${leaf.blank ? 'Blank page' : 'Page'} ${leaf.label}${leaf.hidden ? ', taken out' : ''}`}
      title={
        props.picked === null
          ? `Go to ${leaf.blank ? 'blank page' : 'page'} ${leaf.label}`
          : `${leaf.blank ? 'Blank page' : 'Page'} ${leaf.label}${leaf.hidden ? ', taken out' : ''}`
      }
      onClick={() => props.onPick(leaf.key)}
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
            pageNumber={page}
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
      <span class="pdf-thumb-number">
        {leaf.label}
        {leaf.hidden && ' · out'}
      </span>
    </button>
  )
}
