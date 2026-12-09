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
  /** The run writing it, or waiting its turn to; and how far it has got, once begun. */
  run:
    | { status: 'queued' | 'running'; conversation_id: string; progress?: SummaryProgress | null }
    | null
    | undefined
  /** Whether a summary has been written (the reader's comments are not one). */
  written: boolean
  /** Whether there is an agent to write one. */
  agentReady: boolean
}

/**
 * How far the run writing a summary has got, as the server counts it from
 * the steps the agent takes: the furthest step it has come to, the pages of
 * the paper it has read, and the passages it has cited.
 */
export interface SummaryProgress {
  step: 'starting' | 'reading' | 'citing' | 'writing'
  pages_read: number
  /** How many pages the paper has, where that is known. */
  pages: number | null
  passages: number
}

/** One step on the way to a summary: done, the one it is at, or still to come. */
export interface Step {
  key: 'text' | 'turn' | 'reading' | 'citing' | 'writing'
  state: 'done' | 'now' | 'todo'
  says: string
}

const many = (count: number, one: string, more: string): string =>
  `${count} ${count === 1 ? one : more}`

/**
 * The steps to a summary, and where among them it is: the paper's text taken
 * out of the PDF, its turn waited for, the paper read by the agent, passages
 * cited, the summary written. Counted, not timed: how long is left is not
 * known, and is not pretended to be.
 *
 * The agent goes back and forth — it reads on once it has begun to cite — so
 * a step that is behind it still says what it has come to: "Read 18 of 42 pages".
 */
export function stepsTo(
  at: 'text' | 'turn' | 'run',
  progress: SummaryProgress | null | undefined,
): Step[] {
  const state = (reached: boolean, now: boolean): Step['state'] =>
    now ? 'now' : reached ? 'done' : 'todo'
  const steps: Step[] = [
    {
      key: 'text',
      state: state(at !== 'text', at === 'text'),
      says: at === 'text' ? 'Taking the text out of the PDF' : 'Text taken out of the PDF',
    },
    {
      key: 'turn',
      state: state(at === 'run', at === 'turn'),
      says: at === 'run' ? 'Its turn came' : at === 'turn' ? 'Waiting its turn' : 'Its turn',
    },
  ]
  if (at === 'run' && !progress) {
    // A server that does not say how far the run has got: it is at it, and no more is known.
    return [...steps, { key: 'writing', state: 'now', says: 'Reading the paper and writing' }]
  }
  // Just begun, it is on its way to the paper: said as reading it.
  const step = at === 'run' && progress ? (progress.step === 'starting' ? 'reading' : progress.step) : null
  const order = ['reading', 'citing', 'writing'] as const
  const reached = (key: (typeof order)[number]): boolean =>
    step !== null && order.indexOf(step) > order.indexOf(key)
  const read = progress?.pages_read ?? 0
  const pages =
    progress?.pages && progress.pages >= read
      ? `${read} of ${many(progress.pages, 'page', 'pages')}`
      : many(read, 'page', 'pages')
  const cited = progress?.passages ?? 0
  return [
    ...steps,
    {
      key: 'reading',
      state: state(reached('reading'), step === 'reading'),
      says: reached('reading')
        ? read > 0
          ? `Read ${pages}`
          : 'Paper read'
        : step === 'reading' && read > 0
          ? `Reading the paper · ${pages}`
          : 'Reading the paper',
    },
    {
      key: 'citing',
      state: state(reached('citing'), step === 'citing'),
      says: reached('citing')
        ? cited > 0
          ? `Cited ${many(cited, 'passage', 'passages')}`
          : 'No passage cited'
        : step === 'citing' && cited > 0
          ? `Citing passages · ${cited} so far`
          : 'Citing passages',
    },
    { key: 'writing', state: state(false, step === 'writing'), says: 'Writing the summary' },
  ]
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
  /** The steps to a summary and where among them it is, while one is on its way. */
  steps?: Step[]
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
      steps: stepsTo('run', atWork.progress),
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
      steps: stepsTo('turn', null),
    }
  }
  if (facts.extraction === 'pending' || facts.extraction === 'running') {
    return {
      kind: 'reading',
      working: true,
      says: facts.agentReady
        ? 'The paper’s text is being read. Its summary is written after that.'
        : 'The paper’s text is being read.',
      // With no agent, no summary follows: there are no steps to one.
      steps: facts.agentReady ? stepsTo('text', null) : undefined,
    }
  }
  if (facts.status === 'queued') {
    // Queued, and no run found for it: one is about to be, or this window is a step behind.
    return {
      kind: 'queued',
      working: true,
      says: 'A summary is waiting its turn.',
      steps: stepsTo('turn', null),
    }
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
