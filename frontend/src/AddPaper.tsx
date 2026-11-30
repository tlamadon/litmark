/**
 * The page for adding a paper from the web: `/add`.
 *
 * It is where the "Add to Litmark" bookmark lands, with the page it was
 * pressed on and the PDF that page named; and it is where the bookmark is got
 * from, come to with nothing. Either way it is one form: the address of a
 * PDF, and a button. Nothing is fetched until the button is pressed — what
 * brought the reader here may have been a link on some site, not their own
 * bookmark — and the address is shown in full, so what is pressed for is seen.
 *
 * A page of its own, not a view of the application: it is opened beside the
 * paper's page, does one thing, and is closed.
 */

import { useMemo, useRef, useState } from 'preact/hooks'

import { api, ApiError, type DocumentRecord } from './api'
import { bookmarklet, offeredIn } from './bookmarklet'
import { BOOKMARKED_KEY } from './setupItems'

type Outcome =
  | { kind: 'asking' }
  | { kind: 'fetching' }
  | { kind: 'added'; document: DocumentRecord; duplicate: boolean }
  | { kind: 'failed'; message: string }

const hostOf = (address: string): string => {
  try {
    return new URL(address).host
  } catch {
    return ''
  }
}

export function AddPaper() {
  const offered = useMemo(() => offeredIn(window.location.search), [])
  // The PDF where the page named one; the page itself where it did not —
  // which is right when the page is the PDF, or an arXiv abstract.
  const [address, setAddress] = useState(offered.pdf || offered.page)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'asking' })
  const [dragHint, setDragHint] = useState(false)
  const input = useRef<HTMLInputElement | null>(null)
  const host = hostOf(address.trim())
  const busy = outcome.kind === 'fetching'

  const add = async (): Promise<void> => {
    const url = address.trim()
    if (!url || busy) return
    setOutcome({ kind: 'fetching' })
    try {
      const added = await api.addFromWeb(url)
      setOutcome({ kind: 'added', document: added.document, duplicate: added.duplicate })
    } catch (error) {
      setOutcome({
        kind: 'failed',
        message:
          error instanceof ApiError
            ? error.body.message
            : 'Litmark could not be reached. Is it still running?',
      })
    }
  }

  return (
    <main class="add-page">
      <section class="add-card" aria-labelledby="add-title">
        <h1 id="add-title">Add a paper to Litmark</h1>

        {outcome.kind === 'added' ? (
          <div class="add-done" role="status">
            <p class="add-paper-title">
              {/* Until its text is read the library knows it by its file's name. */}
              {outcome.document.label ?? (offered.title || outcome.document.display_title)}
            </p>
            <p>
              {outcome.duplicate
                ? 'This paper is already in the library.'
                : 'Added to the library. Its text is being read, and a summary follows where an agent is set up.'}
            </p>
            <p class="add-actions">
              <a class="primary" href="/">
                Open Litmark
              </a>
              <button type="button" class="ghost" onClick={() => window.close()}>
                Close this tab
              </button>
            </p>
          </div>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void add()
            }}
          >
            {offered.title && <p class="add-paper-title">{offered.title}</p>}
            {offered.page && (
              <p class="muted add-from">
                From <span title={offered.page}>{hostOf(offered.page)}</span>
                {offered.pdf
                  ? ', which names this file as the paper:'
                  : ', which names no PDF. Litmark will try the page itself; if that is not the paper, put the address of its PDF here:'}
              </p>
            )}
            <label class="add-address">
              <span>Address of the PDF</span>
              <input
                ref={input}
                type="url"
                inputMode="url"
                required
                placeholder="https://…"
                value={address}
                disabled={busy}
                onInput={(event) => {
                  setAddress((event.target as HTMLInputElement).value)
                  if (outcome.kind === 'failed') setOutcome({ kind: 'asking' })
                }}
              />
            </label>
            {outcome.kind === 'failed' && (
              <p class="add-problem" role="alert">
                {outcome.message} If the paper is behind a sign-in, download the PDF in your browser
                and drop it into Litmark's library instead.
              </p>
            )}
            <p class="add-actions">
              <button type="submit" class="primary" disabled={busy || !address.trim()}>
                {busy ? 'Fetching…' : host ? `Fetch from ${host} and add` : 'Fetch and add'}
              </button>
              <a class="ghost" href="/">
                Cancel
              </a>
            </p>
          </form>
        )}
      </section>

      <section class="add-card add-bookmark" aria-labelledby="add-bookmark-title">
        <h2 id="add-bookmark-title">From the page of a paper, in one press</h2>
        <p>
          Drag this to your bookmarks bar:{' '}
          <a
            class="bookmarklet"
            href={bookmarklet(window.location.origin)}
            title="Drag this to the bookmarks bar"
            // Dragged out of the page: taken, as far as a page can tell. The
            // page of workspaces says so (see `setupItems.ts`).
            onDragEnd={() => {
              try {
                window.localStorage.setItem(BOOKMARKED_KEY, new Date().toISOString())
              } catch {
                /* a browser that keeps nothing: it is only not remembered */
              }
            }}
            // Pressed here it would send this page; it is for dragging.
            onClick={(event) => {
              event.preventDefault()
              setDragHint(true)
            }}
          >
            Add to Litmark
          </a>
        </p>
        {dragHint && (
          <p class="muted" role="status">
            It does nothing pressed here: drag it to the bookmarks bar, and press it on the page of
            a paper.
          </p>
        )}
        <p class="muted">
          Pressed on a paper's page — arXiv, a working paper, a journal — it opens this page with
          the paper's PDF filled in, for you to confirm. Litmark fetches the file itself, as anyone
          on the web could: a paper your library or a subscription gives you is one to download and
          drop in.
        </p>
      </section>
    </main>
  )
}
