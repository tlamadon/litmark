/**
 * Which conversation the panel is in, and the others it could be.
 *
 * A workspace has its own conversations. The header button names the one on
 * show; its menu lists the others had in this workspace and switches to any
 * of them, or starts a new one. Switching is free: each conversation keeps
 * its own thread with the agent, a run in one carries on while another is
 * open, and the list says which are working and which have answered since
 * they were last looked at.
 *
 * A conversation had somewhere else — in another workspace, or in none — is
 * not listed, but can be brought over: it is then this workspace's, and no
 * longer the other's.
 */

import { useEffect, useRef, useState } from 'preact/hooks'

import { api, type ConversationSummary } from '../api'

/** "3 min ago", "yesterday", "12 Mar" — when a conversation was last used. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  const then = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(then)) return ''
  const minutes = Math.round((now - then) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** One line of facts about a conversation: how long it is, and when. */
export function conversationMeta(conversation: ConversationSummary): string {
  const bits: string[] = []
  if (conversation.status === 'running') bits.push('working…')
  else if (conversation.status === 'queued') bits.push('queued')
  if (conversation.turn_count) {
    bits.push(`${conversation.turn_count} turn${conversation.turn_count === 1 ? '' : 's'}`)
  }
  const when = ago(conversation.updated_at)
  if (when) bits.push(when)
  return bits.join(' · ') || 'nothing asked yet'
}

/** Conversations had somewhere else, under where that is. */
export interface ElsewhereGroup {
  /** The workspace they are in, by the name it goes by; or that they are in none. */
  label: string
  conversations: ConversationSummary[]
}

export interface ConversationMenuProps {
  /** The conversations of the workspace on screen, and the background one. */
  conversations: ConversationSummary[]
  currentId: string | null
  /** Conversations that finished a run while another was open. */
  unread: ReadonlySet<string>
  onSelect: (id: string) => void
  onNew: () => void
  onRename: (id: string, title: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
  /** The conversations of the other workspaces, and those in none. */
  elsewhere?: ElsewhereGroup[]
  /** Bring one of them into this workspace. Rejects with the reason. */
  onImport?: (id: string) => Promise<void>
  /**
   * Only the mark of a menu, not the name of the conversation: where the
   * line it is on already says what is being read.
   */
  compact?: boolean
}

export function ConversationMenu(props: ConversationMenuProps) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'list' | 'rename' | 'delete' | 'import'>('list')
  const [title, setTitle] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const wrap = useRef<HTMLDivElement | null>(null)
  const nameInput = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (mode === 'rename') nameInput.current?.select()
  }, [mode])

  const current = props.conversations.find((c) => c.conversation_id === props.currentId) ?? null
  const others = props.conversations.filter((c) => c.conversation_id !== props.currentId)
  const chats = others.filter((c) => c.kind === 'chat')
  const background = others.filter((c) => c.kind !== 'chat')
  const elsewhere = (props.elsewhere ?? []).filter((group) => group.conversations.length > 0)
  // What is going on elsewhere, said on the button so the menu need not be open.
  const working = others.filter((c) => c.status !== 'idle').length
  const answered = others.filter((c) => props.unread.has(c.conversation_id)).length

  const close = (): void => {
    setOpen(false)
    setMode('list')
    setProblem(null)
  }

  // Click-away and Escape close it, as any menu does.
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) close()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const attempt = async (action: () => Promise<void>): Promise<void> => {
    try {
      await action()
      close()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That did not work.')
    }
  }

  const item = (conversation: ConversationSummary, onPick: (id: string) => void) => (
    <button
      key={conversation.conversation_id}
      type="button"
      class="menu-item"
      role="menuitem"
      data-conversation={conversation.conversation_id}
      onClick={() => onPick(conversation.conversation_id)}
    >
      <span class="menu-label">
        <StatusDot conversation={conversation} unread={props.unread} />
        {conversation.title}
      </span>
      <span class="menu-note">{conversationMeta(conversation)}</span>
    </button>
  )
  const go = (id: string): void => {
    props.onSelect(id)
    close()
  }

  return (
    <div class={props.compact ? 'conv-wrap compact' : 'conv-wrap'} ref={wrap}>
      <button
        type="button"
        class={open ? 'conv-button on' : 'conv-button'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={props.compact ? 'The conversations of this workspace' : undefined}
        title={
          current
            ? `In “${current.title}”. Click to switch, rename or start another.`
            : 'Choose a conversation'
        }
        onClick={() => (open ? close() : setOpen(true))}
      >
        {props.compact && (
          // Several things said: the conversations, of which this is one.
          <svg class="conv-mark" viewBox="0 0 16 16" width="17" height="17" aria-hidden="true">
            <path
              d="M1.8 2.6h8.4v5.6H6.2L4 10V8.2H1.8zM11.6 5.4h2.6v5.2h-1.6v1.6l-2-1.6H7.4"
              fill="none"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linejoin="round"
            />
          </svg>
        )}
        {props.compact && chats.length > 0 && <span class="conv-count">{chats.length + 1}</span>}
        {current && <StatusDot conversation={current} unread={props.unread} />}
        <span class="conv-label">{current ? current.title : 'Conversations'}</span>
        {(working > 0 || answered > 0) && (
          <span
            class={answered > 0 ? 'conv-elsewhere answered' : 'conv-elsewhere'}
            title={[
              working > 0 ? `${working} other conversation${working === 1 ? ' is' : 's are'} working` : '',
              answered > 0 ? `${answered} ha${answered === 1 ? 's' : 've'} answered` : '',
            ]
              .filter(Boolean)
              .join('; ')}
          >
            {answered > 0 ? `${answered} new` : `${working} working`}
          </span>
        )}
        <span class="conv-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {open && mode === 'import' && (
        <div class="conv-menu" role="menu" data-mode="import">
          <div class="conv-current">
            <div class="menu-kicker">Bring a conversation into this workspace</div>
            <div class="menu-note">
              It is this workspace's from then on, and no longer the other's.
            </div>
            <div class="conv-actions">
              <button type="button" class="link" data-action="import-back" onClick={() => setMode('list')}>
                ← Back
              </button>
            </div>
            {problem !== null && (
              <div class="conv-problem" role="alert">
                {problem}
              </div>
            )}
          </div>
          {elsewhere.length === 0 && (
            <div class="menu-note menu-empty">There are no conversations anywhere else.</div>
          )}
          {elsewhere.map((group) => (
            <div key={group.label} class="conv-group">
              <div class="menu-section">{group.label}</div>
              <div class="conv-list">
                {group.conversations.map((conversation) =>
                  item(conversation, (id) => void attempt(() => props.onImport!(id))),
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {open && mode !== 'import' && (
        <div class="conv-menu" role="menu">
          {current && (
            <div class="conv-current">
              <div class="menu-kicker">{current.kind !== 'chat' ? 'Looking at' : 'Talking in'}</div>
              {mode === 'rename' ? (
                <form
                  class="conv-rename"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void attempt(() => props.onRename(current.conversation_id, title))
                  }}
                >
                  <input
                    value={title}
                    maxLength={200}
                    aria-label="Conversation name"
                    ref={nameInput}
                    onInput={(event) => setTitle((event.target as HTMLInputElement).value)}
                  />
                  <button type="submit" disabled={title.trim() === ''}>
                    Save
                  </button>
                </form>
              ) : (
                <div class="conv-title">{current.title}</div>
              )}
              <div class="menu-note">{conversationMeta(current)}</div>

              {mode === 'delete' ? (
                <div class="conv-confirm">
                  <span>
                    Delete this conversation? Notes and summaries it wrote are files and stay.
                  </span>
                  <button
                    type="button"
                    class="danger"
                    onClick={() => void attempt(() => props.onDelete(current.conversation_id))}
                  >
                    Delete
                  </button>
                  <button type="button" onClick={() => setMode('list')}>
                    Keep
                  </button>
                </div>
              ) : (
                <div class="conv-actions">
                  {current.kind === 'chat' && (
                    <button
                      type="button"
                      class="link"
                      onClick={() => {
                        setTitle(current.title)
                        setMode('rename')
                      }}
                    >
                      Rename
                    </button>
                  )}
                  <a class="link" href={api.exportUrl(current.conversation_id, 'markdown')} download>
                    Export
                  </a>
                  {current.kind === 'chat' && (
                    <button
                      type="button"
                      class="link"
                      disabled={current.status !== 'idle'}
                      title={
                        current.status !== 'idle' ? 'Stop the run before deleting' : undefined
                      }
                      onClick={() => setMode('delete')}
                    >
                      Delete
                    </button>
                  )}
                </div>
              )}
              {problem !== null && (
                <div class="conv-problem" role="alert">
                  {problem}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            class="menu-item"
            role="menuitem"
            data-action="new-conversation"
            onClick={() => {
              props.onNew()
              close()
            }}
          >
            <span class="menu-label">＋ New conversation</span>
            <span class="menu-note">The agent starts fresh; this one stays here to come back to.</span>
          </button>
          {props.onImport && (
            <button
              type="button"
              class="menu-item"
              role="menuitem"
              data-action="import-conversation"
              onClick={() => {
                setProblem(null)
                setMode('import')
              }}
            >
              <span class="menu-label">Import…</span>
              <span class="menu-note">
                Bring a conversation over from another workspace
                {elsewhere.length === 0 ? ' — there is none yet.' : '.'}
              </span>
            </button>
          )}

          {chats.length > 0 && <div class="menu-section">Also in this workspace</div>}
          <div class="conv-list">{chats.map((conversation) => item(conversation, go))}</div>

          {background.length > 0 && (
            <>
              <div class="menu-section" title="Work the application started itself">
                Background
              </div>
              <div class="conv-list">{background.map((conversation) => item(conversation, go))}</div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function StatusDot({
  conversation,
  unread,
}: {
  conversation: ConversationSummary
  unread: ReadonlySet<string>
}) {
  if (conversation.status !== 'idle') {
    return <span class="dot working" title="The agent is working here" />
  }
  if (unread.has(conversation.conversation_id)) {
    const failed = conversation.last_run_status === 'failed'
    return (
      <span
        class={failed ? 'dot failed' : 'dot answered'}
        title={failed ? 'The last run failed' : 'Answered since you last looked'}
      />
    )
  }
  return null
}
