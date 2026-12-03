/**
 * The settings: what there is to set up around the project, in one place.
 *
 * They were cards at the foot of the page of workspaces, and there came to be
 * six of them — more of that page than the workspaces were — for things that
 * are set once. They have a page of their own (`/settings`), reached from the
 * bar, and the page of workspaces is left to the work.
 *
 * Most of them are set from outside the page: a bookmarks bar, the server's
 * environment, the project file, a terminal. So what is here is where each
 * stands and how it is set — the lines to type, with this project's folder
 * and this server's address in them — and not a form. What can be set from
 * here is: whether the agent may fetch a paper from the web.
 *
 * What stands where, and how it is said, is `setupItems.ts`.
 */

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'

import { AgentSignIn } from './AgentSignIn'
import {
  api,
  type AgentAccount,
  type AgentLeave,
  type AgentStatus,
  type DownloadMode,
  type SyncState,
  type WebMode,
} from './api'
import { BOOKMARKED_KEY, setupItems, type SetupItem, type SetupState } from './setupItems'

export interface SettingsProps {
  project: { name: string; root: string }
  /** The agent, as the server finds it. */
  agent: AgentStatus | null
  mcp: boolean | null
  sync: SyncState | null
  /** Whether the agent may look at the web, or fetch a paper from it, and the way to say so. */
  leave: AgentLeave
  onLeave: (change: Partial<AgentLeave>) => void
  /** Open the summarizing skill, in a workspace: there is no text on this page. */
  onOpenSkill: () => void
  /** The agent was signed in, or out: whether it is ready is to be asked again. */
  onAccountChanged: () => void
  /** Back to the page of workspaces. */
  onBack: () => void
  /** The version, and the way to end the session where there is one: drawn by the shell. */
  version: ComponentChildren
  signOut: ComponentChildren
}

const MARKS: Record<SetupState, string> = {
  on: 'Set up',
  off: 'Not set up',
  partial: 'Partly set up',
  problem: 'Needs attention',
}

const DOWNLOADS: Record<DownloadMode, string> = {
  ask: 'Ask me each time',
  always: 'Always',
  never: 'Never',
}

const WEB: Record<WebMode, string> = {
  ask: 'Ask me, once for each reply',
  always: 'Always',
  never: 'Never',
}

/** A line of text with what is between backticks set as code: a command, a name. */
function withCode(text: string) {
  return text
    .split('`')
    .map((piece, index) => (index % 2 === 1 ? <code key={index}>{piece}</code> : piece))
}

const taken = (): boolean => {
  try {
    return window.localStorage.getItem(BOOKMARKED_KEY) !== null
  } catch {
    return false
  }
}

function Item(props: {
  item: SetupItem
  onOpenSkill: () => void
  /** What is done about it from this page, put before the lines to type elsewhere. */
  lead?: ComponentChildren
  children?: ComponentChildren
}) {
  const { item } = props
  const marked = item.marked ?? MARKS[item.state]
  return (
    <li class={`setup-item ${item.state}`} data-setup={item.key} data-state={item.state}>
      <h4 title={marked}>
        <span class="setup-mark" aria-hidden="true" />
        <span class="setup-name">{item.name}</span>
        <span class="visually-hidden">{marked}.</span>
      </h4>
      <p class="setup-says">{withCode(item.says)}</p>
      <div class="setup-how">
        <p>{withCode(item.how)}</p>
        {props.lead}
        {item.code && <pre>{item.code}</pre>}
        {item.link && (
          <p>
            <a href={item.link.href} target="_blank" rel="noopener">
              {item.link.label}
            </a>
          </p>
        )}
        {item.open && (
          <p>
            <button
              type="button"
              class="link"
              data-action={`open-${item.open.what}`}
              onClick={props.onOpenSkill}
            >
              {item.open.label}
            </button>
          </p>
        )}
        {props.children}
      </div>
    </li>
  )
}

export function Settings(props: SettingsProps) {
  const [bookmarked, setBookmarked] = useState(taken)
  // The bookmark is taken on its own page, in another tab: heard of here.
  useEffect(() => {
    const heard = (event: StorageEvent): void => {
      if (event.key === BOOKMARKED_KEY) setBookmarked(taken())
    }
    window.addEventListener('storage', heard)
    return () => window.removeEventListener('storage', heard)
  }, [])

  // Whether the skill is still the one a project starts with: asked each time
  // this page is come to, since it is the agent that changes it.
  const [skill, setSkill] = useState<{ customised: boolean } | null>(null)
  useEffect(() => {
    let gone = false
    api.skill().then(
      (found) => {
        if (!gone) setSkill({ customised: found.customised })
      },
      () => undefined,
    )
    return () => {
      gone = true
    }
  }, [])

  // The agent's sign-in, asked of its runtime each time this page is come to:
  // what arrives with the project is only what was last known of it. Null for
  // an agent that has none to ask after (the stand-in).
  const [account, setAccount] = useState<AgentAccount | null>(props.agent?.account ?? null)
  const hasAccount = props.agent?.backend === 'claude'
  useEffect(() => {
    if (!hasAccount) return
    let gone = false
    api.account().then(
      (found) => {
        if (!gone) setAccount(found)
      },
      () => undefined,
    )
    return () => {
      gone = true
    }
  }, [hasAccount])

  const items = setupItems({
    origin: window.location.origin,
    root: props.project.root,
    bookmarked,
    mcp: props.mcp,
    sync: props.sync,
    skill,
    agent: props.agent ? { ...props.agent, account: account ?? props.agent.account } : props.agent,
  })
  const item = (key: SetupItem['key']): SetupItem => items.find((one) => one.key === key)!
  const { agent } = props
  // What a conversation is answered with when it chooses nothing of its own.
  const answersWith =
    agent?.ready && agent.default_model
      ? `Answers with \`${agent.default_model}\`${
          agent.default_effort ? ` at \`${agent.default_effort}\` effort` : ''
        } where a conversation has not chosen its own. Set in \`project.toml\`, under \`[agent]\`, as \`model\` and \`effort\`.`
      : null

  return (
    <main class="settings" aria-labelledby="settings-title">
      <div class="settings-head">
        <button type="button" class="link" data-action="settings-back" onClick={props.onBack}>
          ← Workspaces
        </button>
        <div class="menu-kicker home-project" title={props.project.root}>
          {props.project.name}
        </div>
        <h2 id="settings-title">Settings</h2>
        <p class="muted">
          What there is to set up around this project, and where each stands. Reading and
          writing need none of it.
        </p>
      </div>

      <section aria-labelledby="settings-agent">
        <h3 id="settings-agent" class="menu-kicker">
          The agent
        </h3>
        <ul class="setup-items">
          <Item
            item={item('agent')}
            onOpenSkill={props.onOpenSkill}
            // Signed in from here, once the agent's own program is there to sign in with.
            lead={
              hasAccount &&
              agent?.missing !== 'sdk' &&
              agent?.missing !== 'runtime' && (
                <AgentSignIn
                  account={account}
                  onChanged={(next) => {
                    setAccount(next)
                    props.onAccountChanged()
                  }}
                />
              )
            }
          >
            {answersWith && <p class="muted">{withCode(answersWith)}</p>}
          </Item>
          <Item item={item('skill')} onOpenSkill={props.onOpenSkill} />
          <li class="setup-item plain" data-setup="web">
            <h4>
              <span class="setup-name">Searching the web</span>
            </h4>
            <p class="setup-says">
              Whether the agent may search the web and read the pages it finds
            </p>
            <div class="setup-how">
              <p>
                <select
                  aria-label="Whether the agent may search the web"
                  data-action="settings-web"
                  value={props.leave.web}
                  onChange={(event) =>
                    props.onLeave({ web: (event.target as HTMLSelectElement).value as WebMode })
                  }
                >
                  {(Object.keys(WEB) as WebMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {WEB[mode]}
                    </option>
                  ))}
                </select>
              </p>
              <p class="muted">
                For what is not in the papers: an author’s own page, where a paper is public.
                Asked, the first search of a reply waits in the conversation for your yes, which
                then holds for that reply. A search goes to the model provider’s search; a page is
                read from the public internet only. Summaries written in the background never
                look at the web.
              </p>
            </div>
          </li>
          <li class="setup-item plain" data-setup="downloads">
            <h4>
              <span class="setup-name">Papers from the web</span>
            </h4>
            <p class="setup-says">Whether the agent may fetch a paper you give it the address of</p>
            <div class="setup-how">
              <p>
                <select
                  aria-label="Whether the agent may fetch a paper from the web"
                  data-action="settings-downloads"
                  value={props.leave.downloads}
                  onChange={(event) =>
                    props.onLeave({
                      downloads: (event.target as HTMLSelectElement).value as DownloadMode,
                    })
                  }
                >
                  {(Object.keys(DOWNLOADS) as DownloadMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {DOWNLOADS[mode]}
                    </option>
                  ))}
                </select>
              </p>
              <p class="muted">
                Asked, it waits in the conversation for your yes. It fetches only a PDF, from the
                public internet. A paper you add yourself is not asked about.
              </p>
            </div>
          </li>
        </ul>
      </section>

      <section aria-labelledby="settings-in">
        <h3 id="settings-in" class="menu-kicker">
          Getting papers in
        </h3>
        <ul class="setup-items">
          <Item item={item('bookmark')} onOpenSkill={props.onOpenSkill} />
        </ul>
      </section>

      <section aria-labelledby="settings-elsewhere">
        <h3 id="settings-elsewhere" class="menu-kicker">
          Elsewhere: other sessions, storage, sync
        </h3>
        <ul class="setup-items">
          <Item item={item('mcp')} onOpenSkill={props.onOpenSkill} />
          <Item item={item('storage')} onOpenSkill={props.onOpenSkill} />
          <Item item={item('git')} onOpenSkill={props.onOpenSkill} />
        </ul>
      </section>

      <section aria-labelledby="settings-server">
        <h3 id="settings-server" class="menu-kicker">
          This server
        </h3>
        <dl class="settings-facts">
          <dt>Project folder</dt>
          <dd>
            <code>{props.project.root}</code>
          </dd>
          <dt>Version</dt>
          <dd>{props.version}</dd>
          {props.signOut && (
            <>
              <dt>Session</dt>
              <dd>{props.signOut}</dd>
            </>
          )}
        </dl>
      </section>
    </main>
  )
}
