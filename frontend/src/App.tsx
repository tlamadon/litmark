/**
 * The application shell: the library, and what is open — a panel about it,
 * the note or summary, the paper, and the chat drawer.
 *
 * The library is every paper and note as a grid, and is where one starts. It
 * is laid over whatever is open rather than replacing it, so going to look
 * something up and coming back loses no place. Each side region can collapse,
 * and the chat drawer is capped so it cannot squeeze the editor and the PDF
 * into unreadable columns. On a narrow window the paper takes over the main
 * view, with an explicit way back.
 *
 * On a phone there is room for one of them at a time: the text, the paper and
 * the chat are each a tab along the bottom, all three kept as they were left,
 * and the panel is a sheet. See `phonePanes.ts` and `Phone.tsx`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'

import {
  ApiError,
  api,
  type AgentLeave,
  type ChangeRecord,
  type ConversationSummary,
  type WorkspaceSummary,
  type DocumentRecord,
  type MessageContext,
  type NoteSummary,
  type ProjectState,
  type ReferenceRecord,
  type RelatedToNote,
  type RelatedToPaper,
  type SearchHit,
  type SummaryRecord,
  type SelectionIn,
  type SyncState,
} from './api'
import { AskAbout, type AskPane, type Passage } from './AskAbout'
import { Chat } from './chat/Chat'
import type { OpenTarget } from './chat/describe'
import { MarkdownEditor, type RevealResult } from './editor/MarkdownEditor'
import { EventStream, type ServerEvent } from './events'
import { Library } from './Library'
import { renderMathText } from './markdown'
import { headingsOf } from './outline'
import { AboutPopover, BarIcon, ContentsList, InfoButton, PaneHead, PaneTitle } from './PaneHead'
import { PeekDialog, PeekText } from './Peek'
import { peeked, steppedBack, type Peek } from './peeks'
import { nameOf, papersOf } from './papers'
import {
  AboutSheet,
  EmptyPane,
  OpenList,
  PhoneBar,
  PhoneTop,
  SessionHolds,
  useWidths,
  useTyping,
} from './Phone'
import { LayoutMenu, SeatStrip, SeatTabs } from './Duo'
import { Brand, Home, HomeButton, WorkspaceName, type WorkspaceFacts } from './Home'
import {
  broughtBack,
  putAway,
  rememberLayout,
  seated as seatedPanes,
  seatsIn,
  storedLayout,
  touched,
  type Layout,
  type Seat,
} from './seats'
import {
  AFTER_ASK,
  afterLooking,
  afterReply,
  chatSign,
  heldIn,
  retapOpens,
  shownPane,
  tabForPaper,
  type LibraryKind,
  type PhoneTab,
} from './phonePanes'
import {
  PdfViewer,
  type PdfMark,
  type PdfOutlineItem,
  type PdfSelection,
} from './pdf/PdfViewer'
import type { InkNews } from './pdf/useInk'
import {
  addressOf,
  paperInAddress,
  workspaceName,
  besideClosed,
  closed,
  conversationsOf,
  conversationToShow,
  HOME_ADDRESS,
  LIBRARY_ADDRESS,
  opened,
  readView,
  sessionInAddress,
  SETTINGS_ADDRESS,
  targetKey,
  workspaceInAddress,
  type SessionView,
} from './Sessions'
import { offeredFor, type HomeLists } from './homeSearch'
import { inDays, signInEnds } from './setupItems'
import { SummaryNotice } from './SummaryNotice'
import { Settings } from './Settings'
import { SessionPanel } from './SessionPanel'
import { Related, Sidebar, type Subject } from './Sidebar'
import { UNTAGGED } from './Tags'
import { SyncStatus } from './SyncStatus'
import { Version } from './Version'

type MainTarget =
  | { kind: 'note'; noteId: string }
  | { kind: 'summary'; documentId: string }
  /** The summarizing skill: how the reader wants papers summarized. */
  | { kind: 'skill' }
  | { kind: 'empty' }

interface Buffer {
  /** Which note or summary this text is: the target it was read for. */
  key: string
  text: string
  revision: string | null
}

const keyOf = (target: MainTarget): string =>
  target.kind === 'note'
    ? `note:${target.noteId}`
    : target.kind === 'summary'
      ? `summary:${target.documentId}`
      : target.kind === 'skill'
        ? 'skill:summary'
        : 'empty'

/** Whether what a target names is still in the project. */
function stillThere(project: ProjectState, target: MainTarget): boolean {
  if (target.kind === 'note') {
    return project.notes.some((note) => note.note_id === target.noteId)
  }
  if (target.kind === 'summary') {
    return project.documents.some((document) => document.document_id === target.documentId)
  }
  return target.kind === 'skill'
}

/**
 * Where the reader has been in a session, most recent last: the texts that
 * were open, each with the place it was read to, and the pages of the papers
 * they were taken away from. A link followed is a step that can be taken back.
 */
interface Trail {
  text: { target: MainTarget; at: number }[]
  paper: { documentId: string; page: number }[]
}

/** Further back than this is not somewhere one is still on the way from. */
const TRAIL_LENGTH = 50

const NARROW_QUERY = '(max-width: 1100px)'

/** Events after which the list of conversations is no longer current. */
const CONVERSATION_EVENTS = new Set([
  'run_queued',
  'run_started',
  'done',
  'message_added',
  'conversation_updated',
])

const CHAT_WIDTH_KEY = 'litmark:chat-width'
const CHAT_MIN_WIDTH = 300
const CHAT_DEFAULT_WIDTH = 420

/** The widest the drawer may be dragged: never more than half the window. */
const chatMaxWidth = (): number => Math.max(CHAT_MIN_WIDTH, Math.round(window.innerWidth * 0.5))

function storedChatWidth(): number {
  try {
    const stored = Number(window.localStorage.getItem(CHAT_WIDTH_KEY))
    if (Number.isFinite(stored) && stored >= CHAT_MIN_WIDTH) return stored
  } catch {
    /* storage can be refused; the default stands */
  }
  return CHAT_DEFAULT_WIDTH
}

const SOURCE_SHARE_KEY = 'litmark:source-share'
/** How the text and the paper divide the room between them: the paper's part. */
const SOURCE_DEFAULT_SHARE = 0.51
const SOURCE_MIN_SHARE = 0.3
const SOURCE_MAX_SHARE = 0.75
/**
 * The least the two are given between them, however short of room the window
 * is: a readable line of text and a readable page (see `.body > .main`).
 */
const SPLIT_LEAST = '34ch + 360px'

/**
 * How much of the room a pane takes when the text and the paper are side by
 * side. Its part of what there is, and the same part of the least they are
 * given: so the split is the reader's in a small window too, where each
 * pane's own minimum would otherwise decide it, and the chat and the panel
 * beside them are squeezed no more than they were.
 */
const splitStyle = (part: number): { flexGrow: number; minWidth: string } => ({
  flexGrow: part,
  minWidth: `calc((${SPLIT_LEAST}) * ${part.toFixed(4)})`,
})

function storedSourceShare(): number {
  try {
    const stored = Number(window.localStorage.getItem(SOURCE_SHARE_KEY))
    if (Number.isFinite(stored) && stored >= SOURCE_MIN_SHARE && stored <= SOURCE_MAX_SHARE) {
      return stored
    }
  } catch {
    /* storage can be refused; the default stands */
  }
  return SOURCE_DEFAULT_SHARE
}

/** This window's own storage, where it is let have any. */
function localStore(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** How far down its page a passage is, from 0 to 1: the middle of what marks it. */
function middleOf(reference: ReferenceRecord | null): number | null {
  const rects = (reference?.rects ?? []).filter((rect) => rect.length >= 4)
  if (rects.length === 0) return null
  const top = Math.min(...rects.map((rect) => rect[1]!))
  const bottom = Math.max(...rects.map((rect) => rect[3]!))
  return Math.min(1, Math.max(0, (top + bottom) / 2))
}

/** A paper peeked at without a passage to show in it has no marks. */
const NO_MARKS: PdfMark[] = []

/** Which conversation was open, so a reload comes back to it. */
export function App() {
  const [state, setState] = useState<ProjectState | null>(null)
  const [fatal, setFatal] = useState<string | null>(null)
  const [connected, setConnected] = useState(false)
  const [stream, setStream] = useState<EventStream | null>(null)
  // Bumped when an agent edit lands, so a clean buffer follows the file.
  const [fileTick, setFileTick] = useState(0)
  // Bumped when a run is queued, begins or ends, in any conversation.
  const [runTick, setRunTick] = useState(0)
  // The summary on show, as the server last told of it: where it stands.
  const [summaryInfo, setSummaryInfo] = useState<SummaryRecord | null>(null)
  // The run at that summary, for what hears the run's steps as they come; and
  // a count bumped, a moment after one does, to ask how far it has got.
  const summaryRun = useRef<string | null>(null)
  summaryRun.current = summaryInfo?.run?.run_id ?? null
  const [summaryStep, setSummaryStep] = useState(0)
  const summaryStepTimer = useRef<number | null>(null)
  // The ink on a paper was saved from another window, or came in from git.
  const [inkNews, setInkNews] = useState<InkNews | null>(null)

  const [target, setTarget] = useState<MainTarget>({ kind: 'empty' })
  const [buffer, setBuffer] = useState<Buffer | null>(null)
  const [dirty, setDirty] = useState(false)
  const [selection, setSelection] = useState('')

  const [openDocument, setOpenDocument] = useState<DocumentRecord | null>(null)
  const [highlight, setHighlight] = useState<ReferenceRecord | null>(null)
  const [gotoPage, setGotoPage] = useState<number | null>(null)
  const [pdfSelection, setPdfSelection] = useState<PdfSelection | null>(null)
  const [insertNotice, setInsertNotice] = useState<string | null>(null)
  // Every reference in the open document, so the viewer can show all marks
  // and colour them by where they are cited from.
  const [documentReferences, setDocumentReferences] = useState<ReferenceRecord[]>([])
  const [gotoNonce, setGotoNonce] = useState(0)

  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  // The conversation on show: one of the workspace's own.
  const [conversationId, setConversationId] = useState<string | null>(null)
  // The lines of work in the project, and the one on screen. With none on
  // screen the window is on the page that lists them.
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([])
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  const workspaceRef = useRef<string | null>(null)
  workspaceRef.current = workspaceId
  const workspacesRef = useRef<WorkspaceSummary[]>([])
  workspacesRef.current = workspaces
  // Whether the first of everything has been read: until then there is no
  // telling a project with no workspace from one not yet heard of.
  const [started, setStarted] = useState(false)
  // With no workspace on screen: whether it is the settings that are, at
  // their own address, and not the page of workspaces.
  const [settings, setSettings] = useState(() => window.location.pathname === SETTINGS_ADDRESS)
  // Or the library, at its own: every paper and note to look through, in no
  // workspace. What is looked at there is over it — a paper, a note, and
  // whatever their links lead on to — and work on it is begun in a workspace.
  const [atLibrary, setAtLibrary] = useState(() => window.location.pathname === LIBRARY_ADDRESS)
  const [looks, setLooks] = useState<readonly Peek[]>([])
  const [lookTick, setLookTick] = useState(0)
  // Whether the workspaces it could be opened in are being offered.
  const [placing, setPlacing] = useState(false)
  // Something to open in the workspace being gone to, asked for from the page
  // of workspaces: opened once that workspace is on screen (see `openFromHome`).
  const pendingOpen = useRef<
    { kind: 'skill' } | { kind: 'paper'; id: string } | { kind: 'note'; id: string } | null
  >(null)
  // Conversations that finished a run while another was on screen.
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set())
  const unreadRef = useRef(unread)
  unreadRef.current = unread
  const [context, setContext] = useState<MessageContext>({})
  const [sync, setSync] = useState<SyncState | null>(null)
  const [changes, setChanges] = useState<ChangeRecord[]>([])

  // The library is laid over what is open, which keeps its place underneath.
  const [library, setLibrary] = useState(false)
  // The author whose entry the library is open on: asked for from a paper.
  const [libraryAuthor, setLibraryAuthor] = useState<string | null>(null)
  useEffect(() => {
    // Left, the library is come back to as it is first seen, not on an author.
    if (!library) setLibraryAuthor(null)
  }, [library])
  // The tags the library is narrowed to; a paper must carry all of them.
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  // The open paper's own table of contents, when its PDF carries one.
  const [outline, setOutline] = useState<PdfOutlineItem[]>([])
  // What the note or paper on screen is tied to.
  const [related, setRelated] = useState<{
    key: string
    value: RelatedToNote | RelatedToPaper
  } | null>(null)

  const [showSidebar, setShowSidebar] = useState(true)
  const [showChat, setShowChat] = useState(true)
  const [chatWidth, setChatWidth] = useState(storedChatWidth)
  const [sourceShare, setSourceShare] = useState(storedSourceShare)
  const [showSource, setShowSourcePanel] = useState(true)
  const [sourceTakesOver, setSourceTakesOver] = useState(false)

  // A phone shows one pane at a time. Which one is this window's own business:
  // the same session is open on a wide window too, where there are no tabs.
  const widths = useWidths(NARROW_QUERY)
  // How much is on screen at once (see `seats.ts`): one thing, two panes,
  // three, or all three with the panel at their side. This window's own
  // business, like its widths.
  const [layout, setLayout] = useState<Layout>(() => storedLayout(localStore()))
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const pickLayout = useCallback((next: Layout): void => {
    rememberLayout(localStore(), next)
    setLayout(next)
    // A layout chosen is asked for whole: a pane put away by hand in the one
    // before is not still away in this one.
    setAway(new Set())
  }, [])
  // Uno is focus (see `peeks.ts`): one pane at a time whatever the width of
  // the window, and a link opened over what is being read — a peek — rather
  // than in its place.
  const focus = layout === 'uno'
  const focusRef = useRef(focus)
  focusRef.current = focus
  // On a phone there is one pane in any layout: what is chosen there is only
  // whether a link opens over what is read.
  const toggleFocus = useCallback((): void => {
    pickLayout(layoutRef.current === 'uno' ? 'full' : 'uno')
  }, [pickLayout])
  // The peeks, in the order they were come to: the last is the one on show.
  const [peeks, setPeeks] = useState<readonly Peek[]>([])
  // Bumped with each peek, so a paper already peeked at goes to the new page.
  const [peekTick, setPeekTick] = useState(0)
  // The page the paper peeked at has been read to: where "Open" takes it up.
  const peekPage = useRef<number | null>(null)
  const peekAt = useCallback((next: Peek): void => {
    if (next.kind === 'paper') peekPage.current = next.page
    setPeeks((stack) => peeked(stack, next))
    setPeekTick((tick) => tick + 1)
  }, [])
  // In focus a wide window is laid out as a phone is: one pane, and the bar
  // along the bottom to go between them.
  const phone = widths.phone || focus
  // Duo and Trio seat the panes: two at a time, or three, sharing the width
  // evenly — the one worked in stays, and what is asked for from it takes
  // another seat. Not where there are tabs: a phone, focus.
  const seatCount = phone ? null : seatsIn(layout)
  const duoOn = seatCount !== null
  // The panes in the order they were last worked in, and those put away by hand.
  const [recent, setRecent] = useState<readonly Seat[]>([])
  const [away, setAway] = useState<ReadonlySet<Seat>>(new Set())
  /** A pane is worked in, or asked for: it has a seat, whichever must give one up. */
  const summon = useCallback((seat: Seat): void => {
    setRecent((before) => touched(before, seat))
    setAway((before) => broughtBack(before, seat))
  }, [])
  // In Duo the panel of the session is laid over the panes rather than set
  // beside them: whether it is out.
  const [drawer, setDrawer] = useState(false)
  // Two seats are two readable columns at any width that is not a phone's:
  // the paper does not have to take the text's place.
  const narrow = widths.narrow && !duoOn
  // The tab the reader chose; null until one is, when whichever pane has
  // something in it is shown (see `shownPane`).
  const [phoneTab, setPhoneTabOnly] = useState<PhoneTab | null>(null)
  // Wherever a phone is taken to another tab, a pane is being asked for: in
  // Duo that is what seats it.
  const setPhoneTab = useCallback(
    (tab: PhoneTab | null): void => {
      setPhoneTabOnly(tab)
      if (tab) summon(tab)
    },
    [summon],
  )
  const phoneTabRef = useRef(phoneTab)
  phoneTabRef.current = phoneTab
  // The tab each session was left on, to come back to it there.
  const phoneTabs = useRef(new Map<string, PhoneTab | null>())
  // Which of the two the library was asked for — notes, by a pane that wants
  // a note — when it was asked for one.
  const [libraryKind, setLibraryKind] = useState<LibraryKind | null>(null)
  // When the pane on show came to be the one on show.
  const paneSince = useRef(0)
  // The texts and the papers opened in the session on screen and not closed
  // since: one of each is on show, the rest a press away. Kept with the
  // session, so they are there on any window it is opened in.
  const [openTexts, setOpenTexts] = useState<readonly MainTarget[]>([])
  const [openPapers, setOpenPapers] = useState<readonly string[]>([])
  // Which of the two lists is up, on a phone.
  const [openList, setOpenList] = useState<'text' | 'paper' | null>(null)
  // The panel about what is open, as a sheet over the pane.
  // Asked for from a pane, it is about what is in that pane; over the library,
  // it holds the tags the papers are narrowed by.
  const [aboutFor, setAboutFor] = useState<'text' | 'paper' | 'library' | null>(null)
  // The contents of what is in a pane, let down from its title.
  const [contentsFor, setContentsFor] = useState<'text' | 'paper' | null>(null)
  // The bar along the bottom gets out of the way of the keyboard.
  const typing = useTyping(phone)
  // Conversations with a reply that came in while their chat was not on show.
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set())
  const waitingRef = useRef(waiting)
  waitingRef.current = waiting
  // The conversation whose chat is on show now, if it is.
  const lookingAt = useRef<string | null>(null)

  /**
   * To the paper, where it is not beside the text: it takes over a narrow
   * window, and is the tab shown on a phone.
   */
  const toPaper = useCallback((): void => {
    if (narrow) setSourceTakesOver(true)
    setPhoneTab('paper')
  }, [narrow, setPhoneTab])
  /** And to the text. */
  const toText = useCallback((): void => {
    setSourceTakesOver(false)
    setPhoneTab('text')
  }, [setPhoneTab])

  // Has the text that is open saved now what was typed in it.
  const flushRef = useRef<(() => Promise<void>) | null>(null)
  const revealRef = useRef<((referenceId: string) => RevealResult) | null>(null)
  const gotoHeadingRef = useRef<((headingIndex: number) => void) | null>(null)

  // A workspace keeps its view. What each one had on screen, as this window
  // knows it — ahead of what the server was last told.
  const viewsRef = useRef(new Map<string, SessionView>())
  // What the server was last told of each, so the same thing is not said twice.
  const savedViews = useRef(new Map<string, string>())
  // The view waiting to be told, a moment after it last changed.
  const pendingView = useRef<{ id: string; view: SessionView; json: string; timer: number } | null>(
    null,
  )
  // The session whose view is on screen: until it is, there is nothing to save.
  const restoredFor = useRef<string | null>(null)
  // Whether the library is to be laid over a view that is being restored.
  const pendingLibrary = useRef<boolean | null>(null)
  // The page the paper on show is at.
  const [pdfPage, setPdfPage] = useState<number | null>(null)
  const stateRef = useRef<ProjectState | null>(null)
  stateRef.current = state
  const conversationsRef = useRef<ConversationSummary[]>([])
  conversationsRef.current = conversations
  // A citation to go to once the note that holds it has opened.
  const pendingReveal = useRef<string | null>(null)
  // The note just created, which opens ready to be written in.
  const startEditing = useRef<string | null>(null)
  // Notes deleted from this window, whose open editor may still try to save.
  const deletedNotes = useRef<Set<string>>(new Set())
  const docKey = keyOf(target)
  const docKeyRef = useRef(docKey)
  docKeyRef.current = docKey

  /**
   * Text read for one note must not land in another. A read can come back
   * after the reader has moved on; put there, it would show one note under
   * another's name — and be saved into it at the next keystroke.
   */
  const placeBuffer = useCallback((key: string, text: string, revision: string | null): void => {
    if (docKeyRef.current === key) setBuffer({ key, text, revision })
  }, [])
  const conversationRef = useRef<string | null>(null)
  const refreshTimer = useRef<number | null>(null)
  conversationRef.current = conversationId

  // The way back, for each session. Kept by this window only: it is where
  // this reader has just been, not part of what the session is.
  const trails = useRef(new Map<string, Trail>())
  const [, redrawTrail] = useState(0)
  const trailOf = useCallback((id: string): Trail => {
    let trail = trails.current.get(id)
    if (!trail) {
      trail = { text: [], paper: [] }
      trails.current.set(id, trail)
    }
    return trail
  }, [])
  // How far each text on screen has been read: the position at the top of the view.
  const textPlaces = useRef(new Map<string, number>())
  // A step back is not itself somewhere to go back from.
  const steppingBack = useRef(false)
  const lastShown = useRef<{ session: string | null; target: MainTarget } | null>(null)
  const openDocumentRef = useRef<DocumentRecord | null>(null)
  openDocumentRef.current = openDocument
  const pdfPageRef = useRef<number | null>(null)
  pdfPageRef.current = pdfPage

  // Whatever takes the place of a text — a link in it, the panel, the chat —
  // leaves that text behind as somewhere to come back to.
  useEffect(() => {
    const last = lastShown.current
    lastShown.current = { session: workspaceId, target }
    const back = steppingBack.current
    steppingBack.current = false
    const leaving = last ? keyOf(last.target) : null
    if (leaving === docKey) return
    // A text newly opened is at its first line; one come back to is where it was left.
    if (!back) textPlaces.current.set(docKey, 0)
    // A session come to has its own trail; nothing was left to get there.
    if (back || !last || !workspaceId || last.session !== workspaceId) return
    if (leaving === null || last.target.kind === 'empty') return
    const trail = trailOf(workspaceId).text
    trail.push({ target: last.target, at: textPlaces.current.get(leaving) ?? 0 })
    if (trail.length > TRAIL_LENGTH) trail.shift()
    redrawTrail((tick) => tick + 1)
  }, [docKey, workspaceId])

  /** Back to the text that was open before this one, where it was left. */
  const stepBackText = useCallback((): void => {
    const id = workspaceRef.current
    const project = stateRef.current
    if (!id || !project) return
    const trail = trailOf(id).text
    while (trail.length > 0) {
      const place = trail.pop()!
      const key = keyOf(place.target)
      // Deleted since, or where the reader already is: further back, then.
      if (key === docKeyRef.current || !stillThere(project, place.target)) continue
      steppingBack.current = true
      textPlaces.current.set(key, place.at)
      setTarget(place.target)
      toText()
      break
    }
    redrawTrail((tick) => tick + 1)
  }, [trailOf, toText])

  /**
   * The page on show is about to be left for another — a citation opened, an
   * entry of the contents, another paper: it is kept as somewhere to return to.
   */
  const leavePage = useCallback((): void => {
    const id = workspaceRef.current
    const documentId = openDocumentRef.current?.document_id
    if (!id || !documentId) return
    const trail = trailOf(id).paper
    const page = pdfPageRef.current ?? 1
    const top = trail[trail.length - 1]
    if (top && top.documentId === documentId && top.page === page) return
    trail.push({ documentId, page })
    if (trail.length > TRAIL_LENGTH) trail.shift()
    redrawTrail((tick) => tick + 1)
  }, [trailOf])

  /** Back to the page, and the paper, the reader was taken away from. */
  const stepBackPaper = useCallback((): void => {
    const id = workspaceRef.current
    const project = stateRef.current
    if (!id || !project) return
    const trail = trailOf(id).paper
    const here = openDocumentRef.current?.document_id ?? null
    while (trail.length > 0) {
      const place = trail.pop()!
      const paper = project.documents.find((item) => item.document_id === place.documentId)
      if (!paper || (place.documentId === here && place.page === pdfPageRef.current)) continue
      setOpenDocument(paper)
      // A passage picked out in one paper means nothing in another.
      if (place.documentId !== here) setHighlight(null)
      setGotoPage(place.page)
      setGotoNonce((value) => value + 1)
      break
    }
    redrawTrail((tick) => tick + 1)
  }, [trailOf])

  // -------------------------------------------------------------- loading

  const refreshState = useCallback(async (): Promise<ProjectState | null> => {
    try {
      const next = await api.state()
      setState(next)
      return next
    } catch (error) {
      setFatal(error instanceof Error ? error.message : 'The project could not be loaded.')
      return null
    }
  }, [])

  const refreshConversations = useCallback(async (): Promise<ConversationSummary[]> => {
    try {
      const { conversations: next } = await api.listConversations()
      setConversations(next)
      return next
    } catch {
      return [] // The list catches up on the next event.
    }
  }, [])

  const refreshWorkspaces = useCallback(async (): Promise<WorkspaceSummary[]> => {
    try {
      const { workspaces: next } = await api.listWorkspaces()
      setWorkspaces(next)
      workspacesRef.current = next
      return next
    } catch {
      return workspacesRef.current // The list catches up on the next event.
    }
  }, [])

  const refreshSync = useCallback(async (): Promise<void> => {
    try {
      setSync(await api.syncStatus())
    } catch {
      /* the indicator catches up on the next round */
    }
  }, [])

  /** Tell the server now what is on screen, rather than in a moment. */
  const flushView = useCallback((): void => {
    const pending = pendingView.current
    if (!pending) return
    window.clearTimeout(pending.timer)
    pendingView.current = null
    savedViews.current.set(pending.id, pending.json)
    api.saveWorkspaceView(pending.id, pending.view).then(
      () => {
        // The list this window holds learns it too: its card says what it holds.
        setWorkspaces((known) =>
          known.map((workspace) =>
            workspace.workspace_id === pending.id ? { ...workspace, view: pending.view } : workspace,
          ),
        )
      },
      () => {
        // Not told after all: say it again the next time the view changes.
        savedViews.current.delete(pending.id)
      },
    )
  }, [])

  /**
   * Put on screen what a workspace last had there: the note or paper, the
   * page, what was attached, the tags its papers were narrowed by. What is no
   * longer in the project is simply not opened. Says what it was.
   */
  const restoreView = useCallback(
    (id: string, project: ProjectState, known: WorkspaceSummary[]): SessionView => {
      const view =
        viewsRef.current.get(id) ??
        readView(known.find((workspace) => workspace.workspace_id === id)?.view)
      const has = (documentId: string): boolean =>
        project.documents.some((document) => document.document_id === documentId)
      let next: MainTarget = view.target
      if (next.kind === 'note') {
        const noteId = next.noteId
        if (!project.notes.some((note) => note.note_id === noteId)) next = { kind: 'empty' }
      } else if (next.kind === 'summary' && !has(next.documentId)) {
        next = { kind: 'empty' }
      }
      const paper = view.documentId
        ? (project.documents.find((document) => document.document_id === view.documentId) ?? null)
        : null
      // Where something is opened from is not somewhere to come back to: a
      // workspace is come back to at the work. With nothing open in it, there
      // is nothing to come back to but that — and it can be put away.
      pendingLibrary.current = next.kind === 'empty' && paper === null
      setSelectedTags([...view.tags])
      setOpenTexts(view.texts.filter((text) => stillThere(project, text)))
      setOpenPapers(view.papers.filter(has))
      setTarget({ ...next })
      setOpenDocument(paper)
      setHighlight(null)
      setPdfSelection(null)
      setGotoPage(paper ? (view.page ?? 1) : null)
      setGotoNonce((value) => value + 1)
      setPdfPage(paper ? (view.page ?? 1) : null)
      setSourceTakesOver(false)
      setContext({ document_ids: view.attached.filter(has) })
      restoredFor.current = id
      return view
    },
    [],
  )

  /** The conversation on show, of the workspace's own: its transcript, and nothing else, changes. */
  const selectConversation = useCallback((id: string): void => {
    setConversationId(id)
    setUnread((current) => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }, [])

  /**
   * Go to a workspace: what it had on screen is put back, and the conversation
   * that was on show in it. `wanted` is a conversation of its own to show
   * instead — one an old address named.
   */
  const openWorkspace = useCallback(
    (id: string, address: 'push' | 'replace' | 'keep' = 'push', wanted: string | null = null): void => {
      const leaving = workspaceRef.current
      if (id !== leaving) {
        // What the workspace being left had on screen is told before it is left.
        flushView()
        // On a phone a workspace comes back on the tab it was left on — or on
        // the chat, when a conversation of its has answered since.
        if (leaving) phoneTabs.current.set(leaving, phoneTabRef.current)
        const own = conversationsOf(conversationsRef.current, id)
        const answered = own.some(
          (c) => unreadRef.current.has(c.conversation_id) || waitingRef.current.has(c.conversation_id),
        )
        if (answered) setPhoneTab('chat')
        else setPhoneTab(phoneTabs.current.get(id) ?? null)
        setSettings(false)
        setAtLibrary(false)
        setLooks([])
        setWorkspaceId(id)
        workspaceRef.current = id
        const view = stateRef.current
          ? restoreView(id, stateRef.current, workspacesRef.current)
          : readView(workspacesRef.current.find((w) => w.workspace_id === id)?.view)
        const chat = conversationToShow(conversationsRef.current, id, wanted ?? view.conversation)
        if (chat) selectConversation(chat)
        else {
          // A workspace with no conversation left in it is given one to begin in.
          setConversationId(null)
          void api.createConversation(id).then(
            async (made) => {
              await refreshConversations()
              if (workspaceRef.current === id) selectConversation(made.conversation_id)
            },
            () => undefined,
          )
        }
      }
      if (address !== 'keep' && workspaceInAddress(window.location.pathname) !== id) {
        // Each workspace has an address, so one can be kept in a window of its own.
        if (address === 'replace') window.history.replaceState(null, '', addressOf(id))
        else window.history.pushState(null, '', addressOf(id))
      }
      // Going to a workspace that was put away brings it back among the others.
      if (workspacesRef.current.find((w) => w.workspace_id === id)?.closed) {
        void api.setWorkspaceClosed(id, false).then(
          () => refreshWorkspaces(),
          () => undefined,
        )
      }
    },
    [flushView, restoreView, selectConversation, refreshConversations, refreshWorkspaces],
  )

  /** Back to the page of workspaces. The one left is as it was, to come back to. */
  const goHome = useCallback(
    (address: 'push' | 'keep' = 'push'): void => {
      const leaving = workspaceRef.current
      flushView()
      if (leaving) phoneTabs.current.set(leaving, phoneTabRef.current)
      restoredFor.current = null
      setSettings(false)
      setAtLibrary(false)
      setLooks([])
      setWorkspaceId(null)
      workspaceRef.current = null
      setConversationId(null)
      setLibrary(false)
      setPeeks([])
      if (address === 'push' && window.location.pathname !== HOME_ADDRESS) {
        window.history.pushState(null, '', HOME_ADDRESS)
      }
      // What happened in the workspaces while one was on screen is on their cards.
      void refreshWorkspaces()
    },
    [flushView, refreshWorkspaces],
  )

  useEffect(() => {
    let source: EventStream | null = null
    void (async () => {
      const next = await refreshState()
      if (!next) return

      setConversations(next.conversations)
      conversationsRef.current = next.conversations
      let known = next.workspaces ?? []
      setWorkspaces(known)
      workspacesRef.current = known
      stateRef.current = next
      // The workspace the address names. An address from before there were
      // workspaces names a conversation: it leads to the workspace that is in.
      const addressed = workspaceInAddress(window.location.pathname)
      const old = sessionInAddress(window.location.pathname)
      // A paper the address asks to have opened there: where the page a
      // paper is added from sends the reader on to. Asked once — the address
      // is the workspace's alone from here, so a reload opens nothing again.
      const asked = paperInAddress(window.location.search)
      const wanted =
        asked && next.documents.some((document) => document.document_id === asked) ? asked : null
      if (window.location.search) {
        window.history.replaceState(null, '', window.location.pathname)
      }
      const viaOld = old
        ? next.conversations.find((c) => c.conversation_id === old && c.kind === 'chat')
        : undefined
      const opening =
        known.find((w) => w.workspace_id === addressed)?.workspace_id ??
        known.find((w) => w.workspace_id === viaOld?.workspace_id)?.workspace_id ??
        null
      // Opened once the workspace is on screen (see `pendingOpen`).
      if (wanted && (opening || !addressed)) pendingOpen.current = { kind: 'paper', id: wanted }
      if (opening) {
        openWorkspace(opening, 'replace', viaOld?.conversation_id ?? null)
      } else if (
        // Not for someone who came to look through the library: that is in no workspace.
        (known.length === 0 && window.location.pathname !== LIBRARY_ADDRESS) ||
        (wanted && !addressed)
      ) {
        // A project nobody has worked in yet: there is nothing to list, so
        // the first workspace is made, and the window is in it. So too for a
        // paper asked to be opened in a new workspace.
        try {
          const made = await api.createWorkspace()
          known = [made.workspace, ...known]
          setWorkspaces(known)
          workspacesRef.current = known
          conversationsRef.current = [...next.conversations, made.conversation]
          setConversations(conversationsRef.current)
          openWorkspace(made.workspace.workspace_id, 'replace')
        } catch {
          /* the page of workspaces says there is none, and has the way to make one */
          pendingOpen.current = null
        }
      } else if (
        window.location.pathname !== HOME_ADDRESS &&
        window.location.pathname !== SETTINGS_ADDRESS &&
        window.location.pathname !== LIBRARY_ADDRESS
      ) {
        // An address that names nothing any more: the page of workspaces.
        window.history.replaceState(null, '', HOME_ADDRESS)
      }
      setStarted(true)
      void api.changes().then((payload) => setChanges(payload.changes))
      void refreshSync()

      source = new EventStream(setConnected)
      source.subscribe((event: ServerEvent) => {
        if (
          event.type === 'document_updated' ||
          event.type === 'author_updated' ||
          event.type === 'job_updated' ||
          event.type === 'settings_updated'
        ) {
          void refreshState()
        }
        if (event.type === 'document_updated' || event.type === 'author_updated') {
          // A paper sent or relabelled from elsewhere is in the record of edits.
          void api.changes().then((payload) => setChanges(payload.changes))
        }
        if (
          (event.type === 'tool_composing' ||
            event.type === 'tool_started' ||
            event.type === 'tool_finished') &&
          event.run_id !== null &&
          event.run_id === summaryRun.current &&
          summaryStepTimer.current === null
        ) {
          // A step of the run writing the summary on show: how far it has got
          // is asked again, once for the several steps that come together.
          summaryStepTimer.current = window.setTimeout(() => {
            summaryStepTimer.current = null
            setSummaryStep((count) => count + 1)
          }, 400)
        }
        if (event.type === 'ink_updated' && typeof event.document_id === 'string') {
          const { document_id: documentId, revision } = event
          setInkNews((before) => ({
            documentId,
            revision: typeof revision === 'string' ? revision : null,
            tick: (before?.tick ?? 0) + 1,
          }))
        }
        if (event.type === 'file_changed') {
          void refreshState()
          void api.changes().then((payload) => setChanges(payload.changes))
          setFileTick((tick) => tick + 1)
        }
        if (event.type === 'sync_updated') {
          setSync(event.status as SyncState)
          // The remote had news: notes and papers may have changed under us.
          if (Array.isArray(event.pulled) && event.pulled.length > 0) {
            if (event.pulled.some((path) => /^documents\/[^/]+\/ink\.json$/.test(String(path)))) {
              setInkNews((before) => ({
                documentId: null,
                revision: null,
                tick: (before?.tick ?? 0) + 1,
              }))
            }
            void refreshState()
            void api.changes().then((payload) => setChanges(payload.changes))
            setFileTick((tick) => tick + 1)
          }
        }
        if (CONVERSATION_EVENTS.has(event.type)) {
          // A run's events come in bursts; one read of the list covers them.
          if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current)
          refreshTimer.current = window.setTimeout(() => void refreshConversations(), 150)
        }
        if (event.type === 'workspace_updated') void refreshWorkspaces()
        // A run was queued, begun or ended: where a summary on show stands may have moved.
        if (event.type === 'run_queued' || event.type === 'run_started' || event.type === 'done') {
          setRunTick((tick) => tick + 1)
        }
        const finished = event.conversation_id
        if (event.type === 'done' && finished && finished !== conversationRef.current) {
          setUnread((current) => new Set(current).add(finished))
        }
        if (event.type === 'done' && finished) {
          setWaiting((current) => afterReply(current, finished, lookingAt.current))
        }
      })
      source.start(next.latest_seq)
      setStream(source)
    })()

    return () => {
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current)
      source?.close()
    }
  }, [refreshState, refreshConversations, refreshWorkspaces, refreshSync, openWorkspace])

  // What is waiting to be saved changes as the user types; ask now and then.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshSync()
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [refreshSync])

  // Load the buffer for whatever the main area is showing.
  useEffect(() => {
    const key = keyOf(target)
    // A different buffer starts clean, whatever the one before it was.
    setDirty(false)
    if (startEditing.current !== key) startEditing.current = null
    void (async () => {
      try {
        if (target.kind === 'note') {
          const note = await api.readNote(target.noteId)
          placeBuffer(key, note.text, note.revision)
        } else if (target.kind === 'summary') {
          const summary = await api.summary(target.documentId)
          placeBuffer(key, summary.text ?? '', summary.revision)
        } else if (target.kind === 'skill') {
          const skill = await api.skill()
          placeBuffer(key, skill.text, skill.revision)
        } else {
          setBuffer(null)
        }
      } catch (error) {
        setInsertNotice(
          error instanceof ApiError ? error.body.message : 'That could not be opened.',
        )
        // Gone — deleted here, or from somewhere else: nothing to wait for.
        if (error instanceof ApiError && error.status === 404 && docKeyRef.current === key) {
          setTarget({ kind: 'empty' })
          void refreshState()
        }
      }
    })()
  }, [target, placeBuffer])

  // Keep the note context chip in step with what is being edited.
  useEffect(() => {
    setContext((current) => ({
      ...current,
      note_id: target.kind === 'note' ? target.noteId : null,
      note_revision: target.kind === 'note' ? (buffer?.revision ?? null) : null,
    }))
  }, [target, buffer?.revision])

  // What is selected in the text, and which text that is.
  const selectionIn = useMemo<SelectionIn | null>(
    () =>
      target.kind === 'note'
        ? { kind: 'note', id: target.noteId }
        : target.kind === 'summary'
          ? { kind: 'summary', id: target.documentId }
          : null,
    [docKey],
  )
  useEffect(() => {
    setContext((current) => ({
      ...current,
      selection: selection || null,
      selection_in: selection ? selectionIn : null,
    }))
  }, [selection, selectionIn])

  const contextRef = useRef(context)
  contextRef.current = context

  /** What can be asked about in a pane: the passage selected there. */
  const passageIn = useCallback(
    (pane: AskPane): Passage | null => {
      if (pane === 'text') return selection.trim() ? { quote: selection, in: selectionIn } : null
      if (!pdfSelection) return null
      return {
        quote: pdfSelection.quote,
        in: { kind: 'paper', id: pdfSelection.documentId, page: pdfSelection.pageNumber },
        paper: pdfSelection,
      }
    },
    [selection, selectionIn, pdfSelection],
  )

  /**
   * Ask about a passage, from where it is: a turn in the session on screen,
   * sent with everything a message from the chat is sent with, and the passage
   * in place of whatever else was selected.
   */
  const askAbout = useCallback(async (prompt: string, passage: Passage): Promise<boolean> => {
    const id = conversationRef.current
    if (!id) return false
    const base = contextRef.current
    const papers = base.document_ids ?? []
    // The paper a passage is from is one the agent is to start from.
    const from = passage.in?.kind === 'paper' ? passage.in.id : null
    try {
      await api.sendMessage(id, prompt, {
        ...base,
        selection: passage.quote,
        selection_in: passage.in,
        document_ids: from && !papers.includes(from) ? [...papers, from] : papers,
      })
    } catch (error) {
      setInsertNotice(
        error instanceof ApiError ? error.body.message : 'The request could not be sent.',
      )
      return false
    }
    // The answer is read in the chat: brought out if it was put away, and in
    // Duo seated beside the passage.
    setShowChat(true)
    summon('chat')
    // In focus the answer is read over the passage, which stays where it is.
    if (focusRef.current) peekAt({ kind: 'chat' })
    else if (AFTER_ASK === 'chat') setPhoneTab('chat')
    return true
  }, [peekAt, summon, setPhoneTab])

  const reloadReferences = useCallback(async (): Promise<void> => {
    if (!openDocument) {
      setDocumentReferences([])
      return
    }
    try {
      const payload = await api.listReferences(openDocument.document_id)
      setDocumentReferences(payload.references)
    } catch {
      setDocumentReferences([])
    }
  }, [openDocument?.document_id])

  useEffect(() => {
    void reloadReferences()
  }, [reloadReferences])

  // Citing notes change as the user types, so refresh when the buffer is saved.
  useEffect(() => {
    if (buffer?.revision) void reloadReferences()
  }, [buffer?.revision, reloadReferences])

  const reloadBuffer = useCallback(async (): Promise<void> => {
    const key = keyOf(target)
    try {
      if (target.kind === 'note') {
        const note = await api.readNote(target.noteId)
        placeBuffer(key, note.text, note.revision)
      } else if (target.kind === 'summary') {
        const summary = await api.summary(target.documentId)
        placeBuffer(key, summary.text ?? '', summary.revision)
      } else if (target.kind === 'skill') {
        // The agent learned something while it was open: show what it wrote.
        const skill = await api.skill()
        placeBuffer(key, skill.text, skill.revision)
      }
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error
      // The note on screen was deleted from somewhere else.
      if (docKeyRef.current === key) {
        setTarget({ kind: 'empty' })
        setInsertNotice('The note that was open has been deleted.')
      }
    }
  }, [target, placeBuffer])

  // A clean buffer follows an agent's edit; a dirty one is left alone and the
  // editor surfaces a conflict if the user then saves.
  useEffect(() => {
    if (fileTick > 0 && !dirty) void reloadBuffer()
  }, [fileTick])

  // Where the summary on show stands — its text being read, a summary waiting
  // its turn, one being written, and by which run — asked again whenever
  // something that could move it has happened: a run begun or ended, a file
  // written, the paper's own record changed.
  const summaryOnShow = target.kind === 'summary' ? target.documentId : null
  const summarizedPaper = summaryOnShow
    ? state?.documents.find((document) => document.document_id === summaryOnShow)
    : undefined
  useEffect(() => {
    if (!summaryOnShow) {
      setSummaryInfo(null)
      return
    }
    let gone = false
    api.summary(summaryOnShow).then(
      (found) => {
        if (!gone) setSummaryInfo(found)
      },
      () => undefined,
    )
    return () => {
      gone = true
    }
  }, [
    summaryOnShow,
    fileTick,
    runTick,
    summaryStep,
    summarizedPaper?.summary.status,
    summarizedPaper?.extraction.status,
  ])

  /**
   * A new conversation in the workspace on screen. One in which nothing has
   * been asked is as good as a new one: go there instead of leaving a trail
   * of them.
   */
  const newConversation = useCallback(async (): Promise<void> => {
    const workspace = workspaceRef.current
    if (!workspace) return
    const blank = conversationsOf(conversationsRef.current, workspace).find(
      (conversation) => conversation.turn_count === 0,
    )
    const id = blank?.conversation_id ?? (await api.createConversation(workspace)).conversation_id
    await refreshConversations()
    if (workspaceRef.current === workspace) selectConversation(id)
  }, [refreshConversations, selectConversation])

  const renameConversation = useCallback(
    async (id: string, title: string): Promise<void> => {
      await api.renameConversation(id, title)
      await refreshConversations()
    },
    [refreshConversations],
  )

  const deleteConversation = useCallback(
    async (id: string): Promise<void> => {
      await api.deleteConversation(id)
      const left = await refreshConversations()
      const workspace = workspaceRef.current
      if (id !== conversationRef.current || !workspace) return
      // Somewhere to be instead: another of the workspace's, or a new one.
      const next =
        conversationToShow(left, workspace, null) ??
        (await api.createConversation(workspace)).conversation_id
      if (!left.some((c) => c.conversation_id === next)) await refreshConversations()
      if (workspaceRef.current === workspace) selectConversation(next)
    },
    [refreshConversations, selectConversation],
  )

  /** Bring a conversation over from another workspace, or from none: it is this one's now. */
  const importConversation = useCallback(
    async (id: string): Promise<void> => {
      const workspace = workspaceRef.current
      if (!workspace) return
      await api.moveConversation(id, workspace)
      await refreshConversations()
      if (workspaceRef.current === workspace) selectConversation(id)
    },
    [refreshConversations, selectConversation],
  )

  /** A new workspace, and the window in it. */
  const newWorkspace = useCallback(async (): Promise<void> => {
    const made = await api.createWorkspace()
    conversationsRef.current = [...conversationsRef.current, made.conversation]
    setConversations(conversationsRef.current)
    workspacesRef.current = [made.workspace, ...workspacesRef.current]
    setWorkspaces(workspacesRef.current)
    openWorkspace(made.workspace.workspace_id)
  }, [openWorkspace])

  const renameWorkspace = useCallback(
    async (id: string, title: string): Promise<void> => {
      await api.renameWorkspace(id, title)
      await refreshWorkspaces()
    },
    [refreshWorkspaces],
  )

  /** Put a workspace away, or bring it back. Nothing of it is deleted. */
  const putAwayWorkspace = useCallback(
    async (id: string, away: boolean): Promise<void> => {
      try {
        await api.setWorkspaceClosed(id, away)
      } finally {
        await refreshWorkspaces()
      }
    },
    [refreshWorkspaces],
  )

  /** Forget a workspace. Its conversations are kept, in no workspace. */
  const deleteWorkspace = useCallback(
    async (id: string): Promise<void> => {
      await api.deleteWorkspace(id)
      viewsRef.current.delete(id)
      await Promise.all([refreshWorkspaces(), refreshConversations()])
      if (id === workspaceRef.current) goHome()
    },
    [refreshWorkspaces, refreshConversations, goHome],
  )

  // ------------------------------------------------------------- actions

  const save = useCallback(
    async (text: string, expectedRevision: string | null) => {
      if (target.kind === 'note') {
        // The last keystrokes in a note that was then deleted have nowhere to go.
        if (deletedNotes.current.has(target.noteId)) return { revision: expectedRevision ?? '' }
        const note = await api.saveNote(target.noteId, text, expectedRevision)
        placeBuffer(keyOf(target), note.text, note.revision)
        // A save that lands after the note was left says nothing about the
        // one now open.
        if (keyOf(target) === docKeyRef.current) setDirty(false)
        void refreshState()
        return { revision: note.revision }
      }
      if (target.kind === 'summary') {
        const result = await api.saveSummary(target.documentId, text, expectedRevision)
        placeBuffer(keyOf(target), text, result.revision)
        if (keyOf(target) === docKeyRef.current) setDirty(false)
        void refreshState()
        return { revision: result.revision }
      }
      if (target.kind === 'skill') {
        const skill = await api.saveSkill(text, expectedRevision)
        placeBuffer(keyOf(target), skill.text, skill.revision)
        if (keyOf(target) === docKeyRef.current) setDirty(false)
        return { revision: skill.revision }
      }
      throw new Error('Nothing is open to save.')
    },
    [target, refreshState, placeBuffer],
  )

  /**
   * Open the passage a citation names. In focus it is peeked at, over what is
   * being read; `go` is for going there all the same — from the peek itself.
   */
  const openSource = useCallback(
    async (referenceId: string, go = false): Promise<void> => {
      try {
        const reference = await api.getReference(referenceId)
        if (focusRef.current && !go) {
          if (reference.missing_source) {
            setInsertNotice(
              reference.message ??
                'The cited document is no longer in this project. The reference was kept.',
            )
            return
          }
          peekAt({
            kind: 'paper',
            documentId: reference.document_id,
            page: reference.page_number,
            reference,
          })
          return
        }
        leavePage()
        setHighlight(reference)
        setGotoPage(reference.page_number)
        setGotoNonce((value) => value + 1)
        setShowSourcePanel(true)
        toPaper()
        setContext((current) => ({
          ...current,
          reference_id: reference.reference_id,
          page_number: reference.page_number,
        }))
        if (reference.missing_source) {
          setInsertNotice(
            reference.message ??
              'The cited document is no longer in this project. The reference was kept.',
          )
          return
        }
        const document =
          state?.documents.find((item) => item.document_id === reference.document_id) ??
          (await api.getDocument(reference.document_id))
        setOpenDocument(document)
      } catch (error) {
        setInsertNotice(
          error instanceof ApiError
            ? error.body.message
            : 'That source could not be opened.',
        )
      }
    },
    [state?.documents, toPaper, leavePage, peekAt],
  )

  /**
   * Open a note, a summary or the skill. In focus it is peeked at; `go` is
   * for going there all the same — from the library, from the peek itself.
   * `referenceId` is a citation to show in it.
   */
  const openText = useCallback(
    (next: MainTarget, go = false, referenceId: string | null = null): void => {
      if (next.kind === 'empty') return
      if (focusRef.current && !go) {
        peekAt({ kind: 'text', target: next, referenceId })
        return
      }
      if (referenceId && keyOf(next) === docKeyRef.current) {
        // Already the text that is open: only the place in it changes.
        revealRef.current?.(referenceId)
        setLibrary(false)
        toText()
        return
      }
      if (referenceId) pendingReveal.current = referenceId
      setTarget({ ...next })
      toText()
    },
    [peekAt, toText],
  )

  /**
   * Open something asked for from the page of workspaces, or from the
   * settings: a paper or a note found there, or the summarizing skill. It is
   * read in a workspace and those pages are in none, so it is opened in the
   * one named — or, with none named, in a new one — as what is on show there.
   *
   * Not at once: the workspace is gone to first, and what was asked for is
   * opened once it is on screen (the effect below), when what the workspace
   * itself had open has been put back and can be stepped back to.
   */
  const openFromHome = useCallback(
    (what: NonNullable<typeof pendingOpen.current>, workspace: string | null): void => {
      pendingOpen.current = what
      if (workspace) {
        openWorkspace(workspace)
        return
      }
      newWorkspace().catch((error: unknown) => {
        pendingOpen.current = null
        setInsertNotice(error instanceof Error ? error.message : String(error))
      })
    },
    [openWorkspace, newWorkspace],
  )

  /** The settings: a page of their own, in no workspace. */
  const goSettings = useCallback((): void => {
    if (workspaceRef.current) goHome('keep')
    setAtLibrary(false)
    setLooks([])
    setSettings(true)
    if (window.location.pathname !== SETTINGS_ADDRESS) {
      window.history.pushState(null, '', SETTINGS_ADDRESS)
    }
  }, [goHome])

  /** The library by itself: a page of its own, in no workspace. */
  const goLibrary = useCallback((): void => {
    if (workspaceRef.current) goHome('keep')
    setSettings(false)
    setAtLibrary(true)
    if (window.location.pathname !== LIBRARY_ADDRESS) {
      window.history.pushState(null, '', LIBRARY_ADDRESS)
    }
  }, [goHome])

  /** Look at something there: over the library, which stays where it is under it. */
  const lookAt = useCallback((next: Peek, from: 'library' | 'link' = 'link'): void => {
    // Chosen from the library, it is looked at by itself; come to by a link
    // in what is being looked at, it can be stepped back from.
    setLooks((stack) => (from === 'library' ? [next] : peeked(stack, next)))
    setLookTick((tick) => tick + 1)
    setPlacing(false)
  }, [])

  /**
   * Keep what the reader said of a passage of a paper. It goes into the
   * paper's summary, under Comments, with a reference to the passage — so the
   * passage is marked on the page like any that is cited.
   */
  const commentOn = useCallback(
    async (comment: string, passage: Passage): Promise<boolean> => {
      const paper = passage.paper
      if (!paper) return false
      try {
        // The summary may be the text that is open, with something just typed
        // in it: that is saved first, for the comment to be added to.
        if (target.kind === 'summary' && target.documentId === paper.documentId) {
          await flushRef.current?.()
        }
        const kept = await api.addComment(paper.documentId, {
          page_number: paper.pageNumber,
          quote: paper.quote,
          prefix: paper.prefix,
          suffix: paper.suffix,
          text: comment,
        })
        // The passage is shown as the one just written on. The summary, if
        // it is open, reads itself again when told the file has changed.
        setHighlight(kept.reference)
        setPdfSelection(null)
        void reloadReferences()
        // Said only when it did not go as asked: the mark is the word that it did.
        setInsertNotice(kept.message)
        return true
      } catch (error) {
        setInsertNotice(
          error instanceof ApiError ? error.body.message : 'That comment could not be kept.',
        )
        return false
      }
    },
    [target, reloadReferences],
  )

  /** Mark a passage of a paper, and let go of it: it is marked, not selected. */
  const highlightPassage = useCallback((passage: Passage): void => {
    passage.paper?.highlight?.()
    window.getSelection()?.removeAllRanges()
    setPdfSelection(null)
  }, [])

  const deleteNote = useCallback(
    async (noteId: string): Promise<void> => {
      try {
        deletedNotes.current.add(noteId)
        await api.deleteNote(noteId)
      } catch (error) {
        deletedNotes.current.delete(noteId)
        setInsertNotice(
          error instanceof ApiError ? error.body.message : 'The note could not be deleted.',
        )
        return
      }
      if (docKeyRef.current === `note:${noteId}`) {
        setTarget({ kind: 'empty' })
        // On a phone: to whatever is left — the paper, or the library.
        setPhoneTab(null)
      }
      await refreshState()
      setChanges((await api.changes()).changes)
    },
    [refreshState],
  )

  const createNote = useCallback(async (): Promise<void> => {
    const note = await api.createNote('Untitled note')
    // A new note may take the name of one deleted before.
    deletedNotes.current.delete(note.note_id)
    await refreshState()
    startEditing.current = `note:${note.note_id}`
    setTarget({ kind: 'note', noteId: note.note_id })
    setPhoneTab('text')
  }, [refreshState])

  const importFiles = useCallback(
    async (files: File[], tags: string[] = []): Promise<void> => {
      const pdfs = files.filter(
        (file) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'),
      )
      if (pdfs.length === 0) {
        setInsertNotice('Only PDF import is supported in this version.')
        return
      }
      let result: Awaited<ReturnType<typeof api.uploadDocuments>>
      try {
        result = await api.uploadDocuments(pdfs, tags)
      } catch (error) {
        setInsertNotice(
          error instanceof ApiError ? error.body.message : 'The papers could not be imported.',
        )
        return
      }
      await refreshState()
      const messages: string[] = []
      for (const item of result.imported) {
        if (item.duplicate) {
          messages.push(`${item.document.display_title} was already imported.`)
        }
      }
      for (const failure of result.errors) {
        messages.push(`${failure.filename}: ${failure.message}`)
      }
      setInsertNotice(messages.length > 0 ? messages.join(' ') : null)
    },
    [refreshState],
  )

  /** A change of tags: do it, show the result, and say why if it was refused. */
  const changeTags = useCallback(
    async (change: () => Promise<unknown>): Promise<void> => {
      try {
        await change()
        await refreshState()
      } catch (error) {
        setInsertNotice(
          error instanceof ApiError ? error.body.message : 'The tags could not be changed.',
        )
      }
    },
    [refreshState],
  )

  const openDocumentById = useCallback(
    (documentId: string): void => {
      const document = state?.documents.find((item) => item.document_id === documentId)
      if (!document) return
      leavePage()
      setOpenDocument(document)
      setHighlight(null)
      setGotoPage(1)
      setGotoNonce((value) => value + 1)
      setShowSourcePanel(true)
      toPaper()
      setContext((current) => ({
        ...current,
        document_ids: Array.from(new Set([...(current.document_ids ?? []), documentId])),
      }))
    },
    [state?.documents, toPaper, leavePage],
  )

  /** Drag the drawer's edge to trade room between the chat and the page. */
  const resizeChat = useCallback((event: PointerEvent): void => {
    const handle = event.currentTarget as HTMLElement
    handle.setPointerCapture(event.pointerId)
    let width = 0
    const onMove = (move: PointerEvent): void => {
      // The drawer sits against the right edge of the window.
      width = Math.min(chatMaxWidth(), Math.max(CHAT_MIN_WIDTH, window.innerWidth - move.clientX))
      setChatWidth(width)
    }
    const onUp = (): void => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
      if (width > 0) {
        try {
          window.localStorage.setItem(CHAT_WIDTH_KEY, String(width))
        } catch {
          /* the width holds for this visit */
        }
      }
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
    event.preventDefault()
  }, [])

  /** Drag the paper's edge to trade room between it and the text beside it. */
  const resizeSource = useCallback((event: PointerEvent): void => {
    const handle = event.currentTarget as HTMLElement
    const source = handle.parentElement
    const main = source?.parentElement?.querySelector<HTMLElement>(':scope > .main')
    if (!source || !main) return
    handle.setPointerCapture(event.pointerId)
    let share = 0
    const onMove = (move: PointerEvent): void => {
      // The two of them, edge to edge: the paper's part is what is right of the pointer.
      const left = main.getBoundingClientRect().left
      const right = source.getBoundingClientRect().right
      if (right <= left) return
      share = Math.min(
        SOURCE_MAX_SHARE,
        Math.max(SOURCE_MIN_SHARE, (right - move.clientX) / (right - left)),
      )
      setSourceShare(share)
    }
    const onUp = (): void => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
      if (share > 0) {
        try {
          window.localStorage.setItem(SOURCE_SHARE_KEY, String(share))
        } catch {
          /* the split holds for this visit */
        }
      }
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
    event.preventDefault()
  }, [])

  /**
   * Go from a highlight in the paper to where it is cited.
   *
   * In the note that is open, if it cites the passage; otherwise the note or
   * summary that does is opened. A passage cited in several places is walked
   * through by clicking again: each citation in this note, then the next place.
   */
  const revealCitation = useCallback(
    (reference: ReferenceRecord): void => {
      setHighlight(reference)
      const places = reference.cited_by ?? []
      if (places.length === 0) return
      const keyOfPlace = (place: (typeof places)[number]): string =>
        place.kind === 'note' ? `note:${place.id}` : `summary:${place.id}`

      if (focusRef.current) {
        // Where it is cited is peeked at — in the text that is open, if there.
        const place = places.find((own) => keyOfPlace(own) === docKeyRef.current) ?? places[0]!
        openText(
          place.kind === 'note'
            ? { kind: 'note', noteId: place.id }
            : { kind: 'summary', documentId: place.id },
          false,
          reference.reference_id,
        )
        return
      }

      const here = places.findIndex((place) => keyOfPlace(place) === docKeyRef.current)
      let next = places[0]!
      if (here >= 0) {
        const result = revealRef.current?.(reference.reference_id)
        const more = places.length > 1
        if (result?.found && !(result.wrapped && more)) {
          toText()
          return
        }
        if (!more) return // Cited here by the record, but no longer in the text.
        next = places[(here + 1) % places.length]!
      }
      pendingReveal.current = reference.reference_id
      setTarget(
        next.kind === 'note'
          ? { kind: 'note', noteId: next.id }
          : { kind: 'summary', documentId: next.id },
      )
      toText()
    },
    [toText, openText],
  )

  /**
   * Show a paper at a page, as a step in the chat names it. Attaches nothing.
   * In focus it is peeked at, unless it is to be gone to all the same.
   */
  const showDocument = useCallback(
    (documentId: string, page: number, go = false): void => {
      const document = state?.documents.find((item) => item.document_id === documentId)
      if (!document) {
        setInsertNotice('That paper is no longer in this project.')
        return
      }
      if (focusRef.current && !go) {
        peekAt({ kind: 'paper', documentId, page, reference: null })
        return
      }
      leavePage()
      setOpenDocument(document)
      setHighlight(null)
      setGotoPage(page)
      setGotoNonce((value) => value + 1)
      setShowSourcePanel(true)
      toPaper()
    },
    [state?.documents, toPaper, leavePage, peekAt],
  )

  /** Open whatever a line of the conversation refers to. */
  const openTarget = useCallback(
    (target: OpenTarget): void => {
      if (target.kind === 'document') showDocument(target.documentId, target.page)
      else if (target.kind === 'reference') void openSource(target.referenceId)
      else if (target.kind === 'note') openText({ kind: 'note', noteId: target.noteId })
      else if (target.kind === 'skill') openText({ kind: 'skill' })
      else openText({ kind: 'summary', documentId: target.documentId })
    },
    [showDocument, openSource, openText],
  )

  const jumpToHit = useCallback(
    async (hit: SearchHit): Promise<void> => {
      openDocumentById(hit.document_id)
      setGotoPage(hit.page_number)
      setGotoNonce((value) => value + 1)
      setHighlight(null)
    },
    [openDocumentById],
  )

  const writeBibliography = useCallback(async (): Promise<void> => {
    try {
      const result = await api.writeBibliography()
      const count = `${result.entries} ${result.entries === 1 ? 'entry' : 'entries'}`
      const headline = result.written
        ? `Wrote ${result.path} — ${count}.`
        : `${result.path} was already up to date — ${count}.`
      // Incomplete PDF metadata is reported rather than filled in, so the
      // warnings travel with the result instead of being hidden.
      setInsertNotice([headline, ...result.warnings].join(' '))
    } catch (error) {
      setInsertNotice(
        error instanceof ApiError
          ? error.body.message
          : 'The bibliography could not be written.',
      )
    }
  }, [])

  const undo = useCallback(
    async (change: Pick<ChangeRecord, 'change_id'>): Promise<void> => {
      try {
        await api.undo(change.change_id)
        // Undoing a deletion brings a note back into the list.
        deletedNotes.current.clear()
        await refreshState()
        await reloadBuffer()
        setChanges((await api.changes()).changes)
      } catch (error) {
        setInsertNotice(
          error instanceof ApiError
            ? `Undo was refused: ${error.body.message}`
            : 'Undo failed.',
        )
      }
    },
    [reloadBuffer, refreshState],
  )

  // ---------------------------------------------------------------- render

  /** Open a paper from the library: its summary, with the PDF beside it. */
  const openPaper = useCallback(
    (documentId: string): void => {
      setTarget({ kind: 'summary', documentId })
      setSourceTakesOver(false)
      openDocumentById(documentId)
      // On a phone: its summary, with the PDF behind the Paper tab — or the
      // PDF itself, when nothing has been written about it yet.
      const paper = state?.documents.find((item) => item.document_id === documentId)
      setPhoneTab(tabForPaper(paper?.summary.status))
    },
    [openDocumentById, state?.documents],
  )

  // Going anywhere — to a note, a summary, a page of a paper — is leaving the
  // library; it stays one click away, and what was open is still there.
  useEffect(() => {
    // …unless this is a session coming back that had the library up.
    setLibrary(pendingLibrary.current ?? false)
    pendingLibrary.current = null
  }, [target, gotoNonce])

  // What was asked for from the page of workspaces, opened now that the
  // workspace it was asked for in is the one on screen. After the effect
  // above, so that where something is opened from is put away by it.
  useEffect(() => {
    const what = pendingOpen.current
    if (!what || !workspaceId) return
    pendingOpen.current = null
    if (what.kind === 'paper') openPaper(what.id)
    else if (what.kind === 'note') openText({ kind: 'note', noteId: what.id }, true)
    else openText({ kind: 'skill' }, true)
  }, [workspaceId])

  // What is on screen, as it is kept for the session.
  const view = useMemo<SessionView>(
    () => ({
      target,
      documentId: openDocument?.document_id ?? null,
      page: openDocument ? pdfPage : null,
      attached: context.document_ids ?? [],
      // Where something is opened from is not kept: see `restoreView`.
      library: false,
      texts: openTexts,
      papers: openPapers,
      tags: selectedTags,
      conversation: conversationId,
    }),
    [
      target,
      openDocument?.document_id,
      pdfPage,
      context.document_ids,
      openTexts,
      openPapers,
      selectedTags,
      conversationId,
    ],
  )

  // What is put on show is open from then on, until it is closed.
  useEffect(() => {
    if (target.kind !== 'empty') setOpenTexts((open) => opened(open, target, targetKey))
  }, [docKey, workspaceId])
  const paperOnShow = openDocument?.document_id ?? null
  useEffect(() => {
    if (paperOnShow) setOpenPapers((open) => opened(open, paperOnShow, (id) => id))
  }, [paperOnShow, workspaceId])
  const viewJson = JSON.stringify(view)
  useEffect(() => {
    const id = workspaceId
    // Nothing to keep until the workspace's own view is the one on screen.
    if (!id || restoredFor.current !== id) return
    viewsRef.current.set(id, view)
    const pending = pendingView.current
    if (pending) window.clearTimeout(pending.timer)
    pendingView.current = null
    if (savedViews.current.get(id) === viewJson) return
    // Told a moment after it settles: a page turned is not worth a request each.
    pendingView.current = { id, view, json: viewJson, timer: window.setTimeout(flushView, 700) }
  }, [workspaceId, viewJson, flushView])

  // A window put away or closed is told about at once.
  useEffect(() => {
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') flushView()
    }
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', flushView)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', flushView)
    }
  }, [flushView])

  // Back and forward go between the workspaces that were on screen, and the
  // page that lists them.
  useEffect(() => {
    const onPop = (): void => {
      // The settings have an address too, and are in no workspace.
      if (window.location.pathname === SETTINGS_ADDRESS) {
        if (workspaceRef.current) goHome('keep')
        setAtLibrary(false)
        setLooks([])
        setSettings(true)
        return
      }
      // So has the library.
      if (window.location.pathname === LIBRARY_ADDRESS) {
        if (workspaceRef.current) goHome('keep')
        setSettings(false)
        setAtLibrary(true)
        return
      }
      setSettings(false)
      setAtLibrary(false)
      setLooks([])
      const id = workspaceInAddress(window.location.pathname)
      if (id === workspaceRef.current) return
      if (id && workspacesRef.current.some((w) => w.workspace_id === id)) openWorkspace(id, 'keep')
      else goHome('keep')
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [openWorkspace, goHome])

  // The conversation on show, and the workspace it is had in.
  const onScreen = conversations.find((c) => c.conversation_id === conversationId)
  const workspaceOnScreen = workspaces.find((w) => w.workspace_id === workspaceId) ?? null
  // A window is named for its workspace, to tell several of them apart.
  const windowTitle = workspaceOnScreen
    ? workspaceOnScreen.title ||
      (conversationsOf(conversations, workspaceOnScreen.workspace_id).find((c) => !c.untitled)
        ?.title ??
        null)
    : null
  useEffect(() => {
    document.title = windowTitle ? `${windowTitle} — Litmark` : 'Litmark'
  }, [windowTitle])

  useEffect(() => {
    if (!openDocument) setOutline([])
  }, [openDocument?.document_id])

  // What the panel on the left is about: the note, or the paper — the one
  // whose summary is open, or failing that the one being read.
  const subject = useMemo<Subject>(() => {
    // Asked for from the paper's own bar, it is about that paper, whatever
    // the text beside it is.
    if (aboutFor === 'paper' && openDocument) {
      return { kind: 'paper', documentId: openDocument.document_id }
    }
    if (target.kind === 'note') return { kind: 'note', noteId: target.noteId }
    if (target.kind === 'summary') return { kind: 'paper', documentId: target.documentId }
    if (target.kind === 'skill') return { kind: 'skill' }
    return openDocument ? { kind: 'paper', documentId: openDocument.document_id } : null
  }, [target, openDocument?.document_id, aboutFor])
  const subjectKey = !subject
    ? ''
    : subject.kind === 'note'
      ? `note:${subject.noteId}`
      : subject.kind === 'paper'
        ? `paper:${subject.documentId}`
        : 'skill'

  // What it is tied to is read from the text of the notes and summaries, so
  // it is asked again whenever one of them is saved or changed from elsewhere.
  useEffect(() => {
    if (!subject || subject.kind === 'skill') {
      setRelated(null)
      return
    }
    let cancelled = false
    const asked =
      subject.kind === 'note'
        ? api.relatedToNote(subject.noteId)
        : api.relatedToPaper(subject.documentId)
    asked.then(
      (value) => {
        if (!cancelled) setRelated({ key: subjectKey, value })
      },
      () => {
        if (!cancelled) setRelated(null)
      },
    )
    return () => {
      cancelled = true
    }
  }, [subjectKey, buffer?.revision, fileTick, state?.documents])

  const headings = useMemo(
    () => (buffer && buffer.key === docKey ? headingsOf(buffer.text) : []),
    [buffer, docKey],
  )

  const toggleTag = useCallback((tag: string): void => {
    const fold = (value: string): string => value.toLocaleLowerCase()
    setSelectedTags((current) =>
      current.some((own) => fold(own) === fold(tag))
        ? current.filter((own) => fold(own) !== fold(tag))
        : [...current, tag],
    )
  }, [])

  // A tag whose last paper lost it is no longer something to filter by.
  useEffect(() => {
    if (!state) return
    const live = new Set(state.tags.map(({ tag }) => tag.toLocaleLowerCase()))
    const untagged = state.documents.some((document) => document.tags.length === 0)
    setSelectedTags((current) => {
      const kept = current.filter((tag) =>
        tag === UNTAGGED ? untagged : live.has(tag.toLocaleLowerCase()),
      )
      return kept.length === current.length ? current : kept
    })
  }, [state?.tags, state?.documents])

  const marks = useMemo<PdfMark[]>(() => {
    const currentNoteId = target.kind === 'note' ? target.noteId : null
    return documentReferences
      .filter((reference) => (reference.rects?.length ?? 0) > 0)
      .map((reference) => {
        const citedBy = reference.cited_by ?? []
        const inCurrentNote = citedBy.some(
          (citation) => citation.kind === 'note' && citation.id === currentNoteId,
        )
        const tone: PdfMark['tone'] =
          reference.reference_id === highlight?.reference_id
            ? 'active'
            : inCurrentNote
              ? 'current-note'
              : citedBy.length > 0
                ? 'other-note'
                : 'uncited'
        const where =
          citedBy.length === 0
            ? 'not cited in any note yet'
            : `cited in ${citedBy.map((citation) => citation.title).join(', ')} — click to go there`
        const quote = reference.quote ? `“${reference.quote.slice(0, 90)}” — ` : ''
        return {
          referenceId: reference.reference_id,
          pageNumber: reference.page_number,
          rects: reference.rects ?? [],
          tone,
          label: `${quote}${where} (${reference.reference_id})`,
        }
      })
  }, [documentReferences, target, highlight?.reference_id])

  // On a phone: what fills the screen, and whether that is the chat being read.
  const pane = phone
    ? shownPane(phoneTab, { text: target.kind !== 'empty', paper: openDocument !== null }, library)
    : null
  // What is peeked at, if anything is: the last of the peeks come to.
  const peek = focus ? (peeks[peeks.length - 1] ?? null) : null
  // In Duo, beside what is open: which of the panes there are, and which two
  // of them are seated. Over the library there is the library and the chat.
  const underLibrary = library
  const present: readonly Seat[] = [
    ...(target.kind !== 'empty' ? (['text'] as const) : []),
    ...(openDocument !== null ? (['paper'] as const) : []),
    'chat',
  ]
  const seats =
    seatCount !== null && !underLibrary ? seatedPanes(present, away, recent, seatCount) : null
  const chatShown = seats ? seats.includes('chat') : showChat
  const looking = (phone ? pane === 'chat' || peek?.kind === 'chat' : chatShown)
    ? conversationId
    : null
  lookingAt.current = looking
  useEffect(() => {
    setWaiting((current) => afterLooking(current, looking))
  }, [looking])
  useEffect(() => {
    paneSince.current = performance.now()
    // The list of what is open belongs to the pane it was asked from, and so
    // do the contents let down from its title.
    setOpenList(null)
    setContentsFor(null)
  }, [pane])
  // In a wide window the list is let down from a pane's title, and what goes
  // with the thing in it from the end of its bar: they go with the pane — the last of its kind closed, the library laid over it, another
  // session come to — rather than be down again when the pane is back.
  const textOpen = target.kind !== 'empty'
  const paperOpen = openDocument !== null
  useEffect(() => {
    if (phone) return
    setOpenList(null)
    setAboutFor(null)
  }, [phone, library, workspaceId, textOpen, paperOpen])
  // The panel of the session laid over the panes is put away by a press
  // anywhere outside it — which still does what it was pressed for — and by
  // Escape; and it goes with what it was over.
  const drawerRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!drawer) return
    const onDown = (event: PointerEvent): void => {
      const at = event.target as Node | null
      if (at && drawerRef.current?.contains(at)) return
      if (at instanceof Element && at.closest('[data-action="show-sidebar"]')) return
      setDrawer(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setDrawer(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [drawer])
  useEffect(() => {
    setDrawer(false)
  }, [duoOn, library, workspaceId])
  // A window widened past a phone, but not to where the text and the paper
  // go side by side, shows one of the two: the one that was on show here.
  useEffect(() => {
    if (pane === 'text' || pane === 'paper') setSourceTakesOver(pane === 'paper')
  }, [pane])
  /** The library, on the notes or on the papers: what a pane is filled from. */
  const openLibrary = (kind: LibraryKind | null): void => {
    setAboutFor(null)
    setOpenList(null)
    setLibraryKind(kind)
    setLibrary(true)
  }
  /** What is kept of an author, and their papers: the library, on that author. */
  const openAuthor = (authorId: string): void => {
    setAboutFor(null)
    setOpenList(null)
    setLibraryKind(null)
    setLibraryAuthor(authorId)
    setLibrary(true)
  }
  // A passage selected in a pane that is no longer the one on show is not
  // something to go on offering to ask about.
  useEffect(() => {
    if (phone) window.getSelection()?.removeAllRanges()
  }, [phone, pane])
  // A peek is over what was being read when it was asked for: another
  // session, or the end of focus, leaves nothing for it to be over.
  useEffect(() => {
    setPeeks([])
  }, [workspaceId, focus])
  // The passage a peek was come to by, marked in the paper peeked at.
  const peekMarks = useMemo<PdfMark[]>(() => {
    const reference = peek?.kind === 'paper' ? peek.reference : null
    if (!reference || (reference.rects?.length ?? 0) === 0) return NO_MARKS
    return [
      {
        referenceId: reference.reference_id,
        pageNumber: reference.page_number,
        rects: reference.rects ?? [],
        tone: 'active',
        label: reference.quote ? `“${reference.quote.slice(0, 90)}”` : reference.reference_id,
      },
    ]
  }, [peek])
  // The sheet is the phone's; a window grown wide has the panel at its side.
  useEffect(() => {
    if (!phone) setAboutFor(null)
  }, [phone])

  if (fatal !== null) {
    return (
      <main class="fatal">
        <h1>Litmark</h1>
        <p>{fatal}</p>
      </main>
    )
  }

  if (!state) {
    return (
      <main class="fatal">
        <p>Opening the project…</p>
      </main>
    )
  }

  const notesById = new Map<string, NoteSummary>(
    state.notes.map((note) => [note.note_id, note]),
  )
  // What the reader lets the agent do beyond the project: asked about, until said otherwise.
  const leave: AgentLeave = {
    downloads: state.settings?.downloads ?? 'ask',
    web: state.settings?.web ?? 'ask',
  }
  const changeLeave = (change: Partial<AgentLeave>): void => {
    // The server announces the change, and the state is read again.
    void api.setLeave(change).catch((error: unknown) => {
      setInsertNotice(error instanceof Error ? error.message : String(error))
    })
  }
  // What a `paper:` link in the text on screen may name.
  const papers = papersOf(state.documents)

  // A session nothing has been asked in yet goes by what is open in it.
  /** What a workspace had on screen, as this window knows it. */
  const seenIn = (workspace: WorkspaceSummary): SessionView =>
    workspace.workspace_id === workspaceId
      ? view
      : (viewsRef.current.get(workspace.workspace_id) ?? readView(workspace.view))

  /**
   * What a workspace goes by: the name it was given; failing one, what was
   * first asked in it; failing that, what is open in it.
   */
  const workspaceLabel = (workspace: WorkspaceSummary): string =>
    workspaceName(workspace, seenIn(workspace), {
      conversations,
      note: (noteId) => notesById.get(noteId)?.title ?? null,
      paper: (documentId) => nameOf(state.documents.find((d) => d.document_id === documentId)),
    })

  /** What a workspace holds besides its conversations: the text and the paper open in it. */
  const heldBy = (workspace: WorkspaceSummary) =>
    heldIn(seenIn(workspace), {
      note: (noteId) => notesById.get(noteId)?.title ?? null,
      paper: (documentId) =>
        nameOf(state.documents.find((d) => d.document_id === documentId)) ?? null,
    })

  /** What the page of workspaces finds things in: by what each is called. */
  const homeLists: HomeLists = {
    workspaces: workspaces.map((workspace) => {
      const seen = seenIn(workspace)
      const notes = seen.texts.flatMap((text) => (text.kind === 'note' ? [text.noteId] : []))
      // Everything open in it, by name; what is no longer in the project is not named.
      const named = [
        ...notes.map((noteId) => notesById.get(noteId)?.title ?? null),
        ...seen.papers.map(
          (documentId) => nameOf(state.documents.find((d) => d.document_id === documentId)) ?? null,
        ),
      ].filter((name): name is string => name !== null)
      return {
        id: workspace.workspace_id,
        label: workspaceLabel(workspace),
        closed: Boolean(workspace.closed),
        papers: seen.papers,
        notes,
        holds: named,
      }
    }),
    papers: state.documents.map((document) => ({
      id: document.document_id,
      name: nameOf(document) ?? document.display_title,
      title: document.display_title,
      authors: document.authors,
      year: document.year,
      tags: document.tags,
      filename: document.original_filename,
    })),
    notes: state.notes.map((note) => ({ id: note.note_id, title: note.title })),
  }

  /** What its card says of a workspace. */
  const factsOf = (workspace: WorkspaceSummary): WorkspaceFacts => {
    const own = conversationsOf(conversations, workspace.workspace_id)
    const working = own.some((conversation) => conversation.status !== 'idle')
    const answered = own.filter(
      (conversation) =>
        unread.has(conversation.conversation_id) || waiting.has(conversation.conversation_id),
    )
    return {
      label: workspaceLabel(workspace),
      chats: own.length,
      sign: working
        ? 'working'
        : answered.length === 0
          ? null
          : answered.some((conversation) => conversation.last_run_status === 'failed')
            ? 'failed'
            : 'answered',
      // Worked in — its view kept — or answered in, whichever is the later.
      usedAt: [workspace.updated_at, ...own.map((conversation) => conversation.updated_at)].sort().pop()!,
    }
  }

  // The conversations of the workspace on screen, with the background one,
  // and those had elsewhere, under where that is: to bring one over.
  const chatsHere = conversations.filter(
    (conversation) =>
      conversation.kind !== 'chat' || (conversation.workspace_id ?? null) === workspaceId,
  )
  const chatsElsewhere = [
    ...workspaces
      .filter((workspace) => workspace.workspace_id !== workspaceId)
      .map((workspace) => ({
        label: workspaceLabel(workspace),
        conversations: conversationsOf(conversations, workspace.workspace_id),
      })),
    { label: 'In no workspace', conversations: conversationsOf(conversations, null) },
  ]

  const paperOf = (documentId: string): DocumentRecord | undefined =>
    state.documents.find((document) => document.document_id === documentId)

  const titleOf = (shown: MainTarget): string =>
    shown.kind === 'note'
      ? (notesById.get(shown.noteId)?.title ?? shown.noteId)
      : shown.kind === 'summary'
        ? `Summary — ${
            nameOf(state.documents.find((d) => d.document_id === shown.documentId)) ??
            shown.documentId
          }`
        : shown.kind === 'skill'
          ? 'How papers are summarized'
          : 'Nothing open'
  const currentTitle = titleOf(target)

  // What is open in the session, less what has since left the project.
  const textsOpen = openTexts.filter((text) => stillThere(state, text))
  const papersOpen = openPapers.filter((id) => state.documents.some((d) => d.document_id === id))
  /** The page a paper was last left on in this session, to go back to it there. */
  const lastPageOf = (documentId: string): number => {
    const been = workspaceId ? (trails.current.get(workspaceId)?.paper ?? []) : []
    return [...been].reverse().find((place) => place.documentId === documentId)?.page ?? 1
  }
  /** Close a text that is open: if it is the one on show, the one beside it takes its place. */
  const closeText = (key: string): void => {
    const beside = besideClosed(textsOpen, key, targetKey)
    setOpenTexts((open) => closed(open, key, targetKey))
    if (key !== docKey) return
    setTarget(beside ? { ...beside } : { kind: 'empty' })
  }
  /** The same for a paper. Says whether another took its place. */
  const closePaper = (documentId: string): boolean => {
    const beside = besideClosed(papersOpen, documentId, (id) => id)
    setOpenPapers((open) => closed(open, documentId, (id) => id))
    if (documentId !== openDocument?.document_id) return true
    if (beside) {
      showDocument(beside, lastPageOf(beside))
      return true
    }
    setOpenDocument(null)
    // No passage is on show any more, here or in the note.
    setHighlight(null)
    setSourceTakesOver(false)
    return false
  }

  /**
   * Take a paper out of the library, and close it where it is open here. What
   * referred to it was said before this was asked for (see `removal.ts`); it
   * is kept aside, and Recent edits puts it back.
   */
  const removePaper = async (documentId: string): Promise<void> => {
    try {
      await api.deleteDocument(documentId)
    } catch (error) {
      setInsertNotice(
        error instanceof ApiError ? error.body.message : 'The paper could not be removed.',
      )
      return
    }
    closeText(targetKey({ kind: 'summary', documentId }))
    closePaper(documentId)
    await refreshState()
    setChanges((await api.changes()).changes)
  }

  // Where a step back would go, in the text and in the paper: the last place
  // on each trail that is still there and is not where the reader already is.
  const trail = workspaceId ? trails.current.get(workspaceId) : undefined
  const textBefore = [...(trail?.text ?? [])]
    .reverse()
    .find((place) => keyOf(place.target) !== docKey && stillThere(state, place.target))
  const paperBefore = [...(trail?.paper ?? [])]
    .reverse()
    .find(
      (place) =>
        !(place.documentId === openDocument?.document_id && place.page === pdfPage) &&
        state.documents.some((d) => d.document_id === place.documentId),
    )
  const paperBeforeName =
    paperBefore && paperBefore.documentId !== openDocument?.document_id
      ? nameOf(state.documents.find((d) => d.document_id === paperBefore.documentId))
      : null

  // Where something is opened from shows when it is asked for, and only then:
  // it is put away again with nothing opened, whatever is behind it.
  const inLibrary = phone ? pane === 'library' : library
  // Nothing open at all, in a wide window: the pane says so, and has the way
  // to open something.
  const nothingOpen = target.kind === 'empty' && openDocument === null
  // On a phone the panes are all there, whichever is on show: each keeps its
  // place — where it was scrolled to, the page and its zoom, what was half
  // typed — because it is hidden, not taken away.
  const showSourceRegion = phone
    ? openDocument !== null
    : seats
      ? seats.includes('paper')
      : !inLibrary &&
        showSource &&
        openDocument !== null &&
        (!narrow || sourceTakesOver || target.kind === 'empty')
  // With no note or summary open, a paper being read has the page to itself.
  const showMain = phone
    ? target.kind !== 'empty'
    : seats
      ? seats.includes('text')
      : !inLibrary && target.kind !== 'empty' && (!narrow || !sourceTakesOver)
  // In Duo a pane that has stepped out is hidden, not taken away: it keeps
  // its place, its page and what was half typed, as a phone's panes do.
  const textKept = showMain || (seats !== null && target.kind !== 'empty')
  const paperKept = showSourceRegion || (seats !== null && openDocument !== null)
  /** A pane's class in Duo: whether it is seated, or kept out of sight. */
  const seatClass = (name: string, seat: Seat): string =>
    seats && !seats.includes(seat) ? `${name} out` : name
  /** Put a pane away by hand: the third, if there is one, has its seat. */
  const stepOut = (seat: Seat): void => {
    if (seats) setAway((before) => putAway(before, seat, seats))
  }
  /** What a pane that stepped out is known by, on the strip it leaves. */
  const stripFor = (seat: Seat) =>
    seats &&
    present.includes(seat) &&
    !seats.includes(seat) && (
      <SeatStrip
        seat={seat}
        name={
          seat === 'text'
            ? currentTitle
            : seat === 'paper'
              ? (nameOf(openDocument ?? undefined) ?? openDocument?.display_title ?? 'Paper')
              : (onScreen?.title ?? 'Conversation')
        }
        chat={
          seat === 'chat'
            ? chatSign(onScreen, conversationId !== null && waiting.has(conversationId))
            : undefined
        }
        onPress={() => summon(seat)}
      />
    )
  /**
   * What is open in the session, of one kind, to go to another of them: over
   * the bar on a phone, let down from the pane's title in a wide window.
   */
  const itemsOpen = (kind: 'text' | 'paper') =>
    kind === 'text'
      ? textsOpen.map((text) => ({
          key: targetKey(text),
          label: titleOf(text),
          current: textKept && targetKey(text) === docKey,
        }))
      : papersOpen.map((id) => {
          const paper = state.documents.find((d) => d.document_id === id)
          return {
            key: id,
            label: nameOf(paper) ?? paper?.display_title ?? id,
            current: id === openDocument?.document_id,
          }
        })
  /** Go to one of them: a paper, at the page it was left on. */
  const pickOpen = (kind: 'text' | 'paper', key: string): void => {
    setOpenList(null)
    // Asked for by name, it is seated, in Duo, if it had stepped out.
    summon(kind)
    if (kind === 'text') {
      const text = textsOpen.find((own) => targetKey(own) === key)
      if (text && key !== docKey) setTarget({ ...text })
    } else if (key !== openDocument?.document_id) {
      showDocument(key, lastPageOf(key))
    }
  }
  const closeOpen = (kind: 'text' | 'paper', key: string): void => {
    if (kind === 'text') closeText(key)
    else if (!closePaper(key) && phone) setPhoneTab(target.kind === 'empty' ? null : 'text')
  }
  const listOfOpen = (kind: 'text' | 'paper') => (
    <OpenList
      kind={kind}
      items={itemsOpen(kind)}
      onPick={(key) => pickOpen(kind, key)}
      onClose={(key) => closeOpen(kind, key)}
      onOpenAnother={() => openLibrary(kind === 'text' ? 'notes' : 'papers')}
      onNew={kind === 'text' ? () => void createNote() : undefined}
      onDismiss={() => setOpenList(null)}
    />
  )
  /** A pane's class on a phone: one of the three, and whether it is the one on show. */
  const paneClass = (name: string, tab: PhoneTab): string =>
    phone ? `${name} pane${pane === tab ? ' on' : ''}` : name
  /** Doing what an entry of the panel does puts it away, where it was let down or slid up. */
  const fromSheet =
    <A extends unknown[]>(act: (...args: A) => void): ((...args: A) => void) =>
    (...args) => {
      setAboutFor(null)
      act(...args)
    }

  // What sits at the end of the top bar on a wide window, and at the foot of
  // the sheet on a phone.
  const syncStatus = sync && (
    <SyncStatus
      sync={sync}
      onOpened={() => void refreshSync()}
      onSync={async (resolve) => {
        const result = await api.syncNow(resolve)
        setSync(result)
        if (result.problems.length > 0) throw new Error(result.problems.join(' '))
      }}
    />
  )
  // Said only when it is not ready — or when its sign-in is about to end,
  // while there is still time to renew it — and a press away from what puts
  // it right.
  const signInEnding = state.agent.ready ? signInEnds(state.agent.account) : null
  const agentBadge = !state.agent.ready ? (
    <button
      type="button"
      class="badge"
      data-action="agent-settings"
      title={`${state.agent.message} — see the settings`}
      onClick={goSettings}
    >
      Agent not configured
    </button>
  ) : (
    signInEnding &&
    (signInEnding.soon || signInEnding.over) && (
      <button
        type="button"
        class="badge"
        data-action="agent-settings"
        data-reason="sign-in-ending"
        title={`The agent’s sign-in ${signInEnding.over ? 'ended' : 'ends'} on ${signInEnding.on}. Sign in again from the settings: it takes a minute, and nothing has to be started again.`}
        onClick={goSettings}
      >
        {signInEnding.over ? 'Agent sign-in ended' : `Agent sign-in ends ${inDays(signInEnding.days)}`}
      </button>
    )
  )
  const settingsLink = (
    <button
      type="button"
      class="ghost settings-link"
      data-action="settings"
      title="What there is to set up around this project: the agent, sync, storage, the bookmark"
      onClick={goSettings}
    >
      Settings
    </button>
  )
  const signOut = state.auth?.password && (
    <button
      type="button"
      class="ghost sign-out"
      data-action="sign-out"
      title="End this session; the password is asked for again"
      onClick={() => void api.signOut()}
    >
      Sign out
    </button>
  )

  // The conversation: in its pane, and — in focus — peeked at over another.
  // Drawn afresh for each place: the two are separate views of the same one.
  const chatView = () => (
    <Chat
      bare={phone}
      conversations={chatsHere}
      elsewhere={chatsElsewhere}
      onImport={importConversation}
      currentId={conversationId}
      unread={unread}
      stream={stream}
      agent={state.agent}
      documents={state.documents}
      paperShown={openDocument?.document_id ?? null}
      papersOpen={papersOpen}
      notes={state.notes}
      changes={changes}
      context={context}
      onContextChange={setContext}
      onSelect={selectConversation}
      onNew={() => void newConversation()}
      onRename={renameConversation}
      onDelete={deleteConversation}
      onOpen={openTarget}
      onOpenSource={(id) => void openSource(id)}
      onUndo={(changeId) => void undo({ change_id: changeId })}
      onCollapse={() => (seats ? stepOut('chat') : setShowChat(false))}
      leave={leave}
      onLeave={changeLeave}
    />
  )

  /** Have a paper's summary written, or written again; said if it cannot be. */
  const summarize = async (documentId: string): Promise<void> => {
    try {
      const result = await api.summarize(documentId)
      if (!result.queued) setInsertNotice(result.reason ?? 'No summary was queued.')
    } catch (error) {
      setInsertNotice(error instanceof Error ? error.message : 'No summary was queued.')
    }
  }
  /**
   * Watch a run of the agent's own — a summary being written — where every
   * run is watched: in the chat, on the conversation background work is had in.
   */
  const watchRun = (conversationId: string): void => {
    selectConversation(conversationId)
    setShowChat(true)
    summon('chat')
    if (phone) setPhoneTab('chat')
  }

  /** Go to what is peeked at: it takes the place of what was being read. */
  const openPeek = (shown: Peek): void => {
    setPeeks([])
    setAboutFor(null)
    if (shown.kind === 'chat') {
      setLibrary(false)
      setPhoneTab('chat')
    } else if (shown.kind === 'text') {
      openText(shown.target, true, shown.referenceId)
    } else if (shown.reference && (peekPage.current ?? shown.page) === shown.page) {
      void openSource(shown.reference.reference_id, true)
    } else {
      // Read on from the passage: taken up at the page it was read to.
      showDocument(shown.documentId, peekPage.current ?? shown.page, true)
    }
  }
  const peekPaper = peek?.kind === 'paper' ? paperOf(peek.documentId) : undefined

  // Beside what is open in a workspace, or beside the library — in a
  // workspace or by itself — where it is what the papers are narrowed by.
  const sidebarOf = (beside: boolean) => (
    <Sidebar
      onCollapse={() => (aboutFor !== null ? setAboutFor(null) : setShowSidebar(false))}
      library={beside}
      documents={state.documents}
      notes={state.notes}
      authors={state.authors ?? []}
      onOpenAuthor={openAuthor}
      tags={state.tags}
      changes={changes}
      selectedTags={selectedTags}
      onToggleTag={toggleTag}
      onClearTags={() => setSelectedTags([])}
      subject={subject}
      openDocumentId={openDocument?.document_id ?? null}
      related={related && related.key === subjectKey ? related.value : null}
      // What a text or a paper is tied to is, in focus, peeked at like any
      // other link out of it.
      onOpenNote={fromSheet((noteId) => openText({ kind: 'note', noteId }))}
      onOpenPaper={fromSheet((documentId) => {
        if (!focus) openPaper(documentId)
        else if (tabForPaper(paperOf(documentId)?.summary.status) === 'text') {
          openText({ kind: 'summary', documentId })
        } else showDocument(documentId, 1)
      })}
      onOpenSummary={fromSheet((documentId) => openText({ kind: 'summary', documentId }))}
      onOpenDocument={fromSheet((documentId) =>
        focus ? showDocument(documentId, 1) : openDocumentById(documentId),
      )}
      onOpenSkill={fromSheet(() => openText({ kind: 'skill' }))}
      onDeleteNote={async (noteId) => {
        setAboutFor(null)
        await deleteNote(noteId)
      }}
      onRemovePaper={async (documentId) => {
        setAboutFor(null)
        await removePaper(documentId)
      }}
      // Where else it is open: the workspace on screen is the one it is being removed from.
      workspacesWith={(documentId) =>
        workspaces
          .filter((workspace) => workspace.workspace_id !== workspaceId)
          .filter((workspace) => {
            const seen = seenIn(workspace)
            return seen.papers.includes(documentId) || seen.documentId === documentId
          })
          .map(workspaceLabel)
      }
      onSetDetails={async (documentId, details) => {
        await api.setDetails(documentId, details)
        await refreshState()
      }}
      onSetTags={(documentId, tags) => void changeTags(() => api.setTags(documentId, tags))}
      onSummarize={summarize}
      onReextract={(documentId) => void api.reextract(documentId)}
      onUndo={(change) => void undo(change)}
      onLoadChanges={async () => setChanges((await api.changes()).changes)}
    />
  )
  const sidebar = sidebarOf(inLibrary)

  // At the side of a wide window: what the session is working with, and
  // where the reader is in it.
  const sessionPanel = (
    <SessionPanel
      texts={itemsOpen('text')}
      papers={itemsOpen('paper')}
      onPick={pickOpen}
      onClose={closeOpen}
      onOpenAnother={(kind) => openLibrary(kind === 'text' ? 'notes' : 'papers')}
      onNewNote={() => void createNote()}
      headings={textKept ? headings : []}
      onGotoHeading={(index) => {
        summon('text')
        gotoHeadingRef.current?.(index)
      }}
      outline={outline}
      page={pdfPage}
      onGotoPage={(page) => {
        leavePage()
        setGotoPage(page)
        setGotoNonce((value) => value + 1)
        toPaper()
      }}
      onCollapse={() => (seats ? setDrawer(false) : setShowSidebar(false))}
    >
      <Related
        related={related && related.key === subjectKey ? related.value : null}
        subject={subject}
        documents={state.documents}
        onOpenNote={(noteId) => openText({ kind: 'note', noteId })}
        onOpenPaper={(documentId) => openPaper(documentId)}
      />
    </SessionPanel>
  )

  const needsLooking =
    sync !== null &&
    (sync.git.state === 'conflict' ||
      sync.git.state === 'error' ||
      Boolean(sync.storage.error) ||
      Boolean(sync.storage.problem))

  /**
   * The library by itself, in no workspace: every paper and note to look
   * through, narrowed by tag and found by what they say, as in a workspace.
   * What is chosen is looked at over it — the paper's pages, the note as it
   * reads — and is not opened: work on it, and anything asked of the agent,
   * is begun in a workspace, which the look offers the way into.
   */
  const libraryPage = () => {
    const look = looks[looks.length - 1] ?? null
    const lookPaper = look?.kind === 'paper' ? paperOf(look.documentId) : undefined
    const reference = look?.kind === 'paper' ? look.reference : null
    // What it is, as the page of workspaces opens things: a paper, a note, the skill.
    const what: NonNullable<typeof pendingOpen.current> | null =
      look?.kind === 'paper'
        ? { kind: 'paper', id: look.documentId }
        : look?.kind === 'text'
          ? look.target.kind === 'note'
            ? { kind: 'note', id: look.target.noteId }
            : look.target.kind === 'summary'
              ? { kind: 'paper', id: look.target.documentId }
              : { kind: 'skill' }
          : null
    const offered =
      what && what.kind !== 'skill'
        ? offeredFor(homeLists.workspaces, what.kind === 'paper' ? 'papers' : 'notes', what.id)
        : offeredFor(homeLists.workspaces, 'notes', '').slice(0, 1)
    const openIn = (workspace: string | null): void => {
      if (!what) return
      setLooks([])
      setPlacing(false)
      openFromHome(what, workspace)
    }
    const lookAtSource = (referenceId: string): void => {
      api.getReference(referenceId).then(
        (found) => {
          if (found.missing_source) {
            setInsertNotice('The cited document is no longer in this project. The reference was kept.')
            return
          }
          lookAt({ kind: 'paper', documentId: found.document_id, page: found.page_number, reference: found })
        },
        () => setInsertNotice('That citation could not be found.'),
      )
    }
    return (
      <>
        <div class="body library-page">
          {/* The tags to narrow it by, at its side; put away, a strip that brings them back. */}
          {!widths.phone &&
            (showSidebar ? (
              sidebarOf(true)
            ) : (
              <button
                type="button"
                class="rail rail-left"
                data-action="show-sidebar"
                title="Show the tag filters"
                onClick={() => setShowSidebar(true)}
              >
                <span class="rail-label">Tags</span>
              </button>
            ))}
          <Library
            title="Library"
            lead={<HomeButton project={state.project.name} onPress={() => goHome()} />}
            onFilters={widths.phone ? () => setAboutFor('library') : undefined}
            documents={state.documents}
            notes={state.notes}
            authors={state.authors ?? []}
            author={libraryAuthor}
            onSelectAuthor={setLibraryAuthor}
            onSaveAuthor={async (authorId, details) => {
              await api.setAuthor(authorId, details)
              await refreshState()
            }}
            onForgetAuthor={async (authorId) => {
              try {
                await api.forgetAuthor(authorId)
              } catch (error) {
                setInsertNotice(error instanceof Error ? error.message : 'That could not be done.')
              }
              await refreshState()
            }}
            tags={state.tags}
            selectedTags={selectedTags}
            onToggleTag={toggleTag}
            onClearTags={() => setSelectedTags([])}
            // Looked at, not opened: there is no workspace here to open it in.
            onOpenPaper={(documentId) =>
              lookAt({ kind: 'paper', documentId, page: 1, reference: null }, 'library')
            }
            onOpenNote={(noteId) =>
              lookAt({ kind: 'text', target: { kind: 'note', noteId }, referenceId: null }, 'library')
            }
            onOpenSkill={() =>
              lookAt({ kind: 'text', target: { kind: 'skill' }, referenceId: null }, 'library')
            }
            // A note is written in a workspace: a new one, with the note open in it.
            onNewNote={() => {
              api.createNote('Untitled note').then(
                async (note) => {
                  deletedNotes.current.delete(note.note_id)
                  await refreshState()
                  openFromHome({ kind: 'note', id: note.note_id }, null)
                },
                (error: unknown) =>
                  setInsertNotice(
                    error instanceof ApiError ? error.body.message : 'The note could not be made.',
                  ),
              )
            }}
            onDeleteNote={deleteNote}
            onImport={(files, tags) => void importFiles(files, tags)}
            onTagDocuments={(ids, add) => void changeTags(() => api.tagDocuments(ids, add))}
            onSearchJump={(hit) =>
              lookAt(
                { kind: 'paper', documentId: hit.document_id, page: hit.page_number, reference: null },
                'library',
              )
            }
            onWriteBibliography={writeBibliography}
          />
        </div>
        {widths.phone && aboutFor === 'library' && (
          <AboutSheet label="Tags" onClose={() => setAboutFor(null)}>
            {sidebarOf(true)}
          </AboutSheet>
        )}
        {look && look.kind !== 'chat' && (
          <PeekDialog
            kind={look.kind}
            title={
              look.kind === 'text'
                ? titleOf(look.target)
                : (nameOf(lookPaper) ?? lookPaper?.display_title ?? 'A paper')
            }
            openLabel="Open in a workspace"
            openTitle="Open it in a workspace: to work on it, and to ask the agent about it"
            onBack={looks.length > 1 ? () => setLooks(steppedBack) : undefined}
            // With nowhere to choose between, a new workspace is where it goes.
            onOpen={() => (offered.length === 0 ? openIn(null) : setPlacing(!placing))}
            onClose={() => {
              setLooks([])
              setPlacing(false)
            }}
          >
            {placing && (
              <div class="look-open" role="group" aria-label="Open it in a workspace">
                <span class="look-open-head">Open it in</span>
                {offered.map((place, index) => (
                  <button
                    key={place.id}
                    type="button"
                    class={index === 0 ? 'primary' : undefined}
                    data-workspace={place.id}
                    title={place.holds ? 'It is open there already' : 'Open it in this workspace'}
                    onClick={() => openIn(place.id)}
                  >
                    {place.label}
                    {place.holds && <span class="muted"> · open there</span>}
                  </button>
                ))}
                <button type="button" data-workspace="new" onClick={() => openIn(null)}>
                  A new workspace
                </button>
              </div>
            )}
            {look.kind === 'text' ? (
              <PeekText
                target={look.target}
                referenceId={look.referenceId}
                fileTick={fileTick}
                // Its links lead on to further looks, each stepped back from.
                onOpenSource={lookAtSource}
                onOpenPaper={(documentId) =>
                  lookAt({ kind: 'paper', documentId, page: 1, reference: null })
                }
                onOpenNote={(noteId) =>
                  lookAt({ kind: 'text', target: { kind: 'note', noteId }, referenceId: null })
                }
              />
            ) : lookPaper ? (
              <PdfViewer
                key={lookPaper.document_id}
                document={lookPaper}
                marks={
                  reference && (reference.rects?.length ?? 0) > 0
                    ? [
                        {
                          referenceId: reference.reference_id,
                          pageNumber: reference.page_number,
                          rects: reference.rects ?? [],
                          tone: 'active',
                          label: reference.quote
                            ? `“${reference.quote.slice(0, 90)}”`
                            : reference.reference_id,
                        },
                      ]
                    : NO_MARKS
                }
                gotoPage={look.page}
                gotoNonce={lookTick}
                gotoAt={middleOf(reference)}
                // Nothing is asked of a passage here: that is for a workspace.
                onSelection={() => undefined}
                inkNews={inkNews}
              />
            ) : (
              <div class="peek-prose">
                <p class="muted">That paper is no longer in this project.</p>
              </div>
            )}
          </PeekDialog>
        )}
      </>
    )
  }

  // No workspace on screen: the page that lists them. It is where a window
  // starts, and where the way home from a workspace leads.
  if (workspaceId === null) {
    // The library by itself is laid out on a phone as the library is in a workspace there.
    return (
      <div class={started && atLibrary && widths.phone ? 'shell at-home phone' : 'shell at-home'}>
        <header class="topbar home-top">
          <Brand />
          <span class="spacer" />
          {!connected && <span class="badge warn">Reconnecting…</span>}
          {!widths.phone && syncStatus}
          {!widths.phone && agentBadge}
          {!widths.phone && settingsLink}
          {!widths.phone && signOut}
          <Version connected={connected} />
        </header>
        {insertNotice !== null && (
          <div class="banner" role="status">
            <span>{insertNotice}</span>
            <button type="button" class="ghost" onClick={() => setInsertNotice(null)}>
              ✕
            </button>
          </div>
        )}
        {started && settings ? (
          <Settings
            project={state.project}
            agent={state.agent}
            mcp={state.mcp?.enabled ?? null}
            sync={sync}
            leave={leave}
            onLeave={changeLeave}
            onAccountChanged={() => void refreshState()}
            // In the workspace worked in latest; in a new one where there is none.
            onOpenSkill={() =>
              openFromHome(
                { kind: 'skill' },
                workspacesRef.current.find((workspace) => !workspace.closed)?.workspace_id ?? null,
              )
            }
            onBack={() => goHome()}
            version={<Version connected={connected} />}
            signOut={signOut || null}
          />
        ) : started && atLibrary ? (
          libraryPage()
        ) : started ? (
          <Home
            onLibrary={goLibrary}
            project={state.project}
            workspaces={workspaces}
            facts={factsOf}
            holds={(workspace) => <SessionHolds held={heldBy(workspace)} />}
            onOpen={(id) => openWorkspace(id)}
            onNew={() => {
              newWorkspace().catch((error: unknown) => {
                setInsertNotice(error instanceof Error ? error.message : String(error))
              })
            }}
            onRename={renameWorkspace}
            onPutAway={(id, away) => void putAwayWorkspace(id, away)}
            onDelete={deleteWorkspace}
            lists={homeLists}
            onOpenPaper={(documentId, workspace) =>
              openFromHome({ kind: 'paper', id: documentId }, workspace)
            }
            onOpenNote={(noteId, workspace) => openFromHome({ kind: 'note', id: noteId }, workspace)}
            // What is about the project and this window, where the bar has no room for it.
            foot={
              widths.phone ? (
                <>
                  {syncStatus}
                  {agentBadge}
                  {settingsLink}
                  {signOut}
                </>
              ) : undefined
            }
          />
        ) : (
          <main class="fatal">
            <p>Opening the project…</p>
          </main>
        )}
      </div>
    )
  }

  const workspaceTitle = workspaceOnScreen ? workspaceLabel(workspaceOnScreen) : 'Workspace'
  // The way home and the name of the workspace: all the workspace asks of the bar.
  const whereThisIs = (
    <>
      <HomeButton project={state.project.name} onPress={() => goHome()} />
      <WorkspaceName
        label={workspaceTitle}
        onRename={(title) => renameWorkspace(workspaceId, title)}
      />
    </>
  )

  return (
    <div
      class={[
        'shell',
        phone ? 'phone' : '',
        focus ? 'focus' : '',
        peek ? 'peeking' : '',
        phone && typing ? 'typing' : '',
        !phone && !chatShown ? 'chat-collapsed' : '',
        !phone && !showSourceRegion ? 'source-hidden' : '',
        seats ? 'seats' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {phone ? (
        <PhoneTop
          home={
            <>
              {whereThisIs}
              {needsLooking && (
                <span
                  class="badge warn"
                  title="Saving or syncing needs looking at: see the page of workspaces"
                  aria-label="Saving or syncing needs looking at"
                >
                  !
                </span>
              )}
            </>
          }
          reconnecting={!connected}
          // Kept there for as long as the page is: it is what notices that the
          // server has been updated beneath it.
          version={<Version connected={connected} />}
          focus={{ on: focus, toggle: toggleFocus }}
          // In a window wide enough for more, the way to choose more.
          layout={widths.phone ? undefined : <LayoutMenu layout={layout} onPick={pickLayout} />}
        />
      ) : (
      <header class="topbar">
        {whereThisIs}
        <button
          type="button"
          class={inLibrary ? 'ghost active open-button' : 'ghost open-button'}
          data-action="library"
          aria-pressed={inLibrary}
          title={
            inLibrary
              ? 'Back to what was open, with nothing opened (Esc)'
              : 'Open a paper or a note: every one in the project'
          }
          onClick={() => setLibrary(!inLibrary)}
        >
          Open
        </button>
        <span class="spacer" />
        {seats && (
          <SeatTabs
            present={present}
            seated={seats}
            chat={chatSign(onScreen, conversationId !== null && waiting.has(conversationId))}
            onPress={(seat) => {
              if (!present.includes(seat)) openLibrary(seat === 'text' ? 'notes' : 'papers')
              else if (seats.includes(seat)) stepOut(seat)
              else summon(seat)
            }}
          />
        )}
        <LayoutMenu layout={layout} onPick={pickLayout} />
        {!connected && <span class="badge warn">Reconnecting…</span>}
        {syncStatus}
        {agentBadge}
        {settingsLink}
        {signOut}
        <Version connected={connected} />
      </header>
      )}

      {insertNotice !== null && (
        <div class="banner" role="status">
          <span>{insertNotice}</span>
          <button type="button" class="ghost" onClick={() => setInsertNotice(null)}>
            ✕
          </button>
        </div>
      )}

      <div
        class="body"
        style={{ '--chat-width': `${chatWidth}px` }}
        // The pane last worked in is the one that keeps its seat, in Duo.
        onPointerDownCapture={(event) => {
          const pane = (event.target as Element | null)?.closest?.('[data-pane]')
          const seat = pane?.getAttribute('data-pane') as Seat | null | undefined
          if (seat) setRecent((before) => touched(before, seat))
        }}
        onFocusCapture={(event) => {
          const pane = (event.target as Element | null)?.closest?.('[data-pane]')
          const seat = pane?.getAttribute('data-pane') as Seat | null | undefined
          if (seat) setRecent((before) => touched(before, seat))
        }}
      >
        {phone ? (
          aboutFor !== null && (
            <AboutSheet
              label={
                aboutFor === 'library'
                  ? 'Tags'
                  : aboutFor === 'paper'
                    ? 'About this paper'
                    : 'About this text'
              }
              onClose={() => setAboutFor(null)}
            >
              {sidebar}
            </AboutSheet>
          )
        ) : showSidebar && !seats ? (
          // Over the library, the tags to narrow it by; beside what is open,
          // what the session has open.
          inLibrary ? (
            sidebar
          ) : (
            sessionPanel
          )
        ) : (
          // In Duo the panel of the session has no column of its own: it is
          // laid over the panes from this strip, and put away again.
          <button
            type="button"
            class="rail rail-left"
            data-action="show-sidebar"
            aria-expanded={seats ? drawer : undefined}
            title={inLibrary ? 'Show the tag filters' : 'Show what is open in this session'}
            onClick={() => (seats ? setDrawer(!drawer) : setShowSidebar(true))}
          >
            <span class="rail-mark">
              <BarIcon name="fold-right" />
            </span>
            <span class="rail-label">{inLibrary ? 'Tags' : 'Session'}</span>
          </button>
        )}
        {seats && drawer && (
          <div class="session-drawer" ref={drawerRef}>
            {sessionPanel}
          </div>
        )}

        {inLibrary && (
          <Library
            onCancel={() => {
              setLibrary(false)
              // On a phone there is then a pane to be in, if an empty one.
              if (phone && phoneTabRef.current === null && nothingOpen) setPhoneTab('text')
            }}
            show={phone ? (libraryKind ?? undefined) : undefined}
            onFilters={phone ? () => setAboutFor('library') : undefined}
            documents={state.documents}
            notes={state.notes}
            authors={state.authors ?? []}
            author={libraryAuthor}
            onSelectAuthor={setLibraryAuthor}
            onSaveAuthor={async (authorId, details) => {
              await api.setAuthor(authorId, details)
              await refreshState()
            }}
            onForgetAuthor={async (authorId) => {
              try {
                await api.forgetAuthor(authorId)
              } catch (error) {
                setInsertNotice(error instanceof Error ? error.message : 'That could not be done.')
              }
              await refreshState()
            }}
            tags={state.tags}
            selectedTags={selectedTags}
            onToggleTag={toggleTag}
            onClearTags={() => setSelectedTags([])}
            onOpenPaper={openPaper}
            // The library is where what is read is chosen: gone to, not peeked at.
            onOpenNote={(noteId) => openText({ kind: 'note', noteId }, true)}
            onNewNote={() => void createNote()}
            onOpenSkill={() => openText({ kind: 'skill' }, true)}
            onDeleteNote={deleteNote}
            onImport={(files, tags) => void importFiles(files, tags)}
            onTagDocuments={(ids, add) => void changeTags(() => api.tagDocuments(ids, add))}
            onSearchJump={(hit) => void jumpToHit(hit)}
            onWriteBibliography={writeBibliography}
          />
        )}

        {!phone && !inLibrary && nothingOpen && (
          <main class="main empty-main">
            <div class="empty-pane" data-empty="workspace">
              <p>Nothing open in this workspace</p>
              <div class="empty-pane-actions">
                <button
                  type="button"
                  class="primary"
                  data-action="open-from-library"
                  onClick={() => setLibrary(true)}
                >
                  Open a paper or a note
                </button>
                <button type="button" data-action="new-note" onClick={() => void createNote()}>
                  New note
                </button>
              </div>
            </div>
          </main>
        )}
        {stripFor('text')}
        {(textKept || phone) && (
          <main
            class={seatClass(paneClass('main', 'text'), 'text')}
            data-pane="text"
            // Beside the paper, the two divide the room as the reader set it.
            // In Duo the two that are seated share it evenly.
            style={showSourceRegion && !phone && !seats ? splitStyle(1 - sourceShare) : undefined}
          >
            {narrow && !phone && openDocument && (
              <div class="main-head">
                <button type="button" class="ghost" onClick={() => setSourceTakesOver(true)}>
                  Show the paper
                </button>
              </div>
            )}
            {target.kind === 'empty' ? (
              // Only a phone has the pane with nothing in it: a place to open something.
              <EmptyPane
                kind="text"
                onOpen={() => openLibrary('notes')}
                onNew={() => void createNote()}
              />
            ) : buffer && buffer.key === docKey ? (
              <MarkdownEditor
                docKey={docKey}
                title={currentTitle}
                registerGoto={(goto) => {
                  gotoHeadingRef.current = goto
                }}
                text={buffer.text}
                revision={buffer.revision}
                save={save}
                onOpenSource={(id) => void openSource(id)}
                papers={papers}
                onOpenPaper={(id) => showDocument(id, 1)}
                notes={state.notes}
                onOpenNote={(noteId) => openText({ kind: 'note', noteId })}
                // On a phone the way back is there only when there is somewhere to go back to.
                back={
                  textBefore
                    ? { to: titleOf(textBefore.target), go: stepBackText }
                    : phone
                      ? undefined
                      : null
                }
                paneTitle={
                  phone
                    ? {
                        open: contentsFor === 'text',
                        onPress:
                          headings.length > 0
                            ? () => setContentsFor(contentsFor === 'text' ? null : 'text')
                            : undefined,
                      }
                    : undefined
                }
                openMenu={
                  phone
                    ? undefined
                    : {
                        open: openList === 'text',
                        onPress: () => setOpenList(openList === 'text' ? null : 'text'),
                      }
                }
                barEnd={
                  <InfoButton
                    open={aboutFor === 'text'}
                    label="About this text"
                    onPress={() => setAboutFor(aboutFor === 'text' ? null : 'text')}
                  />
                }
                // A summary not there yet says what is being done about it.
                notice={
                  target.kind === 'summary' &&
                  summaryInfo?.document_id === target.documentId && (
                    <SummaryNotice
                      facts={{
                        extraction: summarizedPaper?.extraction.status ?? summaryInfo.extraction_status,
                        status: summaryInfo.status,
                        error: summaryInfo.error,
                        run: summaryInfo.run,
                        // An older server does not say: gone by whether there is any text.
                        written: summaryInfo.written ?? Boolean(summaryInfo.text?.trim()),
                        agentReady: state.agent.ready,
                      }}
                      onWatch={watchRun}
                      onWrite={() => void summarize(target.documentId)}
                    />
                  )
                }
                onPlace={(position) => textPlaces.current.set(docKey, position)}
                // Where it was left: stepped back to, or put back from under the library.
                startAt={textPlaces.current.get(docKey)}
                onSelectionChange={setSelection}
                onDirtyChange={setDirty}
                activeReference={highlight?.reference_id ?? null}
                startEditing={startEditing.current === docKey}
                onSaveLost={(message) =>
                  setInsertNotice(
                    `The last edits to “${currentTitle}” could not be saved: ${message}`,
                  )
                }
                registerFlush={(flush) => {
                  flushRef.current = flush
                }}
                registerReveal={(reveal) => {
                  revealRef.current = reveal
                  // Opened in order to show a citation: go to it.
                  const waiting = pendingReveal.current
                  pendingReveal.current = null
                  if (waiting) reveal(waiting)
                }}
              />
            ) : (
              <div class="empty">
                <p>Opening…</p>
              </div>
            )}
            {!phone && openList === 'text' && listOfOpen('text')}
            {!phone && aboutFor === 'text' && (
              <AboutPopover label="About this text" onClose={() => setAboutFor(null)}>
                {sidebar}
              </AboutPopover>
            )}
            {phone && contentsFor === 'text' && (
              <ContentsList
                label="The headings of this text"
                items={headings.map((heading, index) => ({
                  key: String(index),
                  label: heading.text,
                  // Escaped, and nothing but its mathematics drawn.
                  html: renderMathText(heading.text),
                  depth: heading.level - 1,
                }))}
                onPick={(key) => {
                  setContentsFor(null)
                  gotoHeadingRef.current?.(Number(key))
                }}
                onDismiss={() => setContentsFor(null)}
              />
            )}
          </main>
        )}

        {stripFor('paper')}
        {paperKept && openDocument && (
          <aside
            class={seatClass(paneClass('source', 'paper'), 'paper')}
            data-pane="paper"
            style={showMain && !phone && !seats ? splitStyle(sourceShare) : undefined}
          >
            {showMain && !narrow && !seats && (
              <div
                class="source-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the paper"
                title="Drag to resize; double-click to reset"
                onPointerDown={resizeSource}
                onDblClick={() => {
                  setSourceShare(SOURCE_DEFAULT_SHARE)
                  try {
                    window.localStorage.removeItem(SOURCE_SHARE_KEY)
                  } catch {
                    /* nothing was stored */
                  }
                }}
              />
            )}
            {narrow && !phone && (
              <button
                type="button"
                class="ghost back"
                onClick={() => setSourceTakesOver(false)}
              >
                ← Back to the text
              </button>
            )}
            <PdfViewer
              document={openDocument}
              marks={marks}
              gotoPage={gotoPage}
              gotoNonce={gotoNonce}
              onSelection={setPdfSelection}
              onActivateMark={(referenceId) => {
                const reference = documentReferences.find(
                  (item) => item.reference_id === referenceId,
                )
                if (reference) revealCitation(reference)
              }}
              onOutline={setOutline}
              onPage={setPdfPage}
              back={
                paperBefore
                  ? {
                      to: `p. ${paperBefore.page}${paperBeforeName ? ` of ${paperBeforeName}` : ''}`,
                      go: stepBackPaper,
                    }
                  : phone
                    ? undefined
                    : null
              }
              // The paper's own line on a phone: which paper, its sections
              // under that, and the way to the panel about it.
              head={
                phone ? (
                  <PaneHead>
                    <PaneTitle
                      title={openDocument.label ?? openDocument.display_title}
                      open={contentsFor === 'paper'}
                      onPress={
                        outline.length > 0
                          ? () => setContentsFor(contentsFor === 'paper' ? null : 'paper')
                          : undefined
                      }
                      contents="its sections"
                    />
                    <InfoButton
                      open={aboutFor === 'paper'}
                      label="About this paper"
                      onPress={() => setAboutFor(aboutFor === 'paper' ? null : 'paper')}
                    />
                  </PaneHead>
                ) : undefined
              }
              openMenu={
                phone
                  ? undefined
                  : {
                      open: openList === 'paper',
                      onPress: () => setOpenList(openList === 'paper' ? null : 'paper'),
                    }
              }
              // In a wide window the way to what goes with the paper is on its bar.
              barEnd={
                phone ? undefined : (
                  <InfoButton
                    open={aboutFor === 'paper'}
                    label="About this paper"
                    onPress={() => setAboutFor(aboutFor === 'paper' ? null : 'paper')}
                  />
                )
              }
              onJump={leavePage}
              inkNews={inkNews}
              onClose={() => {
                const closing = openDocument.document_id
                if (phone) {
                  // On a phone another paper that is open takes its place; with
                  // none, to the text if there is one, else to the library.
                  if (!closePaper(closing)) setPhoneTab(target.kind === 'empty' ? null : 'text')
                  return
                }
                setOpenPapers((open) => closed(open, closing, (id) => id))
                setOpenDocument(null)
                // No passage is on show any more, here or in the note.
                setHighlight(null)
                setSourceTakesOver(false)
              }}
            />
            {!phone && openList === 'paper' && listOfOpen('paper')}
            {!phone && aboutFor === 'paper' && (
              <AboutPopover label="About this paper" onClose={() => setAboutFor(null)}>
                {sidebar}
              </AboutPopover>
            )}
            {phone && contentsFor === 'paper' && (
              <ContentsList
                label="The sections of this paper"
                items={outline.map((item, index) => ({
                  key: String(index),
                  label: item.title,
                  depth: item.level - 1,
                  note: String(item.page),
                }))}
                onPick={(key) => {
                  setContentsFor(null)
                  const section = outline[Number(key)]
                  if (!section) return
                  leavePage()
                  setGotoPage(section.page)
                  setGotoNonce((value) => value + 1)
                }}
                onDismiss={() => setContentsFor(null)}
              />
            )}
          </aside>
        )}

        {phone && !openDocument && (
          <aside class={paneClass('source', 'paper')}>
            <EmptyPane kind="paper" onOpen={() => openLibrary('papers')} />
          </aside>
        )}

        <AskAbout
          available={state.agent.ready}
          passageIn={passageIn}
          onAsk={askAbout}
          onComment={commentOn}
          onHighlight={highlightPassage}
          docked={phone}
        />

        {stripFor('chat')}
        {phone || seats || showChat ? (
          <aside class={seatClass(paneClass('chat-drawer', 'chat'), 'chat')} data-pane="chat">
            {!phone && !seats && (
            <div
              class="chat-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the chat"
              title="Drag to resize; double-click to reset"
              onPointerDown={resizeChat}
              onDblClick={() => {
                setChatWidth(CHAT_DEFAULT_WIDTH)
                try {
                  window.localStorage.removeItem(CHAT_WIDTH_KEY)
                } catch {
                  /* nothing was stored */
                }
              }}
            />
            )}
            {chatView()}
          </aside>
        ) : (
          <button
            type="button"
            class="rail rail-right"
            data-action="show-chat"
            title="Show the chat"
            onClick={() => setShowChat(true)}
          >
            <span class="rail-mark">
              <BarIcon name="fold-left" />
            </span>
            <span class="rail-label">Chat</span>
          </button>
        )}
      </div>

      {peek && (
        <PeekDialog
          kind={peek.kind}
          title={
            peek.kind === 'chat'
              ? (onScreen && !onScreen.untitled ? onScreen.title : 'Chat')
              : peek.kind === 'text'
                ? titleOf(peek.target)
                : `${nameOf(peekPaper) ?? peekPaper?.display_title ?? 'A paper'} — p. ${peek.page}`
          }
          openLabel={peek.kind === 'chat' ? 'Open the chat' : 'Open'}
          onBack={peeks.length > 1 ? () => setPeeks(steppedBack) : undefined}
          onOpen={() => openPeek(peek)}
          onClose={() => setPeeks([])}
        >
          {peek.kind === 'chat' ? (
            chatView()
          ) : peek.kind === 'text' ? (
            <PeekText
              target={peek.target}
              referenceId={peek.referenceId}
              fileTick={fileTick}
              onOpenSource={(id) => void openSource(id)}
              onOpenPaper={(id) => showDocument(id, 1)}
              onOpenNote={(noteId) => openText({ kind: 'note', noteId })}
            />
          ) : peekPaper ? (
            <PdfViewer
              key={peekPaper.document_id}
              document={peekPaper}
              marks={peekMarks}
              gotoPage={peek.page}
              gotoNonce={peekTick}
              // Half a window does not show a whole page: to the passage itself.
              gotoAt={middleOf(peek.reference)}
              // A passage in it can be asked about, and written on, as in the pane.
              onSelection={setPdfSelection}
              onPage={(page) => {
                peekPage.current = page
              }}
              inkNews={inkNews}
            />
          ) : (
            <div class="peek-prose">
              <p class="muted">That paper is no longer in this project.</p>
            </div>
          )}
        </PeekDialog>
      )}

      {phone && openList && pane === openList && listOfOpen(openList)}

      {phone && pane && (
        <PhoneBar
          pane={pane}
          behind={{ text: target.kind !== 'empty', paper: openDocument !== null }}
          counts={{ text: textsOpen.length, paper: papersOpen.length }}
          chat={chatSign(onScreen, conversationId !== null && waiting.has(conversationId))}
          onSelect={(tab) => {
            setAboutFor(null)
            if (tab === pane) {
              // The tab already on: what else is open here, to go to — or the
              // library at its kind, where nothing is.
              const kind = retapOpens(tab, performance.now() - paneSince.current)
              if (!kind) return
              const list = tab === 'text' ? textsOpen : papersOpen
              if (tab !== 'chat' && list.length > 0) setOpenList(openList === tab ? null : tab)
              else openLibrary(kind)
              return
            }
            // A tab is somewhere to be: the library gives way to it.
            setLibrary(false)
            setPhoneTab(tab)
          }}
        />
      )}
    </div>
  )
}
