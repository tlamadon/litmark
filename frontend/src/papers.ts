/**
 * The papers of the library, as the text on screen needs to know them.
 *
 * A note names a paper with a link written out in its Markdown —
 * `[Olley & Pakes (1996)](paper:doc-002)` — which is what the agent and
 * sessions elsewhere are asked to write. Showing such a link takes knowing
 * whether the paper is still there, and what it is called.
 */

export interface KnownPaper {
  documentId: string
  title: string
}

/** What of a paper's record is needed here: a `DocumentRecord` has it. */
export interface PaperRecord {
  document_id: string
  display_title: string
  label: string | null
}

/** A paper by the name it goes by: its authors and year, or failing those its title. */
export function nameOf(record: PaperRecord | undefined | null): string | null {
  return record ? (record.label ?? record.display_title) : null
}

/**
 * The papers with the ones that are open put first, in the order given —
 * the one on screen, then the others open in the workspace — and the rest
 * after them as they were. Where a paper is picked from a list, the one
 * being read is most often the one wanted, and should not have to be looked for.
 */
export function openFirst<T extends { document_id: string }>(
  documents: readonly T[],
  open: readonly string[],
): T[] {
  const byId = new Map(documents.map((document) => [document.document_id, document]))
  const first: T[] = []
  const taken = new Set<string>()
  for (const id of open) {
    const document = byId.get(id)
    if (!document || taken.has(id)) continue
    first.push(document)
    taken.add(id)
  }
  return [...first, ...documents.filter((document) => !taken.has(document.document_id))]
}

const listed = new WeakMap<readonly PaperRecord[], KnownPaper[]>()

/**
 * The library as papers a link may name. The same list is returned for the
 * same records, so what depends on it is not redone at every render.
 */
export function papersOf(records: readonly PaperRecord[]): KnownPaper[] {
  let papers = listed.get(records)
  if (!papers) {
    papers = records.map((record) => ({
      documentId: record.document_id,
      title: record.display_title,
    }))
    listed.set(records, papers)
  }
  return papers
}
