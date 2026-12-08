/**
 * Where a message is written, and what goes with it.
 *
 * What is attached is listed above the text, each piece removable: the note
 * that is open, a selection, the passage on screen, and whichever papers the
 * user picks as starting points. Papers are picked from a list that can be
 * filtered, because a project soon has more of them than fit in a row.
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import type { AgentLeave, AgentStatus, DocumentRecord, MessageContext } from '../api'
import { openFirst } from '../papers'
import { MicButton, stopDictation } from '../speech'
import { AgentMenu, type AgentChoice } from './AgentMenu'
import { ContextRing } from './ContextRing'
import type { ContextSize } from './contextSize'
import { shorten, type Names } from './describe'

export interface ComposerProps {
  agent: AgentStatus
  documents: DocumentRecord[]
  /** The paper on screen in the workspace, if one is. */
  paperShown?: string | null
  /** The papers open in the workspace, the one on screen among them. */
  papersOpen?: readonly string[]
  names: Names
  context: MessageContext
  draft: string
  /** A run is going in this conversation; a new message waits its turn. */
  busy: boolean
  /** The conversation takes no messages (background work). */
  readOnly: boolean
  onDraft: (text: string) => void
  onContextChange: (context: MessageContext) => void
  onSend: () => void
  onStop: () => void
  /** Whether the agent may look at the web, or download from it, and the way to say so. */
  leave: AgentLeave
  onLeave: (change: Partial<AgentLeave>) => void
  /**
   * How full the agent's context is in this conversation, and the way to
   * compact it; null while no reply has said.
   */
  contextSize?: ContextSize | null
  onCompact?: () => Promise<void>
  /** The model and effort this session is answered with, and the way to change them. */
  choice: AgentChoice
  onChoice: (choice: AgentChoice) => void
  /**
   * Folded to one line while the conversation is only being read, and opened
   * by a press on it: on a phone, where what goes with a message and the
   * buttons under it would otherwise take a third of the screen from the reply.
   */
  folding?: boolean
}

/** Past this many attached papers, the chips give way to a count. */
const MANY_PAPERS = 4
const NONE_OPEN: readonly string[] = []

export function Composer(props: ComposerProps) {
  const { context } = props
  const [picking, setPicking] = useState(false)
  /** Why dictation stopped, said above the buttons until the next press. */
  const [micError, setMicError] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement | null>(null)
  const box = useRef<HTMLDivElement | null>(null)
  const attached = context.document_ids ?? []
  // Where it folds: open once the message box is pressed, and until a press
  // somewhere else, or the message is sent.
  const [open, setOpen] = useState(false)
  const folded = Boolean(props.folding) && !open

  // Grow with what is typed, up to a share of the panel; then scroll.
  useEffect(() => {
    const node = input.current
    if (!node) return
    // Folded, it is one line, whatever is in it.
    if (folded) {
      node.style.height = ''
      return
    }
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight + 2, window.innerHeight * 0.4)}px`
  }, [props.draft, folded])

  // A press anywhere else is back to reading: the box folds, and lets go of
  // the keyboard. What was typed stays in it.
  useEffect(() => {
    if (!props.folding || !open) return
    const onDown = (event: Event): void => {
      if (box.current && event.target instanceof Node && box.current.contains(event.target)) return
      setOpen(false)
      setPicking(false)
      input.current?.blur()
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [props.folding, open])

  const toggle = (id: string): void => {
    props.onContextChange({
      ...context,
      document_ids: attached.includes(id)
        ? attached.filter((item) => item !== id)
        : [...attached, id],
    })
  }

  if (props.readOnly) {
    return (
      <div class="composer read-only">
        Work the application started itself, such as summaries of imported papers. To ask
        about it, start a conversation of your own.
      </div>
    )
  }

  const canSend = props.agent.ready && props.draft.trim() !== ''
  // What was being dictated is part of the message; nothing more is to come.
  const send = (): void => {
    stopDictation()
    props.onSend()
    // Sent: what comes next is read.
    if (props.folding) {
      setOpen(false)
      setPicking(false)
      input.current?.blur()
    }
  }

  return (
    <div
      ref={box}
      class={folded ? 'composer folded' : 'composer'}
    >
      <div class="attached" aria-label="Sent with the message">
        {context.note_id && (
          <span class="chip" title="The agent is told which note is open">
            <span class="chip-kind">note</span>
            {shorten(props.names.note(context.note_id), 26)}
          </span>
        )}
        {context.selection && (
          <span class="chip" title={context.selection}>
            “{shorten(context.selection, 26)}”
            <button
              type="button"
              aria-label="Do not send the selection"
              onClick={() =>
                props.onContextChange({ ...context, selection: null, selection_in: null })
              }
            >
              ×
            </button>
          </span>
        )}
        {context.reference_id && (
          <span class="chip" title="The passage open in the source panel">
            <span class="chip-kind">passage</span>
            {context.reference_id}
            <button
              type="button"
              aria-label="Do not send the open passage"
              onClick={() =>
                props.onContextChange({ ...context, reference_id: null, page_number: null })
              }
            >
              ×
            </button>
          </span>
        )}
        {attached.length > MANY_PAPERS ? (
          // A whole collection attached: one chip that says how many, not forty.
          <span
            class="chip paper"
            title={attached.map((id) => props.names.document(id)).join('\n')}
          >
            {attached.length} papers
            <button
              type="button"
              aria-label="Detach all papers"
              onClick={() => props.onContextChange({ ...context, document_ids: [] })}
            >
              ×
            </button>
          </span>
        ) : (
          attached.map((id) => (
            <span key={id} class="chip paper" title="Attached as a starting point">
              {shorten(props.names.document(id), 26)}
              <button type="button" aria-label="Detach this paper" onClick={() => toggle(id)}>
                ×
              </button>
            </span>
          ))
        )}
        {props.documents.length > 0 && (
          <button
            type="button"
            class={picking ? 'chip add on' : 'chip add'}
            aria-expanded={picking}
            onClick={() => setPicking(!picking)}
          >
            ＋ Paper
          </button>
        )}
      </div>

      {picking && (
        <PaperPicker
          documents={props.documents}
          shown={props.paperShown ?? null}
          open={props.papersOpen ?? NONE_OPEN}
          attached={attached}
          onToggle={toggle}
          onAttach={(ids) =>
            props.onContextChange({
              ...context,
              document_ids: Array.from(new Set([...attached, ...ids])),
            })
          }
          onClose={() => setPicking(false)}
        />
      )}

      <textarea
        ref={input}
        value={props.draft}
        rows={2}
        placeholder={
          !props.agent.ready
            ? 'Configure an agent to use chat'
            : folded
              ? 'Ask the agent…'
              : 'Ask about the papers, or ask for a note to be written…'
        }
        disabled={!props.agent.ready}
        // The press that opens it is a press on the message box itself, so the
        // keyboard comes up for it as for any box: nothing is focused from code.
        onFocus={props.folding ? () => setOpen(true) : undefined}
        onInput={(event) => props.onDraft((event.target as HTMLTextAreaElement).value)}
        onKeyDown={(event) => {
          // Enter sends; Shift-Enter is a new line. Not while an input method
          // is composing: there, Enter picks a candidate.
          if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault()
            if (canSend) send()
          }
        }}
      />

      {micError && (
        <p class="composer-error" role="alert">
          {micError}
        </p>
      )}

      <div class="composer-actions">
        <span class="hint">
          {props.busy
            ? 'Working — a new message waits its turn'
            : 'Enter to send · Shift-Enter for a new line'}
        </span>
        {/* How full the agent's context is: a ring, and a press on it to compact. */}
        {props.contextSize && props.onCompact && (
          <ContextRing size={props.contextSize} busy={props.busy} onCompact={props.onCompact} />
        )}
        {/* Who answers, and what it may do, under one button. */}
        <AgentMenu
          agent={props.agent}
          choice={props.choice}
          onChoice={props.onChoice}
          leave={props.leave}
          onLeave={props.onLeave}
        />
        {props.busy && (
          <button type="button" class="stop" onClick={props.onStop}>
            Stop
          </button>
        )}
        <MicButton
          input={input}
          onText={props.onDraft}
          onError={setMicError}
          disabled={!props.agent.ready}
        />
        <button type="button" class="primary" disabled={!canSend} onClick={send}>
          Send
        </button>
      </div>
    </div>
  )
}

function PaperPicker({
  documents,
  shown: onScreen,
  open,
  attached,
  onToggle,
  onAttach,
  onClose,
}: {
  documents: DocumentRecord[]
  /** The paper on screen, and the papers open in the workspace. */
  shown: string | null
  open: readonly string[]
  attached: string[]
  onToggle: (id: string) => void
  onAttach: (ids: string[]) => void
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const search = useRef<HTMLInputElement | null>(null)
  useEffect(() => search.current?.focus(), [])
  // The paper being read is the one most often meant: it is first, and said
  // to be the one on screen; then the others open in the workspace.
  const ordered = useMemo(
    () => openFirst(documents, onScreen ? [onScreen, ...open] : open),
    [documents, onScreen, open],
  )
  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) return ordered
    return ordered.filter((document) => {
      // A tag is a way to say "these papers": typing one gathers them.
      const hay = `${document.display_title} ${document.authors ?? ''} ${document.year ?? ''} ${
        document.original_filename
      } ${document.tags.join(' ')}`.toLowerCase()
      return words.every((word) => hay.includes(word))
    })
  }, [ordered, filter])

  return (
    <div
      class="paper-picker"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      {(documents.length > 6 || documents.some((document) => document.tags.length > 0)) && (
        <input
          type="search"
          value={filter}
          placeholder="Filter by title, author or tag…"
          aria-label="Filter papers"
          ref={search}
          onInput={(event) => setFilter((event.target as HTMLInputElement).value)}
        />
      )}
      <ul>
        {shown.map((document) => {
          const on = attached.includes(document.document_id)
          const where =
            document.document_id === onScreen
              ? 'shown'
              : open.includes(document.document_id)
                ? 'open'
                : null
          return (
            <li key={document.document_id}>
              <button
                type="button"
                class={['paper', on ? 'on' : '', where ?? ''].filter(Boolean).join(' ')}
                aria-pressed={on}
                data-where={where ?? undefined}
                onClick={() => onToggle(document.document_id)}
              >
                <span class="check" aria-hidden="true">
                  {on ? '✓' : ''}
                </span>
                <span class="paper-title">{document.display_title}</span>
                {where && (
                  <span
                    class="paper-where"
                    title={
                      where === 'shown'
                        ? 'The paper on screen in this workspace'
                        : 'Open in this workspace'
                    }
                  >
                    {where === 'shown' ? 'on screen' : 'open'}
                  </span>
                )}
                <span class="muted">
                  {[document.authors, document.year, ...document.tags].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          )
        })}
        {shown.length === 0 && <li class="muted empty">No paper matches.</li>}
      </ul>
      <div class="paper-picker-foot">
        <span class="muted">
          A starting point, not a promise that every page was read.
        </span>
        {filter.trim() !== '' && shown.length > 1 && (
          <button
            type="button"
            class="link"
            onClick={() => onAttach(shown.map((document) => document.document_id))}
          >
            Attach all {shown.length}
          </button>
        )}
        <button type="button" class="link" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  )
}
