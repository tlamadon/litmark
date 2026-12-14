/**
 * What a workspace is, apart from how it is drawn: its saved view, its
 * address, and which conversations are its own.
 *
 * A workspace is one line of work in the project — opened from the page that
 * lists them, as a project is in a writing tool. It keeps what was on screen
 * in it, and has its own conversations with the agent. Before there were
 * workspaces a conversation carried the view itself and was called a session:
 * the names here are from then.
 */

import type { ConversationSummary } from './api'

/** Where the main area is: mirrors the shell's own notion of what is open. */
export type SessionTarget =
  | { kind: 'note'; noteId: string }
  | { kind: 'summary'; documentId: string }
  | { kind: 'skill' }
  | { kind: 'empty' }

/** What was on screen with a conversation, as it is kept between visits. */
export interface SessionView {
  target: SessionTarget
  /** The paper on show beside it, and the page it was at. */
  documentId: string | null
  page: number | null
  /** Papers attached to what is asked next. */
  attached: string[]
  /**
   * Whether the view to open something from was up. Kept from when it was
   * come back to; it is no longer, being somewhere to pick from, not to be.
   */
  library: boolean
  /**
   * The texts and the papers opened in the session and not closed since, in
   * the order they were opened: what is on show is one of each, and the rest
   * are a press away. See `opened`.
   */
  texts: readonly SessionTarget[]
  papers: readonly string[]
  /** The tags the papers were narrowed by, where one is opened from. */
  tags: readonly string[]
  /** The conversation on show, of the workspace's own. */
  conversation: string | null
}

export const EMPTY_VIEW: SessionView = {
  target: { kind: 'empty' },
  documentId: null,
  page: null,
  attached: [],
  library: false,
  texts: [],
  papers: [],
  tags: [],
  conversation: null,
}

/** No more than this many of a kind are kept open; the one opened longest ago gives way. */
export const MAX_OPEN = 12

/** What tells one text from another: the note, the paper summarized, or the skill. */
export function targetKey(target: SessionTarget): string {
  return target.kind === 'note'
    ? `note:${target.noteId}`
    : target.kind === 'summary'
      ? `summary:${target.documentId}`
      : target.kind === 'skill'
        ? 'skill:summary'
        : 'empty'
}

/**
 * The list of what is open, after something is opened. One already there
 * stays where it is — going back to it is not opening it again, and the list
 * does not shuffle under the reader. A new one goes at the end.
 */
export function opened<T>(open: readonly T[], item: T, keyOf: (item: T) => string): readonly T[] {
  const key = keyOf(item)
  if (open.some((own) => keyOf(own) === key)) return open
  return [...open, item].slice(-MAX_OPEN)
}

/** The same list, with one of them closed. */
export function closed<T>(open: readonly T[], key: string, keyOf: (item: T) => string): readonly T[] {
  return open.some((own) => keyOf(own) === key) ? open.filter((own) => keyOf(own) !== key) : open
}

/**
 * Where to go when the one on show is closed: the one opened after it, or
 * failing that the one before — its neighbour in the list, as with tabs.
 */
export function besideClosed<T>(open: readonly T[], key: string, keyOf: (item: T) => string): T | null {
  const at = open.findIndex((own) => keyOf(own) === key)
  if (at < 0) return null
  return open[at + 1] ?? open[at - 1] ?? null
}

function readTarget(raw: unknown): SessionTarget {
  const from = (raw ?? {}) as Record<string, unknown>
  if (from.kind === 'note' && typeof from.noteId === 'string') {
    return { kind: 'note', noteId: from.noteId }
  }
  if (from.kind === 'summary' && typeof from.documentId === 'string') {
    return { kind: 'summary', documentId: from.documentId }
  }
  if (from.kind === 'skill') return { kind: 'skill' }
  return { kind: 'empty' }
}

/** A saved view read back, trusting none of it: it came through storage. */
export function readView(saved: unknown): SessionView {
  if (!saved || typeof saved !== 'object') return EMPTY_VIEW
  const raw = saved as Record<string, unknown>
  const target = readTarget(raw.target)
  // A view kept before there was a list of what is open has what was on show.
  const texts = Array.isArray(raw.texts)
    ? raw.texts.map(readTarget).filter((text) => text.kind !== 'empty')
    : []
  const papers = Array.isArray(raw.papers)
    ? raw.papers.filter((id): id is string => typeof id === 'string')
    : []
  return {
    target,
    documentId: typeof raw.documentId === 'string' ? raw.documentId : null,
    page: typeof raw.page === 'number' && raw.page >= 1 ? Math.floor(raw.page) : null,
    attached: Array.isArray(raw.attached)
      ? raw.attached.filter((id): id is string => typeof id === 'string')
      : [],
    library: raw.library === true,
    texts: texts.slice(-MAX_OPEN),
    papers: papers.slice(-MAX_OPEN),
    tags: Array.isArray(raw.tags)
      ? raw.tags.filter((tag): tag is string => typeof tag === 'string')
      : [],
    conversation: typeof raw.conversation === 'string' ? raw.conversation : null,
  }
}

const WORKSPACE_PATH = /^\/w\/([A-Za-z0-9-]+)\/?$/
const SESSION_PATH = /^\/s\/([A-Za-z0-9-]+)\/?$/

/** The workspace an address names, if it names one. */
export function workspaceInAddress(pathname: string): string | null {
  return WORKSPACE_PATH.exec(pathname)?.[1] ?? null
}

/**
 * The conversation an address from before there were workspaces names: a
 * session had an address of its own, and one kept — a bookmark, an icon on a
 * home screen — still leads to the workspace that conversation is in.
 */
export function sessionInAddress(pathname: string): string | null {
  return SESSION_PATH.exec(pathname)?.[1] ?? null
}

export const addressOf = (workspaceId: string): string => `/w/${workspaceId}`

/**
 * An address that opens a paper in a workspace — or, with none named, in a
 * new one: where the page a paper is added from sends the reader on to.
 */
export const addressToOpen = (workspaceId: string | null, documentId: string): string =>
  `${workspaceId ? addressOf(workspaceId) : HOME_ADDRESS}?open=${encodeURIComponent(documentId)}`

/** The paper an address asks to have opened (`?open=doc-012`), if it asks for one. */
export function paperInAddress(search: string): string | null {
  const asked = new URLSearchParams(search).get('open')
  return asked && /^[A-Za-z0-9_-]{1,64}$/.test(asked) ? asked : null
}

/**
 * What a workspace goes by: the name it was given; failing one, what was
 * first asked in it; failing that, what is open in it.
 */
export function workspaceName(
  workspace: { workspace_id: string; title: string },
  seen: SessionView,
  known: {
    conversations: readonly ConversationSummary[]
    /** A note's title, and a paper's name; null for one no longer in the project. */
    note: (noteId: string) => string | null
    paper: (documentId: string) => string | null
  },
): string {
  if (workspace.title) return workspace.title
  const asked = [...conversationsOf(known.conversations, workspace.workspace_id)]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .find((conversation) => !conversation.untitled)
  if (asked) return asked.title
  if (seen.target.kind === 'note') return known.note(seen.target.noteId) ?? 'New workspace'
  if (seen.target.kind === 'skill') return 'Summarizing skill'
  const paperId = seen.target.kind === 'summary' ? seen.target.documentId : seen.documentId
  return (paperId ? known.paper(paperId) : null) ?? 'New workspace'
}

/** The page that lists the workspaces. */
export const HOME_ADDRESS = '/'

/** The page of what there is to set up around the project. */
export const SETTINGS_ADDRESS = '/settings'

/**
 * The library by itself, in no workspace: every paper and note, to look
 * through, and to look at. Work on one is begun from there, in a workspace.
 */
export const LIBRARY_ADDRESS = '/library'

/** The conversations had in a workspace, in the order they are given: the latest used first. */
export function conversationsOf(
  conversations: readonly ConversationSummary[],
  workspaceId: string | null,
): ConversationSummary[] {
  return conversations.filter(
    (conversation) => conversation.kind === 'chat' && (conversation.workspace_id ?? null) === workspaceId,
  )
}

/**
 * The conversation to show on coming to a workspace: the one that was on
 * show when it was left, if it is still its own; failing that the one used
 * latest. None, where it has none yet.
 */
export function conversationToShow(
  conversations: readonly ConversationSummary[],
  workspaceId: string,
  remembered: string | null,
): string | null {
  const own = conversationsOf(conversations, workspaceId)
  return (
    own.find((conversation) => conversation.conversation_id === remembered)?.conversation_id ??
    own[0]?.conversation_id ??
    null
  )
}
