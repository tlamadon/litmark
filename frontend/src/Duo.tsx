/**
 * Duo, as it is drawn (see `seats.ts` for what it is): the switch that turns
 * it on, the three tabs in the top bar that say which panes are seated, and
 * the strip a pane leaves at its edge when it steps out.
 */

import { PhoneIcon } from './Phone'
import type { ChatSign } from './phonePanes'
import type { Seat } from './seats'

const NAMES: Record<Seat, string> = { text: 'Notes', paper: 'Papers', chat: 'Chat' }
const SIGNS: Record<Exclude<ChatSign, null>, string> = {
  working: 'the agent is working',
  answered: 'an answer is waiting',
  failed: 'the last run failed',
}

export function DuoButton(props: { on: boolean; toggle: () => void; standsAside: boolean }) {
  const title = props.on
    ? props.standsAside
      ? 'Duo is on, and stands aside: this window is wide enough for all three panes. Press to turn it off.'
      : 'Duo is on: two panes at a time; the one you work in stays, and what you ask for takes the other seat. Press to turn it off.'
    : 'Duo: two panes at a time — the one you work in stays, and what you ask for takes the other seat.'
  return (
    <button
      type="button"
      class={props.on ? 'ghost focus-toggle active' : 'ghost focus-toggle'}
      data-action="duo"
      aria-pressed={props.on}
      aria-label="Duo"
      title={title}
      onClick={props.toggle}
    >
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
        <rect x="2" y="3" width="5.2" height="10" rx="1" fill="currentColor" opacity={props.on ? 1 : 0.45} />
        <rect x="8.8" y="3" width="5.2" height="10" rx="1" fill="currentColor" opacity={props.on ? 1 : 0.45} />
      </svg>
      <span>Duo</span>
    </button>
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
