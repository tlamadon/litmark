/**
 * The ring beside the message box: how full the agent's context is in this
 * conversation. A press on it says the figures, and offers to compact.
 *
 * Compacting is not done on the press itself. It is something the agent does
 * to what it remembers — worth a sentence saying what, and a button meant.
 */

import { useEffect, useRef, useState } from 'preact/hooks'

import { WORTH_COMPACTING, type ContextSize } from './contextSize'

export interface ContextRingProps {
  size: ContextSize
  /** A reply is under way: compacting waits its turn behind it. */
  busy: boolean
  /** Have the agent compact the conversation. Rejects with the reason. */
  onCompact: () => Promise<void>
}

const RADIUS = 6
const AROUND = 2 * Math.PI * RADIUS

export function ContextRing(props: ContextRingProps) {
  const { size } = props
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const wrap = useRef<HTMLDivElement | null>(null)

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

  const compact = async (): Promise<void> => {
    setAsking(true)
    setProblem(null)
    try {
      await props.onCompact()
      setOpen(false)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The conversation could not be compacted.')
    } finally {
      setAsking(false)
    }
  }

  // An arc that can be seen as soon as there is anything in the context at all.
  const shown = size.fraction > 0 ? Math.max(size.fraction, 0.04) : 0
  const little = size.tokens < WORTH_COMPACTING
  return (
    <div class="context-wrap" ref={wrap}>
      <button
        type="button"
        class={['context-ring', size.tone, open ? 'on' : ''].filter(Boolean).join(' ')}
        data-setting="context"
        data-tone={size.tone || 'ok'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`The agent’s context in this conversation: ${size.says}`}
        title={`Context: ${size.says}. Press to compact the conversation.`}
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle class="context-track" cx="8" cy="8" r={RADIUS} />
          <circle
            class="context-used"
            cx="8"
            cy="8"
            r={RADIUS}
            stroke-dasharray={`${(shown * AROUND).toFixed(2)} ${AROUND.toFixed(2)}`}
            transform="rotate(-90 8 8)"
          />
        </svg>
      </button>

      {open && (
        <div class="context-menu" role="dialog" aria-label="The agent’s context">
          <div class="menu-kicker">Context</div>
          <p class="context-says">{size.says}</p>
          <p class="context-about">
            What the agent holds of this conversation: what was said, and what it read to answer.
            {size.compactsItself
              ? ' When it fills, the agent compacts it by itself.'
              : ' When it fills, the oldest of it is lost.'}
          </p>
          <p class="context-about">
            Compacting has the agent put it into a summary now. Replies after that have more room
            and cost less; the conversation here stays as it is, and papers and notes are read
            again as they are needed. What the agent always carries — its instructions and its
            tools — stays, so the ring does not empty.
          </p>
          {problem && (
            <p class="conv-problem" role="alert">
              {problem}
            </p>
          )}
          <p class="context-actions">
            <button
              type="button"
              class="context-compact"
              data-action="compact"
              disabled={asking}
              onClick={() => void compact()}
            >
              {asking ? 'Asking…' : props.busy ? 'Compact after this reply' : 'Compact now'}
            </button>
            {little && <span class="muted">There is little in it yet.</span>}
          </p>
        </div>
      )}
    </div>
  )
}
