/**
 * The authors, in the library: who wrote the papers, and the way to each
 * one's own page.
 *
 * Nobody is entered here. An author is there as soon as a paper names them,
 * with the papers that are theirs. What can be added is what the papers do
 * not say — the address of their page, where they work, a note — and it is
 * kept in a file of its own in the project (`authors/<id>.json`).
 */

import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'

import type { AuthorDetails, AuthorRecord, DocumentRecord } from './api'
import {
  authorLookup,
  matchAuthors,
  paperLookup,
  parseSpellings,
  shownAddress,
  webAddress,
} from './authorPages'
import { nameOf } from './papers'

export interface AuthorsProps {
  authors: AuthorRecord[]
  documents: DocumentRecord[]
  /** What is typed in the library's search: the authors are narrowed by it. */
  query: string
  /** The author whose entry is open; null for the list of them all. */
  selected: string | null
  onSelect: (authorId: string | null) => void
  onOpenPaper: (documentId: string) => void
  /** Keep something of an author. Rejects with the reason. */
  onSave: (authorId: string, details: AuthorDetails) => Promise<void>
  /** Take away what is kept of an author. */
  onForget: (authorId: string) => Promise<void>
}

/** A link out of the application: opened beside it, and told nothing of where it came from. */
export function Outside(props: {
  href: string
  title?: string
  class?: string
  children: ComponentChildren
}) {
  return (
    <a
      class={props.class ?? 'link outside'}
      href={props.href}
      target="_blank"
      rel="noopener noreferrer"
      title={props.title}
    >
      {props.children}
      <span aria-hidden="true"> ↗</span>
    </a>
  )
}

export function Authors(props: AuthorsProps) {
  const selected = props.selected
    ? props.authors.find((author) => author.author_id === props.selected)
    : undefined
  if (props.selected && selected) return <AuthorEntry key={selected.author_id} author={selected} {...props} />

  const found = matchAuthors(props.authors, props.query)
  return (
    <section data-section="authors">
      <div class="library-head">
        <h3>Authors</h3>
        <span class="muted">
          {found.length === props.authors.length
            ? `${props.authors.length}`
            : `${found.length} of ${props.authors.length}`}
        </span>
      </div>
      {props.selected && !selected && (
        <p class="library-empty">
          That author is no longer named by any paper.{' '}
          <button type="button" class="link" onClick={() => props.onSelect(null)}>
            Show all authors
          </button>
        </p>
      )}
      {props.authors.length === 0 ? (
        <p class="library-empty">
          No authors yet. An author is whoever a paper names: open a paper and set its authors
          under Details.
        </p>
      ) : found.length === 0 ? (
        <p class="library-empty">No author matches.</p>
      ) : (
        <ul class="grid">
          {found.map((author) => {
            const homepage = webAddress(author.homepage)
            const count = author.document_ids.length
            return (
              <li key={author.author_id} class="card author" data-author={author.author_id}>
                <button
                  type="button"
                  class="card-open"
                  title="What is kept of this author, and their papers"
                  onClick={() => props.onSelect(author.author_id)}
                >
                  <strong>{author.name}</strong>
                  {author.affiliation && <span class="card-title">{author.affiliation}</span>}
                  <span class="muted">
                    {count === 0 ? 'no paper here' : count === 1 ? '1 paper' : `${count} papers`}
                  </span>
                </button>
                {homepage && (
                  <div class="card-tags">
                    <Outside href={homepage} title={`Open ${author.name}’s page`}>
                      {shownAddress(homepage)}
                    </Outside>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** One author: what is kept of them, the way to their page, and their papers. */
function AuthorEntry(props: AuthorsProps & { author: AuthorRecord }) {
  const { author } = props
  // Nothing kept yet: the form is what there is to do here.
  const [editing, setEditing] = useState(!author.recorded)
  // Asked for, the form takes the keyboard. Shown unasked it does not: on a
  // tablet that would raise the keyboard over the papers come to be looked at.
  const [asked, setAsked] = useState(false)
  const [forgetting, setForgetting] = useState(false)
  const byId = new Map(props.documents.map((document) => [document.document_id, document]))
  const papers = author.document_ids
    .map((id) => byId.get(id))
    .filter((document): document is DocumentRecord => document !== undefined)
  const homepage = webAddress(author.homepage)

  return (
    <section class="author-entry" data-author={author.author_id}>
      <div class="library-head">
        <button
          type="button"
          class="link"
          data-action="all-authors"
          onClick={() => props.onSelect(null)}
        >
          ← All authors
        </button>
      </div>
      <h2 class="author-name">{author.name}</h2>
      {author.affiliation && <p class="author-fact">{author.affiliation}</p>}
      <p class="author-fact">
        {homepage ? (
          <Outside href={homepage} title={homepage}>
            {shownAddress(homepage)}
          </Outside>
        ) : (
          <>
            <span class="none">No page recorded. </span>
            <Outside
              href={authorLookup(author, papers[0]?.display_title)}
              title="Search the web for this author, to find their page"
            >
              Look for it
            </Outside>
          </>
        )}
      </p>
      {author.note && <p class="author-note">{author.note}</p>}
      {author.aliases.length > 0 && (
        <p class="author-fact muted">Also written {author.aliases.join('; ')}</p>
      )}

      {editing ? (
        <AuthorForm
          author={author}
          focus={asked}
          onSave={(details) => props.onSave(author.author_id, details)}
          onDone={() => setEditing(false)}
        />
      ) : forgetting ? (
        <div class="conv-confirm">
          <span>
            Forget what is kept of {author.name}? Their papers stay, and still name them.
          </span>
          <button
            type="button"
            class="danger"
            data-action="confirm-forget-author"
            onClick={() => {
              setForgetting(false)
              void props.onForget(author.author_id)
            }}
          >
            Forget
          </button>
          <button type="button" onClick={() => setForgetting(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div class="entry-actions author-actions">
          <button
            type="button"
            class="link"
            data-action="edit-author"
            onClick={() => {
              setAsked(true)
              setEditing(true)
            }}
          >
            Edit
          </button>
          {author.recorded && (
            <button
              type="button"
              class="link"
              data-action="forget-author"
              title="Take away what is kept of this author: their page, where they work, the note"
              onClick={() => setForgetting(true)}
            >
              Forget
            </button>
          )}
        </div>
      )}

      <div class="library-head">
        <h3>Papers</h3>
        <span class="muted">{papers.length}</span>
      </div>
      {papers.length === 0 ? (
        <p class="library-empty">No paper in the library names this author.</p>
      ) : (
        <ul class="grid">
          {papers.map((document) => {
            const url = webAddress(document.url)
            return (
              <li key={document.document_id} class="card paper" data-document={document.document_id}>
                <button
                  type="button"
                  class="card-open"
                  title={document.original_filename}
                  onClick={() => props.onOpenPaper(document.document_id)}
                >
                  <strong>{nameOf(document)}</strong>
                  {document.label && <span class="card-title">{document.display_title}</span>}
                </button>
                <div class="card-tags">
                  {url ? (
                    <Outside href={url} title={url}>
                      {shownAddress(url)}
                    </Outside>
                  ) : (
                    <Outside
                      href={paperLookup(document.display_title, document.authors)}
                      title="No public address is recorded for this paper: search for one"
                    >
                      Find it on the web
                    </Outside>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** What is kept of an author, to fill in or to change. */
function AuthorForm(props: {
  author: AuthorRecord
  /** Whether the form takes the keyboard as it appears. */
  focus: boolean
  onSave: (details: AuthorDetails) => Promise<void>
  onDone: () => void
}) {
  const { author } = props
  const [homepage, setHomepage] = useState(author.homepage ?? '')
  const [affiliation, setAffiliation] = useState(author.affiliation ?? '')
  const [note, setNote] = useState(author.note ?? '')
  const [name, setName] = useState(author.name)
  const [spellings, setSpellings] = useState(author.aliases.join('; '))
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async (event: Event): Promise<void> => {
    event.preventDefault()
    // Only what was changed is said: the rest stays as it is kept.
    const details: AuthorDetails = {}
    if (homepage.trim() !== (author.homepage ?? '')) details.homepage = homepage.trim()
    if (affiliation.trim() !== (author.affiliation ?? '')) details.affiliation = affiliation.trim()
    if (note.trim() !== (author.note ?? '')) details.note = note.trim()
    if (name.trim() && name.trim() !== author.name) details.name = name.trim()
    const wanted = parseSpellings(spellings)
    if (wanted.join('; ') !== author.aliases.join('; ')) details.aliases = wanted
    if (Object.keys(details).length === 0) {
      props.onDone()
      return
    }
    setBusy(true)
    try {
      await props.onSave(details)
      props.onDone()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form class="details-form author-form" onSubmit={(event) => void save(event)}>
      <label>
        Their page
        <input
          type="text"
          inputMode="url"
          value={homepage}
          placeholder="https://…"
          autoFocus={props.focus}
          onInput={(event) => setHomepage((event.target as HTMLInputElement).value)}
        />
      </label>
      <label>
        Where they work
        <input
          type="text"
          value={affiliation}
          placeholder="University of Chicago"
          onInput={(event) => setAffiliation((event.target as HTMLInputElement).value)}
        />
      </label>
      <label>
        Note
        <textarea
          rows={2}
          value={note}
          onInput={(event) => setNote((event.target as HTMLTextAreaElement).value)}
        />
      </label>
      <label>
        Name
        <input
          type="text"
          value={name}
          onInput={(event) => setName((event.target as HTMLInputElement).value)}
        />
      </label>
      <label title="Papers that write the name another way are this author’s too">
        Also written
        <input
          type="text"
          value={spellings}
          placeholder="G. Steven Olley; S. Olley"
          onInput={(event) => setSpellings((event.target as HTMLInputElement).value)}
        />
      </label>
      {problem && <p class="conv-problem">{problem}</p>}
      <div class="details-actions">
        <button type="submit" disabled={busy}>
          Save
        </button>
        <button type="button" class="link" onClick={props.onDone}>
          Cancel
        </button>
      </div>
    </form>
  )
}
