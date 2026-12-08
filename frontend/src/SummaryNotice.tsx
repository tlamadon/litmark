/**
 * What is said at the head of a summary while it is not there yet, or is
 * being written again: that the paper's text is being read, that a summary
 * waits its turn, that it is being written — with the way to watch the agent
 * at it — or that none could be written, and what to do then.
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
    <div
      class={standing.working ? 'summary-notice working' : 'summary-notice'}
      role="status"
      data-standing={standing.kind}
    >
      {standing.working && <span class="summary-notice-mark" aria-hidden="true" />}
      <p>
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
    </div>
  )
}
