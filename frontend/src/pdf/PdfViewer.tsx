/**
 * The source panel: Mozilla's PDF.js rendering a continuously scrolling
 * document, with highlight overlays for every reference in it.
 *
 * Coordinate contract — stored rectangles are `[x0, y0, x1, y1]` in [0,1],
 * relative to the visible page after its native rotation and crop box have
 * been applied, origin top-left. PDF.js builds its viewport from that same
 * visible box, so the conversion below is an explicit multiply by the
 * viewport's width and height. CSS pixel values are never stored, and the
 * overlay is recomputed on every zoom change rather than scaled.
 *
 * Pages are laid out continuously, so a paper reads the way it would in any
 * other viewer. Only pages near the viewport are rasterised; the rest keep
 * correctly-sized placeholders, which keeps the scrollbar honest and memory
 * bounded on a long document.
 *
 * Which pages are drawn is worked out from where the pages are, every time
 * the view moves — not remembered from events about pages coming and going.
 * A page near the view is drawn; that is the whole rule, so there is no
 * sequence of scrolls, jumps and zooms that can leave a page in view blank.
 *
 * A page can be drawn on. The strokes are in the same coordinates as the
 * highlights, held here rather than by the pages — a page let go of far from
 * the view comes back with its ink — and saved by `useInk`. The pen is out
 * only when asked for; away, none of this changes how the paper is read.
 */

import type { ComponentChildren } from 'preact'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'preact/hooks'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
// Bundled locally by Vite — nothing is fetched from a CDN at runtime.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import { api, type DocumentRecord, type FoundInDocument } from '../api'
import { asksToFind, findPane } from '../find'
import { SELECTION_SETTLES_MS, touchFirst } from '../touch'
import { newStrokeId, type InkTool, type Point, type Stroke } from './ink'
import { BarIcon, BarTitle } from '../PaneHead'
import { InkLayer, type InkMode } from './InkLayer'
import {
  leafOfStroke,
  leavesOf,
  newSheetId,
  turned,
  withBlanksAfter,
  withHidden,
  withoutSheets,
  type LeafKey,
} from './pages'
import { isSnipTool, snipImage } from './snip'
import { linkAt, linksOf, pointOf, type LinkAnnotation, type PageLink } from './links'
import { Overview } from './Overview'
import { markOfRange, runsOf } from './textMark'
import { frameOf, sideways, turnedScale, turnOf, turnTransform, type Turn } from './turn'
import { thumbWidth } from './thumbs'
import { useInk, type InkNews } from './useInk'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const ZOOM_STEPS = [0.5, 0.6, 0.75, 0.9, 1, 1.15, 1.3, 1.5, 1.75, 2, 2.5, 3]
// Breathing room so a page is not flush against the panel edges.
const PAGE_MARGIN = 24
// Draw pages this far outside the viewport, so they are ready when scrolled to.
const RENDER_MARGIN_PX = 600
// Keep a drawn page until it is this far away; between the two distances a
// page stays as it is, so scrolling back and forth does not redraw it.
const DISCARD_MARGIN_PX = 3000
// Sharper than this buys nothing a reader can see, and costs memory fourfold.
const MAX_DEVICE_PIXEL_RATIO = 2
// A canvas past this many pixels fails to allocate in some browsers, and
// draws nothing without saying so. Zoomed far in, resolution gives way first.
const MAX_CANVAS_PIXELS = 4096 * 4096
// How long the panel's width must hold still before pages are redrawn to fit.
const FIT_SETTLE_MS = 90
// Above this many pages, assume a uniform size rather than measuring each one.
const MEASURE_LIMIT = 300

// What the pen and the highlighter can be dipped in. The first is what a tool
// starts with.
const PEN_COLORS = ['#1f4fd8', '#d62828', '#1e8e3e', '#1c1b1a']
const HIGHLIGHTER_COLORS = ['#ffd60a', '#7be07b', '#ff8ab5', '#6ec3ff']
const NO_STROKES: Stroke[] = []

/** Where a mark comes from, which decides how it is drawn. */
export type MarkTone = 'active' | 'current-note' | 'other-note' | 'uncited'

export interface PdfMark {
  referenceId: string
  pageNumber: number
  rects: number[][]
  tone: MarkTone
  label: string
}

export interface PdfSelection {
  documentId: string
  pageNumber: number
  quote: string
  prefix: string
  suffix: string
  /**
   * Marks the passage, as the text highlighter would have: in its colour, and
   * kept with the ink on the paper. Left out when it cannot be — the ink has
   * not been read, or none of the passage was found on the page.
   */
  highlight?: () => void
}

export interface PdfViewerProps {
  document: DocumentRecord
  /** Every mark in this document, not only the one just opened. */
  marks: PdfMark[]
  /** Scroll target, used when a citation is opened from the editor. */
  gotoPage: number | null
  /** Changing this re-scrolls, even to the page already shown. */
  gotoNonce?: number
  /**
   * How far down that page to go, from 0 at its top to 1 at its foot: where a
   * passage is. It is brought to the middle of the view rather than the page
   * to its top — for a view too short to show the whole of a page.
   */
  gotoAt?: number | null
  onSelection: (selection: PdfSelection | null) => void
  onActivateMark?: (referenceId: string) => void
  onClose?: () => void
  /** The paper's own table of contents, when its PDF carries one. */
  onOutline?: (items: PdfOutlineItem[]) => void
  /** The page most in view, as it changes: where the reader is in the paper. */
  onPage?: (page: number) => void
  /**
   * The way back to where the reader was before being taken somewhere — by a
   * citation, a contents entry, another paper: null when there is nowhere to
   * go back to, and left out where there is no going back at all.
   */
  back?: { to: string; go: () => void } | null
  /** A page number typed in is a jump too: said before it is made. */
  onJump?: () => void
  /** Word that the ink on a paper was saved elsewhere, when there is any. */
  inkNews?: InkNews | null
  /**
   * A line of its own over the bar, given by a shell whose panes each fill the
   * window: it says which paper this is, as every pane says what is in it, so
   * the bar below is left to the controls and does not name the paper again.
   */
  head?: ComponentChildren
  /**
   * In a wide window the paper's name is pressed for the other papers open in
   * the session: whether that list is down, and the press that lets it down.
   */
  openMenu?: { open: boolean; onPress: () => void }
  /** Drawn near the end of the bar, before the way out: the way to what goes with the paper. */
  barEnd?: ComponentChildren
}

/** One entry of a PDF's bookmarks: a section, and the page it starts on. */
export interface PdfOutlineItem {
  title: string
  page: number
  level: number
}

const MAX_OUTLINE_ITEMS = 150
const MAX_OUTLINE_DEPTH = 3

/** The page a destination is on, counted from one; null if it cannot be worked out. */
async function pageOfDest(pdf: PDFDocumentProxy, dest: unknown): Promise<number | null> {
  const target: unknown = Array.isArray(dest) ? dest[0] : null
  if (typeof target === 'number') return target + 1
  if (target && typeof target === 'object') {
    return (await pdf.getPageIndex(target as Parameters<typeof pdf.getPageIndex>[0])) + 1
  }
  return null
}

/**
 * Where a link within the paper leads: the page, and how far down it — from 0
 * at its top to 1 at its foot — where the destination says. A destination
 * known by a name is looked up first.
 */
async function placeOfDest(
  pdf: PDFDocumentProxy,
  dest: string | unknown[],
): Promise<{ page: number; at: number | null } | null> {
  const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
  if (!Array.isArray(explicit)) return null
  const page = await pageOfDest(pdf, explicit)
  if (page === null || page < 1 || page > pdf.numPages) return null
  const point = pointOf(explicit)
  if (!point) return { page, at: null }
  // The point is in the PDF's coordinates: turned into the page as displayed.
  const viewport = (await pdf.getPage(page)).getViewport({ scale: 1 })
  const [, y] = viewport.convertToViewportPoint(point.x, point.y) as [number, number]
  const at = y / viewport.height
  return { page, at: Number.isFinite(at) ? Math.min(Math.max(at, 0), 1) : null }
}

/**
 * A PDF's bookmarks, flattened, each with the page it points at.
 *
 * Many papers carry them (anything typeset with hyperref does). An entry
 * whose destination cannot be worked out is left out rather than guessed.
 */
async function readOutline(pdf: PDFDocumentProxy): Promise<PdfOutlineItem[]> {
  const items: PdfOutlineItem[] = []
  type Node = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number]
  const walk = async (nodes: Node[], level: number): Promise<void> => {
    for (const node of nodes) {
      if (items.length >= MAX_OUTLINE_ITEMS) return
      let page: number | null = null
      try {
        const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest
        page = await pageOfDest(pdf, dest)
      } catch {
        page = null
      }
      const title = (node.title ?? '').replace(/\s+/g, ' ').trim()
      if (page !== null && title) items.push({ title, page, level })
      if (level < MAX_OUTLINE_DEPTH && node.items?.length) await walk(node.items, level + 1)
    }
  }
  const outline = await pdf.getOutline()
  if (outline) await walk(outline, 1)
  return items
}

interface PageSize {
  width: number
  height: number
}

/** A place a search found, as its page draws it. */
interface FoundOnPage {
  rects: number[][]
  /** The one the view is at. */
  current: boolean
}

const NO_FINDS: readonly FoundOnPage[] = []
const NO_PLACES: FoundInDocument['matches'] = []
/** How long the typing has to pause before what is typed is looked for. */
const FIND_PAUSE_MS = 180

export function PdfViewer(props: PdfViewerProps) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [sizes, setSizes] = useState<PageSize[]>([])
  const [error, setError] = useState<string | null>(null)
  const [zoomIndex, setZoomIndex] = useState(4)
  const [fitWidth, setFitWidth] = useState(true)
  const [available, setAvailable] = useState<number | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [rendered, setRendered] = useState<Set<number>>(() => new Set())
  // The overview: every page, small, laid over the paper to go to one of them.
  const [overview, setOverview] = useState(false)

  // Whether the pen is out, what is in hand, and what each tool was last
  // dipped in. With the pen away the viewer is as it is without any of this.
  const [inking, setInking] = useState(false)
  const [tool, setTool] = useState<InkMode>('pen')
  const [penColor, setPenColor] = useState(PEN_COLORS[0]!)
  const [highlighterColor, setHighlighterColor] = useState(HIGHLIGHTER_COLORS[0]!)
  // The text highlighter has a colour of its own, from the highlighter's: one
  // can be kept for what is drawn over and another for what is marked.
  const [textColor, setTextColor] = useState(HIGHLIGHTER_COLORS[0]!)
  // The eraser has no colour: the swatches go on showing the last tool that has.
  const [drawingTool, setDrawingTool] = useState<InkTool>('pen')
  // The piece of a page marked off with the rectangle or the lasso: one at a
  // time in the whole paper, so it is held here and not by its page.
  const [snip, setSnip] = useState<{ page: LeafKey; outline: Point[] } | null>(null)
  const ink = useInk(props.document.document_id, props.inkNews ?? null)

  // Finding a phrase in the paper: whether the line for it is out, what is
  // typed, what the server found for it, and which of those the view is at.
  const [finding, setFinding] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [found, setFound] = useState<FoundInDocument | null>(null)
  const [findAt, setFindAt] = useState(0)
  const [findProblem, setFindProblem] = useState<string | null>(null)
  const findInput = useRef<HTMLInputElement | null>(null)
  const root = useRef<HTMLElement | null>(null)

  const scroller = useRef<HTMLDivElement | null>(null)
  const pageNodes = useRef<Map<number, HTMLDivElement>>(new Map())
  // The page the turning button last turned. A page on its side is shorter,
  // and the page most in view may then be the next one: a second press is
  // still for the page that was turned, until the paper is scrolled.
  const [turning, setTurning] = useState<number | null>(null)
  // The pages turned on their sides, for what is asked outside a render.
  const turnsNow = useRef(ink.turns)
  turnsNow.current = ink.turns
  // The pages put out of the way are not among those read. One of them that
  // something leads to — a citation, a link, a place found — is shown all the
  // same, for as long as the paper is open: it is still a page of the paper.
  const [revealed, setRevealed] = useState<ReadonlySet<number>>(new Set())
  const hiddenNow = useRef<ReadonlySet<LeafKey>>(new Set())
  hiddenNow.current = useMemo(() => new Set(ink.layout.hidden), [ink.layout.hidden])

  /**
   * Report the page occupying most of the viewport.
   *
   * Deliberately measured from element rectangles rather than the observer's
   * `intersectionRatio`: the observer uses a generous `rootMargin` so pages
   * are rasterised before they scroll into view, and that margin inflates the
   * ratio — every nearby page reports 1.0, and the reader is told they are on
   * page 1 no matter where they have scrolled to.
   */
  const reportCurrentPage = useCallback(() => {
    const root = scroller.current
    if (!root) return
    const view = root.getBoundingClientRect()
    let best = 0
    let bestVisible = 0
    for (const [page, node] of pageNodes.current) {
      const box = node.getBoundingClientRect()
      const visible = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top)
      if (visible > bestVisible + 0.5) {
        best = page
        bestVisible = visible
      }
    }
    if (best) {
      setCurrentPage(best)
      setPageInput(String(best))
      if (best !== reportedPage.current) {
        reportedPage.current = best
        reportPage.current?.(best)
      }
    }
  }, [])

  const reportPage = useRef(props.onPage)
  reportPage.current = props.onPage
  const reportedPage = useRef(0)

  // Where the reader is, as a place in the paper rather than a distance
  // scrolled: the page at the top of the view, and how far down it. The pages
  // change size — a zoom, a panel dragged, a tablet turned on its side and
  // every page fitted again — and the same distance is then another page.
  // With the top of the view in the margin over a page, it is how far over:
  // the margins do not change size with the pages.
  const place = useRef<{ page: number; part: number; above: number } | null>(null)
  const notePlace = useCallback(() => {
    const root = scroller.current
    if (!root) return
    const view = root.getBoundingClientRect()
    let first: { page: number; box: DOMRect } | null = null
    for (const [page, node] of pageNodes.current) {
      const box = node.getBoundingClientRect()
      // The first page that reaches below the top edge of the view.
      if (box.bottom > view.top + 0.5 && box.height > 0 && (!first || page < first.page)) {
        first = { page, box }
      }
    }
    if (first) {
      const down = view.top - first.box.top
      place.current = {
        page: first.page,
        part: down > 0 ? down / first.box.height : 0,
        above: down > 0 ? 0 : -down,
      }
    }
  }, [])

  /**
   * Decide which pages are drawn, from where they are now.
   *
   * A page within reach of the viewport is drawn; a drawn page is kept until
   * it is far away. Nothing is carried over but the set itself, so whatever
   * moved the view — a scroll, a jump to a cited page, a zoom, a resize — the
   * pages in view end up drawn.
   */
  const refresh = useCallback(() => {
    const root = scroller.current
    if (!root) return
    const view = root.getBoundingClientRect()
    if (view.height === 0) return
    const near = new Set<number>()
    const far = new Set<number>()
    for (const [page, node] of pageNodes.current) {
      const box = node.getBoundingClientRect()
      const distance = Math.max(view.top - box.bottom, box.top - view.bottom)
      if (distance < RENDER_MARGIN_PX) near.add(page)
      else if (distance > DISCARD_MARGIN_PX) far.add(page)
    }
    setRendered((previous) => {
      const next = new Set(near)
      for (const page of previous) if (!far.has(page)) next.add(page)
      if (next.size === previous.size && [...next].every((page) => previous.has(page))) {
        return previous
      }
      return next
    })
    reportCurrentPage()
    notePlace()
  }, [reportCurrentPage, notePlace])

  /** Once per frame at most, and after layout: positions are read, not guessed. */
  const refreshFrame = useRef(0)
  const scheduleRefresh = useCallback(() => {
    if (refreshFrame.current) return
    refreshFrame.current = window.requestAnimationFrame(() => {
      refreshFrame.current = 0
      refresh()
    })
  }, [refresh])

  const url = useMemo(
    () => api.pdfUrl(props.document.document_id),
    [props.document.document_id],
  )
  const total = sizes.length || props.document.page_count || 1

  // ------------------------------------------------------------------ load

  useEffect(() => {
    let cancelled = false
    setError(null)
    setPdf(null)
    setSizes([])
    setRendered(new Set())
    setCurrentPage(1)
    setPageInput('1')

    const task = pdfjs.getDocument({ url, isEvalSupported: false })
    task.promise.then(
      async (loaded) => {
        if (cancelled) {
          void loaded.destroy()
          return
        }
        setPdf(loaded)
        // Placeholders need each page's unscaled size so the scrollbar is
        // correct before anything has been rasterised.
        const count = loaded.numPages
        try {
          const measured =
            count <= MEASURE_LIMIT
              ? await Promise.all(
                  Array.from({ length: count }, async (_unused, index) => {
                    const page = await loaded.getPage(index + 1)
                    const viewport = page.getViewport({ scale: 1 })
                    page.cleanup()
                    return { width: viewport.width, height: viewport.height }
                  }),
                )
              : await (async () => {
                  const first = await loaded.getPage(1)
                  const viewport = first.getViewport({ scale: 1 })
                  first.cleanup()
                  return Array.from({ length: count }, () => ({
                    width: viewport.width,
                    height: viewport.height,
                  }))
                })()
          if (!cancelled) setSizes(measured)
        } catch {
          if (!cancelled) setSizes([])
        }
      },
      (reason: unknown) => {
        if (cancelled) return
        setError(
          reason instanceof Error
            ? `This PDF could not be displayed: ${reason.message}`
            : 'This PDF could not be displayed.',
        )
      },
    )
    return () => {
      cancelled = true
      void task.destroy()
    }
  }, [url])

  // --------------------------------------------------------------- outline

  const reportOutline = useRef(props.onOutline)
  reportOutline.current = props.onOutline
  useEffect(() => {
    reportOutline.current?.([])
    if (!pdf) return
    let cancelled = false
    readOutline(pdf).then(
      (items) => {
        if (!cancelled) reportOutline.current?.(items)
      },
      () => {
        /* no outline is the ordinary case, and not worth a word */
      },
    )
    return () => {
      cancelled = true
    }
  }, [pdf])

  // ---------------------------------------------------------------- sizing

  useEffect(() => {
    const node = scroller.current
    if (!node) return
    setAvailable(node.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    // Dragging a panel edge changes the width at every frame. Redrawing every
    // page to fit each of those widths starts renders only to cancel them;
    // wait until the width holds still, then fit once.
    let timer = 0
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setAvailable(node.clientWidth), FIT_SETTLE_MS)
      scheduleRefresh()
    })
    observer.observe(node)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
    }
  }, [pdf])

  const scale = useMemo(() => {
    const base = sizes[0]
    if (fitWidth && available && base) {
      return Math.max(0.1, (available - PAGE_MARGIN) / base.width)
    }
    return ZOOM_STEPS[zoomIndex] ?? 1
  }, [fitWidth, available, sizes, zoomIndex])

  const zoomTo = useCallback((index: number) => {
    setFitWidth(false)
    setZoomIndex(Math.min(Math.max(0, index), ZOOM_STEPS.length - 1))
  }, [])

  // The pages have just been given another size: back to the place the reader
  // was at, before anything is drawn. What is noted of the place is noted from
  // the scrolling, so it is still the place as it was at the size before.
  const sized = useRef(scale)
  useLayoutEffect(() => {
    if (sized.current === scale) return
    sized.current = scale
    const root = scroller.current
    const at = place.current
    const node = at ? pageNodes.current.get(at.page) : undefined
    if (!root || !at || !node) return
    const box = node.getBoundingClientRect()
    if (box.height === 0) return
    root.scrollTop += box.top - root.getBoundingClientRect().top + at.part * box.height - at.above
  }, [scale])

  // ------------------------------------------------- which pages to render

  // Recomputed whenever the layout can have changed: page sizes, zoom, and
  // the pages themselves appearing.
  useEffect(() => {
    scheduleRefresh()
  }, [sizes, scale, pdf, ink.turns])

  useEffect(() => {
    const root = scroller.current
    if (!root) return
    const scrolled = (): void => {
      setTurning(null)
      scheduleRefresh()
    }
    root.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      root.removeEventListener('scroll', scrolled)
      if (refreshFrame.current) window.cancelAnimationFrame(refreshFrame.current)
      refreshFrame.current = 0
    }
  }, [pdf])

  // ------------------------------------------------------------- scrolling

  /**
   * To a page: its top, or a place `at` down it. A passage is brought to the
   * middle of the view; what a link of the paper leads to — a heading, an
   * entry in the references — to near its top, to be read from there down.
   */
  const scrollToPage = useCallback(
    (page: number, at: number | null = null, where: 'middle' | 'top' = 'middle') => {
      const node = pageNodes.current.get(page)
      const root = scroller.current
      if (!node) {
        // Out of the way, and led to: shown, and gone to once it is there.
        if (hiddenNow.current.has(page)) {
          setRevealed((before) => (before.has(page) ? before : new Set(before).add(page)))
          window.setTimeout(() => {
            if (pageNodes.current.has(page)) scrollToPage(page, at, where)
          }, 80)
        }
        return
      }
      if (at === null || !root) {
        node.scrollIntoView({ block: 'start', behavior: 'auto' })
        return
      }
      const box = node.getBoundingClientRect()
      const view = root.getBoundingClientRect()
      const lead = where === 'top' ? Math.min(72, view.height * 0.15) : view.height / 2
      // How far down the page as it is shown. On its side, what was down the
      // page runs across it, and its middle is as near as can be said.
      const turn = turnOf(turnsNow.current, page)
      const down = turn === 0 ? at : turn === 180 ? 1 - at : 0.5
      root.scrollTop += box.top + down * box.height - (view.top + lead)
    },
    [],
  )

  useEffect(() => {
    const target = props.gotoPage
    if (!target || sizes.length === 0) return
    // A frame's grace so the placeholder exists at its final height.
    const at = props.gotoAt ?? null
    const timer = window.setTimeout(() => scrollToPage(target, at), 60)
    return () => window.clearTimeout(timer)
  }, [props.gotoPage, props.gotoNonce, props.gotoAt, sizes.length, scrollToPage])

  const go = (next: number): void => {
    const clamped = Math.min(Math.max(1, next), total)
    setPageInput(String(clamped))
    window.setTimeout(() => scrollToPage(clamped), 30)
  }

  // A link in the paper's own pages. One that leads elsewhere in the paper is
  // a jump, so where the reader was can be gone back to; an address of the
  // web opens beside this window, which is left as it is.
  const onJump = useRef(props.onJump)
  onJump.current = props.onJump
  const follow = useCallback(
    async (link: PageLink): Promise<void> => {
      if (link.url) {
        window.open(link.url, '_blank', 'noopener,noreferrer')
        return
      }
      if (!pdf || link.dest === undefined) return
      const place = await placeOfDest(pdf, link.dest).catch(() => null)
      // A link to nowhere that can be found does nothing, rather than guess.
      if (!place || !pageNodes.current.has(place.page)) return
      onJump.current?.()
      scrollToPage(place.page, place.at, 'top')
    },
    [pdf, scrollToPage],
  )

  // ------------------------------------------------------------------ find

  const places = found?.matches ?? NO_PLACES
  const currentPageRef = useRef(currentPage)
  currentPageRef.current = currentPage
  // Whether this search has taken the reader anywhere yet: the first time it
  // does is a jump, to be stepped back from; going on from one to the next is not.
  const findMoved = useRef(false)

  /** Bring a place found to the middle of the view, and make it the one the view is at. */
  const showPlace = useCallback(
    (index: number, list: FoundInDocument['matches']): void => {
      const place = list[index]
      if (!place) return
      const first = place.rects[0]
      if (!findMoved.current) {
        findMoved.current = true
        onJump.current?.()
      }
      setFindAt(index)
      scrollToPage(place.page_number, first ? (first[1]! + first[3]!) / 2 : null)
    },
    [scrollToPage],
  )

  // What is typed is looked for once the typing pauses. The paper's whole
  // text is searched, by the server, which has it: the pages not drawn here
  // have no text in the window to look through.
  useEffect(() => {
    if (!finding) return
    const query = findQuery.trim()
    setFindProblem(null)
    if (!query) {
      setFound(null)
      return
    }
    let stale = false
    const timer = window.setTimeout(() => {
      api.findInDocument(props.document.document_id, query).then(
        (result) => {
          if (stale) return
          setFound(result)
          // From where the reader is, on: the first on this page or after it.
          const from = result.matches.findIndex(
            (place) => place.page_number >= currentPageRef.current,
          )
          if (result.matches.length > 0) showPlace(Math.max(from, 0), result.matches)
          else setFindAt(0)
        },
        (error: unknown) => {
          if (stale) return
          setFound(null)
          setFindProblem(error instanceof Error ? error.message : 'The search did not go through.')
        },
      )
    }, FIND_PAUSE_MS)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [finding, findQuery, props.document.document_id, showPlace])

  const stepFind = (by: 1 | -1): void => {
    if (places.length === 0) return
    showPlace((findAt + by + places.length) % places.length, places)
  }
  const stepFindRef = useRef(stepFind)
  stepFindRef.current = stepFind

  const closeFind = useCallback((): void => {
    setFinding(false)
    setFound(null)
    setFindProblem(null)
    findMoved.current = false
  }, [])
  // Another paper is opened without the last one's search.
  useEffect(() => {
    closeFind()
    setFindQuery('')
  }, [props.document.document_id, closeFind])

  // Ctrl-F, when it is this paper that is being worked in: the line is let
  // down, or gone back to with what was typed selected, to be typed over.
  // Ctrl-G goes on to the next place, as it does in a browser.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || findPane() !== root.current) return
      if (asksToFind(event)) {
        event.preventDefault()
        setFinding(true)
        findMoved.current = false
        // Once it is drawn, if it was not there.
        window.setTimeout(() => {
          findInput.current?.focus()
          findInput.current?.select()
        }, 0)
        return
      }
      const next = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'g'
      if (next && findInput.current) {
        event.preventDefault()
        stepFindRef.current(event.shiftKey ? -1 : 1)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const findsByPage = useMemo(() => {
    const grouped = new Map<number, FoundOnPage[]>()
    places.forEach((place, index) => {
      const here = { rects: place.rects, current: index === findAt }
      const list = grouped.get(place.page_number)
      if (list) list.push(here)
      else grouped.set(place.page_number, [here])
    })
    return grouped
  }, [places, findAt])

  const findSays =
    findProblem ??
    (found === null
      ? ''
      : !found.searchable
        ? 'No text was read from this paper'
        : places.length === 0
          ? 'Not found'
          : `${findAt + 1} of ${found.truncated ? `the first ${places.length}` : places.length}`)

  // ----------------------------------------------------------------- marks

  const marksByPage = useMemo(() => {
    const grouped = new Map<number, PdfMark[]>()
    for (const mark of props.marks) {
      if (mark.rects.length === 0) continue
      const list = grouped.get(mark.pageNumber)
      if (list) list.push(mark)
      else grouped.set(mark.pageNumber, [mark])
    }
    return grouped
  }, [props.marks])

  const counts = useMemo(() => {
    const tally = { current: 0, other: 0, uncited: 0 }
    for (const mark of props.marks) {
      if (mark.rects.length === 0) continue
      if (mark.tone === 'current-note' || mark.tone === 'active') tally.current += 1
      else if (mark.tone === 'other-note') tally.other += 1
      else tally.uncited += 1
    }
    return tally
  }, [props.marks])

  // ------------------------------------------------------------------- ink

  // Each page's strokes, the same list for as long as they are the same
  // strokes: a page whose ink has not changed is not drawn again for a stroke
  // on another.
  // Every page in the order they are read: the blank ones among those of the
  // PDF, and the ones put out of the way, which only the overview shows.
  const leaves = useMemo(() => leavesOf(sizes.length, ink.layout), [sizes.length, ink.layout])
  const pageStrokes = useRef<Map<LeafKey, Stroke[]>>(new Map())
  const strokesByPage = useMemo(() => {
    // By the page each is on: one of the PDF, or a blank one.
    const grouped = new Map<LeafKey, Stroke[]>()
    for (const stroke of ink.strokes) {
      const leaf = leafOfStroke(stroke)
      const list = grouped.get(leaf)
      if (list) list.push(stroke)
      else grouped.set(leaf, [stroke])
    }
    for (const [page, list] of grouped) {
      const before = pageStrokes.current.get(page)
      if (before?.length === list.length && before.every((stroke, i) => stroke === list[i])) {
        grouped.set(page, before)
      }
    }
    pageStrokes.current = grouped
    return grouped
  }, [ink.strokes])

  const inkReady = ink.status === 'ready'
  const mode: InkMode | null = inking && inkReady ? tool : null
  const palette = drawingTool === 'pen' ? PEN_COLORS : HIGHLIGHTER_COLORS
  const colorOf: Record<InkTool, string> = {
    pen: penColor,
    highlighter: highlighterColor,
    text: textColor,
  }
  const inkColor = colorOf[drawingTool]

  const pick = (next: InkMode): void => {
    setTool(next)
    if (next !== 'eraser' && !isSnipTool(next)) setDrawingTool(next)
  }
  const dip = (color: string): void => {
    if (drawingTool === 'pen') setPenColor(color)
    else if (drawingTool === 'text') setTextColor(color)
    else setHighlighterColor(color)
    // A colour is chosen to draw with: the eraser is put down.
    setTool(drawingTool)
  }

  const marked = useRef(false)
  marked.current = snip !== null
  const reportSelection = useRef(props.onSelection)
  reportSelection.current = props.onSelection
  useEffect(() => {
    if (!inking) return
    // Taking up the pen lets go of any passage selected: it could not be
    // seen to be let go of later, under the layer that now takes the pointer.
    window.getSelection()?.removeAllRanges()
    reportSelection.current(null)

    const onKeyDown = (event: KeyboardEvent): void => {
      // Typing somewhere — the note, the chat — is not about the ink.
      const target = event.target
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return
      }
      if (event.key === 'Escape') {
        // A piece marked off is let go of first; the pen is put away after.
        if (marked.current) setSnip(null)
        else setInking(false)
        return
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'z' && !event.shiftKey) ink.undo()
      else if ((key === 'z' && event.shiftKey) || key === 'y') ink.redo()
      else return
      event.preventDefault()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [inking, ink.undo, ink.redo])

  // Another paper is opened with the pen away, whatever it was on the last.
  useEffect(() => setInking(false), [props.document.document_id])
  // And as itself, not as its overview.
  useEffect(() => setOverview(false), [props.document.document_id])

  /** The copy is made from what is saved: save first what is not. */
  const downloadWithInk = (event: MouseEvent): void => {
    if (!ink.waiting()) return
    event.preventDefault()
    const href = api.annotatedPdfUrl(props.document.document_id)
    void ink.flush().then(() => window.location.assign(href))
  }

  const captureSelection = useCallback(
    (pageNumber: number, layer: HTMLDivElement | null): void => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || !layer) {
        props.onSelection(null)
        return
      }
      if (!layer.contains(selection.anchorNode) || !layer.contains(selection.focusNode)) {
        return
      }
      const quote = selection.toString().replace(/\s+/g, ' ').trim()
      if (quote.length < 3) {
        props.onSelection(null)
        return
      }
      const whole = (layer.textContent ?? '').replace(/\s+/g, ' ')
      const at = whole.indexOf(quote)
      // Where the passage is on the page, read now: by the time it is asked
      // to be marked, the selection may have been let go of.
      // Read as the upright page, which the passage's lines run across
      // however the page is turned.
      const sheet = layer.parentElement?.querySelector<HTMLElement>('.pdf-overlay')
      const frame = sheet
        ? frameOf(
            sheet.getBoundingClientRect(),
            sheet.offsetWidth,
            sheet.offsetHeight,
            turnOf(turnsNow.current, pageNumber),
          )
        : null
      const mark =
        inkReady && frame && selection.rangeCount > 0
          ? markOfRange(runsOf(layer, frame), selection.getRangeAt(0), frame.page, frame)
          : null
      props.onSelection({
        documentId: props.document.document_id,
        pageNumber,
        quote,
        prefix: at > 0 ? whole.slice(Math.max(0, at - 60), at) : '',
        suffix: at >= 0 ? whole.slice(at + quote.length, at + quote.length + 60) : '',
        highlight: mark
          ? () =>
              ink.draw({
                id: newStrokeId(),
                page: pageNumber,
                tool: 'text',
                color: textColor,
                rects: mark.rects,
                text: mark.text,
              })
          : undefined,
      })
    },
    [props.document.document_id, props.onSelection, inkReady, ink.draw, textColor],
  )

  // By touch the handles are let go of without a release the page hears: the
  // selection settling is the signal. Sooner than the ✦ looks for it, so the
  // passage is known by then (see AskAbout).
  const captureLatest = useRef(captureSelection)
  captureLatest.current = captureSelection
  useEffect(() => {
    let settle: number | null = null
    const onSelectionChange = (): void => {
      if (!touchFirst()) return
      if (settle !== null) window.clearTimeout(settle)
      settle = window.setTimeout(() => {
        settle = null
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed) return
        const node = selection.anchorNode
        const element = node instanceof Element ? node : node?.parentElement
        const page = element?.closest<HTMLElement>('.pdf-page')
        if (!page || !scroller.current?.contains(page)) return
        captureLatest.current(
          Number(page.dataset.page),
          page.querySelector<HTMLDivElement>('.pdf-text-layer'),
        )
      }, SELECTION_SETTLES_MS / 2)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      if (settle !== null) window.clearTimeout(settle)
      document.removeEventListener('selectionchange', onSelectionChange)
    }
  }, [])

  return (
    <section
      class={inking ? 'pdf inking' : 'pdf'}
      aria-label="Source panel"
      ref={root}
      // A Ctrl-F here is for this paper (see `find.ts`).
      data-find="paper"
    >
      {props.head}
      {/* One line: what the paper is, where in it, how large, and the way out. */}
      <header class="pdf-bar pdf-controls">
        {props.back !== undefined && (
          <button
            type="button"
            class="back-step"
            data-action="pdf-back"
            disabled={props.back === null}
            aria-label="Back"
            title={props.back ? `Back to ${props.back.to}` : 'Nowhere to go back to'}
            onClick={() => props.back?.go()}
          >
            <BarIcon name="back" />
          </button>
        )}
        {props.head === undefined &&
          (props.openMenu ? (
            <BarTitle
              title={props.document.label ?? props.document.display_title}
              hint={`${props.document.display_title} — ${props.document.original_filename}`}
              face="pdf-title"
              open={props.openMenu.open}
              onPress={props.openMenu.onPress}
              others="papers"
            />
          ) : (
            <strong
              class="pdf-title"
              title={`${props.document.display_title} — ${props.document.original_filename}`}
            >
              {props.document.label ?? props.document.display_title}
            </strong>
          ))}
        <button
          type="button"
          class="page-step"
          onClick={() => go(currentPage - 1)}
          disabled={currentPage <= 1}
          title="The page before"
          aria-label="The page before"
        >
          <BarIcon name="previous" />
        </button>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const parsed = Number.parseInt(pageInput, 10)
            if (!Number.isFinite(parsed)) return
            props.onJump?.()
            go(parsed)
          }}
        >
          <input
            type="text"
            value={pageInput}
            onInput={(event) => setPageInput((event.target as HTMLInputElement).value)}
            aria-label="Page number"
            size={3}
          />
        </form>
        <span class="muted pdf-total">/ {total}</span>
        <button
          type="button"
          class="page-step"
          onClick={() => go(currentPage + 1)}
          disabled={currentPage >= total}
          title="The next page"
          aria-label="The next page"
        >
          <BarIcon name="next" />
        </button>
        <button
          type="button"
          class={overview ? 'overview-toggle active' : 'overview-toggle'}
          data-action="overview"
          aria-pressed={overview}
          disabled={!pdf || sizes.length === 0}
          onClick={() => setOverview((on) => !on)}
          title={overview ? 'Back to the page' : 'All the pages, small: find one and go to it'}
          aria-label="All pages"
        >
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <path
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linejoin="round"
              d="M2.5 2.5h4.4v4.4H2.5zM9.1 2.5h4.4v4.4H9.1zM2.5 9.1h4.4v4.4H2.5zM9.1 9.1h4.4v4.4H9.1z"
            />
          </svg>
        </button>
        {(counts.current > 0 || counts.other > 0 || counts.uncited > 0) && (
          <span class="pdf-legend" aria-label="Highlight key">
            {counts.current > 0 && (
              <span class="key current-note" title={`Cited in what is open: ${counts.current}`}>
                <i />
                {counts.current}
              </span>
            )}
            {counts.other > 0 && (
              <span class="key other-note" title={`Cited elsewhere: ${counts.other}`}>
                <i />
                {counts.other}
              </span>
            )}
            {counts.uncited > 0 && (
              <span class="key uncited" title={`Marked, not cited yet: ${counts.uncited}`}>
                <i />
                {counts.uncited}
              </span>
            )}
          </span>
        )}
        <span class="spacer" />
        <button
          type="button"
          onClick={() => zoomTo(nearestZoomIndex(scale) - 1)}
          disabled={!fitWidth && zoomIndex === 0}
          title="Zoom out"
          aria-label="Zoom out"
        >
          <BarIcon name="minus" />
        </button>
        <span class="muted zoom">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          onClick={() => zoomTo(nearestZoomIndex(scale) + 1)}
          disabled={!fitWidth && zoomIndex === ZOOM_STEPS.length - 1}
          title="Zoom in"
          aria-label="Zoom in"
        >
          <BarIcon name="plus" />
        </button>
        <button
          type="button"
          class={fitWidth ? 'fit active' : 'fit'}
          onClick={() => setFitWidth(true)}
          title="Fit the page to the panel width"
        >
          Fit
        </button>
        <button
          type="button"
          class={inking ? 'ink-toggle active' : 'ink-toggle'}
          data-action="ink"
          aria-pressed={inking}
          disabled={!inkReady}
          onClick={() => setInking((on) => !on)}
          title={
            ink.status === 'unavailable'
              ? (ink.problem ?? 'The ink on this paper could not be read.')
              : inking
                ? 'Put the pen away (Esc)'
                : 'Draw on the paper: pen, highlighter, eraser'
          }
          aria-label="Draw on the paper"
        >
          <InkIcon name="pen" />
        </button>
        {/* A link, not a button: the browser's own saving of a file, to print it from. */}
        <a
          class="download"
          data-action="download-pdf"
          href={api.pdfUrl(props.document.document_id, true)}
          download
          title="Download the PDF — to print it, or to keep"
          aria-label="Download the PDF"
        >
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <path
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M8 2.5v7.5M4.8 7.2 8 10.4l3.2-3.2M3 13.2h10"
            />
          </svg>
        </a>
        {props.barEnd}
        {props.onClose && (
          <button
            type="button"
            class="close"
            onClick={props.onClose}
            title="Close the paper"
            aria-label="Close the paper"
          >
            <BarIcon name="close" />
          </button>
        )}
      </header>

      {/* A line of its own, and only while the pen is out: the bar above has
          no room for it in a narrow panel, and must not lose its way out. */}
      {inking && (
        <div class="pdf-bar pdf-controls ink-bar" role="toolbar" aria-label="Ink">
          {(['pen', 'highlighter', 'text', 'eraser', 'rect', 'lasso'] as const).map((name) => (
            <button
              key={name}
              type="button"
              class={tool === name ? 'tool active' : 'tool'}
              data-tool={name}
              aria-pressed={tool === name}
              disabled={!inkReady}
              onClick={() => pick(name)}
              title={TOOL_TITLES[name]}
              aria-label={TOOL_TITLES[name]}
              style={name === 'eraser' || isSnipTool(name) ? undefined : { '--ink': colorOf[name] }}
            >
              <InkIcon name={name} />
            </button>
          ))}
          <span class="swatches" role="group" aria-label="Colour">
            {palette.map((color) => (
              <button
                key={color}
                type="button"
                class={tool === drawingTool && inkColor === color ? 'swatch active' : 'swatch'}
                data-color={color}
                aria-pressed={tool === drawingTool && inkColor === color}
                onClick={() => dip(color)}
                title={
                  drawingTool === 'text'
                    ? 'Mark text in this colour'
                    : `Draw in this colour with the ${drawingTool}`
                }
                aria-label={`Colour ${color}`}
                style={{ '--ink': color }}
              />
            ))}
          </span>
          <button
            type="button"
            data-action="ink-undo"
            disabled={!ink.canUndo}
            onClick={ink.undo}
            title="Undo the last stroke or rubbing-out"
            aria-label="Undo"
          >
            ↶
          </button>
          <button
            type="button"
            data-action="ink-redo"
            disabled={!ink.canRedo}
            onClick={ink.redo}
            title="Redo"
            aria-label="Redo"
          >
            ↷
          </button>
          <button
            type="button"
            data-action="turn-page"
            disabled={!inkReady}
            onClick={() => {
              setTurning(turning ?? currentPage)
              ink.arrange((layout) => turned(layout, [turning ?? currentPage]))
            }}
            title={`Rotate page ${turning ?? currentPage} a quarter clockwise`}
            aria-label={`Rotate page ${turning ?? currentPage} a quarter clockwise`}
          >
            ⟳
          </button>
          {ink.unsaved && (
            <span class="ink-unsaved" role="status" title="The strokes are kept here and will be sent again.">
              Not saved
            </span>
          )}
          <span class="spacer" />
          {/* Nothing drawn and no page turned, nothing to take away that the bar above does not give. */}
          {(ink.strokes.length > 0 ||
            Object.keys(ink.turns).length > 0 ||
            ink.layout.inserted.length > 0 ||
            ink.layout.hidden.length > 0) && (
            <a
              class="download"
              data-action="download-ink"
              href={api.annotatedPdfUrl(props.document.document_id)}
              download
              onClick={downloadWithInk}
              title="Download a copy of the PDF with the ink on it"
              aria-label="Download a copy of the PDF with the ink on it"
            >
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M8 2.5v7.5M4.8 7.2 8 10.4l3.2-3.2M3 13.2h10"
                />
              </svg>
              <span>with ink</span>
            </a>
          )}
        </div>
      )}

      {/* Let down by Ctrl-F, on a line of its own like the pen's tools. */}
      {finding && (
        <form
          class="pdf-bar pdf-controls find-bar"
          role="search"
          onSubmit={(event) => {
            event.preventDefault()
            stepFind(1)
          }}
        >
          <input
            ref={findInput}
            type="search"
            value={findQuery}
            placeholder="Find in this paper…"
            aria-label="Find in this paper"
            onInput={(event) => setFindQuery((event.target as HTMLInputElement).value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                closeFind()
              } else if (event.key === 'Enter' && event.shiftKey) {
                event.preventDefault()
                stepFind(-1)
              }
            }}
          />
          <span
            class={findProblem || (found && places.length === 0) ? 'find-says none' : 'find-says'}
            role="status"
          >
            {findSays}
          </span>
          <button
            type="button"
            data-action="find-previous"
            disabled={places.length === 0}
            title="The one before (Shift-Enter)"
            aria-label="The one before"
            onClick={() => stepFind(-1)}
          >
            <BarIcon name="previous" />
          </button>
          <button
            type="submit"
            data-action="find-next"
            disabled={places.length === 0}
            title="The next (Enter)"
            aria-label="The next"
          >
            <BarIcon name="next" />
          </button>
          <button
            type="button"
            class="close"
            data-action="find-close"
            title="Put the search away (Esc)"
            aria-label="Put the search away"
            onClick={closeFind}
          >
            <BarIcon name="close" />
          </button>
        </form>
      )}

      {error !== null && <p class="pdf-error">{error}</p>}
      {!pdf && !error && <p class="pdf-loading">Opening the PDF…</p>}

      <div class="pdf-stage">
      <div class="pdf-scroll" ref={scroller}>
        {pdf &&
          leaves.map((leaf) => {
            if (leaf.hidden && !(typeof leaf.key === 'number' && revealed.has(leaf.key))) return null
            // A blank page is the size of the page it comes after.
            const size = sizes[Math.max(1, leaf.page) - 1] ?? sizes[0]!
            const onSnip = (outline: Point[] | null): void =>
              setSnip(outline && { page: leaf.key, outline })
            if (leaf.blank) {
              return (
                <BlankSheet
                  key={leaf.key}
                  sheet={String(leaf.key)}
                  after={leaf.page}
                  label={leaf.label}
                  size={size}
                  scale={scale}
                  strokes={strokesByPage.get(leaf.key) ?? NO_STROKES}
                  inkMode={mode}
                  inkColor={inkColor}
                  onDraw={ink.draw}
                  onErase={ink.erase}
                  snip={snip?.page === leaf.key ? snip.outline : null}
                  onSnip={onSnip}
                />
              )
            }
            const pageNumber = leaf.page
            const turn = turnOf(ink.turns, pageNumber)
            return (
              <PdfPage
                key={pageNumber}
                pdf={pdf}
                pageNumber={pageNumber}
                size={size}
                // On its side a page is drawn smaller, to be as wide as the rest.
                scale={scale * turnedScale(size, turn)}
                turn={turn}
                out={leaf.hidden}
                active={rendered.has(pageNumber)}
                marks={marksByPage.get(pageNumber) ?? []}
                finds={findsByPage.get(pageNumber) ?? NO_FINDS}
                strokes={strokesByPage.get(pageNumber) ?? NO_STROKES}
                inkMode={mode}
                inkColor={inkColor}
                onDraw={ink.draw}
                onErase={ink.erase}
                snip={snip?.page === pageNumber ? snip.outline : null}
                onSnip={onSnip}
                onActivateMark={props.onActivateMark}
                onSelection={captureSelection}
                onFollow={follow}
                register={(node) => {
                  if (node) pageNodes.current.set(pageNumber, node)
                  else pageNodes.current.delete(pageNumber)
                  // A page that has just appeared may already be in view.
                  scheduleRefresh()
                }}
              />
            )
          })}
      </div>
      {overview && pdf && sizes.length > 0 && (
        <Overview
          pdf={pdf}
          sizes={sizes}
          width={thumbWidth(available ?? 0)}
          current={currentPage}
          marksByPage={marksByPage}
          strokesByPage={strokesByPage}
          leaves={leaves}
          turns={ink.turns}
          onTurn={inkReady ? (pages) => ink.arrange((layout) => turned(layout, pages)) : undefined}
          onAddBlank={
            inkReady
              ? (pages) => {
                  const ids = pages.map(() => newSheetId())
                  ink.arrange((layout) => withBlanksAfter(layout, leavesOf(sizes.length, layout), pages, ids))
                }
              : undefined
          }
          onHide={
            inkReady
              ? (pages, hide) => {
                  // A blank page with nothing written on it is taken out for
                  // good: there is nothing of it to bring back.
                  const empty = hide
                    ? pages.filter(
                        (page): page is string => typeof page === 'string' && !strokesByPage.has(page),
                      )
                    : []
                  ink.arrange((layout) => withoutSheets(withHidden(layout, pages, hide), empty))
                  // Put out of the way by hand, a page is no longer shown for having been led to.
                  if (hide) setRevealed(new Set())
                }
              : undefined
          }
          onPick={(page) => {
            setOverview(false)
            if (page === currentPage) return
            // A page chosen is a jump: where the reader was can be gone back to.
            props.onJump?.()
            if (typeof page === 'number') go(page)
            else {
              // A blank page has no number to go to: it is gone to as itself.
              window.setTimeout(() => {
                scroller.current
                  ?.querySelector(`[data-sheet="${page}"]`)
                  ?.scrollIntoView({ block: 'start', behavior: 'auto' })
              }, 30)
            }
          }}
          onClose={() => setOverview(false)}
        />
      )}
      </div>
    </section>
  )
}

interface PdfPageProps {
  pdf: PDFDocumentProxy
  pageNumber: number
  size: PageSize
  scale: number
  /** How the page is turned to be read. Everything on it turns with it. */
  turn: Turn
  /** Put out of the way, and shown all the same because something led to it. */
  out?: boolean
  active: boolean
  marks: PdfMark[]
  /** The places on this page that a search found. */
  finds: readonly FoundOnPage[]
  strokes: Stroke[]
  inkMode: InkMode | null
  inkColor: string
  onDraw: (stroke: Stroke) => void
  onErase: (ids: string[]) => void
  snip: Point[] | null
  onSnip: (outline: Point[] | null) => void
  onActivateMark?: (referenceId: string) => void
  onSelection: (pageNumber: number, layer: HTMLDivElement | null) => void
  /** A link of the paper's own was clicked: go where it leads. */
  onFollow: (link: PageLink) => void
  register: (node: HTMLDivElement | null) => void
}

function PdfPage(props: PdfPageProps) {
  const host = useRef<HTMLDivElement | null>(null)
  const surface = useRef<HTMLDivElement | null>(null)
  const textLayer = useRef<HTMLDivElement | null>(null)
  const [drawn, setDrawn] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  const width = Math.floor(props.size.width * props.scale)
  const height = Math.floor(props.size.height * props.scale)

  useEffect(() => {
    props.register(host.current)
    return () => props.register(null)
  }, [])

  // The links the paper has on this page, read when the page comes near the
  // view. Where they are is kept as fractions of the page, so a zoom moves
  // none of them.
  const links = useRef<PageLink[]>([])
  useEffect(() => {
    links.current = []
    if (!props.active) return
    let cancelled = false
    void (async () => {
      try {
        const page = await props.pdf.getPage(props.pageNumber)
        const viewport = page.getViewport({ scale: 1 })
        const annotations = (await page.getAnnotations()) as LinkAnnotation[]
        if (cancelled) return
        links.current = linksOf(
          annotations,
          (rect) => viewport.convertToViewportRectangle(rect),
          viewport.width,
          viewport.height,
        )
      } catch {
        // A page whose links cannot be read is read without them.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [props.pdf, props.pageNumber, props.active])

  /** The link under the pointer, if it is one that a click there would follow. */
  const linkUnder = (event: MouseEvent): PageLink | null => {
    const page = host.current
    if (!page || props.inkMode !== null || links.current.length === 0) return null
    // A mark over the link is what is pressed, and has a press of its own.
    const target = event.target
    if (target instanceof Element && target.closest('.pdf-highlight, .pdf-placeholder')) return null
    const [x, y] = frameOf(page.getBoundingClientRect(), width, height, props.turn).point(
      event.clientX,
      event.clientY,
    )
    return linkAt(links.current, x / width, y / height)
  }
  /** Said by the cursor, and for an address of the web by where it leads. */
  const showLink = (link: PageLink | null): void => {
    const page = host.current
    if (!page) return
    page.classList.toggle('over-link', link !== null)
    const title = link?.url ?? ''
    if (page.title !== title) page.title = title
  }

  // Not near the view: drop the bitmap. The sized placeholder keeps the
  // layout, and the scrollbar, exactly as they were.
  useEffect(() => {
    if (props.active) return
    surface.current?.replaceChildren()
    textLayer.current?.replaceChildren()
    setDrawn(false)
    setFailure(null)
  }, [props.active])

  useEffect(() => {
    if (!props.active) return
    let cancelled = false
    let task: { cancel: () => void } | null = null
    let text: { cancel: () => void } | null = null
    setFailure(null)

    void (async () => {
      try {
        const page = await props.pdf.getPage(props.pageNumber)
        if (cancelled) return
        const viewport = page.getViewport({ scale: props.scale })

        let ratio = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO)
        const pixels = viewport.width * viewport.height * ratio * ratio
        if (pixels > MAX_CANVAS_PIXELS) ratio *= Math.sqrt(MAX_CANVAS_PIXELS / pixels)

        // A canvas of its own for every render. PDF.js refuses to draw twice
        // on one canvas at a time, and a render being cancelled may not have
        // let go of it yet; a fresh one cannot collide. It also means the
        // picture already on the page stays there, stretched to the new size,
        // until the sharp one is ready — a zoom never flashes blank.
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
        canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
        const context = canvas.getContext('2d', { alpha: false })
        if (!context) throw new Error('This browser gave no canvas to draw on.')

        const render = page.render({
          canvasContext: context,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        })
        task = render
        await render.promise
        if (cancelled) return
        surface.current?.replaceChildren(canvas)
        setDrawn(true)

        // PDF.js's own text layer, so selections line up with the glyphs.
        const layer = textLayer.current
        if (layer) {
          layer.replaceChildren()
          const built = new pdfjs.TextLayer({
            textContentSource: page.streamTextContent(),
            container: layer,
            viewport,
          })
          text = built
          await built.render()
        }
      } catch (error) {
        // Superseded by a newer render, or the page was released: expected.
        if (cancelled || (error as { name?: string })?.name === 'RenderingCancelledException') {
          return
        }
        // Anything else is a page that is blank for a reason. Say so on the
        // page, where it can be tried again, instead of leaving it empty.
        console.error(`Page ${props.pageNumber} could not be drawn`, error)
        setFailure(error instanceof Error ? error.message : 'Unknown error')
      }
    })()

    return () => {
      cancelled = true
      task?.cancel()
      text?.cancel()
    }
  }, [props.pdf, props.pageNumber, props.scale, props.active, attempt])

  return (
    <div
      class={props.out ? 'pdf-page out' : 'pdf-page'}
      title={props.out ? 'This page was taken out of the paper. It is shown because something led here.' : undefined}
      ref={host}
      data-page={props.pageNumber}
      style={{
        width: `${sideways(props.turn) ? height : width}px`,
        height: `${sideways(props.turn) ? width : height}px`,
        // PDF.js sizes the spans of its text layer from these. Without them
        // every span falls back to the page's font size: the text one selects
        // is then far larger than the text one sees, and off to the side.
        '--scale-factor': String(props.scale),
        '--total-scale-factor': String(props.scale),
      }}
      onMouseUp={() => props.onSelection(props.pageNumber, textLayer.current)}
      onTouchEnd={() => props.onSelection(props.pageNumber, textLayer.current)}
      onMouseMove={(event) => showLink(linkUnder(event))}
      onMouseLeave={() => showLink(null)}
      onClick={(event) => {
        // A drag over a link selects its words, and is not a click on it.
        if (event.button !== 0 || !(window.getSelection()?.isCollapsed ?? true)) return
        const link = linkUnder(event)
        if (!link) return
        showLink(null)
        props.onFollow(link)
      }}
    >
      {/* The page as the PDF has it, with everything that is on it, turned
          whole: what is kept about a page is kept in the upright page's
          coordinates, and none of it is worked out again for a turn. */}
      <div
        class="pdf-sheet"
        style={{
          width: `${width}px`,
          height: `${height}px`,
          transform: turnTransform(width, height, props.turn),
        }}
      >
      <div class="pdf-surface" ref={surface} />
      <div class="pdf-text-layer" ref={textLayer} />
      <div class="pdf-overlay" style={{ width: `${width}px`, height: `${height}px` }}>
        {props.marks.map((mark) =>
          mark.rects.map((rect, index) => {
            const [x0, y0, x1, y1] = rect as [number, number, number, number]
            return (
              <div
                key={`${mark.referenceId}-${index}`}
                class={`pdf-highlight ${mark.tone}`}
                data-reference={mark.referenceId}
                data-tone={mark.tone}
                title={mark.label}
                role={props.onActivateMark ? 'button' : undefined}
                onClick={() => props.onActivateMark?.(mark.referenceId)}
                style={{
                  left: `${x0 * width}px`,
                  top: `${y0 * height}px`,
                  width: `${Math.max(1, (x1 - x0) * width)}px`,
                  height: `${Math.max(1, (y1 - y0) * height)}px`,
                }}
              />
            )
          }),
        )}
      </div>
      {/* What a search found here: over the marks, and never in the way of a
          press. The one the view is at is picked out from the rest. */}
      {props.finds.length > 0 && (
        <div class="pdf-finds" aria-hidden="true">
          {props.finds.map((place, at) =>
            place.rects.map((rect, index) => {
              const [x0, y0, x1, y1] = rect as [number, number, number, number]
              return (
                <div
                  key={`${at}-${index}`}
                  class={place.current ? 'pdf-find current' : 'pdf-find'}
                  style={{
                    left: `${x0 * width}px`,
                    top: `${y0 * height}px`,
                    width: `${Math.max(1, (x1 - x0) * width)}px`,
                    height: `${Math.max(1, (y1 - y0) * height)}px`,
                  }}
                />
              )
            }),
          )}
        </div>
      )}
      {/* Held by the viewer, not by the page: a page let go of far from the
          view comes back with its ink. Not drawn there, where nothing is. */}
      {props.active && (props.strokes.length > 0 || props.inkMode !== null || props.snip !== null) && (
        <InkLayer
          pageNumber={props.pageNumber}
          width={width}
          height={height}
          turn={props.turn}
          strokes={props.strokes}
          mode={props.inkMode}
          color={props.inkColor}
          onDraw={props.onDraw}
          onErase={props.onErase}
          snip={props.snip}
          onSnip={props.onSnip}
          snipImage={async (outline) =>
            snipImage(await props.pdf.getPage(props.pageNumber), props.strokes, outline, props.turn)
          }
        />
      )}
      </div>
      {failure !== null ? (
        <div class="pdf-placeholder failed" role="alert">
          <span>Page {props.pageNumber} could not be drawn.</span>
          <span class="muted">{failure}</span>
          <button type="button" onClick={() => setAttempt((count) => count + 1)}>
            Try again
          </button>
        </div>
      ) : (
        !drawn && <span class="pdf-placeholder muted">{props.pageNumber}</span>
      )}
    </div>
  )
}

interface BlankSheetProps {
  /** Its id: what a stroke on it names. */
  sheet: string
  /** The page of the PDF it comes after; 0 before the first. */
  after: number
  /** What it is called: `3a`. */
  label: string
  /** The size of the page it comes after, unscaled. */
  size: { width: number; height: number }
  scale: number
  strokes: Stroke[]
  inkMode: InkMode | null
  inkColor: string
  onDraw: (stroke: Stroke) => void
  onErase: (ids: string[]) => void
  snip: Point[] | null
  onSnip: (outline: Point[] | null) => void
}

/**
 * A blank page added to the paper, to write on: a page like the others to the
 * pen, and nothing of the PDF's — no text, no links, nothing to draw from it.
 * What is written on it names it, and it is called by the page it comes after.
 */
function BlankSheet(props: BlankSheetProps) {
  const width = Math.floor(props.size.width * props.scale)
  const height = Math.floor(props.size.height * props.scale)
  return (
    <div
      class="pdf-page blank"
      data-sheet={props.sheet}
      data-label={props.label}
      style={{ width: `${width}px`, height: `${height}px` }}
    >
      <span class="pdf-blank-label" aria-hidden="true">
        {props.label}
      </span>
      <InkLayer
        pageNumber={Math.max(1, props.after)}
        sheet={props.sheet}
        width={width}
        height={height}
        strokes={props.strokes}
        mode={props.inkMode}
        color={props.inkColor}
        onDraw={props.onDraw}
        onErase={props.onErase}
        snip={props.snip}
        onSnip={props.onSnip}
        snipImage={(outline) => snipImage(props.size, props.strokes, outline)}
      />
    </div>
  )
}

const TOOL_TITLES: Record<InkMode, string> = {
  pen: 'Pen',
  highlighter: 'Highlighter',
  text: 'Text highlighter: drag over words to mark them',
  eraser: 'Eraser: rub out whole strokes and marks',
  rect: 'Rectangle: mark off a piece of the page to copy as a picture',
  lasso: 'Lasso: draw round a piece of the page to copy as a picture',
}

const INK_ICONS: Record<InkMode, string> = {
  pen: 'M2.6 13.4l.8-3.1 7.3-7.3a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7l-7.3 7.3-3.1.8zM9.6 4.1l2.3 2.3',
  highlighter:
    'M5.2 9.2l4.9-6 3 2.5-4.9 6-2.2.3-.8-2.8zM5.9 11.9l-1.5 1.6H2.6l2.1-2.5M9 13.6h4.6',
  // A letter, and the band of a highlighter under its line.
  text: 'M4.3 2.8h7.4M8 2.8v6.9M6.6 9.7h2.8M2.6 12.3h10.8v1.5H2.6z',
  eraser:
    'M6.3 13.2L2.7 9.6a1.1 1.1 0 0 1 0-1.6l5.3-5.3a1.1 1.1 0 0 1 1.6 0l3.7 3.7a1.1 1.1 0 0 1 0 1.6l-5.2 5.2H6.3zM5.4 5.3l5.3 5.3M8.1 13.2h5.4',
  // The corners of a frame.
  rect: 'M2.8 5.4V2.8h2.6M10.6 2.8h2.6v2.6M13.2 10.6v2.6h-2.6M5.4 13.2H2.8v-2.6',
  // A loop of rope, and the end it is held by.
  lasso:
    'M8 2.6c3.1 0 5.4 1.6 5.4 3.7S11.1 10 8 10 2.6 8.4 2.6 6.3 4.9 2.6 8 2.6zM5.5 9.6c-1 1.2-.8 2.6.5 3.8',
}

function InkIcon(props: { name: InkMode }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linecap="round"
        stroke-linejoin="round"
        d={INK_ICONS[props.name]}
      />
    </svg>
  )
}

/** The zoom step closest to an arbitrary scale, so Fit hands over smoothly. */
function nearestZoomIndex(scale: number): number {
  let best = 0
  for (let index = 1; index < ZOOM_STEPS.length; index += 1) {
    if (Math.abs(ZOOM_STEPS[index]! - scale) < Math.abs(ZOOM_STEPS[best]! - scale)) {
      best = index
    }
  }
  return best
}
