/**
 * What there is to set up around a project, and where each stands: the
 * bookmark that sends a paper in, the door for sessions elsewhere (MCP), the
 * store the papers are kept in, and the git remote the text is published to.
 *
 * None of them is needed to read and write here, so none is asked for; they
 * are listed at the foot of the page of workspaces, each with whether it is
 * in place and, where it is not, what puts it there. All four are set from
 * outside the page — a bookmarks bar, the server's environment, the project
 * file, a terminal — so what is shown is how, not a form.
 *
 * This is the deciding and the wording; `Setup.tsx` draws it.
 */

import type { SyncState } from './api'

/** In place; not set up; half of it; or set up and not working. */
export type SetupState = 'on' | 'off' | 'partial' | 'problem'

export interface SetupItem {
  key: 'bookmark' | 'mcp' | 'storage' | 'git'
  name: string
  state: SetupState
  /** Where it stands, in a line. */
  says: string
  /** What to do about it, in a sentence; with `code`, the lines to do it with. */
  how: string
  code?: string
  /** A page to go to for it. */
  link?: { href: string; label: string }
}

export interface SetupFacts {
  /** Where this Litmark is open at: `https://host:port`. */
  origin: string
  /** The project's folder on the server. */
  root: string
  /** Whether the bookmark has been dragged out of this browser's page for it. */
  bookmarked: boolean
  /** Whether the server answers MCP; null where it does not say. */
  mcp: boolean | null
  /** Null until the server has said where sync stands. */
  sync: SyncState | null
}

/** Remembered in the browser, since only the browser knows its bookmarks. */
export const BOOKMARKED_KEY = 'litmark.bookmark-taken'

const quoted = (path: string): string => (/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path}'`)

export function setupItems(facts: SetupFacts): SetupItem[] {
  const { sync } = facts
  const root = quoted(facts.root)

  const bookmark: SetupItem = {
    key: 'bookmark',
    name: 'Bookmark',
    state: facts.bookmarked ? 'on' : 'off',
    says: facts.bookmarked
      ? 'Add to Litmark was taken from this browser'
      : 'Add a paper from its own page, in one press',
    how: facts.bookmarked
      ? 'It holds the address Litmark was open at then: take it again if that has changed, or for another browser.'
      : 'Drag “Add to Litmark” from its page to your bookmarks bar, then press it on the page of a paper.',
    link: { href: '/add', label: facts.bookmarked ? 'The bookmark’s page' : 'Get the bookmark' },
  }

  const mcp: SetupItem =
    facts.mcp === true
      ? {
          key: 'mcp',
          name: 'MCP',
          state: 'on',
          says: `Sessions elsewhere can read and write here, at ${facts.origin}/mcp`,
          how: 'To connect Claude Code, with the token the server was started with:',
          code:
            `claude mcp add --transport http litmark ${facts.origin}/mcp \\\n` +
            '  --header "Authorization: Bearer $LITMARK_MCP_TOKEN"',
        }
      : {
          key: 'mcp',
          name: 'MCP',
          state: 'off',
          says: 'Off: no session elsewhere can use this project as its memory',
          how: 'Start the server with a token in its environment. It is never kept in the project.',
          code:
            'export LITMARK_MCP_TOKEN="$(openssl rand -hex 32)"\n' + `litmark serve ${root}`,
        }

  const store = sync?.storage
  const storeWrong = store?.problem ?? store?.error ?? null
  const storage: SetupItem =
    store && storeWrong
      ? {
          key: 'storage',
          name: 'Paper storage',
          state: 'problem',
          says: storeWrong,
          how: 'The store is named in the project file; its credentials come from the server’s environment.',
          code: `litmark doctor ${root}`,
        }
      : store?.enabled
        ? {
            key: 'storage',
            name: 'Paper storage',
            state: 'on',
            says: `PDFs are kept in ${store.where ?? store.backend ?? 'the store'}`,
            how: `${store.pdfs_here} of ${store.documents} are on this machine; the rest are fetched when opened.`,
          }
        : {
            key: 'storage',
            name: 'Paper storage',
            state: 'off',
            says: 'Off: the PDFs are only in this project’s folder',
            how: 'Name a store in project.toml: an S3 bucket, or a folder that something else — rclone, a mounted drive — keeps a copy of.',
            code:
              '[storage]\nbackend = "directory"\npath = "/mnt/papers"\n# or: backend = "s3", bucket = "…"',
          }

  const repo = sync?.git
  const git: SetupItem = !repo?.enabled
    ? {
        key: 'git',
        name: 'Git sync',
        state: repo?.state === 'error' ? 'problem' : 'off',
        says:
          repo?.state === 'error' && repo.message
            ? repo.message
            : 'Off: notes and summaries are not versioned or published',
        how: 'Give the project a remote. Litmark then commits, brings in and publishes by itself.',
        code: `litmark sync ${root} --git-remote git@github.com:you/research.git`,
      }
    : repo.state === 'conflict' || repo.state === 'error'
      ? {
          key: 'git',
          name: 'Git sync',
          state: 'problem',
          says: repo.message ?? 'The last exchange with the remote did not go through',
          how: 'The sync status in the top bar says what is wrong, and settles a conflict.',
        }
      : !repo.remote
        ? {
            key: 'git',
            name: 'Git sync',
            state: 'partial',
            says: 'Saved in git here, with no remote to publish to',
            how: 'Name a remote, and what is committed here is published there.',
            code: `litmark sync ${root} --git-remote git@github.com:you/research.git`,
          }
        : {
            key: 'git',
            name: 'Git sync',
            state: 'on',
            says: `Text is published to ${repo.remote}`,
            how: repo.automatic === false
              ? 'It is exchanged when you press Sync now.'
              : 'Litmark commits and exchanges by itself once edits have settled.',
          }

  return [bookmark, mcp, storage, git]
}
