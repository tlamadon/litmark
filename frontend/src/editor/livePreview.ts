/**
 * A deliberately limited Markdown live-preview extension for CodeMirror 6.
 *
 * Markdown source stays authoritative: every decoration either styles the
 * existing text or hides syntax that the cursor is not currently inside. No
 * document conversion happens, so whitespace and syntax outside the user's
 * edits are preserved byte-for-byte, and cursor movement, selection, copy,
 * undo, and redo all operate on the underlying text.
 *
 * CodeMirror gives us decorations and a Markdown syntax tree; the behaviour
 * below — revealing delimiters around the active range and hiding them again —
 * is this file's own work.
 */

import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { MarkdownConfig } from '@lezer/markdown'
import {
  EditorSelection,
  type EditorState,
  Range,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import katex from 'katex'

import { findTables, renderInline, type TableBlock } from '../markdown'
import type { KnownPaper } from '../papers'

/**
 * Brackets inside the label of a link.
 *
 * A citation's label is what the paper says, and papers say `E[g|G, f]`. The
 * parser takes any `[…]` for a link by reference — it cannot know that no such
 * reference is defined — and a link may not hold a link, so the citation around
 * it stopped being one and was shown as the characters it is written with.
 * Here a `]` that neither a `(` nor a `[` follows closes nothing: it and the
 * bracket it answers are text, and the link around them stays a link. Links by
 * reference without a second pair of brackets (`[like this]`) are given up for
 * it; nothing in the preview drew them.
 */
const bracketsInLabels: MarkdownConfig = {
  parseInline: [
    {
      name: 'BracketInLabel',
      before: 'LinkEnd',
      parse(cx, next, pos) {
        if (next !== 93 /* ] */) return -1
        const after = cx.char(pos + 1)
        if (after === 40 /* ( */ || after === 91 /* [ */) return -1
        // The parser's own list of what is still open; the bracket this one
        // answers is the last opened.
        const parts = (cx as unknown as { parts: ({ from: number; to: number } | null)[] }).parts
        for (let index = parts.length - 1; index >= 0; index -= 1) {
          const part = parts[index]
          if (!part || !('side' in part)) continue
          const opener = cx.slice(part.from, part.to)
          if (opener !== '[' && opener !== '![') continue
          parts[index] = null
          return pos + 1
        }
        return -1
      },
    },
  ],
}

/** Markdown as notes and summaries are written, for the editor and whatever reads its tree. */
export function noteMarkdown(): Extension {
  return markdown({ base: markdownLanguage, codeLanguages: [], extensions: [bracketsInLabels] })
}

/** A label on one line: a quotation copied as the paper sets it breaks where the paper does. */
function labelLine(written: string): string {
  return written.replace(/\s*\n\s*/g, ' ')
}

/** The prose of a label as read: `\[` is the bracket it stands for. */
function unescaped(prose: string): string {
  return prose.replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

/**
 * Draw a label into the link that stands for it: its prose as text, and the
 * math written in it as math.
 *
 * The link replaces everything from `[` to `)`, so nothing else gets to draw
 * what is inside it. The math is found in the label as written, before any
 * backslash is read as an escape: `\,` and `\{` are TeX there, not Markdown.
 */
function drawLabel(host: HTMLElement, written: string): void {
  let at = 0
  for (const math of findMath(written)) {
    host.append(unescaped(written.slice(at, math.from)))
    // A link runs with the line it is in: an equation in one is set inline.
    host.append(mathElement(math.tex, false))
    at = math.to
  }
  host.append(unescaped(written.slice(at)))
}

/** Toggles the Source-mode view, which shows the complete Markdown text. */
export const setSourceMode = StateEffect.define<boolean>()

export const sourceMode = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setSourceMode)) return effect.value
    }
    return value
  },
})

/**
 * Which citations to pick out: those of the passage on show in the paper, and
 * among them the one the reader was just taken to.
 *
 * Kept apart from the selection on purpose. Going from a highlight in the PDF
 * to the sentence that cites it should show where that is — not put the cursor
 * there, open the link's syntax for editing, and start a session of typing.
 */
export interface ActiveCitation {
  referenceId: string | null
  /** Where the citation gone to starts, when one was. */
  at: number | null
}

/** Names the reference whose citations are picked out; a new one forgets `at`. */
export const setActiveReference = StateEffect.define<string | null>()
/** Marks the one citation the reader was taken to. */
export const setRevealedCitation = StateEffect.define<number | null>()

export const activeCitation = StateField.define<ActiveCitation>({
  create: () => ({ referenceId: null, at: null }),
  update(value, transaction) {
    let next = value
    if (transaction.docChanged && next.at !== null) {
      next = { ...next, at: transaction.changes.mapPos(next.at) }
    }
    for (const effect of transaction.effects) {
      if (effect.is(setActiveReference) && effect.value !== next.referenceId) {
        next = { referenceId: effect.value, at: null }
      } else if (effect.is(setRevealedCitation)) {
        next = { ...next, at: effect.value }
      }
    }
    return next
  },
})

/**
 * The papers in the library, so a `paper:` link can say what it names — or
 * that the paper it names is no longer there.
 */
export const setKnownPapers = StateEffect.define<readonly KnownPaper[]>()

export const knownPapers = StateField.define<readonly KnownPaper[]>({
  create: () => [],
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setKnownPapers)) return effect.value
    }
    return value
  },
})

/** A note of the project, as a link to it needs to know it. */
export interface KnownNote {
  note_id: string
  title: string
}

/**
 * The notes of the project, so a `note:` link can say what it names, and a
 * note's name set in backticks — which is how one is usually spoken of — can
 * be told from any other piece of code.
 */
export const setKnownNotes = StateEffect.define<readonly KnownNote[]>()

export const knownNotes = StateField.define<readonly KnownNote[]>({
  create: () => [],
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setKnownNotes)) return effect.value
    }
    return value
  },
})

/** How a citation is shown: of the passage on show, or of some other. */
type CitationTone = 'active' | 'other'

function citationClass(tone: CitationTone, revealed: boolean): string {
  return `cm-citation ${tone}${revealed ? ' revealed' : ''}`
}

/**
 * Reading or editing.
 *
 * Most time with a summary or a note is spent reading it. Reading, the text is
 * shown fully rendered and stays that way: a click does not put a cursor down
 * and open the Markdown under it, and a click on a citation simply opens what
 * it cites. Editing is the mode this file was first written for, in which the
 * syntax around the cursor is revealed.
 */
export const setReadingMode = StateEffect.define<boolean>()

export const readingMode = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setReadingMode)) return effect.value
    }
    return value
  },
})

export interface LivePreviewOptions {
  /**
   * Invoked for a click on a `source:` link while reading, for Cmd/Ctrl-click
   * on one while editing, and by the toolbar action.
   */
  onOpenSource?: (referenceId: string) => void
  /**
   * Invoked for a `paper:` link: on a click while reading, and on
   * Cmd/Ctrl-click while editing.
   */
  onOpenPaper?: (documentId: string) => void
  /**
   * Invoked for a `note:` link, and for a note's name in backticks: on a
   * click while reading, and on Cmd/Ctrl-click while editing.
   */
  onOpenNote?: (noteId: string) => void
  onOpenLink?: (href: string) => void
  /** Whether the buffer opens for reading rather than editing. */
  reading?: boolean
}

/**
 * The `source:` reference the cursor sits in, if any.
 *
 * Cmd/Ctrl-click is a shortcut, not the only way in: the editor toolbar uses
 * this to offer a visible "Open source" action, which is what a reader who
 * never learns the shortcut will actually find.
 */
export function sourceReferenceAt(
  state: EditorState,
  position: number,
  // The tree the editor has parsed so far, which may stop short of the end of
  // a long note; a caller that has parsed further passes what it got.
  tree: Tree = syntaxTree(state),
): string | null {
  for (const bias of [-1, 1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(position, bias)
    while (node) {
      if (node.name === 'Link') {
        const url = node.getChild('URL')
        if (url) {
          const href = state.doc.sliceString(url.from, url.to)
          if (href.startsWith('source:')) return href.slice('source:'.length)
        }
      }
      node = node.parent
    }
  }
  return null
}

/**
 * Where a reference is cited in a document: each `[…](source:id)` that is a real link.
 *
 * Read off the syntax tree rather than matched as text. What is quoted from a
 * paper is the label, and a quotation may run over a line break or hold
 * brackets of its own — `E[g|G]` — which a pattern for "anything but `]`"
 * silently passes over. The tree also knows that the same text inside a code
 * block is an example of the syntax, not a citation.
 */
export function citationsOf(state: EditorState, referenceId: string): { from: number; to: number }[] {
  // Parsed to the end, so a citation far down a long note is recognised too.
  // The editor itself parses only as far as it has shown, and a note opened in
  // order to go to a citation has shown nothing yet.
  const tree = ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)
  const target = `source:${referenceId}`
  const spots: { from: number; to: number }[] = []
  tree.iterate({
    enter: (node) => {
      if (node.name !== 'Link') return
      const url = node.node.getChild('URL')
      if (url && state.doc.sliceString(url.from, url.to) === target) {
        spots.push({ from: node.from, to: node.to })
      }
    },
  })
  return spots
}

// ------------------------------------------------------------------ widgets

class LinkWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly href: string,
    readonly from: number,
    readonly options: LivePreviewOptions,
    /** For a citation: whether it is of the passage on show, and the one gone to. */
    readonly tone: CitationTone = 'other',
    readonly revealed = false,
    /** Reading: a click follows the link rather than opening it for editing. */
    readonly reading = false,
    /**
     * For a `paper:` or `note:` link: the title of what it names, or null if
     * that is not in the project.
     */
    readonly named: string | null = null,
    /** A note's name written in backticks: a link that still reads as code. */
    readonly code = false,
  ) {
    super()
  }

  eq(other: LinkWidget): boolean {
    return (
      other.label === this.label &&
      other.href === this.href &&
      other.from === this.from &&
      other.tone === this.tone &&
      other.revealed === this.revealed &&
      other.reading === this.reading &&
      other.named === this.named &&
      other.code === this.code
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const anchor = document.createElement('span')
    const isSource = this.href.startsWith('source:')
    const isPaper = this.href.startsWith(PAPER_SCHEME)
    const isNote = this.href.startsWith(NOTE_SCHEME)
    const missing = this.named === null ? ' missing' : ''
    anchor.className = isSource
      ? `cm-source-link ${citationClass(this.tone, this.revealed)}`
      : isPaper
        ? `cm-paper-link${missing}`
        : isNote
          ? `cm-note-link${missing}${this.code ? ' cm-inline-code' : ''}`
          : 'cm-link'
    // A note's name in backticks is code, and is read as it stands.
    if (this.code) anchor.textContent = this.label
    else drawLabel(anchor, this.label)
    anchor.title = isSource
      ? this.reading
        ? `${this.href} — open the cited page`
        : `${this.href} — Cmd/Ctrl-click to open the cited page`
      : isPaper
        ? this.named === null
          ? 'This paper is not in the library (any more)'
          : `${this.named} — ${this.reading ? 'open' : 'Cmd/Ctrl-click to open'} the paper`
        : isNote
          ? this.named === null
            ? 'There is no note by this name (any more)'
            : `${this.named} — ${this.reading ? 'open' : 'Cmd/Ctrl-click to open'} the note`
          : this.href
    anchor.setAttribute('role', 'link')
    anchor.setAttribute('tabindex', '0')
    const open = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      if (isSource) this.options.onOpenSource?.(this.href.slice('source:'.length))
      else if (isPaper) {
        if (this.named !== null) this.options.onOpenPaper?.(this.href.slice(PAPER_SCHEME.length))
      } else if (isNote) {
        if (this.named !== null) this.options.onOpenNote?.(this.href.slice(NOTE_SCHEME.length))
      } else this.options.onOpenLink?.(this.href)
    }
    anchor.addEventListener('mousedown', (event) => {
      // Reading, a link is a link: one click goes where it points.
      if (this.reading || event.metaKey || event.ctrlKey) {
        open(event)
        return
      }
      // A rendered link is an atomic range, so a plain click would otherwise
      // land beside it and leave the toolbar's "Open source" disabled — which
      // reads as the citation being dead. Move the cursor into the link
      // instead: that reveals its Markdown syntax for editing and arms the
      // visible action, keeping the shortcut optional rather than required.
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.from + 1 } })
      view.focus()
    })
    anchor.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') open(event)
    })
    return anchor
  }

  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' || event.type === 'keydown'
  }
}

const PAPER_SCHEME = 'paper:'
const NOTE_SCHEME = 'note:'

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    /**
     * For an equation set on its own: whether it has to hold the text above
     * and below off itself, there being no blank line that does.
     */
    readonly skip: { above: boolean; below: boolean } = { above: false, below: false },
  ) {
    super()
  }

  eq(other: MathWidget): boolean {
    return (
      other.tex === this.tex &&
      other.display === this.display &&
      other.skip.above === this.skip.above &&
      other.skip.below === this.skip.below
    )
  }

  toDOM(): HTMLElement {
    const host = mathElement(this.tex, this.display)
    if (this.skip.above) host.classList.add('cm-math-skip-above')
    if (this.skip.below) host.classList.add('cm-math-skip-below')
    return host
  }
}

/** TeX, set: wherever math is drawn, in the text or in the label of a link. */
function mathElement(tex: string, display: boolean): HTMLElement {
  const host = document.createElement('span')
  host.className = display ? 'cm-math cm-math-display' : 'cm-math'
  try {
    // `throwOnError: false` renders invalid math as flagged output rather
    // than throwing, and the source is still revealed when the cursor enters.
    host.innerHTML = katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      errorColor: 'var(--danger)',
      output: 'html',
    })
  } catch {
    host.classList.add('cm-math-error')
    host.textContent = display ? `$$${tex}$$` : `$${tex}$`
  }
  return host
}

/**
 * A table, drawn as one.
 *
 * Pipes and dashes are how a table is written, not how it is read. Until the
 * cursor is put inside it, the lines are replaced by the table they describe;
 * with the cursor there, they are shown as written, to be edited. The cells
 * are ordinary inline Markdown, and a citation or a paper named in one is a
 * link as it would be in a paragraph.
 */
class TableWidget extends WidgetType {
  constructor(
    /** The lines as written: two tables are the same when these are. */
    readonly source: string,
    readonly table: TableBlock,
    readonly from: number,
    readonly options: LivePreviewOptions,
    readonly activeReference: string | null,
    readonly papers: readonly KnownPaper[],
    readonly notes: readonly KnownNote[],
    readonly reading: boolean,
  ) {
    super()
  }

  eq(other: TableWidget): boolean {
    return (
      other.source === this.source &&
      other.from === this.from &&
      other.activeReference === this.activeReference &&
      other.papers === this.papers &&
      other.notes === this.notes &&
      other.reading === this.reading
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-table-wrap'
    const table = document.createElement('table')
    const { header, align, rows } = this.table
    const row = (cells: string[], tag: 'th' | 'td'): HTMLTableRowElement => {
      const line = document.createElement('tr')
      header.forEach((_unused, column) => {
        const cell = document.createElement(tag)
        // Escaped and limited to a fixed set of constructs in renderInline.
        cell.innerHTML = renderInline(cells[column] ?? '')
        if (align[column]) cell.style.textAlign = align[column]!
        line.append(cell)
      })
      return line
    }
    const head = document.createElement('thead')
    head.append(row(header, 'th'))
    const body = document.createElement('tbody')
    for (const cells of rows) body.append(row(cells, 'td'))
    table.append(head, body)
    wrap.append(table)

    // The links inside look and behave as they do in a paragraph.
    for (const link of wrap.querySelectorAll<HTMLElement>('[data-source-ref]')) {
      const tone: CitationTone = link.dataset.sourceRef === this.activeReference ? 'active' : 'other'
      link.className = `cm-source-link ${citationClass(tone, false)}`
    }
    for (const link of wrap.querySelectorAll<HTMLElement>('[data-paper]')) {
      const known = this.papers.find((paper) => paper.documentId === link.dataset.paper)
      link.className = known ? 'cm-paper-link' : 'cm-paper-link missing'
      link.title = known ? known.title : 'This paper is not in the library (any more)'
    }
    for (const link of wrap.querySelectorAll<HTMLElement>('[data-note]')) {
      const known = this.notes.find((note) => note.note_id === link.dataset.note)
      link.className = known ? 'cm-note-link' : 'cm-note-link missing'
      link.title = known ? known.title : 'There is no note by this name (any more)'
    }

    wrap.addEventListener('mousedown', (event) => {
      const target = event.target as HTMLElement | null
      const follow = this.reading || event.metaKey || event.ctrlKey
      const cited = target?.closest<HTMLElement>('[data-source-ref]')?.dataset.sourceRef
      const paper = target?.closest<HTMLElement>('[data-paper]')
      if (follow && cited) {
        event.preventDefault()
        this.options.onOpenSource?.(cited)
        return
      }
      if (follow && paper) {
        event.preventDefault()
        if (!paper.classList.contains('missing')) this.options.onOpenPaper?.(paper.dataset.paper!)
        return
      }
      const note = target?.closest<HTMLElement>('[data-note]')
      if (follow && note) {
        event.preventDefault()
        if (!note.classList.contains('missing')) this.options.onOpenNote?.(note.dataset.note!)
        return
      }
      // An ordinary link opens as links do; and reading, a click is only a click.
      if (target?.closest('a[href]') || this.reading) return
      // Editing: the click is on the table to change it. Put the cursor in,
      // which shows it as written.
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.from } })
      view.focus()
    })
    return wrap
  }

  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown'
  }
}

const TABLE_SOURCE_LINE = Decoration.line({ class: 'cm-table-source' })

/**
 * Tables, as decorations. A table drawn in place of its lines changes the
 * height of what is shown, which only decorations held in the state may do —
 * so these are kept apart from the rest, in a field of their own.
 */
function tableDecorations(state: EditorState, options: LivePreviewOptions): DecorationSet {
  if (state.field(sourceMode, false)) return Decoration.none
  const doc = state.doc
  const reading = state.field(readingMode, false) ?? false
  const active = state.field(activeCitation, false)?.referenceId ?? null
  const papers = state.field(knownPapers, false) ?? []
  const notes = state.field(knownNotes, false) ?? []
  const lines = doc.toString().split('\n')
  const ranges: Range<Decoration>[] = []
  for (const table of findTables(lines)) {
    const from = doc.line(table.fromLine + 1).from
    const to = doc.line(table.toLine + 1).to
    if (!reading && touchesSelection(state.selection, from, to)) {
      // Being edited: as written, in a face where the columns line up.
      for (let line = table.fromLine + 1; line <= table.toLine + 1; line += 1) {
        ranges.push(TABLE_SOURCE_LINE.range(doc.line(line).from))
      }
      continue
    }
    const source = lines.slice(table.fromLine, table.toLine + 1).join('\n')
    ranges.push(
      Decoration.replace({
        widget: new TableWidget(source, table, from, options, active, papers, notes, reading),
        block: true,
      }).range(from, to),
    )
  }
  return Decoration.set(ranges, true)
}

function tableField(options: LivePreviewOptions): StateField<DecorationSet> {
  return StateField.define<DecorationSet>({
    create: (state) => tableDecorations(state, options),
    update(value, transaction) {
      const before = transaction.startState
      const after = transaction.state
      if (
        transaction.docChanged ||
        transaction.selection !== undefined ||
        before.field(sourceMode, false) !== after.field(sourceMode, false) ||
        before.field(readingMode, false) !== after.field(readingMode, false) ||
        before.field(knownPapers, false) !== after.field(knownPapers, false) ||
        before.field(knownNotes, false) !== after.field(knownNotes, false) ||
        before.field(activeCitation, false)?.referenceId !==
          after.field(activeCitation, false)?.referenceId
      ) {
        return tableDecorations(after, options)
      }
      return value
    },
    provide: (field) => EditorView.decorations.from(field),
  })
}

class BulletWidget extends WidgetType {
  constructor(readonly marker: string) {
    super()
  }

  eq(other: BulletWidget): boolean {
    return other.marker === this.marker
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-list-bullet'
    span.textContent = this.marker
    return span
  }
}

// ------------------------------------------------------------- decorations

const hidden = Decoration.replace({})

const HEADING_LINE = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `cm-heading cm-h${level}` }),
)
const QUOTE_LINE = Decoration.line({ class: 'cm-quote' })
const CODE_LINE = Decoration.line({ class: 'cm-codeblock' })
const EMPHASIS = Decoration.mark({ class: 'cm-emphasis' })
const STRONG = Decoration.mark({ class: 'cm-strong' })
const STRIKE = Decoration.mark({ class: 'cm-strike' })
const INLINE_CODE = Decoration.mark({ class: 'cm-inline-code' })

function touchesSelection(selection: EditorSelection, from: number, to: number): boolean {
  for (const range of selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

interface MathRange {
  from: number
  to: number
  tex: string
  display: boolean
}

/**
 * Find `$…$` and `$$…$$` spans. Math is not part of the Markdown grammar, so
 * it is scanned directly; ranges inside code are dropped by the caller.
 */
function findMath(text: string): MathRange[] {
  const out: MathRange[] = []
  let index = 0
  while (index < text.length) {
    const dollar = text.indexOf('$', index)
    if (dollar === -1) break
    if (text[dollar - 1] === '\\') {
      index = dollar + 1
      continue
    }
    const display = text[dollar + 1] === '$'
    const fence = display ? '$$' : '$'
    const start = dollar + fence.length
    let end = -1
    let cursor = start
    while (cursor < text.length) {
      const candidate = text.indexOf(fence, cursor)
      if (candidate === -1) break
      if (text[candidate - 1] === '\\') {
        cursor = candidate + 1
        continue
      }
      end = candidate
      break
    }
    if (end === -1) break
    const tex = text.slice(start, end)
    // Inline math must not span a blank line. And it is told from money as
    // Pandoc tells them: no whitespace just inside either `$`, and no digit
    // just after the closing one. `$5 and then $7` and `$5–$7` stay prose,
    // while a number can be math — `$0.758$`, which is how an estimate is
    // written.
    const spansBlankLine = /\n\s*\n/.test(tex)
    const plausible =
      tex.trim().length > 0 &&
      (display ||
        (!/^\s/.test(tex) && !/\s$/.test(tex) && !/\d/.test(text[end + fence.length] ?? '')))
    if (plausible && !spansBlankLine) {
      out.push({ from: dollar, to: end + fence.length, tex, display })
      index = end + fence.length
    } else {
      index = dollar + fence.length
    }
  }
  return out
}

function buildDecorations(state: EditorState, options: LivePreviewOptions): DecorationSet {
  if (state.field(sourceMode, false)) return Decoration.none

  const selection = state.selection
  const active = state.field(activeCitation, false) ?? { referenceId: null, at: null }
  // Reading, nothing is opened up around the selection: the text stays as
  // rendered wherever one clicks or selects.
  const reading = state.field(readingMode, false) ?? false
  const touched = (from: number, to: number): boolean =>
    !reading && touchesSelection(selection, from, to)
  const ranges: Range<Decoration>[] = []
  const codeRanges: [number, number][] = []
  // Links drawn as their label, which draws the math in it itself.
  const linkRanges: [number, number][] = []
  const papers = state.field(knownPapers, false) ?? []
  const notes = state.field(knownNotes, false) ?? []
  const doc = state.doc

  const tree = syntaxTree(state)
  tree.iterate({
    from: 0,
    to: doc.length,
    enter: (node) => {
      const name = node.name
      const from = node.from
      const to = node.to

      // ---- block level: the whole line reveals its own markers
      const headingMatch = /^ATXHeading(\d)$/.exec(name)
      if (headingMatch) {
        const level = Number(headingMatch[1])
        const line = doc.lineAt(from)
        ranges.push(HEADING_LINE[level - 1]!.range(line.from))
        if (!touched(line.from, line.to)) {
          const mark = node.node.getChild('HeaderMark')
          if (mark) {
            // Hide the hashes and the space that follows them.
            const after = doc.sliceString(mark.to, Math.min(mark.to + 1, doc.length))
            ranges.push(hidden.range(mark.from, mark.to + (after === ' ' ? 1 : 0)))
          }
        }
        return
      }

      if (name === 'Blockquote') {
        for (let position = from; position <= to; ) {
          const line = doc.lineAt(position)
          ranges.push(QUOTE_LINE.range(line.from))
          position = line.to + 1
        }
        return
      }

      if (name === 'QuoteMark') {
        const line = doc.lineAt(from)
        if (!touched(line.from, line.to)) {
          const after = doc.sliceString(to, Math.min(to + 1, doc.length))
          ranges.push(hidden.range(from, to + (after === ' ' ? 1 : 0)))
        }
        return
      }

      if (name === 'FencedCode' || name === 'CodeBlock') {
        codeRanges.push([from, to])
        for (let position = from; position <= to; ) {
          const line = doc.lineAt(position)
          ranges.push(CODE_LINE.range(line.from))
          position = line.to + 1
        }
        return
      }

      if (name === 'ListMark') {
        const line = doc.lineAt(from)
        const marker = doc.sliceString(from, to)
        // Ordered markers carry meaning, so only bullets are prettified.
        if (!touched(line.from, line.to) && /^[-*+]$/.test(marker)) {
          ranges.push(
            Decoration.replace({ widget: new BulletWidget('•') }).range(from, to),
          )
        }
        return
      }

      // ---- inline level: reveal delimiters only around the active range
      if (name === 'Emphasis' || name === 'StrongEmphasis' || name === 'Strikethrough') {
        const decoration =
          name === 'Emphasis' ? EMPHASIS : name === 'StrongEmphasis' ? STRONG : STRIKE
        ranges.push(decoration.range(from, to))
        if (!touched(from, to)) {
          for (const child of node.node.getChildren(
            name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark',
          )) {
            ranges.push(hidden.range(child.from, child.to))
          }
        }
        return
      }

      if (name === 'InlineCode') {
        codeRanges.push([from, to])
        if (touched(from, to)) {
          ranges.push(INLINE_CODE.range(from, to))
          return
        }
        const ticks = node.node.getChildren('CodeMark')
        // A note is spoken of by its name in backticks — "see the note
        // `paired-movers`" — by people and agents alike. Where that is the
        // name of a note there is, it is the way to it.
        if (ticks.length === 2) {
          const written = doc.sliceString(ticks[0]!.to, ticks[1]!.from)
          const noteId = written.replace(/\.md$/, '')
          const note = notes.find((known) => known.note_id === noteId)
          if (note) {
            ranges.push(
              Decoration.replace({
                widget: new LinkWidget(
                  written,
                  NOTE_SCHEME + noteId,
                  from,
                  options,
                  'other',
                  false,
                  reading,
                  note.title,
                  true,
                ),
              }).range(from, to),
            )
            return
          }
        }
        ranges.push(INLINE_CODE.range(from, to))
        for (const child of ticks) ranges.push(hidden.range(child.from, child.to))
        return
      }

      if (name === 'Link') {
        const url = node.node.getChild('URL')
        const marks = node.node.getChildren('LinkMark')
        if (!url) return
        // A citation is tinted the way its passage is in the paper: the one
        // on show in one colour, the rest in another.
        const target = doc.sliceString(url.from, url.to)
        const cited = target.startsWith('source:') ? target.slice('source:'.length) : null
        const tone: CitationTone = cited !== null && cited === active.referenceId ? 'active' : 'other'
        const revealed = tone === 'active' && active.at === from
        if (touched(from, to)) {
          // Being edited: the syntax is shown, and keeps its tint.
          if (cited !== null) {
            ranges.push(Decoration.mark({ class: citationClass(tone, revealed) }).range(from, to))
          }
          return
        }
        if (marks.length < 2) return
        // `[label](href)` → the label alone, as a readable link.
        const labelFrom = marks[0]!.to
        const labelTo = marks[1]!.from
        // A label broken over lines — a quotation copied as the paper sets it —
        // reads as one run of text, as it would in rendered Markdown.
        const label = labelLine(doc.sliceString(labelFrom, labelTo))
        const href = doc.sliceString(url.from, url.to)
        if (!label.trim()) return
        const named = href.startsWith(PAPER_SCHEME)
          ? (papers.find((known) => known.documentId === href.slice(PAPER_SCHEME.length))?.title ??
            null)
          : href.startsWith(NOTE_SCHEME)
            ? (notes.find((known) => known.note_id === href.slice(NOTE_SCHEME.length))?.title ??
              null)
            : null
        ranges.push(
          Decoration.replace({
            widget: new LinkWidget(label, href, from, options, tone, revealed, reading, named),
          }).range(from, to),
        )
        linkRanges.push([from, to])
        return
      }
    },
  })

  // ---- math, after code ranges are known
  const text = doc.toString()
  for (const math of findMath(text)) {
    const within = (spans: [number, number][]): boolean =>
      spans.some(([from, to]) => math.from >= from && math.to <= to)
    if (within(codeRanges) || within(linkRanges)) continue
    if (!math.display) {
      if (touched(math.from, math.to)) continue
      ranges.push(
        Decoration.replace({ widget: new MathWidget(math.tex, false) }).range(math.from, math.to),
      )
      continue
    }
    // An equation is set as wide as the line, so whatever shares the line
    // with it is put on a line of its own — and the indent of a list item,
    // which is nothing to look at, was: an empty line above every equation in
    // a list. The equation takes the blank around it on its line with it.
    const first = doc.lineAt(math.from)
    const last = doc.lineAt(math.to)
    const opens = doc.sliceString(first.from, math.from).trim() === ''
    const closes = doc.sliceString(math.to, last.to).trim() === ''
    const from = opens ? first.from : math.from
    const to = closes ? last.to : math.to
    if (touched(from, to)) continue
    // A blank line above or below is all the room an equation needs, as the
    // skip around a display is in LaTeX. Where there is none, it keeps its own.
    const blank = (number: number): boolean =>
      number < 1 || number > doc.lines || doc.line(number).text.trim() === ''
    const skip = {
      above: !(opens && blank(first.number - 1)),
      below: !(closes && blank(last.number + 1)),
    }
    ranges.push(
      Decoration.replace({ widget: new MathWidget(math.tex, true, skip) }).range(from, to),
    )
  }

  return Decoration.set(ranges, true)
}

// --------------------------------------------------------------- extension

/** What is drawn, and the part of it the cursor steps over. */
interface Preview {
  decorations: DecorationSet
  /** Only the rendered widgets. */
  atomic: DecorationSet
}

/**
 * Restrict a decoration set to widget replacements.
 *
 * Only these should be atomic: making a styling mark atomic would stop the
 * cursor moving through emphasised or quoted text, and hidden delimiters must
 * stay enterable so that touching them reveals the syntax.
 */
function widgetsOnly(source: DecorationSet): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const cursor = source.iter()
  while (cursor.value) {
    const spec = cursor.value.spec as { widget?: WidgetType }
    if (spec.widget) ranges.push(cursor.value.range(cursor.from, cursor.to))
    cursor.next()
  }
  return Decoration.set(ranges, true)
}

function buildPreview(state: EditorState, options: LivePreviewOptions): Preview {
  let decorations: DecorationSet
  try {
    decorations = buildDecorations(state, options)
  } catch (error) {
    // Text that cannot be dressed is still text: shown as written, not lost.
    console.error('litmark: the live preview could not be built', error)
    decorations = Decoration.none
  }
  return { decorations, atomic: widgetsOnly(decorations) }
}

/**
 * The preview, held in the state rather than drawn by a view plugin.
 *
 * A link whose label runs over a line break, and an equation set over several
 * lines, are each replaced by one widget — and CodeMirror refuses, by throwing
 * while it draws, a replacement across a line break that comes from a plugin.
 * That left the whole note blank. Only decorations held in the state may
 * replace a line break, so that is where these are.
 */
function previewField(options: LivePreviewOptions): StateField<Preview> {
  return StateField.define<Preview>({
    create: (state) => buildPreview(state, options),
    update(value, transaction) {
      const before = transaction.startState
      const after = transaction.state
      if (
        transaction.docChanged ||
        transaction.selection !== undefined ||
        before.field(sourceMode, false) !== after.field(sourceMode, false) ||
        before.field(activeCitation, false) !== after.field(activeCitation, false) ||
        before.field(readingMode, false) !== after.field(readingMode, false) ||
        before.field(knownPapers, false) !== after.field(knownPapers, false) ||
        before.field(knownNotes, false) !== after.field(knownNotes, false) ||
        // The parser works in the background and reaches the end of a long note
        // late; what it finds there has to be drawn when it does.
        syntaxTree(before) !== syntaxTree(after)
      ) {
        return buildPreview(after, options)
      }
      return value
    },
    provide: (field) => [
      EditorView.decorations.from(field, (preview) => preview.decorations),
      EditorView.atomicRanges.of(
        (view) => view.state.field(field, false)?.atomic ?? Decoration.none,
      ),
    ],
  })
}

export function livePreview(options: LivePreviewOptions = {}): Extension {
  return [
    sourceMode,
    activeCitation,
    readingMode.init(() => options.reading ?? false),
    knownPapers,
    knownNotes,
    tableField(options),
    previewField(options),
    theme,
  ]
}

const theme = EditorView.baseTheme({
  '.cm-heading': { fontWeight: '600', lineHeight: '1.3' },
  '.cm-h1': { fontSize: '1.6em' },
  '.cm-h2': { fontSize: '1.35em' },
  '.cm-h3': { fontSize: '1.18em' },
  '.cm-h4': { fontSize: '1.06em' },
  '.cm-h5': { fontSize: '1em' },
  '.cm-h6': { fontSize: '0.95em', opacity: '0.8' },
  '.cm-strong': { fontWeight: '650' },
  '.cm-emphasis': { fontStyle: 'italic' },
  '.cm-strike': { textDecoration: 'line-through' },
  '.cm-quote': {
    borderLeft: '3px solid var(--rule)',
    paddingLeft: '0.7em',
    color: 'var(--muted-strong)',
  },
  '.cm-codeblock': {
    fontFamily: 'var(--mono)',
    fontSize: '0.92em',
    background: 'var(--code-bg)',
  },
  '.cm-inline-code': {
    fontFamily: 'var(--mono)',
    fontSize: '0.92em',
    background: 'var(--code-bg)',
    borderRadius: '3px',
    padding: '0.05em 0.25em',
  },
  '.cm-list-bullet': { color: 'var(--muted-strong)' },
  '.cm-source-link': {
    color: 'var(--accent)',
    borderBottom: '1px dotted var(--accent)',
    cursor: 'pointer',
  },
  // Citations carry the colours the paper's highlights do: the passage on
  // show in one, every other in another.
  '.cm-citation': {
    background: 'var(--mark-other)',
    borderRadius: '2px',
    padding: '0.05em 0.15em',
    transition: 'background 120ms ease',
  },
  '.cm-citation.active': { background: 'var(--mark-active)' },
  '.cm-citation.revealed': { boxShadow: 'inset 0 0 0 1px var(--mark-active-line)' },
  '.cm-link': { color: 'var(--accent)', cursor: 'pointer' },
  // A paper of the library, named in the text.
  '.cm-paper-link': {
    color: 'var(--accent)',
    borderBottom: '1px solid var(--accent)',
    cursor: 'pointer',
  },
  '.cm-paper-link.missing': {
    color: 'var(--muted-strong)',
    borderBottom: '1px dashed var(--muted-strong)',
    cursor: 'default',
  },
  // Another note of the project, named in the text.
  '.cm-note-link': {
    color: 'var(--accent)',
    borderBottom: '1px solid var(--accent)',
    cursor: 'pointer',
  },
  '.cm-note-link.missing': {
    color: 'var(--muted-strong)',
    borderBottom: '1px dashed var(--muted-strong)',
    cursor: 'default',
  },
  '.cm-math-display': {
    display: 'inline-block',
    width: '100%',
    textAlign: 'center',
    // Set by its top, not by its last line of text: what scrolls has none to
    // be set by, and a line would be given the room under a letter as well.
    verticalAlign: 'top',
  },
  // KaTeX puts 1em above and below a display. Between blank lines, which is
  // how an equation is written, that was the skip twice over.
  //
  // An equation wider than the note scrolls within itself, as a table does.
  // Left to run on, it was as wide as it was long and the text took its
  // width: in a narrow pane, and on a phone above all, every paragraph on
  // screen with it ran off the edge of the page. (The text is also kept from
  // growing to what is in it: `.editor-surface .cm-content` in styles.css.)
  '.cm-math-display .katex-display': { margin: '0', overflowX: 'auto', overflowY: 'hidden' },
  '.cm-math-skip-above .katex-display': { marginTop: '1em' },
  '.cm-math-skip-below .katex-display': { marginBottom: '1em' },
  // A table wider than the note scrolls within itself. Padding, not margin:
  // the editor measures the block, and a margin would be left out of it.
  '.cm-table-wrap': {
    overflowX: 'auto',
    padding: '0.35em 0 0.35em 6px',
    // The editor wraps its lines anywhere, to keep long words inside the
    // page; in a cell that breaks "investment" in two to save a column.
    whiteSpace: 'normal',
    overflowWrap: 'normal',
    wordBreak: 'normal',
  },
  '.cm-table-wrap table': { borderCollapse: 'collapse', fontSize: '0.93em' },
  '.cm-table-wrap th, .cm-table-wrap td': {
    border: '1px solid var(--rule)',
    padding: '0.25em 0.6em',
    textAlign: 'left',
    verticalAlign: 'top',
  },
  '.cm-table-wrap th': { background: 'var(--code-bg)', fontWeight: '600' },
  '.cm-table-wrap code': {
    fontFamily: 'var(--mono)',
    fontSize: '0.92em',
    background: 'var(--code-bg)',
    borderRadius: '3px',
    padding: '0.05em 0.25em',
  },
  '.cm-table-wrap a[href]': { color: 'var(--accent)' },
  // The same table as written, while it is being edited.
  '.cm-table-source': { fontFamily: 'var(--mono)', fontSize: '0.88em' },
})
