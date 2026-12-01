/**
 * Which pane a Ctrl-F is for.
 *
 * The browser's own find reads the page as it stands, and neither a note nor
 * a paper is all there: a long note is drawn only where it is in view, and a
 * paper only on the pages near it. So each has a find of its own, over the
 * whole of its text, and a Ctrl-F has to go to one of them — or be left to
 * the browser, when it is about neither.
 *
 * A pane that can be searched says so with `data-find`. The one meant is the
 * one being worked in: where the keyboard is, else where something is
 * selected, else what the pointer is over, else the only one on screen.
 * Typing somewhere else — the chat, a field of the library — is about that,
 * and is left alone.
 */
export function findPane(): Element | null {
  const panes = Array.from(document.querySelectorAll<HTMLElement>('[data-find]')).filter(
    (pane) => pane.getClientRects().length > 0,
  )
  if (panes.length === 0) return null
  const holding = (node: Node | null): Element | null =>
    (node && panes.find((pane) => pane.contains(node))) || null

  const active = document.activeElement
  if (active && active !== document.body) {
    const pane = holding(active)
    if (pane) return pane
    if (active.closest('input, textarea, select, [contenteditable="true"]')) return null
  }
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed) {
    const pane = holding(selection.anchorNode)
    if (pane) return pane
  }
  // A paper peeked at lies over the one in its pane: the one under the pointer.
  const under = panes.filter((pane) => pane.matches(':hover'))
  if (under.length > 0) return under[under.length - 1]!
  return panes.length === 1 ? panes[0]! : null
}

/** Whether a key press is the one that asks to find: Ctrl-F, or Cmd-F on a Mac. */
export function asksToFind(event: KeyboardEvent): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'f'
  )
}
