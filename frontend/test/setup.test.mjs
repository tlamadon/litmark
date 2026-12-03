/**
 * What there is to set up around a project, and where each stands: decided
 * from what the server says and what the browser remembers.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { inDays, setupItems, signInEnds } from './bundle/setupItems.mjs'

const ORIGIN = 'https://litmark.example:10000'
const off = {
  git: { enabled: false, state: 'off', message: 'Not a git repository' },
  storage: {
    enabled: false, backend: null, where: null, problem: null, prefetch: false,
    documents: 3, pdfs_here: 3, synced_at: null, error: null,
  },
  running: false,
}
const facts = (over = {}) => ({
  origin: ORIGIN, root: '/srv/research', bookmarked: false, mcp: false, sync: off, ...over,
})
const byKey = (items) => Object.fromEntries(items.map((item) => [item.key, item]))

test('what is listed, in the order it is listed', () => {
  assert.deepEqual(
    setupItems(facts()).map((item) => item.key),
    ['agent', 'bookmark', 'mcp', 'storage', 'git', 'skill'],
  )
})

test('the agent: ready, or what it lacks and what puts that right', () => {
  const agent = (over) =>
    byKey(setupItems(facts({ agent: { backend: 'claude', ready: false, message: 'said by the server', ...over } }))).agent

  const ready = agent({ ready: true })
  assert.equal(ready.state, 'on')
  assert.match(ready.says, /^Ready/)
  // Seen to be there, not tried: the page does not claim the credential works.
  assert.match(ready.how, /not tried/)
  assert.equal(ready.code, undefined)

  const standIn = agent({ ready: true, backend: 'fake' })
  assert.equal(standIn.state, 'on')
  assert.equal(standIn.marked, 'A stand-in')
  assert.match(standIn.says, /stand-in/)

  const none = agent({ missing: 'sdk' })
  assert.equal(none.state, 'off')
  assert.equal(none.code, "pip install 'litmark[claude]'")

  const noRuntime = agent({ missing: 'runtime' })
  assert.equal(noRuntime.state, 'partial')
  assert.match(noRuntime.how, /Claude Code/)
  // Nothing to type that this page can vouch for: where to read about it instead.
  assert.equal(noRuntime.code, undefined)
  assert.match(noRuntime.link.href, /^https:\/\/code\.claude\.com\//)

  const noCredential = agent({ missing: 'credentials' })
  assert.equal(noCredential.state, 'partial')
  // Both ways in, as the server looks for them, and the server started again.
  assert.match(noCredential.code, /export ANTHROPIC_API_KEY=…/)
  assert.match(noCredential.code, /claude setup-token\nexport CLAUDE_CODE_OAUTH_TOKEN=…/)
  assert.match(noCredential.code, /litmark serve \/srv\/research$/)
  assert.match(noCredential.how, /never kept in the project/)
  // No credential is ever on the page: only where one goes.
  assert.ok(!/sk-ant/.test(JSON.stringify(noCredential)))

  // Not ready for a reason there is no remedy here for: as the server says it.
  const other = agent({})
  assert.equal(other.state, 'problem')
  assert.equal(other.says, 'said by the server')
  assert.match(other.code, /^litmark doctor /)

  // Before the server has said anything, nothing is claimed.
  assert.equal(byKey(setupItems(facts())).agent.state, 'off')
})

test('the summarizing skill is there to be opened, and says whether it is still the first one', () => {
  for (const known of [undefined, null, { customised: false }]) {
    const item = byKey(setupItems(facts({ skill: known }))).skill
    assert.equal(item.state, 'off')
    // Not "not set up": every project has one, and summaries are written by it.
    assert.equal(item.marked, 'The one every project starts with')
    assert.deepEqual(item.open, { what: 'skill', label: 'Open the skill' })
  }
  const learned = byKey(setupItems(facts({ skill: { customised: true } }))).skill
  assert.equal(learned.state, 'on')
  assert.equal(learned.marked, 'Learned from you')
  assert.match(learned.says, /learned from you/)
  assert.deepEqual(learned.open, { what: 'skill', label: 'Open the skill' })
  // Opened in the application, not at an address or by typing something.
  assert.equal(learned.link, undefined)
  assert.equal(learned.code, undefined)
})

test('with nothing set up, each says so and says how', () => {
  const items = byKey(setupItems(facts()))
  for (const item of Object.values(items)) {
    assert.equal(item.state, 'off', item.key)
    assert.ok(item.says && item.how, item.key)
    // Only the skill's mark means something other than "not set up".
    assert.equal(item.marked !== undefined, item.key === 'skill', item.key)
  }
  assert.deepEqual(items.bookmark.link, { href: '/add', label: 'Get the bookmark' })
  assert.match(items.mcp.code, /LITMARK_MCP_TOKEN=.*\nlitmark serve \/srv\/research$/)
  assert.match(items.storage.code, /^\[storage\]\nbackend = "directory"/)
  assert.match(items.storage.how, /rclone/)
  assert.match(items.git.code, /^litmark sync \/srv\/research --git-remote /)
})

test('before the server has said where sync stands, nothing is claimed of it', () => {
  const items = byKey(setupItems(facts({ sync: null, mcp: null })))
  assert.deepEqual([items.mcp.state, items.storage.state, items.git.state], ['off', 'off', 'off'])
})

test('a folder with a space in its name is quoted where it is to be typed', () => {
  const items = byKey(setupItems(facts({ root: '/home/me/My Research' })))
  assert.match(items.git.code, /^litmark sync '\/home\/me\/My Research' /)
})

test('the bookmark is known only by what the browser remembers', () => {
  const item = byKey(setupItems(facts({ bookmarked: true }))).bookmark
  assert.equal(item.state, 'on')
  assert.equal(item.link.href, '/add')
})

test('MCP on: where it is, and how to connect, with the token never shown', () => {
  const item = byKey(setupItems(facts({ mcp: true }))).mcp
  assert.equal(item.state, 'on')
  assert.match(item.says, new RegExp(`${ORIGIN}/mcp`))
  assert.match(item.code, new RegExp(`^claude mcp add --transport http litmark ${ORIGIN}/mcp `))
  assert.match(item.code, /Bearer \$LITMARK_MCP_TOKEN/)
})

test('a store in place says where; one that is wrong says what is wrong', () => {
  const storage = { ...off.storage, enabled: true, backend: 's3', where: 's3://my-papers/research', documents: 9, pdfs_here: 4 }
  const on = byKey(setupItems(facts({ sync: { ...off, storage } }))).storage
  assert.equal(on.state, 'on')
  assert.match(on.says, /s3:\/\/my-papers\/research/)
  assert.match(on.how, /^4 of 9 /)

  const misnamed = { ...off.storage, problem: 'The bucket named in project.toml does not exist.' }
  const wrong = byKey(setupItems(facts({ sync: { ...off, storage: misnamed } }))).storage
  assert.equal(wrong.state, 'problem')
  assert.equal(wrong.says, misnamed.problem)

  const failed = { ...storage, error: 'The store could not be reached.' }
  assert.equal(byKey(setupItems(facts({ sync: { ...off, storage: failed } }))).storage.state, 'problem')
})

test('git: published, kept here only, or in trouble', () => {
  const git = (over) => byKey(setupItems(facts({ sync: { ...off, git: { enabled: true, automatic: true, ...over } } }))).git

  const synced = git({ state: 'synced', message: 'Up to date', remote: 'git@github.com:me/research.git' })
  assert.equal(synced.state, 'on')
  assert.match(synced.says, /git@github\.com:me\/research\.git/)
  // Work waiting to be saved or published is still a remote in place.
  assert.equal(git({ state: 'dirty', message: '2 changes to save', remote: 'git@github.com:me/research.git' }).state, 'on')

  const local = git({ state: 'local', message: 'Saved in git here; no remote to publish to', remote: null })
  assert.equal(local.state, 'partial')
  assert.match(local.code, /--git-remote/)

  const conflict = git({ state: 'conflict', message: 'The same lines were changed here and elsewhere.', remote: 'git@github.com:me/research.git' })
  assert.equal(conflict.state, 'problem')
  assert.equal(conflict.says, 'The same lines were changed here and elsewhere.')
  assert.equal(conflict.code, undefined)
})

test('the agent\'s sign-in: whose it is, when it ends, and what it is used in place of', () => {
  const NOW = Date.parse('2026-12-03T12:00:00Z')
  const account = (over = {}) => ({
    known: true, signed_in: true, by: 'sign-in', email: 'reader@example.org',
    expires_at: '2026-12-31T02:30:10.125Z', environment: [], set_aside: [], ...over,
  })
  const agent = (over, more = {}) =>
    byKey(setupItems(facts({ now: NOW, agent: { backend: 'claude', ready: true, message: 'ok', account: over, ...more } }))).agent

  // A sign-in the runtime keeps is said as that: whose, and until when.
  const signedIn = agent(account())
  assert.equal(signedIn.state, 'on')
  assert.equal(signedIn.says, 'Ready: signed in as reader@example.org')
  assert.match(signedIn.how, /ends on .*2026/)
  assert.match(signedIn.how, /nothing has to be started again/)
  assert.ok(!/not tried/.test(signedIn.how), 'a sign-in the runtime vouches for is not called untried')

  // Near its end it is said before anything fails, and marked.
  const soon = agent(account({ expires_at: '2026-12-06T18:00:00Z' }))
  assert.equal(soon.state, 'partial')
  assert.equal(soon.marked, 'Its sign-in ends soon')
  assert.equal(soon.says, 'Ready, signed in as reader@example.org — the sign-in ends in 3 days')
  const over = agent(account({ expires_at: '2026-12-01T00:00:00Z' }))
  assert.equal(over.state, 'problem')
  assert.match(over.says, /the sign-in ended on/)
  assert.match(over.how, /Sign in again below/)

  // Made here over a token the server was started with: said, by the token's name only.
  const instead = agent(account({ environment: ['CLAUDE_CODE_OAUTH_TOKEN'], set_aside: ['CLAUDE_CODE_OAUTH_TOKEN'] }))
  assert.match(instead.how, /used in place of `CLAUDE_CODE_OAUTH_TOKEN`, which the server was started with/)

  // A credential in the environment is seen and not tried, and can be signed in over.
  const fromEnvironment = agent(account({ by: 'environment', email: null, expires_at: null, environment: ['ANTHROPIC_API_KEY'] }))
  assert.equal(fromEnvironment.state, 'on')
  assert.match(fromEnvironment.how, /`ANTHROPIC_API_KEY`.*not tried.*A sign-in made below is used instead/s)

  // Not signed in, where the runtime could be asked: the remedy is on the page.
  const signedOut = agent(account({ signed_in: false, by: null, email: null, expires_at: null }), { ready: false, missing: 'credentials' })
  assert.equal(signedOut.says, 'Installed, and not signed in')
  assert.match(signedOut.how, /^Sign in below/)
  // Where it could not be asked, nothing is made of what it did not say.
  const unknown = agent({ ...account(), known: false })
  assert.match(unknown.how, /not tried/)

  // When it ends, in days — and nothing said of one that has no end known.
  assert.deepEqual(
    [signInEnds(account(), NOW).days, signInEnds(account(), NOW).soon, signInEnds(account(), NOW).over],
    [27, false, false],
  )
  assert.deepEqual([inDays(0), inDays(1), inDays(5)], ['today', 'tomorrow', 'in 5 days'])
  assert.equal(signInEnds(account({ expires_at: null }), NOW), null)
  assert.equal(signInEnds(account({ signed_in: false }), NOW), null)
  assert.equal(signInEnds(null, NOW), null)
  assert.equal(signInEnds(account({ expires_at: 'not a date' }), NOW), null)
})
