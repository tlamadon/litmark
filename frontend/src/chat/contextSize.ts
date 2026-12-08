/**
 * How full the agent's context is in a conversation, as the ring beside the
 * message box says it.
 *
 * The agent holds what was said, and what it read to answer, in a context of
 * limited size. Each reply ends by saying how much of it is in use; the ring
 * shows that, and a press on it offers to compact — to have the agent put
 * what it holds into a summary, so that the next reply has room and costs
 * less to ask for. This is the reading of the figures; `ContextRing.tsx`
 * draws them.
 */

/** What a reply said of the context as it ended (see `RunUsage.context`). */
export interface ContextUsed {
  tokens: number
  max: number
  /** Where the agent compacts by itself, when it does. */
  compacts_at?: number
}

export interface ContextSize {
  tokens: number
  /** What it is full at: where it would be compacted unasked, or the window's end. */
  full: number
  /** How full, from 0 to 1. */
  fraction: number
  /** Getting full; nearly full; or neither. */
  tone: '' | 'warn' | 'full'
  /** "48k of 1M tokens · 5%". */
  says: string
  /** Whether it is compacted unasked when it fills. */
  compactsItself: boolean
}

/** Past this much of it, the ring says the context is getting full; and nearly full. */
export const GETTING_FULL = 0.6
export const NEARLY_FULL = 0.85
/**
 * Under this many tokens there is little worth putting into fewer words: the
 * first several thousand are what the agent always carries — its instructions
 * and its tools — which compacting leaves as they are.
 */
export const WORTH_COMPACTING = 20_000

/** A count of tokens as it is said: `640`, `4.2k`, `48k`, `1M`, `1.2M`. */
export function tokensSaid(tokens: number): string {
  if (tokens < 1000) return String(Math.max(0, Math.round(tokens)))
  if (tokens < 10_000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k`
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

/** How full a context is, from what a reply said of it; null where it said nothing usable. */
export function contextSize(used: ContextUsed | null | undefined): ContextSize | null {
  if (!used || !(used.max > 0) || !(used.tokens >= 0)) return null
  const itself = typeof used.compacts_at === 'number' && used.compacts_at > 0 && used.compacts_at <= used.max
  const full = itself ? used.compacts_at! : used.max
  const fraction = Math.min(1, used.tokens / full)
  const percent = fraction > 0 && fraction < 0.01 ? '<1' : String(Math.round(fraction * 100))
  return {
    tokens: used.tokens,
    full,
    fraction,
    tone: fraction >= NEARLY_FULL ? 'full' : fraction >= GETTING_FULL ? 'warn' : '',
    says: `${tokensSaid(used.tokens)} of ${tokensSaid(full)} tokens · ${percent}%`,
    compactsItself: itself,
  }
}

/**
 * The context of a conversation as it now stands: what its latest reply to
 * say anything of it said. A reply under way has not said yet, so the one
 * before it is gone by until it does.
 */
export function latestContext(
  turns: readonly { usage: { context?: ContextUsed | null } | null }[],
): ContextSize | null {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const size = contextSize(turns[index]!.usage?.context)
    if (size) return size
  }
  return null
}
