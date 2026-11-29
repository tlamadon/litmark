/**
 * The line at the top of a pane, where the window shows one pane at a time:
 * what is in the pane, said the same way whichever pane it is.
 *
 * The title is the handle on the document. Pressed, its contents are let down
 * under it — the headings of a note, the sections of a paper, the questions
 * asked in a conversation — and one of them is a place to go. At the far end
 * of the line, for a note or a paper, is the way to the panel about it.
 */

import type { ComponentChildren } from 'preact'
import { useEffect, useRef } from 'preact/hooks'

export interface PaneTitleProps {
  /** What is in the pane. */
  title: string
  /** Whether its contents are down. */
  open: boolean
  /** Let the contents down, or put them away. Left out, the title is only a title. */
  onPress?: () => void
  /** What the contents are, for whoever cannot see the mark: "Headings", "Sections". */
  contents?: string
}

/** The title of what is in the pane: a button to its contents where it has any. */
export function PaneTitle(props: PaneTitleProps) {
  if (!props.onPress) {
    return (
      <span class="pane-title" title={props.title}>
        <span class="pane-title-text">{props.title}</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      class={props.open ? 'pane-title pressable on' : 'pane-title pressable'}
      data-action="contents"
      aria-expanded={props.open}
      aria-haspopup="dialog"
      title={props.contents ? `${props.title} — ${props.contents}` : props.title}
      onClick={props.onPress}
    >
      <span class="pane-title-text">{props.title}</span>
      <span class="pane-title-mark" aria-hidden="true">
        ▾
      </span>
    </button>
  )
}

export interface BarTitleProps {
  /** What is in the pane. */
  title: string
  /** Said on hover, where it is more than the title: the file it is. */
  hint?: string
  /** The class the name itself is set in: the text's, or the paper's. */
  face: string
  /** Whether the list of what else is open is down. */
  open: boolean
  onPress: () => void
  /** What is listed: "notes", "papers". */
  others: string
}

/**
 * The name of what is in a pane, on its bar in a wide window: pressed for
 * what else of its kind is open in the session, to go to one of them — as the
 * chat's names the conversation, and is pressed for the others.
 */
export function BarTitle(props: BarTitleProps) {
  return (
    <button
      type="button"
      class={props.open ? 'bar-title on' : 'bar-title'}
      data-action="open-list"
      aria-haspopup="dialog"
      aria-expanded={props.open}
      title={`${props.hint ?? props.title} — click for the ${props.others} open in this session`}
      onClick={props.onPress}
    >
      <span class={props.face}>{props.title}</span>
      <span class="conv-caret" aria-hidden="true">
        ▾
      </span>
    </button>
  )
}

/**
 * What goes with the thing in a pane, let down under its bar in a wide
 * window from the button at the bar's end: a press anywhere else, or Escape,
 * puts it away.
 */
export function AboutPopover(props: { label: string; onClose: () => void; children: ComponentChildren }) {
  const close = useRef(props.onClose)
  close.current = props.onClose
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  return (
    <>
      <div class="open-list-backdrop" onClick={props.onClose} />
      <div class="about-pop" role="dialog" aria-label={props.label}>
        {props.children}
      </div>
    </>
  )
}

/** The way to the panel about what is in the pane. */
export function InfoButton(props: { open: boolean; label: string; onPress: () => void }) {
  return (
    <button
      type="button"
      class={props.open ? 'ghost icon about-button active' : 'ghost icon about-button'}
      data-action="about"
      aria-expanded={props.open}
      aria-haspopup="dialog"
      aria-label={props.label}
      title={props.label}
      onClick={props.onPress}
    >
      <svg viewBox="0 0 16 16" width="19" height="19" aria-hidden="true">
        <circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.2" />
        <path d="M8 7.2v4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
        <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
      </svg>
    </button>
  )
}

const BAR_ICONS = {
  back: 'M13 8H3.2M7.4 3.8 3.2 8l4.2 4.2',
  previous: 'M10 3.4 5.4 8l4.6 4.6',
  next: 'M6 3.4 10.6 8 6 12.6',
  minus: 'M3.4 8h9.2',
  plus: 'M8 3.4v9.2M3.4 8h9.2',
  close: 'M4 4l8 8M12 4l-8 8',
  'fold-left': 'M8 3.8 3.8 8 8 12.2M12.6 3.8 8.4 8l4.2 4.2',
  'fold-right': 'M8 3.8 12.2 8 8 12.2M3.4 3.8 7.6 8l-4.2 4.2',
} as const

/**
 * A mark on a button of a pane's bar. Drawn, not typed: a letter standing in
 * for one — an arrow, a cross — is as heavy as the reader's font makes it, and
 * no two of them are alike. These are of one weight, in every pane.
 */
export function BarIcon(props: { name: keyof typeof BAR_ICONS }) {
  return (
    <svg class="bar-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
        d={BAR_ICONS[props.name]}
      />
    </svg>
  )
}

/** A whole line of its own: for a pane whose bar does not already say what is in it. */
export function PaneHead(props: { children: ComponentChildren }) {
  return <header class="pane-head">{props.children}</header>
}

export interface ContentsItem {
  key: string
  /** As it is said; or, where it carries mathematics, as it is drawn (already made safe). */
  label: string
  html?: string
  /** How far in: 0 for the outermost. */
  depth?: number
  /** A word at the end of the line: the page it is on. */
  note?: string
  /** Where the reader is now. */
  current?: boolean
}

export interface ContentsListProps {
  /** What these are: said to whoever cannot see them. */
  label: string
  items: ContentsItem[]
  onPick: (key: string) => void
  onDismiss: () => void
}

/**
 * The contents of what is in the pane, let down from its title: a press on
 * one goes there and puts the list away; a press anywhere else, or Escape,
 * only puts it away.
 */
export function ContentsList(props: ContentsListProps) {
  const dismiss = useRef(props.onDismiss)
  dismiss.current = props.onDismiss
  const list = useRef<HTMLUListElement | null>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') dismiss.current()
    }
    document.addEventListener('keydown', onKey)
    // Opened on where the reader is, in a long list.
    list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  return (
    <>
      <div class="contents-backdrop" onClick={props.onDismiss} />
      <div class="contents-list" role="dialog" aria-label={props.label}>
        <ul ref={list}>
          {props.items.map((item) => (
            <li key={item.key} class={item.current ? 'on' : ''} style={{ '--depth': item.depth ?? 0 }}>
              <button
                type="button"
                aria-current={item.current ? 'true' : undefined}
                onClick={() => props.onPick(item.key)}
              >
                {item.html !== undefined ? (
                  // Escaped by whoever made it, with nothing but its mathematics drawn.
                  <span class="contents-label" dangerouslySetInnerHTML={{ __html: item.html }} />
                ) : (
                  <span class="contents-label">{item.label}</span>
                )}
                {item.note && <span class="muted">{item.note}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
