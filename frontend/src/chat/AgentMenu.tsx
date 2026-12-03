/**
 * What answers in this session, and what it may do: which model, how hard it
 * thinks, and whether it may look at the web or download a paper from it.
 *
 * One button in the composer says the choice; its menu changes it. The model
 * and the effort belong to the session, so a quick question can go to a small
 * model in one tab while a long piece of work runs on a large one in another.
 * Left alone, a session uses what the project is set up with. A change takes
 * effect with the next message: a reply already under way finishes as it
 * started.
 *
 * What the agent may do beyond the project is not the session's but the
 * project's — one answer for every conversation, kept in `project.toml` —
 * and is here because here is where it is wanted: beside the message that
 * asks for an author's page to be found.
 */

import { useEffect, useRef, useState } from 'preact/hooks'

import type { AgentLeave, AgentStatus } from '../api'

export interface AgentChoice {
  model: string | null
  effort: string | null
}

/** What the button says: the choice, or that there is none. */
export function choiceLabel(choice: AgentChoice): string {
  if (choice.model === null && choice.effort === null) return 'Default model'
  return `${choice.model ?? 'default'} · ${choice.effort ?? 'default'}`
}

/**
 * What the button adds of the web: said only where it is not being asked
 * about, which is how it starts and needs no saying.
 */
export function webLabel(leave: AgentLeave): string {
  return leave.web === 'always' ? ' · web' : leave.web === 'never' ? ' · no web' : ''
}

/** The three answers there are to "may the agent…", in the order they are offered. */
const MODES = ['ask', 'always', 'never'] as const

const LEAVE: {
  key: keyof AgentLeave
  name: string
  says: string
  modes: Record<(typeof MODES)[number], string>
}[] = [
  {
    key: 'web',
    name: 'Web search',
    says: 'Whether the agent may search the web and read the pages it finds — for an author’s page, or where a paper is public',
    modes: {
      ask: 'Ask first: the first search of a reply waits for your yes, which holds for that reply',
      always: 'Search and read pages without asking',
      never: 'Never look at the web',
    },
  },
  {
    key: 'downloads',
    name: 'Downloads',
    says: 'Whether the agent may download a paper from the web when you ask it to add one',
    modes: {
      ask: 'Ask first: each download waits for your yes',
      always: 'Download without asking',
      never: 'Never download',
    },
  },
]

export interface AgentMenuProps {
  agent: AgentStatus
  choice: AgentChoice
  onChoice: (choice: AgentChoice) => void
  /** What the agent may do beyond the project, and the way to change it. */
  leave: AgentLeave
  onLeave: (change: Partial<AgentLeave>) => void
}

export function AgentMenu(props: AgentMenuProps) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement | null>(null)
  const models = props.agent.models ?? []
  const efforts = props.agent.efforts ?? []
  const { model, effort } = props.choice

  // Click-away and Escape close it, as any menu does.
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // A backend with no models to choose between still has what it may do.
  const choosing = models.length > 0 || efforts.length > 0

  const choose = (next: AgentChoice): void => {
    setOpen(false)
    if (next.model !== model || next.effort !== effort) props.onChoice(next)
  }

  const option = (label: string, chosen: boolean, pick: () => void, key = label) => (
    <button
      key={key}
      type="button"
      class={chosen ? 'menu-item agent-option on' : 'menu-item agent-option'}
      role="menuitemradio"
      aria-checked={chosen}
      onClick={pick}
    >
      <span class="agent-tick" aria-hidden="true">
        {chosen ? '✓' : ''}
      </span>
      {label}
    </button>
  )

  const withDefault = (value: string | null | undefined): string =>
    value ? `Default (${value})` : 'Default'
  // A model named by hand stays in the list while it is the one in use.
  const custom = model !== null && !models.includes(model) ? model : null

  return (
    <div class="agent-wrap" ref={wrap}>
      <button
        type="button"
        class={open ? 'agent-button on' : 'agent-button'}
        data-setting="agent"
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          `${choosing ? `Model: ${model ?? 'default'} — effort: ${effort ?? 'default'}, from the next message in this session. ` : ''}` +
          `Web search: ${props.leave.web} — downloads: ${props.leave.downloads}.`
        }
        onClick={() => setOpen(!open)}
      >
        {choosing ? choiceLabel(props.choice) : 'Agent'}
        {webLabel(props.leave)}
        <span class="conv-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {open && (
        <div class="agent-menu" role="menu">
          {/* What it may do comes first: it is what is changed most, and the
              lists under it are long. */}
          <div class="menu-kicker">The agent may</div>
          {LEAVE.map((item) => (
            <div key={item.key} class="agent-leave" role="group" aria-label={item.name} title={item.says}>
              <span class="agent-leave-name">{item.name}</span>
              <span class="mode-tabs">
                {MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    class={props.leave[item.key] === mode ? 'on' : ''}
                    role="menuitemradio"
                    aria-checked={props.leave[item.key] === mode}
                    data-leave={item.key}
                    data-mode={mode}
                    title={item.modes[mode]}
                    // Left open: the two are often set together.
                    onClick={() => {
                      if (props.leave[item.key] !== mode) props.onLeave({ [item.key]: mode })
                    }}
                  >
                    {mode}
                  </button>
                ))}
              </span>
            </div>
          ))}

          {choosing && <div class="menu-section">Model</div>}
          {choosing &&
            option(withDefault(props.agent.default_model), model === null, () =>
              choose({ model: null, effort }),
            )}
          {models.map((name) =>
            option(name, model === name, () => choose({ model: name, effort })),
          )}
          {custom !== null && option(custom, true, () => setOpen(false))}
          {choosing &&
            option(
              'Other…',
              false,
              () => {
                const typed = window.prompt('Model name or ID', custom ?? '')?.trim()
                if (typed) choose({ model: typed, effort })
                else setOpen(false)
              },
              'other',
            )}

          {efforts.length > 0 && (
            <>
              <div class="menu-section">Effort</div>
              {option(
                withDefault(props.agent.default_effort),
                effort === null,
                () => choose({ model, effort: null }),
                'default-effort',
              )}
              {efforts.map((level) =>
                option(level, effort === level, () => choose({ model, effort: level })),
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
