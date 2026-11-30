/**
 * The layouts, as they are drawn (see `seats.ts` for what they are): the menu
 * they are chosen from, the three tabs in the top bar that say which panes
 * are seated, and the strip a pane leaves at its edge when it steps out.
 */

import { useEffect, useRef, useState } from 'preact/hooks'

import { PhoneIcon } from './Phone'
import type { ChatSign } from './phonePanes'
import { LAYOUTS, type Layout, type Seat } from './seats'

const NAMES: Record<Seat, string> = { text: 'Notes', paper: 'Papers', chat: 'Chat' }
const SIGNS: Record<Exclude<ChatSign, null>, string> = {
  working: 'the agent is working',
  answered: 'an answer is waiting',
  failed: 'the last run failed',
}

const LAYOUT_NAMES: Record<Layout, string> = { uno: 'Uno', duo: 'Duo', trio: 'Trio', full: 'Full' }
const LAYOUT_NOTES: Record<Layout, string> = {
  uno: 'One thing at a time, and a link opens over it rather than in its place.',
  duo: 'Two panes: the one you work in stays, and what you ask for takes the other seat.',
  trio: 'The note, the paper and the chat side by side, sharing the width evenly.',
  full: 'All three, with the panel of the session at their side and widths you set.',
}
/** Each as a small picture of itself: where its columns are, out of sixteen. */
const LAYOUT_COLUMNS: Record<Layout, readonly [number, number][]> = {
  uno: [[4, 8]],
  duo: [[2, 5.4], [8.6, 5.4]],
  trio: [[1.4, 3.6], [6.2, 3.6], [11, 3.6]],
  full: [[1, 1.6], [3.8, 3.2], [8.2, 3.2], [12.6, 2.4]],
}

function LayoutIcon(props: { layout: Layout }) {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      {LAYOUT_COLUMNS[props.layout].map(([x, width]) => (
        <rect key={x} x={x} y="3" width={width} height="10" rx="0.9" fill="currentColor" />
      ))}
    </svg>
  )
}

/**
 * How much is on screen at once, chosen from a menu in the top bar: the
 * button says which it is now.
 */
export function LayoutMenu(props: { layout: Layout; onPick: (layout: Layout) => void }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement | null>(null)
  // Click-away and Escape close it, as any menu does.
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div class="layout-wrap" ref={wrap}>
      <button
        type="button"
        class={open ? 'ghost layout-button active' : 'ghost layout-button'}
        data-action="layout"
        data-layout={props.layout}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Layout: ${LAYOUT_NAMES[props.layout]}. ${LAYOUT_NOTES[props.layout]} Click to choose another.`}
        onClick={() => setOpen(!open)}
      >
        <LayoutIcon layout={props.layout} />
        <span>{LAYOUT_NAMES[props.layout]}</span>
        <span class="conv-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div class="layout-menu" role="menu" aria-label="Layout">
          {LAYOUTS.map((layout) => (
            <button
              key={layout}
              type="button"
              class={layout === props.layout ? 'menu-item on' : 'menu-item'}
              role="menuitemradio"
              aria-checked={layout === props.layout}
              data-layout={layout}
              onClick={() => {
                setOpen(false)
                props.onPick(layout)
              }}
            >
              <span class="menu-label">
                <LayoutIcon layout={layout} />
                {LAYOUT_NAMES[layout]}
              </span>
              <span class="menu-note">{LAYOUT_NOTES[layout]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export interface SeatTabsProps {
  /** Which panes there are to seat: the others have nothing in them. */
  present: readonly Seat[]
  seated: readonly Seat[]
  chat: ChatSign
  /** A tab pressed: brought in if it is out, put away if it is seated, opened from the library if empty. */
  onPress: (seat: Seat) => void
}

/** The three panes, in the top bar: the two that are seated are lit. */
export function SeatTabs(props: SeatTabsProps) {
  return (
    <div class="seat-tabs" role="group" aria-label="The panes on show">
      {(['text', 'paper', 'chat'] as const).map((seat) => {
        const on = props.seated.includes(seat)
        const empty = !props.present.includes(seat)
        const sign = seat === 'chat' && !on ? props.chat : null
        return (
          <button
            key={seat}
            type="button"
            class={['seat-tab', on ? 'on' : '', empty ? 'empty' : ''].filter(Boolean).join(' ')}
            data-seat={seat}
            aria-pressed={on}
            title={
              empty
                ? `No ${seat === 'text' ? 'note' : 'paper'} open — to the library for one`
                : on
                  ? `${NAMES[seat]}: on show. Press to put it away.`
                  : `${NAMES[seat]}: out${sign ? ` — ${SIGNS[sign]}` : ''}. Press to bring it in.`
            }
            onClick={() => props.onPress(seat)}
          >
            <span class="seat-tab-icon">
              <PhoneIcon name={seat} size={14} />
              {sign && <span class={`phone-tab-sign ${sign}`} />}
            </span>
            <span>{NAMES[seat]}</span>
          </button>
        )
      })}
    </div>
  )
}

/**
 * A pane that has stepped out, at its own edge: what it is, what is in it,
 * and — for the chat — whether something is happening there. A press brings
 * it back, in the seat of the pane worked in least lately.
 */
export function SeatStrip(props: { seat: Seat; name: string; chat?: ChatSign; onPress: () => void }) {
  const kind = props.seat === 'text' ? 'Note' : props.seat === 'paper' ? 'Paper' : 'Chat'
  const sign = props.chat ?? null
  return (
    <button
      type="button"
      class={`rail seat-strip seat-strip-${props.seat}`}
      data-action={`show-${props.seat}`}
      data-sign={sign ?? undefined}
      title={`${kind}: ${props.name}${sign ? ` — ${SIGNS[sign]}` : ''}. Press to bring it back.`}
      onClick={props.onPress}
    >
      <span class="rail-mark">
        <span class="seat-tab-icon">
          <PhoneIcon name={props.seat} size={15} />
          {sign && <span class={`phone-tab-sign ${sign}`} />}
        </span>
      </span>
      <span class="rail-label">{kind}</span>
      <span class="rail-name">{props.name}</span>
    </button>
  )
}
