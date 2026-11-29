/**
 * The panel on the left of a wide window: what the session is working with,
 * and where the reader is in it.
 *
 * The notes and the papers open in the session, each a press away. The one on
 * show has its own contents under it — the headings of a text, the sections
 * of a paper — so a table of contents is seen to be that of its document, and
 * not one of two with nothing to say whose it is. Under them, what the thing
 * on show is tied to: one press to have that open here too.
 *
 * What a thing is called and tagged, and what can be done to it, is not here:
 * it is on the thing's own bar, as it is on a phone.
 */

import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'

import { renderMathText } from './markdown'
import type { Heading } from './outline'
import { BarIcon } from './PaneHead'
import type { PdfOutlineItem } from './pdf/PdfViewer'

export interface OpenItem {
  key: string
  label: string
  /** The one on show in its pane. */
  current: boolean
}

export interface SessionPanelProps {
  texts: OpenItem[]
  papers: OpenItem[]
  onPick: (kind: 'text' | 'paper', key: string) => void
  onClose: (kind: 'text' | 'paper', key: string) => void
  /** To the library, on this kind, for something that is not open yet. */
  onOpenAnother: (kind: 'text' | 'paper') => void
  onNewNote: () => void

  /** The headings of the text on show. */
  headings: Heading[]
  onGotoHeading: (index: number) => void
  /** The sections of the paper on show, and the page the reader is on. */
  outline: PdfOutlineItem[]
  page: number | null
  onGotoPage: (page: number) => void

  /** What the thing on show is tied to, drawn by whoever knows. */
  children?: ComponentChildren
  onCollapse: () => void
}

export function SessionPanel(props: SessionPanelProps) {
  // The section the reader is in: the last one that starts on or before the page.
  let here = -1
  if (props.page !== null) {
    props.outline.forEach((item, index) => {
      if (item.page <= props.page!) here = index
    })
  }
  return (
    <nav class="sidebar session-panel" aria-label="Open in this session">
      <header class="panel-head">
        <h3>Session</h3>
        <button
          type="button"
          class="ghost icon"
          data-action="hide-sidebar"
          title="Hide this panel"
          aria-label="Hide this panel"
          onClick={props.onCollapse}
        >
          <BarIcon name="fold-left" />
        </button>
      </header>

      <OpenTree
        kind="text"
        title="Notes"
        items={props.texts}
        none="No note open."
        onPick={(key) => props.onPick('text', key)}
        onClose={(key) => props.onClose('text', key)}
        actions={
          <>
            <button type="button" class="link" data-action="new-note" onClick={props.onNewNote}>
              New
            </button>
            <button
              type="button"
              class="link"
              data-action="open-another"
              title="To the library, on its notes"
              onClick={() => props.onOpenAnother('text')}
            >
              Open…
            </button>
          </>
        }
        contents={
          props.headings.length > 0 && (
            <ul class="toc">
              {props.headings.map((heading, index) => (
                <li key={`${heading.line}-${heading.text}`} style={{ '--depth': heading.level - 1 }}>
                  <button
                    type="button"
                    onClick={() => props.onGotoHeading(index)}
                    // Escaped, and nothing but its math drawn.
                    dangerouslySetInnerHTML={{ __html: renderMathText(heading.text) }}
                  />
                </li>
              ))}
            </ul>
          )
        }
      />

      <OpenTree
        kind="paper"
        title="Papers"
        items={props.papers}
        none="No paper open."
        onPick={(key) => props.onPick('paper', key)}
        onClose={(key) => props.onClose('paper', key)}
        actions={
          <button
            type="button"
            class="link"
            data-action="open-another"
            title="To the library, on its papers"
            onClick={() => props.onOpenAnother('paper')}
          >
            Open…
          </button>
        }
        contents={
          props.outline.length > 0 && (
            <ul class="toc">
              {props.outline.map((item, index) => (
                <li
                  key={`${index}-${item.page}`}
                  class={index === here ? 'on' : ''}
                  style={{ '--depth': item.level - 1 }}
                >
                  <button
                    type="button"
                    aria-current={index === here ? 'true' : undefined}
                    onClick={() => props.onGotoPage(item.page)}
                  >
                    <span>{item.title}</span>
                    <span class="muted">{item.page}</span>
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      />

      {props.children}
    </nav>
  )
}

/**
 * What is open of one kind. The one on show is picked out and has its
 * contents under it; pressed again, they are folded away, and let down again.
 */
function OpenTree(props: {
  kind: 'text' | 'paper'
  title: string
  items: OpenItem[]
  none: string
  actions: ComponentChildren
  /** The contents of the one on show, where it has any. */
  contents: ComponentChildren
  onPick: (key: string) => void
  onClose: (key: string) => void
}) {
  // Which of them has its contents folded away: by its key, so that another
  // come to has its own let down.
  const [folded, setFolded] = useState<string | null>(null)
  return (
    <section class="open-tree" data-kind={props.kind}>
      <div class="section-head">
        <h3>{props.title}</h3>
        <div class="head-actions">{props.actions}</div>
      </div>
      {props.items.length === 0 ? (
        <p class="muted">{props.none}</p>
      ) : (
        <ul class="open-rows">
          {props.items.map((item) => {
            const unfolds = item.current && !!props.contents
            const down = unfolds && folded !== item.key
            return (
              <li key={item.key} class={item.current ? 'on' : ''}>
                <div class="open-row">
                  <button
                    type="button"
                    class="open-row-name"
                    aria-current={item.current ? 'true' : undefined}
                    aria-expanded={unfolds ? down : undefined}
                    title={
                      !item.current
                        ? item.label
                        : unfolds
                          ? `${item.label} — on show; click to ${down ? 'fold its contents away' : 'let its contents down'}`
                          : `${item.label} — on show`
                    }
                    onClick={() => {
                      if (!item.current) props.onPick(item.key)
                      else if (unfolds) setFolded(down ? item.key : null)
                    }}
                  >
                    <span class="open-row-mark" aria-hidden="true">
                      {unfolds ? (down ? '▾' : '▸') : ''}
                    </span>
                    <span class="open-row-label">{item.label}</span>
                  </button>
                  <button
                    type="button"
                    class="open-row-close"
                    aria-label={`Close ${item.label}`}
                    title="Close it here. Nothing is deleted."
                    onClick={() => props.onClose(item.key)}
                  >
                    <BarIcon name="close" />
                  </button>
                </div>
                {down && props.contents}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
