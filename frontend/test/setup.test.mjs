/**
 * What there is to set up around a project, and where each stands: decided
 * from what the server says and what the browser remembers.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setupItems } from './bundle/setupItems.mjs'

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

test('the four, in the order they are listed', () => {
  assert.deepEqual(setupItems(facts()).map((item) => item.key), ['bookmark', 'mcp', 'storage', 'git'])
})

test('with nothing set up, each says so and says how', () => {
  const items = byKey(setupItems(facts()))
  for (const item of Object.values(items)) {
    assert.equal(item.state, 'off', item.key)
    assert.ok(item.says && item.how, item.key)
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
