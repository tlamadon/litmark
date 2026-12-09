/**
 * What is said at the head of a summary while it is not there yet, or is
 * being written again: that the paper's text is being read, that a summary
 * waits its turn, that it is being written — with the way to watch the agent
 * at it — or that none could be written, and what to do then. While one is
 * on its way, the steps to it are listed under that, with where it has got:
 * which are done, which it is at, and what it has read and cited so far.
 */

import { summaryStanding, type SummaryFacts } from './summaryStanding'

export interface SummaryNoticeProps {
  facts: SummaryFacts
  /** Show the agent's own account of the run, in the chat. */
  onWatch: (conversationId: string) => void
  /** Have the summary written, or written again. */
  onWrite: () => void
}

export function SummaryNotice(props: SummaryNoticeProps) {
  const standing = summaryStanding(props.facts)
  if (!standing) return null
  return (
    <div class={standing.working ? 'summary-notice working' : 'summary-notice'} data-standing={standing.kind}>
      {/* Under way: a mark that says so, where the steps under it do not. */}
      {standing.working && !standing.steps && <span class="summary-notice-mark" aria-hidden="true" />}
      {/* Said aloud when it changes; the counts under it change too often to be. */}
      <p role="status">
        {standing.says}
        {standing.detail && <span class="summary-notice-detail"> {standing.detail}</span>}
      </p>
      {standing.watch && (
        <button
          type="button"
          class="link"
          data-action="watch-summary"
          title="Open the agent’s own account of this work in the chat: what it reads and writes, step by step"
          onClick={() => props.onWatch(standing.watch!)}
        >
          {standing.kind === 'writing' ? 'Watch it being written' : 'See what the agent is at'}
        </button>
      )}
      {standing.act && (
        <button type="button" class="link" data-action="write-summary-here" onClick={props.onWrite}>
          {standing.act === 'retry' ? 'Try again' : 'Write it'}
        </button>
      )}
      {standing.steps && (
        <ol class="summary-steps" aria-label="The steps to the summary">
          {standing.steps.map((step) => (
            <li
              key={step.key}
              data-step={step.key}
              data-state={step.state}
              aria-current={step.state === 'now' ? 'step' : undefined}
            >
              <span class="summary-step-mark" aria-hidden="true">
                {step.state === 'done' ? '✓' : ''}
              </span>
              {step.says}
              {step.state === 'done' && <span class="visually-hidden"> (done)</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
