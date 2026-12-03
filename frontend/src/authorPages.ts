/**
 * The authors of the library, as the page needs to know them.
 *
 * An author is whoever a paper names; the server works out whose papers are
 * whose (see `authors.py`). What is decided here is small: which authors
 * match what is typed, how an address is shown, and where to look for a page
 * or a paper nobody has yet recorded the address of. `Authors.tsx` draws it.
 */

/** What of an author's record is needed here: an `AuthorRecord` has it. */
export interface AuthorEntry {
  author_id: string
  name: string
  aliases: readonly string[]
  homepage: string | null
  affiliation: string | null
  note: string | null
  recorded: boolean
  document_ids: readonly string[]
}

const fold = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

/**
 * The authors every typed word is found in: in a name, another spelling of
 * it, or where they work. Whatever the case or the accents — `muller` finds
 * Müller. Nothing typed, all of them.
 */
export function matchAuthors<T extends AuthorEntry>(authors: readonly T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...authors]
  return authors.filter((author) => {
    const hay = fold([author.name, ...author.aliases, author.affiliation ?? ''].join(' '))
    return words.every((word) => hay.includes(word))
  })
}

/**
 * An address as it is shown on a link to it: the site, and where on it when
 * that is short — `scholar.harvard.edu/pakes`. What cannot be read as an
 * address is shown as it is.
 */
export function shownAddress(url: string): string {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^www\./, '')
    const path = parsed.pathname.replace(/\/+$/, '')
    return path && path.length <= 24 ? `${host}${path}` : host
  } catch {
    return url
  }
}

/** An address fit to be a link: one of the web's. Anything else is not followed. */
export function webAddress(url: string | null | undefined): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null
}

/**
 * Where to look for an author's own page, when none is recorded: a search
 * of the web for their name, with where they work or failing that what they
 * wrote — a name alone finds every namesake.
 */
export function authorLookup(author: AuthorEntry, paperTitle?: string | null): string {
  const about = author.affiliation ?? (paperTitle ? `"${paperTitle}"` : '')
  return `https://www.google.com/search?q=${encodeURIComponent(`${author.name} ${about}`.trim())}`
}

/** Where to look for a public copy of a paper, when no address is recorded. */
export function paperLookup(title: string, authors?: string | null): string {
  const query = authors ? `"${title}" ${authors}` : `"${title}"`
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(query)}`
}

/** Other spellings of a name as they are typed: one to a line, or between semicolons. */
export function parseSpellings(text: string): string[] {
  return text
    .split(/[;\n]/)
    .map((name) => name.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}
