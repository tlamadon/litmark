/**
 * The pages of a paper as they are read: those of the PDF, the blank ones
 * added among them to write on, and without the ones put out of the way.
 *
 * None of this is done to the PDF. A page of the PDF keeps its number
 * whatever is added or hidden around it — a number in a note or a citation
 * means what it meant — so a blank page has no number of its own: it is
 * called by the page it comes after and a letter, `3a`, `3b`. A hidden page
 * is still there, to be cited, searched and brought back.
 *
 * A leaf is one of them, in either kind: a page of the PDF by its number, a
 * blank page by its id. Kept free of the DOM, so it is tested as it is.
 */

import {
  NO_TURNS,
  readTurns,
  rebaseTurns,
  sameTurns,
  turnedOnce,
  turnOf,
  withTurn,
  type Turns,
} from './turn'

/** A page of the PDF, by its number; or a blank page, by its id. */
export type LeafKey = number | string

/** A blank page: its id, and the page of the PDF it comes after — 0 for before the first. */
export interface Sheet {
  id: string
  after: number
}

/** What has been done to a paper's pages by hand, besides drawing on them. */
export interface Layout {
  turns: Turns
  inserted: readonly Sheet[]
  hidden: readonly LeafKey[]
}

export const NO_LAYOUT: Layout = { turns: NO_TURNS, inserted: [], hidden: [] }

export function newSheetId(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return `pg-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

/** One of the pages as they are read. */
export interface Leaf {
  key: LeafKey
  /** The page of the PDF it is, or — a blank page — the one it comes after. */
  page: number
  blank: boolean
  /** What it is called: `3`, or `3a` for the first blank page after page 3. */
  label: string
  hidden: boolean
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'

/** `a`, `b`, … `z`, `aa`, `ab`, …: the letter of the nth blank page after one page. */
export function letterOf(index: number): string {
  let letters = ''
  for (let left = index; left >= 0; left = Math.floor(left / 26) - 1) {
    letters = LETTERS[left % 26] + letters
  }
  return letters
}

/**
 * Every page, in the order they are read, the hidden ones among them and
 * marked: what the overview shows. `visible` is what the paper itself shows.
 */
export function leavesOf(pageCount: number, layout: Layout): Leaf[] {
  const hidden = new Set<LeafKey>(layout.hidden)
  const after = new Map<number, Sheet[]>()
  for (const sheet of layout.inserted) {
    const at = Math.min(Math.max(0, sheet.after), pageCount)
    const list = after.get(at)
    if (list) list.push(sheet)
    else after.set(at, [sheet])
  }
  const leaves: Leaf[] = []
  const blanks = (page: number): void => {
    ;(after.get(page) ?? []).forEach((sheet, index) =>
      leaves.push({
        key: sheet.id,
        page,
        blank: true,
        label: `${page}${letterOf(index)}`,
        hidden: hidden.has(sheet.id),
      }),
    )
  }
  blanks(0)
  for (let page = 1; page <= pageCount; page += 1) {
    leaves.push({ key: page, page, blank: false, label: String(page), hidden: hidden.has(page) })
    blanks(page)
  }
  return leaves
}

export const visible = (leaves: readonly Leaf[]): Leaf[] => leaves.filter((leaf) => !leaf.hidden)

/** The leaf a stroke is on. */
export const leafOfStroke = (stroke: { page: number; sheet?: string }): LeafKey =>
  stroke.sheet ?? stroke.page

// ------------------------------------------------------------------ changes

/** Each of the pages given turned a quarter clockwise. A blank page has no side to be turned on. */
export function turned(layout: Layout, pages: readonly LeafKey[]): Layout {
  let turns = layout.turns
  for (const page of pages) {
    if (typeof page === 'number') turns = withTurn(turns, page, turnedOnce(turnOf(turns, page)))
  }
  return { ...layout, turns }
}

/**
 * A blank page after each of the leaves given: after a page of the PDF,
 * before the blank pages already after it; after a blank page, next to it.
 * `ids` are what the new pages are called, one for each.
 */
export function withBlanksAfter(
  layout: Layout,
  leaves: readonly Leaf[],
  keys: readonly LeafKey[],
  ids: readonly string[],
): Layout {
  const inserted = [...layout.inserted]
  keys.forEach((key, index) => {
    const leaf = leaves.find((one) => one.key === key)
    const id = ids[index]
    if (!leaf || !id) return
    const sheet: Sheet = { id, after: leaf.page }
    const at = inserted.findIndex((one) => (leaf.blank ? one.id === leaf.key : one.after === leaf.page))
    if (at < 0) inserted.push(sheet)
    else inserted.splice(leaf.blank ? at + 1 : at, 0, sheet)
  })
  return { ...layout, inserted }
}

/** The leaves given put out of the way, or — `hide` false — brought back. */
export function withHidden(layout: Layout, keys: readonly LeafKey[], hide: boolean): Layout {
  const hidden = new Set<LeafKey>(layout.hidden)
  for (const key of keys) {
    if (hide) hidden.add(key)
    else hidden.delete(key)
  }
  return { ...layout, hidden: sortedKeys(hidden) }
}

/** The blank pages given taken out for good, and no longer hidden: they are no longer there. */
export function withoutSheets(layout: Layout, ids: readonly string[]): Layout {
  if (ids.length === 0) return layout
  const gone = new Set<LeafKey>(ids)
  return {
    ...layout,
    inserted: layout.inserted.filter((sheet) => !gone.has(sheet.id)),
    hidden: layout.hidden.filter((key) => !gone.has(key)),
  }
}

const sortedKeys = (keys: Iterable<LeafKey>): LeafKey[] => {
  const all = [...keys]
  return [
    ...all.filter((key): key is number => typeof key === 'number').sort((a, b) => a - b),
    ...all.filter((key): key is string => typeof key === 'string').sort(),
  ]
}

// ------------------------------------------------------------- two windows

const sameSheets = (a: readonly Sheet[], b: readonly Sheet[]): boolean =>
  a.length === b.length && a.every((sheet, index) => sheet.id === b[index]!.id && sheet.after === b[index]!.after)

export const sameLayout = (a: Layout, b: Layout): boolean =>
  sameTurns(a.turns, b.turns) &&
  sameSheets(a.inserted, b.inserted) &&
  a.hidden.length === b.hidden.length &&
  a.hidden.every((key, index) => key === b.hidden[index])

/**
 * What was done to the pages here, put on what another window saved: a page
 * turned, added, hidden or brought back here since the last save stays so,
 * and everything else is as they have it.
 */
export function rebaseLayout(saved: Layout, local: Layout, theirs: Layout): Layout {
  const had = new Set(saved.inserted.map((sheet) => sheet.id))
  const have = new Set(local.inserted.map((sheet) => sheet.id))
  // Theirs, without what was taken out here; then what was added here, each
  // after the page it was added after.
  const inserted = theirs.inserted.filter((sheet) => !had.has(sheet.id) || have.has(sheet.id))
  const known = new Set(inserted.map((sheet) => sheet.id))
  for (const sheet of local.inserted) {
    if (had.has(sheet.id) || known.has(sheet.id)) continue
    const next = inserted.findIndex((one) => one.after > sheet.after)
    inserted.splice(next < 0 ? inserted.length : next, 0, sheet)
    known.add(sheet.id)
  }

  const was = new Set<LeafKey>(saved.hidden)
  const is = new Set<LeafKey>(local.hidden)
  const hidden = new Set<LeafKey>(theirs.hidden)
  for (const key of new Set<LeafKey>([...was, ...is])) {
    if (was.has(key) === is.has(key)) continue
    if (is.has(key)) hidden.add(key)
    else hidden.delete(key)
  }
  // A blank page that is no longer there is not hidden either.
  for (const key of hidden) if (typeof key === 'string' && !known.has(key)) hidden.delete(key)

  return {
    turns: rebaseTurns(saved.turns, local.turns, theirs.turns),
    inserted,
    hidden: sortedKeys(hidden),
  }
}

/** The layout as the server sends it, made sure of. */
export function readLayout(raw: {
  rotations?: unknown
  inserted?: unknown
  hidden?: unknown
}): Layout {
  const inserted: Sheet[] = []
  if (Array.isArray(raw.inserted)) {
    for (const item of raw.inserted as { id?: unknown; after?: unknown }[]) {
      if (item && typeof item.id === 'string' && Number.isInteger(item.after) && (item.after as number) >= 0) {
        inserted.push({ id: item.id, after: item.after as number })
      }
    }
  }
  const ids = new Set(inserted.map((sheet) => sheet.id))
  const hidden = Array.isArray(raw.hidden)
    ? (raw.hidden as unknown[]).filter(
        (key): key is LeafKey =>
          (typeof key === 'number' && Number.isInteger(key) && key >= 1) ||
          (typeof key === 'string' && ids.has(key)),
      )
    : []
  return { turns: readTurns(raw.rotations), inserted, hidden: sortedKeys(new Set(hidden)) }
}
