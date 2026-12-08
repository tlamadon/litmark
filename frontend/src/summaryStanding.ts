/**
 * Where a paper's summary stands, as the page of the summary says it.
 *
 * A paper just added has no summary: its text is being read, then a summary
 * waits its turn, then it is written. All the while the page of the summary
 * was empty, with nothing to say whether anything was coming. This decides
 * what is said there, and when nothing needs saying; `SummaryNotice.tsx`
 * draws it.
 */

export interface SummaryFacts {
  /** Where the reading of the paper's text stands. */
  extraction: string | null | undefined
  /** `none`, `queued`, `ready`, `failed`, `unavailable`. */
  status: string | null | undefined
  error: string | null | undefined
  /** The run writing it, or waiting its turn to. */
  run: { status: 'queued' | 'running'; conversation_id: string } | null | undefined
  /** Whether a summary has been written (the reader's comments are not one). */
  written: boolean
  /** Whether there is an agent to write one. */
  agentReady: boolean
}

export interface Standing {
  kind: 'reading' | 'queued' | 'writing' | 'failed' | 'unavailable' | 'none'
  /** Something is under way: shown as that. */
  working: boolean
  says: string
  /** More of it, where there is more: why it failed. */
  detail?: string
  /** The conversation the run can be watched in, while there is a run. */
  watch?: string
  /** What the reader can do about it from here. */
  act?: 'write' | 'retry'
}

/**
 * What to say of a summary, or null when there is nothing to: it is written,
 * and nothing is at work on it.
 */
export function summaryStanding(facts: SummaryFacts): Standing | null {
  const { run, written } = facts
  // Written a moment before its run has said its last word: it is there to read.
  const atWork = run && !(facts.status === 'ready' && written) ? run : null
  if (atWork?.status === 'running') {
    return {
      kind: 'writing',
      working: true,
      says: written
        ? 'The summary is being written again. What is here is the one before.'
        : 'The summary is being written. It appears here when it is done.',
      watch: atWork.conversation_id,
    }
  }
  if (atWork) {
    return {
      kind: 'queued',
      working: true,
      says: written
        ? 'A new summary is waiting its turn: the agent is at other work.'
        : 'A summary is waiting its turn: the agent is at other work, and writes this one next.',
      watch: atWork.conversation_id,
    }
  }
  if (facts.extraction === 'pending' || facts.extraction === 'running') {
    return {
      kind: 'reading',
      working: true,
      says: facts.agentReady
        ? 'The paper’s text is being read. Its summary is written after that.'
        : 'The paper’s text is being read.',
    }
  }
  if (facts.status === 'queued') {
    // Queued, and no run found for it: one is about to be, or this window is a step behind.
    return { kind: 'queued', working: true, says: 'A summary is waiting its turn.' }
  }
  if (written) return null
  if (facts.status === 'failed') {
    return {
      kind: 'failed',
      working: false,
      says: 'The summary could not be written.',
      detail: facts.error ?? undefined,
      act: facts.agentReady ? 'retry' : undefined,
    }
  }
  if (facts.extraction === 'failed') {
    return {
      kind: 'unavailable',
      working: false,
      says: 'The paper’s text could not be read, so no summary can be written. The PDF can still be read.',
    }
  }
  if (facts.status === 'unavailable') {
    return {
      kind: 'unavailable',
      working: false,
      says: facts.error ?? 'No summary can be written for this paper.',
    }
  }
  return {
    kind: 'none',
    working: false,
    says: facts.agentReady
      ? 'No summary has been written for this paper.'
      : 'No summary has been written for this paper, and there is no agent set up to write one.',
    act: facts.agentReady && facts.extraction === 'ok' ? 'write' : undefined,
  }
}
