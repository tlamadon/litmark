/**
 * The page of workspaces: where one starts, and where one comes back to.
 *
 * A project holds every paper and note. A workspace is one line of work done
 * with them — a paper being read for one thing, a note being written for
 * another — with what was on screen in it and its own conversations. They are
 * listed here as cards, the one worked in latest first; one is opened, and is
 * then the whole of the window until the way home is taken. So the workspace
 * costs the work no room: there is no row of them to keep on screen.
 *
 * Over the cards is a box to find something in: a workspace to go back to, or
 * a paper or a note to begin from, which is opened in the workspace that has
 * it open already or in a new one (`homeSearch.ts`).
 */

import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'

import type { WorkspaceSummary } from './api'
import { ago } from './chat/ConversationMenu'
import { searchHome, type Found, type HomeFound, type HomeLists } from './homeSearch'
import { touchFirst } from './touch'
import type { ChatSign } from './phonePanes'
import { addressOf, LIBRARY_ADDRESS, SessionName } from './Sessions'

export interface WorkspaceFacts {
  /** What it goes by: its name, or failing one, what is asked or open in it. */
  label: string
  /** How many conversations are had in it. */
  chats: number
  /** Whether the agent is at work in one of them, or one has answered unseen. */
  sign: ChatSign
  /** When it was last worked in. */
  usedAt: string
}

export interface HomeProps {
  project: { name: string; root: string }
  workspaces: WorkspaceSummary[]
  facts: (workspace: WorkspaceSummary) => WorkspaceFacts
  /** What a workspace holds — the text and the paper open in it — drawn under its name. */
  holds: (workspace: WorkspaceSummary) => ComponentChildren
  onOpen: (id: string) => void
  onNew: () => void
  /** Rejects with the reason. */
  onRename: (id: string, title: string) => Promise<void>
  /** Put a workspace away, or bring it back. Nothing of it is deleted. */
  onPutAway: (id: string, away: boolean) => void
  /** Forget a workspace. Its conversations are kept. */
  onDelete: (id: string) => Promise<void>
  /** What there is to find from here: the workspaces, the papers and the notes, by what they are called. */
  lists: HomeLists
  /** Go to the library by itself: every paper and note, to look through in no workspace. */
  onLibrary: () => void
  /** Open a paper or a note: in the workspace named, or in a new one. */
  onOpenPaper: (documentId: string, workspaceId: string | null) => void
  onOpenNote: (noteId: string, workspaceId: string | null) => void
  /** What is about the project and this window, where the top bar has no room for it. */
  foot?: ComponentChildren
}

const SIGNS: Record<Exclude<ChatSign, null>, string> = {
  working: 'the agent is working here',
  answered: 'an answer is waiting',
  failed: 'the last run failed',
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export function Home(props: HomeProps) {
  const open = props.workspaces.filter((workspace) => !workspace.closed)
  const away = props.workspaces.filter((workspace) => workspace.closed)
  const [query, setQuery] = useState('')
  const found = searchHome(query, props.lists)
  const find = useRef<HTMLInputElement | null>(null)
  // The box is where a window starts: typing goes there. Not by touch, where
  // it would bring the keyboard up over the page before anything was asked.
  useEffect(() => {
    if (!touchFirst()) find.current?.focus()
  }, [])

  /** What pressing a paper or a note found does: where it is open already, else a new workspace. */
  const openPaper = (one: Found<{ id: string }>, fresh = false): void =>
    props.onOpenPaper(one.item.id, fresh ? null : (one.openIn[0]?.id ?? null))
  const openNote = (one: Found<{ id: string }>, fresh = false): void =>
    props.onOpenNote(one.item.id, fresh ? null : (one.openIn[0]?.id ?? null))
  /** Enter takes the first thing found, as a press on it would. */
  const takeFirst = (): void => {
    if (!found) return
    if (found.workspaces[0]) props.onOpen(found.workspaces[0].id)
    else if (found.papers[0]) openPaper(found.papers[0])
    else if (found.notes[0]) openNote(found.notes[0])
  }

  return (
    <main class="home" aria-label="Workspaces">
      <div class="home-head">
        <div>
          {/* Which project these are of: the folder the server was started on. */}
          <div class="menu-kicker home-project" title={props.project.root}>
            {props.project.name}
          </div>
          <h2>Workspaces</h2>
          <p class="muted">
            Each is one line of work in {props.project.name}: what you had open, and the
            conversations about it.
          </p>
        </div>
        <button type="button" class="primary" data-action="new-workspace" onClick={props.onNew}>
          New workspace
        </button>
      </div>

      <div class="home-find">
        <input
          ref={find}
          type="search"
          value={query}
          placeholder="Find a workspace, a paper or a note…"
          aria-label="Find a workspace, a paper or a note"
          data-action="home-find"
          onInput={(event) => setQuery((event.target as HTMLInputElement).value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              takeFirst()
            } else if (event.key === 'Escape' && query) {
              event.preventDefault()
              setQuery('')
            }
          }}
        />
        {/* How much there is, and the way to all of it: the library, in no workspace. */}
        <a
          class="home-counts home-library"
          href={LIBRARY_ADDRESS}
          data-action="library"
          title="Look through every paper and note, without opening a workspace"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
            event.preventDefault()
            props.onLibrary()
          }}
        >
          Library · {count(props.lists.papers.length, 'paper', 'papers')} ·{' '}
          {count(props.lists.notes.length, 'note', 'notes')}
        </a>
      </div>

      {found ? (
        <HomeResults
          found={found}
          onOpenWorkspace={props.onOpen}
          onOpenPaper={openPaper}
          onOpenNote={openNote}
        />
      ) : open.length === 0 ? (
        <div class="home-empty">
          <p>No workspace yet.</p>
          <p class="muted">
            Start one to read a paper, write a note, or ask about either. The papers and
            notes are the project's: every workspace opens from the same shelf.
          </p>
        </div>
      ) : (
        <ul class="ws-cards">
          {open.map((workspace) => (
            <WorkspaceCard key={workspace.workspace_id} workspace={workspace} {...props} />
          ))}
        </ul>
      )}

      {!found && away.length > 0 && (
        <details class="home-away">
          <summary>Put away · {away.length}</summary>
          <ul class="ws-cards">
            {away.map((workspace) => (
              <WorkspaceCard key={workspace.workspace_id} workspace={workspace} {...props} />
            ))}
          </ul>
        </details>
      )}

      {props.foot && <footer class="sheet-foot home-foot">{props.foot}</footer>}
    </main>
  )
}

/**
 * What was found for what is typed, in three lists. A workspace is gone to.
 * A paper or a note is opened where it is open already — said at the end of
 * its row — or in a new workspace; where it is open already, a new workspace
 * is still a press away.
 */
function HomeResults(props: {
  found: HomeFound
  onOpenWorkspace: (id: string) => void
  onOpenPaper: (one: HomeFound['papers'][number], fresh?: boolean) => void
  onOpenNote: (one: HomeFound['notes'][number], fresh?: boolean) => void
}) {
  const { found } = props
  const none = found.workspaces.length + found.papers.length + found.notes.length === 0
  const where = (openIn: { label: string }[]): string =>
    openIn[0] ? `in ${openIn[0].label}` : 'in a new workspace'
  return (
    <div class="home-found" aria-live="polite">
      {none && (
        <p class="muted home-none">
          Nothing here is called that. What the papers say is searched from inside a workspace.
        </p>
      )}
      {found.workspaces.length > 0 && (
        <section data-found="workspaces">
          <h3 class="menu-kicker">Workspaces</h3>
          <ul class="found-list">
            {found.workspaces.map((workspace) => (
              <li key={workspace.id} data-workspace={workspace.id}>
                <a
                  class="found-row"
                  href={addressOf(workspace.id)}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
                    event.preventDefault()
                    props.onOpenWorkspace(workspace.id)
                  }}
                >
                  <strong>{workspace.label}</strong>
                  <span class="muted found-about">
                    {/* A workspace with no name goes by what is open in it: not said twice. */}
                    {[
                      ...workspace.holds.filter((name) => name !== workspace.label),
                      workspace.closed ? 'put away' : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {found.papers.length > 0 && (
        <section data-found="papers">
          <h3 class="menu-kicker">Papers</h3>
          <ul class="found-list">
            {found.papers.map((one) => (
              <li key={one.item.id} data-paper={one.item.id}>
                <button type="button" class="found-row" onClick={() => props.onOpenPaper(one)}>
                  <strong>{one.item.name}</strong>
                  <span class="muted found-about">
                    {[one.item.name === one.item.title ? '' : one.item.title, ...one.item.tags]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <span class="found-where">{where(one.openIn)}</span>
                </button>
                {one.openIn.length > 0 && (
                  <button
                    type="button"
                    class="link found-fresh"
                    data-action="open-in-new-workspace"
                    onClick={() => props.onOpenPaper(one, true)}
                  >
                    New workspace
                  </button>
                )}
              </li>
            ))}
          </ul>
          {found.morePapers > 0 && (
            <p class="muted found-more">And {found.morePapers} more: type more of its name.</p>
          )}
        </section>
      )}
      {found.notes.length > 0 && (
        <section data-found="notes">
          <h3 class="menu-kicker">Notes</h3>
          <ul class="found-list">
            {found.notes.map((one) => (
              <li key={one.item.id} data-note={one.item.id}>
                <button type="button" class="found-row" onClick={() => props.onOpenNote(one)}>
                  <strong>{one.item.title}</strong>
                  <span class="found-where">{where(one.openIn)}</span>
                </button>
                {one.openIn.length > 0 && (
                  <button
                    type="button"
                    class="link found-fresh"
                    data-action="open-in-new-workspace"
                    onClick={() => props.onOpenNote(one, true)}
                  >
                    New workspace
                  </button>
                )}
              </li>
            ))}
          </ul>
          {found.moreNotes > 0 && (
            <p class="muted found-more">And {found.moreNotes} more: type more of its name.</p>
          )}
        </section>
      )}
    </div>
  )
}

function WorkspaceCard(props: HomeProps & { workspace: WorkspaceSummary }) {
  const { workspace } = props
  const id = workspace.workspace_id
  const facts = props.facts(workspace)
  const [mode, setMode] = useState<'card' | 'rename' | 'delete'>('card')
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <li
      class={workspace.closed ? 'ws-card away' : 'ws-card'}
      data-workspace={id}
      data-sign={facts.sign ?? undefined}
    >
      {mode === 'rename' ? (
        <div class="ws-card-open">
          <SessionName
            label={facts.label}
            onKeep={(title) => props.onRename(id, title)}
            onDone={() => setMode('card')}
          />
        </div>
      ) : (
        // A link, so it can be opened in a window of its own.
        <a
          class="ws-card-open"
          href={addressOf(id)}
          title={facts.sign ? `${facts.label} — ${SIGNS[facts.sign]}` : facts.label}
          onClick={(event) => {
            // With a modifier it is the browser's: a new tab, a new window.
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
            event.preventDefault()
            props.onOpen(id)
          }}
        >
          <strong>
            {facts.sign && <span class={`dot ${facts.sign}`} />}
            <span class="ws-card-name">{facts.label}</span>
          </strong>
          {props.holds(workspace)}
          <span class="muted">
            {[
              facts.chats === 1 ? '1 conversation' : `${facts.chats} conversations`,
              ago(facts.usedAt),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </a>
      )}
      {mode === 'delete' ? (
        <div class="conv-confirm entry-confirm">
          <span>
            Delete this workspace? Its conversations are kept, and can be brought into
            another. Papers and notes are the project's, and stay.
          </span>
          <button
            type="button"
            class="danger"
            data-action="confirm-delete-workspace"
            onClick={() => {
              setProblem(null)
              props.onDelete(id).catch((error: unknown) => {
                setProblem(error instanceof Error ? error.message : 'That did not work.')
              })
            }}
          >
            Delete
          </button>
          <button type="button" onClick={() => setMode('card')}>
            Keep
          </button>
        </div>
      ) : (
        <div class="entry-actions ws-card-actions">
          <button type="button" class="link" data-action="rename-workspace" onClick={() => setMode('rename')}>
            Rename
          </button>
          <button
            type="button"
            class="link"
            data-action={workspace.closed ? 'bring-back-workspace' : 'put-away-workspace'}
            title={
              workspace.closed
                ? 'Bring it back among the others'
                : 'Put it away, off this page. Nothing is deleted.'
            }
            onClick={() => props.onPutAway(id, !workspace.closed)}
          >
            {workspace.closed ? 'Bring back' : 'Put away'}
          </button>
          <button type="button" class="link" data-action="delete-workspace" onClick={() => setMode('delete')}>
            Delete
          </button>
        </div>
      )}
      {problem !== null && (
        <div class="conv-problem" role="alert">
          {problem}
        </div>
      )}
    </li>
  )
}

/** Where the application is kept, and written about. */
export const REPOSITORY = 'https://github.com/tlamadon/litmark'

/**
 * What this is, at the head of the page of workspaces: the application's own
 * mark and name, and beside them — under the mark of the place itself — the
 * way to where it is kept. The project is named on the page, over its
 * workspaces.
 */
export function Brand() {
  return (
    <>
      <h1 class="brand">
        {/* The mark the browser's tab carries (favicon.svg), drawn here too. */}
        <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden="true">
          <rect x="1" y="1" width="30" height="30" rx="7" fill="#fbfaf8" stroke="#d6cdbf" stroke-width="1" />
          <rect x="5" y="17" width="22" height="10.5" rx="2.5" fill="#f2b84f" />
          <path d="M8.5 6h10v2.6h-3V21.8h5.4v-4h3.1V25H8.5v-2.6h3V8.6h-3z" fill="#23201c" />
        </svg>
        <span>Litmark</span>
      </h1>
      <a
        class="ghost icon github-link"
        href={REPOSITORY}
        target="_blank"
        rel="noopener noreferrer"
        data-action="github"
        aria-label="Litmark on GitHub"
        title="Litmark on GitHub: what it is, how it is set up, and what is new"
      >
        <svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true">
          <path
            fill="currentColor"
            d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"
          />
        </svg>
      </a>
    </>
  )
}

/** The way home, in a workspace's top bar: one button, and the workspace's name beside it. */
export function HomeButton(props: { project: string; onPress: () => void }) {
  return (
    <a
      class="ghost icon home-button"
      href="/"
      data-action="home"
      aria-label="All workspaces"
      title={`All workspaces — ${props.project}`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
        event.preventDefault()
        props.onPress()
      }}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path
          d="M2.4 7.6 8 2.6l5.6 5M4 6.6v6.6h3v-3.6h2v3.6h3V6.6"
          fill="none"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </a>
  )
}

/** The name of the workspace on screen: double-clicked, it is up to be typed over. */
export function WorkspaceName(props: { label: string; onRename: (title: string) => Promise<void> }) {
  const [renaming, setRenaming] = useState(false)
  if (renaming) {
    return (
      <span class="ws-name renaming">
        <SessionName label={props.label} onKeep={props.onRename} onDone={() => setRenaming(false)} />
      </span>
    )
  }
  return (
    <button
      type="button"
      class="ws-name"
      data-action="workspace-name"
      title={`${props.label} — double-click to rename`}
      onDblClick={() => setRenaming(true)}
      onKeyDown={(event) => {
        if (event.key !== 'F2') return
        event.preventDefault()
        setRenaming(true)
      }}
    >
      {props.label}
    </button>
  )
}
