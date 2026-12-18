/**
 * The ink on one page, and the pen that puts it there.
 *
 * Two drawings over the page: highlighter strokes, which darken what is under
 * them as a highlighter does, and pen strokes over those. With no tool in
 * hand the layer lets everything through — text is selected and highlights
 * are clicked exactly as if it were not there. With one, it takes the pointer.
 *
 * A pen or a mouse draws; a finger does not, so that it can go on scrolling
 * the paper, and a palm resting on the glass leaves nothing. The stroke under
 * the pen is written straight to its path, and becomes one of the paper's
 * strokes when the pen lifts.
 *
 * The text highlighter is held the same way and marks something else: not
 * where the pen went but the words it went over, from where it came down to
 * where it is, as a selection would run — a band on each line of them, drawn
 * with the highlighter's strokes and kept as one mark (see `textMark.ts`).
 *
 * A finger's scrolling is done here rather than left to the browser, which
 * would scroll for the pen as well; see `stylusGuard`.
 *
 * The rectangle and the lasso draw nothing that is kept. They mark a piece of
 * the page off, and the piece stays marked, with what can be done with it
 * beside it — copied as a picture, or saved as one — until something else is
 * marked off or the tool is put down (see `snip.ts`).
 */

import { createPortal } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import {
  erasedBy,
  HIGHLIGHTER_OPACITY,
  newStrokeId,
  rectsPath,
  strokePath,
  tidy,
  type InkTool,
  type LineTool,
  type Point,
  type Rect,
  type Stroke,
} from './ink'
import {
  boundsOf,
  isSnipTool,
  onPage,
  outlinePath,
  rectOutline,
  worthSnipping,
  type SnipTool,
} from './snip'
import { markBetween, placeAt, runsOf, type TextPlace, type TextRun } from './textMark'
import { frameOf, fromView, rectToView, turnedSize, type PageFrame, type Turn } from './turn'

/** What is in hand: something that draws, the eraser, or something that marks a piece off. */
export type InkMode = InkTool | 'eraser' | SnipTool

/** A stroke's width for each tool that draws a line, as a fraction of the page's width. */
export const TOOL_WIDTH: Record<LineTool, number> = { pen: 0.0025, highlighter: 0.022 }

/** How far from its centre the eraser rubs out, in pixels on the screen. */
const ERASER_RADIUS_PX = 9
/** How far a simplified stroke may stray from the one drawn, in pixels on the screen. */
const SIMPLIFY_PX = 0.35

/**
 * How the pen is kept from scrolling the paper while a finger still can.
 *
 * `touch-action` — the page takes no panning from the browser at all while a
 * tool is in hand (`touch-action: none`), and a finger moves the paper
 * through this layer instead, without momentum. What is used, on every
 * browser: it asks nothing of the browser but to say which pointer is a pen.
 *
 * `touchstart` — Safari on an iPad says which touch is the Pencil
 * (`Touch.touchType`), so that touch alone could be refused its default and a
 * finger left to pan as the browser has it, momentum and all. It was the
 * first choice there, and did not hold on the iPad it was tried on (iPadOS,
 * November 2026): the Pencil drew only with the other way switched on. Kept
 * to be tried again, not used unasked.
 *
 * To try it on a device, open the application once with
 * `?inkguard=touchstart` on the address; it is remembered there until
 * `?inkguard=auto`.
 */
export type StylusGuard = 'touchstart' | 'touch-action'

const GUARD_KEY = 'litmark.inkguard'

function chooseGuard(): StylusGuard {
  try {
    const given = new URLSearchParams(window.location.search).get('inkguard')
    if (given === 'auto') window.localStorage.removeItem(GUARD_KEY)
    else if (given === 'touchstart' || given === 'touch-action') {
      window.localStorage.setItem(GUARD_KEY, given)
    }
    if (window.localStorage.getItem(GUARD_KEY) === 'touchstart') return 'touchstart'
  } catch {
    /* No storage: the way that is used unasked. */
  }
  return 'touch-action'
}

// Chosen as the application loads: the address is rewritten soon after, and
// what was asked for on it would be gone by the time a pen is taken up.
const guard: StylusGuard = chooseGuard()
export const stylusGuard = (): StylusGuard => guard

export interface InkLayerProps {
  pageNumber: number
  /** The blank page this is, where it is one: what is drawn here is on it. */
  sheet?: string
  /** The page's size on screen, in pixels: the upright page's, however it is turned. */
  width: number
  height: number
  /** How the page is turned. The layer is turned with it, and reads the window turned back. */
  turn?: Turn
  /** The strokes on this page. */
  strokes: Stroke[]
  /** What is in hand; null when nothing is, and the layer is only a picture. */
  mode: InkMode | null
  /** The colour the tool in hand draws in. */
  color: string
  onDraw: (stroke: Stroke) => void
  onErase: (ids: string[]) => void
  /**
   * The piece of this page that is marked off, if one is: its outline. With
   * the two below, left out where the layer is only a picture.
   */
  snip?: Point[] | null
  /** A piece was marked off, or — null — let go of. */
  onSnip?: (outline: Point[] | null) => void
  /** The picture of what an outline marks off: the page and its ink. */
  snipImage?: (outline: Point[]) => Promise<Blob>
}

interface Gesture {
  pointer: number
  mode: InkMode
  /** Where the pointer has been, as fractions of the page. */
  points: Point[]
  /** With the text highlighter: the page's text, and where in it the pen came down. */
  text?: { runs: TextRun[]; from: TextPlace | null; rects: Rect[]; words: string }
}

const NOTHING_ERASED: ReadonlySet<string> = new Set()
/** Said of a stroke only where it is on a blank page. */
const onSheet = (sheet: string | undefined): { sheet?: string } => (sheet ? { sheet } : {})

export function InkLayer(props: InkLayerProps) {
  const { width, height, mode } = props
  const snip = props.snip ?? null
  const turn = props.turn ?? 0
  const layer = useRef<HTMLDivElement | null>(null)
  const livePen = useRef<SVGPathElement | null>(null)
  const liveMarker = useRef<SVGPathElement | null>(null)
  const liveText = useRef<SVGPathElement | null>(null)
  const liveSnip = useRef<SVGPathElement | null>(null)
  const gesture = useRef<Gesture | null>(null)
  /** A finger moving the paper, where the browser has been told not to: its last place. */
  const panning = useRef<{ pointer: number; x: number; y: number } | null>(null)
  // Rubbed out under the eraser so far; gone from the paper when it lifts.
  // In state to be drawn without, and in a ref because the pen can lift
  // before the page has been drawn again.
  const [erased, setErased] = useState<ReadonlySet<string>>(NOTHING_ERASED)
  const rubbed = useRef<Set<string>>(new Set())
  const latest = useRef(props)
  latest.current = props

  const paths = useMemo(
    () =>
      props.strokes.map((stroke) => ({
        stroke,
        d:
          stroke.tool === 'text'
            ? rectsPath(stroke.rects, width, height)
            : strokePath(stroke.points, width, height),
      })),
    [props.strokes, width, height],
  )

  // Refusing a touch its default has to be said on a listener that is not
  // passive, which is not how handlers given as props are attached.
  useEffect(() => {
    const node = layer.current
    if (!node || mode === null || stylusGuard() !== 'touchstart') return
    const refuseStylus = (event: TouchEvent): void => {
      for (const touch of Array.from(event.changedTouches)) {
        if ((touch as Touch & { touchType?: string }).touchType === 'stylus') {
          event.preventDefault()
          return
        }
      }
    }
    node.addEventListener('touchstart', refuseStylus, { passive: false })
    node.addEventListener('touchmove', refuseStylus, { passive: false })
    return () => {
      node.removeEventListener('touchstart', refuseStylus)
      node.removeEventListener('touchmove', refuseStylus)
    }
  }, [mode === null])

  // The tool was put down, or changed, with a stroke half made: it is let go.
  // Only a stroke of the tool that was in hand — this runs a moment after the
  // change, when the next tool may already be on the page.
  useEffect(() => {
    return () => {
      if (gesture.current?.mode !== mode) return
      gesture.current = null
      livePen.current?.removeAttribute('d')
      liveMarker.current?.removeAttribute('d')
      liveText.current?.removeAttribute('d')
      liveSnip.current?.removeAttribute('d')
      rubbed.current = new Set()
      setErased(NOTHING_ERASED)
    }
  }, [mode])

  // A piece stays marked off only while what marked it is in hand.
  useEffect(() => {
    if (!isSnipTool(mode) && latest.current.snip) latest.current.onSnip?.(null)
  }, [mode])

  // With no tool in hand there is no finger to move the paper for.
  useEffect(() => {
    if (mode === null) panning.current = null
  }, [mode === null])

  /** The window read as this page, upright: where the layer is now, and how it is turned. */
  const frameNow = (): PageFrame =>
    frameOf(layer.current!.getBoundingClientRect(), width, height, latest.current.turn ?? 0)

  /** Where on the page a pointer is, as fractions of it. */
  const place = (event: PointerEvent, frame = frameNow()): Point => {
    const [x, y] = frame.point(event.clientX, event.clientY)
    return [x / width, y / height]
  }

  /**
   * What the rectangle or the lasso has marked off so far. A rectangle's
   * sides run with the window's, and so with the page's however it is turned.
   */
  const outlineOf = (current: Gesture): Point[] =>
    current.mode === 'rect'
      ? rectOutline(current.points[0]!, current.points[current.points.length - 1]!)
      : current.points.map(onPage)

  const liveOf = (tool: InkMode): SVGPathElement | null =>
    tool === 'highlighter' ? liveMarker.current : tool === 'pen' ? livePen.current : null

  /**
   * The words between where the pen came down and where it is: marked, as
   * they will be kept, and drawn under the pen.
   */
  const markTo = (current: Gesture, event: PointerEvent): void => {
    const held = current.text
    if (!held || !held.from) return
    const frame = frameNow()
    const to = placeAt(held.runs, frame.point(event.clientX, event.clientY), frame)
    if (!to) return
    const mark = markBetween(held.runs, held.from, to, frame.page, frame)
    held.rects = mark.rects
    held.words = mark.text
    liveText.current?.setAttribute('d', rectsPath(held.rects, width, height))
  }

  const rub = (from: Point, to: Point): void => {
    const { strokes } = latest.current
    const hit = erasedBy(strokes, from, to, ERASER_RADIUS_PX / width, height / width)
    if (hit.every((id) => rubbed.current.has(id))) return
    for (const id of hit) rubbed.current.add(id)
    setErased(new Set(rubbed.current))
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (mode === null) return
    if (event.pointerType === 'touch') {
      // A finger does not draw. Where the browser pans for it, there is
      // nothing to do; where it has been told not to, the paper is moved here.
      if (stylusGuard() === 'touch-action' && panning.current === null) {
        panning.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY }
      }
      return
    }
    if (gesture.current !== null) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    // No selection started under the stroke, no focus moved, and no mouse
    // events made of it for whatever listens for those.
    event.preventDefault()
    try {
      layer.current?.setPointerCapture(event.pointerId)
    } catch {
      /* A pointer the browser does not know: the stroke is drawn without. */
    }
    const at = place(event)
    gesture.current = { pointer: event.pointerId, mode, points: [at] }
    if (mode === 'eraser') rub(at, at)
    else if (isSnipTool(mode)) {
      // One piece at a time: marking another off lets go of the last.
      if (latest.current.snip) latest.current.onSnip?.(null)
    } else if (mode === 'text') {
      // The text of the page under the ink, read as the pen comes down.
      const frame = frameNow()
      const runs = runsOf(
        layer.current?.parentElement?.querySelector('.pdf-text-layer') ?? null,
        frame,
      )
      gesture.current.text = {
        runs,
        from: placeAt(runs, frame.point(event.clientX, event.clientY), frame),
        rects: [],
        words: '',
      }
    } else liveOf(mode)?.setAttribute('d', strokePath([at], width, height))
  }

  const onPointerMove = (event: PointerEvent): void => {
    const pan = panning.current
    if (pan && pan.pointer === event.pointerId) {
      layer.current
        ?.closest('.pdf-scroll')
        ?.scrollBy(pan.x - event.clientX, pan.y - event.clientY)
      panning.current = { pointer: pan.pointer, x: event.clientX, y: event.clientY }
      return
    }
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId) return
    event.preventDefault()
    if (current.mode === 'text') {
      // Only where the pen is now matters: what is marked runs from where it
      // came down to here, however it got here.
      markTo(current, event)
      return
    }
    // Every place the pen was since the last frame, not only the latest.
    const reports = event.getCoalescedEvents?.() ?? []
    const steps = reports.length > 0 ? reports : [event]
    const frame = frameNow()
    for (const report of steps) {
      const at = place(report, frame)
      if (current.mode === 'eraser') rub(current.points[current.points.length - 1]!, at)
      current.points.push(at)
    }
    if (current.mode === 'eraser') current.points = current.points.slice(-1)
    else if (isSnipTool(current.mode)) {
      liveSnip.current?.setAttribute('d', outlinePath(outlineOf(current), width, height))
    } else liveOf(current.mode)?.setAttribute('d', strokePath(current.points, width, height))
  }

  const finish = (event: PointerEvent, keep: boolean): void => {
    if (panning.current?.pointer === event.pointerId) panning.current = null
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId) return
    gesture.current = null
    if (current.mode === 'eraser') {
      // Rubbed out so far, kept or not: a rubbing cut short is still meant.
      if (rubbed.current.size > 0) latest.current.onErase([...rubbed.current])
      rubbed.current = new Set()
      setErased(NOTHING_ERASED)
      return
    }
    if (isSnipTool(current.mode)) {
      liveSnip.current?.removeAttribute('d')
      if (!keep) return
      const outline =
        current.mode === 'rect'
          ? outlineOf(current)
          : tidy(current.points, SIMPLIFY_PX / width, height / width).map(onPage)
      // A pen put down and lifted where it was marks nothing off.
      if (worthSnipping(outline, height / width)) latest.current.onSnip?.(outline)
      return
    }
    if (current.mode === 'text') {
      liveText.current?.removeAttribute('d')
      const held = current.text
      // A pen put down and lifted where it was marks nothing.
      if (!keep || !held || held.rects.length === 0) return
      latest.current.onDraw({
        id: newStrokeId(),
        page: latest.current.pageNumber,
        ...onSheet(latest.current.sheet),
        tool: 'text',
        color: latest.current.color,
        rects: held.rects,
        text: held.words,
      })
      return
    }
    liveOf(current.mode)?.removeAttribute('d')
    // Cut short by the browser — it took the gesture for a scroll — the
    // stroke is not one the hand finished, and is not kept.
    if (!keep) return
    const points = tidy(current.points, SIMPLIFY_PX / width, height / width)
    if (points.length === 0) return
    latest.current.onDraw({
      id: newStrokeId(),
      page: latest.current.pageNumber,
      ...onSheet(latest.current.sheet),
      tool: current.mode,
      color: latest.current.color,
      width: TOOL_WIDTH[current.mode],
      points,
    })
  }

  const classes = ['pdf-ink']
  if (mode !== null) classes.push('drawing', mode, `guard-${stylusGuard()}`)

  return (
    <div
      ref={layer}
      class={classes.join(' ')}
      style={{ width: `${width}px`, height: `${height}px` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
    >
      {(['highlighter', 'pen'] as const).map((tool) => (
        <svg
          key={tool}
          class={tool}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden="true"
        >
          {/* Text that was marked, with the highlighter's strokes: it darkens the
              paper as they do. Filled, where a stroke is a line. */}
          {tool === 'highlighter' &&
            paths.map(
              ({ stroke, d }) =>
                stroke.tool === 'text' &&
                !erased.has(stroke.id) && (
                  <path
                    key={stroke.id}
                    class="text-mark"
                    data-stroke={stroke.id}
                    d={d}
                    style={{ fill: stroke.color }}
                    fill-opacity={HIGHLIGHTER_OPACITY}
                  />
                ),
            )}
          {paths.map(
            ({ stroke, d }) =>
              stroke.tool === tool &&
              !erased.has(stroke.id) && (
                <path
                  key={stroke.id}
                  data-stroke={stroke.id}
                  d={d}
                  stroke={stroke.color}
                  stroke-width={Math.max(0.5, stroke.width * width)}
                  stroke-opacity={tool === 'highlighter' ? HIGHLIGHTER_OPACITY : undefined}
                />
              ),
          )}
          {/* The text under the text highlighter. Written by hand as it moves. */}
          {tool === 'highlighter' && (
            <path
              ref={liveText}
              class="text-mark live"
              style={{ fill: props.color }}
              fill-opacity={HIGHLIGHTER_OPACITY}
            />
          )}
          {/* The stroke under the pen. Its path is written by hand as the pen moves. */}
          <path
            ref={tool === 'pen' ? livePen : liveMarker}
            class="live"
            stroke={props.color}
            stroke-width={Math.max(0.5, TOOL_WIDTH[tool] * width)}
            stroke-opacity={tool === 'highlighter' ? HIGHLIGHTER_OPACITY : undefined}
          />
        </svg>
      ))}
      {(isSnipTool(mode) || snip !== null) && (
        <svg
          class="snip"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden="true"
        >
          {snip !== null && <path class="marked" d={outlinePath(snip, width, height)} />}
          <path ref={liveSnip} class="live" />
        </svg>
      )}
      {snip !== null && props.snipImage && (
        <SnipActions
          key={snip.map((point) => point.join(',')).join(' ')}
          outline={snip}
          pageNumber={props.pageNumber}
          width={width}
          height={height}
          turn={turn}
          image={props.snipImage}
          onDone={() => props.onSnip?.(null)}
        />
      )}
    </div>
  )
}

/** Where the clipboard takes a picture: a page served over HTTPS or from this machine. */
const canCopyPictures = (): boolean =>
  typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function'

interface SnipActionsProps {
  outline: Point[]
  pageNumber: number
  width: number
  height: number
  turn: Turn
  image: (outline: Point[]) => Promise<Blob>
  onDone: () => void
}

/**
 * What can be done with the piece marked off, under its corner: copy it, save
 * it, let go of it.
 *
 * The picture is asked for when a button is pressed and not before. Copying
 * hands the clipboard a promise of it there and then, in the press itself:
 * Safari takes nothing for the clipboard that was not offered in one. Where
 * the clipboard takes no pictures — a page not served over HTTPS — the
 * picture is shown by itself over the window, to be saved, with why. A
 * press-and-hold there is no way round: on an iPad it took a word the
 * tablet read in the picture, not the picture.
 */
function SnipActions(props: SnipActionsProps) {
  const [said, setSaid] = useState<string | null>(null)
  const [shown, setShown] = useState<string | null>(null)
  const made = useRef<Promise<Blob> | null>(null)
  const urls = useRef<string[]>([])
  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), [])

  const picture = (): Promise<Blob> => (made.current ??= props.image(props.outline))
  const urlOf = (blob: Blob): string => {
    const url = URL.createObjectURL(blob)
    urls.current.push(url)
    return url
  }
  const failed = (error: unknown): void =>
    setSaid(error instanceof Error ? error.message : 'The picture could not be made.')

  const copy = (): void => {
    setSaid('Copying…')
    const blob = picture()
    const written = canCopyPictures()
      ? navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      : Promise.reject(new Error('No clipboard for pictures here.'))
    written.then(
      () => setSaid('Copied'),
      () =>
        // Refused, or not there to ask: the picture itself, to copy by hand.
        blob.then((made) => {
          setShown(urlOf(made))
          setSaid(null)
        }, failed),
    )
  }

  const save = (): void => {
    picture().then((blob) => {
      const link = document.createElement('a')
      link.href = urlOf(blob)
      link.download = `page-${props.pageNumber}.png`
      link.click()
    }, failed)
  }

  // Under the piece's corner as the page is shown, or over it where the page
  // ends first — and upright there, on a page that is turned under it.
  const [, top, right, bottom] = rectToView(boundsOf(props.outline), props.turn)
  const room = turnedSize({ width: props.width, height: props.height }, props.turn)
  const below = bottom * room.height + 40 < room.height
  const [cornerX, cornerY] = fromView([right, below ? bottom : top], props.turn)
  return (
    <>
      {shown !== null &&
        createPortal(
          <div
            class="snip-sheet"
            role="dialog"
            aria-label="The piece of the page that was marked off"
            onClick={(event) => {
              if (event.target === event.currentTarget) setShown(null)
            }}
          >
            <div class="snip-card">
              <p>
                This page is not served over HTTPS, so the browser lends it no clipboard.{' '}
                <strong>Save</strong> the picture instead. Behind HTTPS, Copy copies.
              </p>
              <img class="snip-picture" src={shown} alt="The piece of the page that was marked off" />
              <div class="snip-card-actions">
                <button type="button" data-action="snip-sheet-save" onClick={save}>
                  Save
                </button>
                <button type="button" data-action="snip-sheet-close" onClick={() => setShown(null)}>
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      <div
        class="snip-actions"
        role="toolbar"
        aria-label="The piece marked off"
        style={{
          left: `${cornerX * props.width}px`,
          top: `${cornerY * props.height}px`,
          transformOrigin: '0 0',
          transform: `rotate(${-props.turn}deg) translate(-100%, ${below ? '6px' : 'calc(-100% - 6px)'})`,
        }}
        // Its buttons are pressed, not drawn on.
        onPointerDown={(event) => event.stopPropagation()}
      >
        {said !== null && (
          <span class="said" role="status">
            {said}
          </span>
        )}
        <button type="button" data-action="snip-copy" onClick={copy} title="Copy as a picture">
          Copy
        </button>
        <button type="button" data-action="snip-save" onClick={save} title="Save as a picture">
          Save
        </button>
        <button
          type="button"
          data-action="snip-close"
          onClick={props.onDone}
          title="Let go of it"
          aria-label="Let go of the piece marked off"
        >
          ×
        </button>
      </div>
    </>
  )
}
