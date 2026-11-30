/**
 * What there is to set up around the project, at the foot of the page of
 * workspaces: the bookmark, MCP, the papers' store and the git remote, each
 * with a mark for where it stands and, opened, what to do about it.
 *
 * What stands where, and how it is said, is `setupItems.ts`.
 */

import { useEffect, useState } from 'preact/hooks'

import type { SyncState } from './api'
import { BOOKMARKED_KEY, setupItems, type SetupState } from './setupItems'

export interface SetupProps {
  root: string
  mcp: boolean | null
  sync: SyncState | null
}

const MARKS: Record<SetupState, string> = {
  on: 'Set up',
  off: 'Not set up',
  partial: 'Partly set up',
  problem: 'Needs attention',
}

const taken = (): boolean => {
  try {
    return window.localStorage.getItem(BOOKMARKED_KEY) !== null
  } catch {
    return false
  }
}

export function Setup(props: SetupProps) {
  const [bookmarked, setBookmarked] = useState(taken)
  // The bookmark is taken on its own page, in another tab: heard of here.
  useEffect(() => {
    const heard = (event: StorageEvent): void => {
      if (event.key === BOOKMARKED_KEY) setBookmarked(taken())
    }
    window.addEventListener('storage', heard)
    return () => window.removeEventListener('storage', heard)
  }, [])

  const items = setupItems({
    origin: window.location.origin,
    root: props.root,
    bookmarked,
    mcp: props.mcp,
    sync: props.sync,
  })

  return (
    <section class="setup" aria-labelledby="setup-title">
      <h3 id="setup-title" class="menu-kicker">
        Set up
      </h3>
      <ul class="setup-items">
        {items.map((item) => (
          <li key={item.key} class={`setup-item ${item.state}`} data-setup={item.key} data-state={item.state}>
            <details>
              <summary title={MARKS[item.state]}>
                <span class="setup-mark" aria-hidden="true" />
                <span class="setup-name">{item.name}</span>
                <span class="visually-hidden">{MARKS[item.state]}.</span>
                <span class="setup-says muted">{item.says}</span>
              </summary>
              <div class="setup-how">
                <p>{item.how}</p>
                {item.code && <pre>{item.code}</pre>}
                {item.link && (
                  <p>
                    <a href={item.link.href} target="_blank" rel="noopener">
                      {item.link.label}
                    </a>
                  </p>
                )}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  )
}
