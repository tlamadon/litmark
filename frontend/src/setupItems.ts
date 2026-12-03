/**
 * What there is to set up around a project, and where each stands: the
 * agent that answers and summarizes, the bookmark that sends a paper in, the
 * door for sessions elsewhere (MCP), the store the papers are kept in, the
 * git remote the text is published to, and the skill the agent summarizes by.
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
  key: 'agent' | 'bookmark' | 'mcp' | 'storage' | 'git' | 'skill'
  name: string
  state: SetupState
  /**
   * What the mark means for this one, where it is not "set up" or "not": a
   * skill that is still the one every project starts with is not missing.
   */
  marked?: string
  /** Where it stands, in a line. */
  says: string
  /** What to do about it, in a sentence; with `code`, the lines to do it with. */
  how: string
  code?: string
  /** A page to go to for it: one of this application's, or one elsewhere. */
  link?: { href: string; label: string }
  /** Something of the project's to open for it, in a workspace. */
  open?: { what: 'skill'; label: string }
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
  /** The summarizing skill, as far as is known: whether it is still the one a project starts with. */
  skill?: { customised: boolean } | null
  /** The agent, as the server finds it: whether it is ready, and if not, what it lacks. */
  agent?: {
    backend: string
    ready: boolean
    message: string
    missing?: 'sdk' | 'runtime' | 'credentials' | null
    /** Its sign-in, as its runtime tells of it; absent where that was not asked. */
    account?: AccountFacts | null
  } | null
  /** The time it is, where it is not now: when a sign-in ends is said from it. */
  now?: number
}

/** What of the agent's sign-in is needed here: an `AgentAccount` has it. */
export interface AccountFacts {
  known: boolean
  signed_in: boolean
  by: 'environment' | 'sign-in' | null
  email: string | null
  expires_at: string | null
  environment: readonly string[]
  set_aside: readonly string[]
}

/** How near its end a sign-in has to be for the page to say so unasked. */
export const ENDS_SOON_DAYS = 7

/**
 * When a sign-in ends, as it is said: in how many whole days, and on what
 * date. Null where nothing is known of its end — a key, a token, no sign-in.
 */
export function signInEnds(
  account: AccountFacts | null | undefined,
  now: number = Date.now(),
): { days: number; on: string; soon: boolean; over: boolean } | null {
  if (!account?.known || !account.signed_in || !account.expires_at) return null
  const at = Date.parse(account.expires_at)
  if (Number.isNaN(at)) return null
  const days = Math.floor((at - now) / 86_400_000)
  const on = new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
  return { days, on, soon: at > now && days < ENDS_SOON_DAYS, over: at <= now }
}

/** "in 3 days", "tomorrow", "today": how far off the end of a sign-in is. */
export function inDays(days: number): string {
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`
}

/** Where the agent's own documentation is. */
const AGENT_DOCS = 'https://code.claude.com/docs/en/agent-sdk/python'

/**
 * The agent: what answers questions and writes summaries. Reading and writing
 * need none, so the application runs without; and what it lacks is one of
 * three things, each put right somewhere else — where the server is
 * installed, or in its environment.
 */
function agentItem(agent: SetupFacts['agent'], root: string, now?: number): SetupItem {
  const name = 'Agent'
  if (!agent) {
    return {
      key: 'agent',
      name,
      state: 'off',
      says: 'Not known yet',
      how: 'What the server says of its agent has not arrived.',
    }
  }
  const account = agent.account?.known ? agent.account : null
  if (agent.ready && account?.by === 'sign-in') {
    // Its own sign-in, which has an end: said, and said loudly when it is near.
    const ends = signInEnds(account, now)
    const who = account.email ? ` as ${account.email}` : ''
    const instead =
      account.set_aside.length > 0
        ? ` It is used in place of \`${account.set_aside.join('`, `')}\`, which the server was started with.`
        : ''
    return {
      key: 'agent',
      name,
      state: ends?.over ? 'problem' : ends?.soon ? 'partial' : 'on',
      marked: ends?.over ? 'Its sign-in has ended' : ends?.soon ? 'Its sign-in ends soon' : undefined,
      says: ends?.over
        ? `Signed in${who}, but the sign-in ended on ${ends.on}`
        : ends?.soon
          ? `Ready, signed in${who} — the sign-in ends ${inDays(ends.days)}`
          : `Ready: signed in${who}`,
      how:
        (ends
          ? ends.over
            ? 'Sign in again below: what is asked will be refused until then.'
            : `The sign-in is kept where the server runs, and ends on ${ends.on}. Sign in again below at any time before then; nothing has to be started again.`
          : 'The sign-in is kept where the server runs. Sign in again below at any time; nothing has to be started again.') +
        instead,
    }
  }
  if (agent.ready) {
    const standIn = agent.backend === 'fake'
    return {
      key: 'agent',
      name,
      state: 'on',
      marked: standIn ? 'A stand-in' : undefined,
      says: standIn
        ? 'A stand-in that answers by rote, for trying the application out'
        : 'Ready: it answers questions and summarizes the papers you import',
      how: standIn
        ? 'The server was started with the stand-in (`--backend fake`). Start it without that to use Claude.'
        : account?.by === 'environment'
          ? `It answers with \`${account.environment.join('`, `')}\`, which the server was started with. That is seen to be there and not tried: one that is refused shows when something is asked. A sign-in made below is used instead of it.`
          : 'It answers with the credential in the server’s environment, which is seen to be there and not tried: one that is refused shows when something is asked.',
    }
  }
  if (agent.missing === 'sdk') {
    return {
      key: 'agent',
      name,
      state: 'off',
      says: 'Not installed: nothing is answered, and no paper is summarized',
      how: 'Install the agent’s part of Litmark where the server runs, and start it again. The container image has it.',
      code: `pip install 'litmark[claude]'`,
      link: { href: AGENT_DOCS, label: 'About the Claude Agent SDK' },
    }
  }
  if (agent.missing === 'runtime') {
    return {
      key: 'agent',
      name,
      state: 'partial',
      says: 'Installed, but the `claude` program it runs was not found',
      how: 'Install Claude Code where the server runs, so that `claude` is on its PATH, and start it again.',
      link: { href: AGENT_DOCS, label: 'About the Claude Agent SDK' },
    }
  }
  if (agent.missing === 'credentials') {
    return {
      key: 'agent',
      name,
      state: 'partial',
      says: account ? 'Installed, and not signed in' : 'Installed, with no credential to answer with',
      how: account
        ? 'Sign in below with a Claude subscription: nothing has to be started again. Or give the server a credential in its environment — an API key, or the token `claude setup-token` prints — and start it again. Neither is kept in the project.'
        : 'Give the server one in its environment and start it again. An API key; or, to use a Claude subscription where no browser can sign in — a container — the token that `claude setup-token` prints. It is never kept in the project.',
      code:
        '# an API key\n' +
        'export ANTHROPIC_API_KEY=…\n' +
        '# or a subscription: run this where there is a browser,\n' +
        '# and give the server what it prints\n' +
        'claude setup-token\n' +
        'export CLAUDE_CODE_OAUTH_TOKEN=…\n' +
        '\n' +
        `litmark serve ${root}`,
      link: { href: AGENT_DOCS, label: 'About the Claude Agent SDK' },
    }
  }
  // Not ready for a reason this page has no remedy for: said as the server says it.
  return {
    key: 'agent',
    name,
    state: 'problem',
    says: agent.message,
    how: '`litmark doctor` says more, where the server runs.',
    code: `litmark doctor ${root}`,
  }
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

  // Not something to set up so much as something to know is there: how
  // papers are summarized, which the agent learns from the reader and the
  // reader can read and change. One for now; it is listed as the others are.
  const learned = facts.skill?.customised === true
  const skill: SetupItem = {
    key: 'skill',
    name: 'Summarizing skill',
    state: learned ? 'on' : 'off',
    marked: learned ? 'Learned from you' : 'The one every project starts with',
    says: learned
      ? 'How you want papers summarized, as learned from you'
      : 'How papers are summarized: still the one every project starts with',
    how: 'The agent reads it before every summary, and writes down in it what you tell it about how you want them. It is yours to read and to change.',
    open: { what: 'skill', label: 'Open the skill' },
  }

  return [agentItem(facts.agent, root, facts.now), bookmark, mcp, storage, git, skill]
}
