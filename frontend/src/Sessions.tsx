/**
 * A name, up to be typed over where it stands: a workspace's, in the top bar
 * and on its card.
 */

import { useLayoutEffect, useRef, useState } from 'preact/hooks'

export * from './sessionView'

/** A name, up to be typed over. Enter keeps it; Escape leaves it as it was. */
export function SessionName(props: {
  label: string
  onKeep: (title: string) => Promise<void>
  onDone: () => void
}) {
  const [title, setTitle] = useState(props.label)
  const [problem, setProblem] = useState<string | null>(null)
  const input = useRef<HTMLInputElement | null>(null)
  // Settled once: Enter is followed by the field losing focus, which must not
  // keep the name a second time, and Escape by a blur that must not keep it.
  const settled = useRef(false)
  // Before the tab is drawn, not after: what is typed next belongs to the field.
  useLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  const keep = async (): Promise<void> => {
    if (settled.current) return
    // What the field holds now, not what was last drawn: Enter can come
    // straight after the last letter.
    const wanted = (input.current?.value ?? title).trim()
    // Emptied, or left as it was: nothing to say to the server.
    if (!wanted || wanted === props.label) {
      settled.current = true
      props.onDone()
      return
    }
    settled.current = true
    try {
      await props.onKeep(wanted)
      props.onDone()
    } catch (error) {
      settled.current = false
      setProblem(error instanceof Error ? error.message : 'That did not work.')
      input.current?.focus()
    }
  }

  return (
    <input
      ref={input}
      class="session-name"
      type="text"
      value={title}
      maxLength={200}
      aria-label="Workspace name"
      aria-invalid={problem !== null}
      title={problem ?? 'Enter to keep the name, Escape to leave it as it was'}
      onInput={(event) => {
        setTitle((event.target as HTMLInputElement).value)
        setProblem(null)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          void keep()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          // Its own, not the page's: Escape here only gives up the renaming.
          event.stopPropagation()
          settled.current = true
          props.onDone()
        }
      }}
      onBlur={() => void keep()}
    />
  )
}
