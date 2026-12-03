/**
 * Signing the agent in, from the page.
 *
 * The agent answers with a sign-in its own runtime keeps, and that sign-in
 * ends. Renewing it used to mean a terminal where the server runs — or, for a
 * server in a container, a new token put in its environment and the
 * container started again. Here it is two steps, done from wherever the
 * reader is:
 *
 *  1. open the provider's own sign-in page, which gives a code;
 *  2. paste the code here.
 *
 * The server hands the code to the runtime, which keeps the sign-in itself:
 * nothing of it is shown here or kept in the project, and nothing has to be
 * started again.
 */

import { useEffect, useState } from 'preact/hooks'

import { api, type AgentAccount } from './api'

export interface AgentSignInProps {
  /** Where the sign-in stands, as far as is known; null before the runtime has said. */
  account: AgentAccount | null
  /** The sign-in changed: signed in, or out. */
  onChanged: (account: AgentAccount) => void
}

const why = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback

export function AgentSignIn(props: AgentSignInProps) {
  const { account } = props
  // The page to sign in at, once a sign-in is begun — here, or in another
  // window, which is taken up where it was left.
  const [url, setUrl] = useState<string | null>(account?.signing_in?.url ?? null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (account?.signing_in?.url) setUrl((before) => before ?? account.signing_in!.url)
  }, [account?.signing_in?.url])

  const begin = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      setUrl((await api.beginSignIn()).url)
      setCode('')
    } catch (error) {
      setProblem(why(error, 'The sign-in could not be started.'))
    } finally {
      setBusy(false)
    }
  }
  const finish = async (event: Event): Promise<void> => {
    event.preventDefault()
    if (!code.trim()) return
    setBusy(true)
    setProblem(null)
    try {
      props.onChanged(await api.finishSignIn(code.trim()))
      setUrl(null)
      setCode('')
    } catch (error) {
      setProblem(why(error, 'The code was not taken.'))
      // Refused for how it looks, the same sign-in still waits; otherwise it
      // is over, and has to be begun again.
      const still = await api.account().catch(() => null)
      if (!still?.signing_in) setUrl(null)
    } finally {
      setBusy(false)
    }
  }
  const cancel = async (): Promise<void> => {
    setUrl(null)
    setCode('')
    setProblem(null)
    await api.cancelSignIn().catch(() => undefined)
  }
  const signOut = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      props.onChanged(await api.signOutAgent())
    } catch (error) {
      setProblem(why(error, 'The agent could not be signed out.'))
    } finally {
      setBusy(false)
    }
  }

  const here = account?.by === 'sign-in'
  return (
    <div class="agent-sign-in" data-signed-in={account?.signed_in ? 'yes' : 'no'}>
      {url === null ? (
        <p class="sign-in-actions">
          <button
            type="button"
            class="sign-in-begin"
            data-action="agent-sign-in"
            disabled={busy}
            title="Sign the agent in with a Claude subscription: a page to open, and a code to bring back"
            onClick={() => void begin()}
          >
            {here ? 'Sign in again' : 'Sign in'}
          </button>
          {/* Only a sign-in made from this page is this page's to end: one made
              at a terminal where the server runs is what that terminal goes by. */}
          {here && account?.made_here && (
            <button
              type="button"
              class="link"
              data-action="agent-sign-out"
              disabled={busy}
              title={
                account && account.set_aside.length > 0
                  ? `End this sign-in: the agent goes back to ${account.set_aside.join(', ')}, which the server was started with`
                  : 'End this sign-in'
              }
              onClick={() => void signOut()}
            >
              Sign out
            </button>
          )}
        </p>
      ) : (
        <form class="sign-in-steps" onSubmit={(event) => void finish(event)}>
          <ol>
            <li>
              <a
                class="sign-in-page"
                data-action="agent-sign-in-page"
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open Claude’s sign-in page
                <span aria-hidden="true"> ↗</span>
              </a>{' '}
              and sign in there. It ends by showing a code.
            </li>
            <li>
              <label>
                Paste the code here:
                <input
                  type="text"
                  value={code}
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck={false}
                  placeholder="the whole of it, with the # in the middle"
                  aria-label="The code from the sign-in page"
                  onInput={(event) => setCode((event.target as HTMLInputElement).value)}
                />
              </label>
            </li>
          </ol>
          <p class="sign-in-actions">
            <button type="submit" data-action="agent-sign-in-finish" disabled={busy || !code.trim()}>
              {busy ? 'Signing in…' : 'Finish signing in'}
            </button>
            <button type="button" class="link" disabled={busy} onClick={() => void cancel()}>
              Cancel
            </button>
          </p>
        </form>
      )}
      {problem && (
        <p class="conv-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}
