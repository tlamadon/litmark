/**
 * What is said before a paper is taken out of the library.
 *
 * Removing a paper leaves whatever refers to it pointing at nothing: the notes
 * that cite it or name it, the summaries of other papers that do, the
 * workspaces it is open in. Those are the reader's, and are not rewritten
 * because a paper went — so they are named first, and the reader decides. And
 * what is the paper's own goes with it: its summary, the comments made on it,
 * what was drawn on it. This is the saying of it; the panel beside the paper
 * asks, and the server answers what refers to what (`GET /documents/{id}/uses`).
 */

/** What refers to a paper and what goes with it, as the server counts it. */
export interface PaperUses {
  document_id: string
  name: string
  /** Notes that cite it or name it, with how many times each does. */
  notes: { note_id: string; title: string; count: number }[]
  /** Other papers whose summaries name it. */
  summaries: { document_id: string; name: string; count: number }[]
  /** Passages of it registered to be cited. */
  passages: number
  has_summary: boolean
  comments: number
  strokes: number
  /** Why it cannot be removed just now; null when it can. */
  busy: string | null
}

export interface RemovalSaid {
  /** What refers to it, a line for each kind; empty when nothing does. */
  refers: string[]
  /** What is its own and goes with it; null when it has nothing of its own. */
  goes: string | null
}

/** How many are named before the rest are counted. */
const NAMED = 3

const listed = (names: readonly string[]): string => {
  const shown = names.slice(0, NAMED)
  const more = names.length - shown.length
  const all = more > 0 ? [...shown, `${more} more`] : shown
  return all.length <= 1 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

export function removalSays(uses: PaperUses, workspaces: readonly string[]): RemovalSaid {
  const refers: string[] = []
  if (uses.notes.length === 1) {
    refers.push(`The note “${uses.notes[0]!.title}” refers to it.`)
  } else if (uses.notes.length > 1) {
    refers.push(
      `${uses.notes.length} notes refer to it: ${listed(uses.notes.map((note) => `“${note.title}”`))}.`,
    )
  }
  if (uses.summaries.length === 1) {
    refers.push(`The summary of ${uses.summaries[0]!.name} names it.`)
  } else if (uses.summaries.length > 1) {
    refers.push(
      `The summaries of ${uses.summaries.length} other papers name it: ${listed(uses.summaries.map((paper) => paper.name))}.`,
    )
  }
  if (workspaces.length === 1) {
    refers.push(`It is open in the workspace “${workspaces[0]}”.`)
  } else if (workspaces.length > 1) {
    refers.push(
      `It is open in ${workspaces.length} other workspaces: ${listed(workspaces.map((name) => `“${name}”`))}.`,
    )
  }

  const own = [
    uses.has_summary ? 'its summary' : '',
    uses.comments === 1 ? 'your comment on it' : uses.comments > 1 ? `your ${uses.comments} comments on it` : '',
    uses.strokes > 0 ? 'what you drew on it' : '',
  ].filter(Boolean)
  // One thing goes; several, or several comments, go.
  const several = own.length > 1 || (own.length === 1 && own[0]!.includes('comments'))
  const together = own.length <= 1 ? own.join('') : `${own.slice(0, -1).join(', ')} and ${own.at(-1)}`
  const goes =
    own.length === 0
      ? null
      : `${together.charAt(0).toUpperCase()}${together.slice(1)} ${several ? 'go' : 'goes'} with it.`
  return { refers, goes }
}
