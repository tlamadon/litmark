/**
 * Finding something from the page of workspaces: a workspace, a paper, a note.
 *
 * That page is where a window starts, and what is wanted there is most often
 * one of two things — to go back to a line of work, or to begin one from a
 * paper. Going back was a card to press. Beginning was four steps: a new
 * workspace, the view something is opened from, finding the paper, opening
 * it. One box does both: what is typed narrows the workspaces, the papers and
 * the notes together, and a paper or a note found is opened in the workspace
 * that already has it open, or in a new one.
 *
 * By what things are called — a workspace's name and what is open in it, a
 * paper's title, authors, year and tags, a note's title — and not by what the
 * papers say: that is the search inside a workspace, which answers with
 * passages. This is the deciding; `Home.tsx` draws it.
 */

export interface WorkspaceEntry {
  id: string
  /** What it goes by. */
  label: string
  closed: boolean
  /** The papers and the notes open in it, by ID: where one found is already at hand. */
  papers: readonly string[]
  notes: readonly string[]
  /** What is open in it, by name: a workspace is found by what it holds as well. */
  holds: readonly string[]
}

export interface PaperEntry {
  id: string
  /** How it is spoken of: its authors and year, or failing those its title. */
  name: string
  title: string
  authors: string | null
  year: number | null
  tags: readonly string[]
  filename: string
}

export interface NoteEntry {
  id: string
  title: string
}

export interface HomeLists {
  workspaces: readonly WorkspaceEntry[]
  papers: readonly PaperEntry[]
  notes: readonly NoteEntry[]
}

/** Something found, and the workspaces it is open in already, the latest used first. */
export interface Found<T> {
  item: T
  openIn: { id: string; label: string }[]
}

export interface HomeFound {
  workspaces: WorkspaceEntry[]
  papers: Found<PaperEntry>[]
  notes: Found<NoteEntry>[]
  /** How many more papers and notes matched than are listed. */
  morePapers: number
  moreNotes: number
}

/** How many papers, and how many notes, are listed before "and N more". */
export const HOME_LIMIT = 8

const fold = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

/** The words typed, as they are looked for: whatever their case or accents. */
export function wordsOf(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean)
}

/**
 * What matches what is typed; null when nothing is typed, and the page shows
 * what it shows unasked.
 *
 * Every word has to be somewhere in what the thing is called. Among papers
 * and notes, those whose own name has the words as they were typed, in a
 * row, come first; the rest keep the order they were given in.
 */
export function searchHome(
  query: string,
  lists: HomeLists,
  limit: number = HOME_LIMIT,
): HomeFound | null {
  const words = wordsOf(query)
  if (words.length === 0) return null
  const phrase = words.join(' ')
  const has = (hay: string): boolean => words.every((word) => hay.includes(word))
  const ranked = <T>(items: readonly T[], hay: (item: T) => string, name: (item: T) => string): T[] => {
    const matched = items.filter((item) => has(fold(hay(item))))
    const first = matched.filter((item) => fold(name(item)).includes(phrase))
    return [...first, ...matched.filter((item) => !first.includes(item))]
  }
  // Open already in a workspace that has not been put away: that is where it is at hand.
  const openIn = (kind: 'papers' | 'notes', id: string): { id: string; label: string }[] =>
    lists.workspaces
      .filter((workspace) => !workspace.closed && workspace[kind].includes(id))
      .map((workspace) => ({ id: workspace.id, label: workspace.label }))

  const papers = ranked(
    lists.papers,
    (paper) =>
      [paper.name, paper.title, paper.authors ?? '', paper.year ?? '', paper.filename, ...paper.tags].join(' '),
    (paper) => `${paper.name} ${paper.title}`,
  )
  const notes = ranked(
    lists.notes,
    (note) => note.title,
    (note) => note.title,
  )
  return {
    workspaces: lists.workspaces.filter((workspace) =>
      has(fold([workspace.label, ...workspace.holds].join(' '))),
    ),
    papers: papers.slice(0, limit).map((item) => ({ item, openIn: openIn('papers', item.id) })),
    notes: notes.slice(0, limit).map((item) => ({ item, openIn: openIn('notes', item.id) })),
    morePapers: Math.max(0, papers.length - limit),
    moreNotes: Math.max(0, notes.length - limit),
  }
}

/** A workspace something can be opened in, from where it is looked at in the library. */
export interface Offered {
  id: string
  label: string
  /** It is open there already. */
  holds: boolean
}

/** How many workspaces are offered by name: the ones worked in latest. */
export const OFFERED_LIMIT = 5

/**
 * The workspaces a paper or a note looked at in the library can be opened in:
 * those not put away, in the order they are given — the latest used first —
 * but for the ones that have it open already, which come before the rest. A
 * new workspace is always offered beside them, and is not in this list.
 */
export function offeredFor(
  workspaces: readonly WorkspaceEntry[],
  kind: 'papers' | 'notes',
  id: string,
  limit: number = OFFERED_LIMIT,
): Offered[] {
  const offered = workspaces
    .filter((workspace) => !workspace.closed)
    .map((workspace) => ({
      id: workspace.id,
      label: workspace.label,
      holds: workspace[kind].includes(id),
    }))
  return [...offered.filter((one) => one.holds), ...offered.filter((one) => !one.holds)].slice(0, limit)
}
