/**
 * How a window is shared between the text, the paper and the chat, apart from
 * how it is drawn.
 *
 * The reader chooses a layout by how much is on screen at once. Uno is one
 * thing at a time, and a link opened over it (focus: see `peeks.ts`). Duo and
 * Trio give the panes two seats or three, shared evenly, with the panel of
 * the session laid over them when it is asked for. Full is all three with
 * that panel set at their side, and widths the reader drags.
 *
 * Three panes across a laptop's screen are three narrow ones. In Duo the
 * window has two seats, and the three take turns in them. Who gives way
 * is not asked of the reader: the pane being worked in stays, and whatever is
 * summoned from it — the paper a citation names, the chat a passage is asked
 * about in, the note an answer links to — takes the other seat. The one that
 * steps out is hidden, not closed: it is a strip at its own edge, with its
 * place, its page and what was half typed kept, and a press brings it back.
 *
 * The panes keep one order, left to right — text, paper, chat — so none of
 * them changes sides, and the two that are seated share the width evenly, so
 * the one that stays is not resized when the other seat changes hands.
 *
 * A pane can also be put away by hand. It stays out until it is asked for,
 * and the third, if there is one, has its seat.
 */

export type Seat = 'text' | 'paper' | 'chat'

/** The order the panes are laid out in, whichever of them are seated. */
export const SEAT_ORDER: readonly Seat[] = ['text', 'paper', 'chat']

/** How many are seated at once. */
export const SEATS = 2

/** The layouts, from the least on screen at once to the most. */
export type Layout = 'uno' | 'duo' | 'trio' | 'full'
export const LAYOUTS: readonly Layout[] = ['uno', 'duo', 'trio', 'full']

/**
 * How many panes a layout seats at once, where it is one that seats them:
 * shared evenly, the one put out left as a strip. Uno and Full are not — one
 * is the single pane of focus, the other the panes at widths of their own.
 */
export function seatsIn(layout: Layout): number | null {
  return layout === 'duo' ? 2 : layout === 'trio' ? 3 : null
}

/**
 * The panes in the order they were last worked in, the latest first, after
 * one of them is: touched by the reader, or summoned.
 */
export function touched(recent: readonly Seat[], seat: Seat): readonly Seat[] {
  if (recent[0] === seat) return recent
  return [seat, ...recent.filter((other) => other !== seat)]
}

/**
 * Which panes are seated, in the order they are laid out.
 *
 * `present` is what there is to seat: the chat, a text if one is open, a
 * paper if one is. Of those not put away by hand, the ones worked in latest
 * have the seats; one never worked in comes after those that were, in the
 * order of the layout. Should everything present have been put away, the
 * latest of them is seated all the same: a window is never left with nothing
 * in it.
 */
export function seated(
  present: readonly Seat[],
  away: ReadonlySet<Seat>,
  recent: readonly Seat[],
  seats: number = SEATS,
): readonly Seat[] {
  const rank = (seat: Seat): number => {
    const at = recent.indexOf(seat)
    return at === -1 ? recent.length + SEAT_ORDER.indexOf(seat) : at
  }
  const byLatest = (panes: readonly Seat[]): Seat[] => [...panes].sort((a, b) => rank(a) - rank(b))
  const there = SEAT_ORDER.filter((seat) => present.includes(seat))
  const wanted = byLatest(there.filter((seat) => !away.has(seat))).slice(0, seats)
  const chosen = wanted.length > 0 ? wanted : byLatest(there).slice(0, 1)
  return SEAT_ORDER.filter((seat) => chosen.includes(seat))
}

/**
 * The panes put away by hand, after one more is. The last one seated cannot
 * be: there would be nothing left on show.
 */
export function putAway(
  away: ReadonlySet<Seat>,
  seat: Seat,
  nowSeated: readonly Seat[],
): ReadonlySet<Seat> {
  if (!nowSeated.includes(seat) || nowSeated.length < 2) return away
  return new Set([...away, seat])
}

/** And after one is asked for again. */
export function broughtBack(away: ReadonlySet<Seat>, seat: Seat): ReadonlySet<Seat> {
  if (!away.has(seat)) return away
  return new Set([...away].filter((other) => other !== seat))
}

const LAYOUT_KEY = 'litmark:layout'
// What a window remembered before there was a choice of four: two switches.
const FOCUS_KEY = 'litmark:focus'
const DUO_KEY = 'litmark:duo'

/**
 * The layout this window was last left in. Its own business, like its widths.
 * One that only remembers the switches there used to be is in what they said.
 */
export function storedLayout(storage: Pick<Storage, 'getItem'> | null): Layout {
  try {
    const kept = storage?.getItem(LAYOUT_KEY)
    if (kept && (LAYOUTS as readonly string[]).includes(kept)) return kept as Layout
    if (storage?.getItem(FOCUS_KEY) === '1') return 'uno'
    if (storage?.getItem(DUO_KEY) === '1') return 'duo'
  } catch {
    /* Storage can be refused; the usual layout stands. */
  }
  return 'full'
}

export function rememberLayout(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null,
  layout: Layout,
): void {
  try {
    storage?.setItem(LAYOUT_KEY, layout)
    storage?.removeItem(FOCUS_KEY)
    storage?.removeItem(DUO_KEY)
  } catch {
    /* it holds for this visit */
  }
}
