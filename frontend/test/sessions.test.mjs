/**
 * Workspaces: what was on screen in one, and which conversations are its own.
 *
 * What is pinned: a saved view is read back trusting none of it, each
 * workspace has an address — and an address from before there were any still
 * names a conversation — and a workspace is come back to on the conversation
 * that was on show in it.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  addressOf,
  besideClosed,
  closed,
  conversationsOf,
  conversationToShow,
  EMPTY_VIEW,
  HOME_ADDRESS,
  MAX_OPEN,
  opened,
  readView,
  sessionInAddress,
  targetKey,
  workspaceInAddress,
} from './bundle/sessionView.mjs'

const chat = (id, fields = {}) => ({
  conversation_id: id,
  title: id,
  kind: 'chat',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  turn_count: 1,
  status: 'idle',
  last_run_status: 'succeeded',
  resumable: true,
  view: null,
  closed: false,
  ...fields,
})

test('a saved view is read back as it was kept', () => {
  const view = {
    target: { kind: 'summary', documentId: 'doc-002' },
    documentId: 'doc-002',
    page: 14,
    attached: ['doc-002', 'doc-005'],
    library: true,
    texts: [{ kind: 'note', noteId: 'plan' }, { kind: 'summary', documentId: 'doc-002' }, { kind: 'skill' }],
    papers: ['doc-005', 'doc-002'],
    // The tags the papers were narrowed by, and the conversation on show.
    tags: ['field:labor', 'jmp:2026'],
    conversation: 'conv-1a2b',
  }
  assert.deepEqual(readView(JSON.parse(JSON.stringify(view))), view)
  // A view kept before there was a list of what is open has none, and is read all the same.
  const { texts: _texts, papers: _papers, ...before } = view
  assert.deepEqual(readView(before), { ...view, texts: [], papers: [] })
  // One kept before there were workspaces has no tags and names no conversation.
  const { tags: _tags, conversation: _conversation, ...session } = view
  assert.deepEqual(readView(session), { ...view, tags: [], conversation: null })
  assert.deepEqual(readView({ tags: ['a', 3, null, 'b'], conversation: 7 }), {
    ...EMPTY_VIEW,
    tags: ['a', 'b'],
  })
  assert.deepEqual(readView({ target: { kind: 'note', noteId: 'plan' } }).target, { kind: 'note', noteId: 'plan' })
  assert.deepEqual(readView({ target: { kind: 'skill' } }).target, { kind: 'skill' })
})

test('what cannot be a view is read as nothing open, not trusted', () => {
  for (const junk of [null, undefined, 'x', 7, [], {}]) assert.deepEqual(readView(junk), EMPTY_VIEW)
  assert.deepEqual(
    readView({
      target: { kind: 'note' }, // no note named
      documentId: 12,
      page: -3,
      attached: ['doc-001', 4, null],
      library: 'yes',
    }),
    { ...EMPTY_VIEW, attached: ['doc-001'] },
  )
  assert.deepEqual(readView({ target: { kind: 'elsewhere', url: 'https://x' } }).target, { kind: 'empty' })
  assert.equal(readView({ page: 3.7 }).page, 3)
})

test('each workspace has an address, and an address names at most one', () => {
  assert.equal(addressOf('ws-1a2b'), '/w/ws-1a2b')
  assert.equal(workspaceInAddress('/w/ws-1a2b'), 'ws-1a2b')
  assert.equal(workspaceInAddress('/w/ws-1a2b/'), 'ws-1a2b')
  assert.equal(HOME_ADDRESS, '/')
  for (const other of ['/', '/w/', '/w/a/b', '/notes/ws-1', '/w/../x', '/login', '/s/conv-1a2b']) {
    assert.equal(workspaceInAddress(other), null, other)
  }
  // An address kept from before there were workspaces names a conversation:
  // it is read still, to lead to the workspace that conversation is in.
  assert.equal(sessionInAddress('/s/conv-1a2b'), 'conv-1a2b')
  assert.equal(sessionInAddress('/s/conv-1a2b/'), 'conv-1a2b')
  for (const other of ['/', '/s/', '/s/a/b', '/w/ws-1a2b', '/s/../x']) {
    assert.equal(sessionInAddress(other), null, other)
  }
})

test('a workspace has the conversations had in it, and no others', () => {
  // As the server lists them: most recently used first.
  const listed = [
    chat('c', { workspace_id: 'ws-1' }),
    chat('x', { workspace_id: 'ws-2' }),
    chat('a', { workspace_id: 'ws-1' }),
    chat('loose', { workspace_id: null }),
    chat('older'), // from a server that says nothing of workspaces
    { ...chat('bg', { workspace_id: 'ws-1' }), kind: 'system' },
  ]
  const ids = (conversations) => conversations.map((conversation) => conversation.conversation_id)
  // In the order given, and never the background one.
  assert.deepEqual(ids(conversationsOf(listed, 'ws-1')), ['c', 'a'])
  assert.deepEqual(ids(conversationsOf(listed, 'ws-2')), ['x'])
  assert.deepEqual(ids(conversationsOf(listed, 'ws-3')), [])
  // Those in no workspace: what can be brought into one.
  assert.deepEqual(ids(conversationsOf(listed, null)), ['loose', 'older'])
})

test('a workspace is come back to on the conversation that was on show in it', () => {
  const listed = [
    chat('c', { workspace_id: 'ws-1' }),
    chat('x', { workspace_id: 'ws-2' }),
    chat('a', { workspace_id: 'ws-1' }),
  ]
  assert.equal(conversationToShow(listed, 'ws-1', 'a'), 'a')
  // One that is no longer its own — brought into another, or deleted — is
  // not shown: the one used latest is.
  assert.equal(conversationToShow(listed, 'ws-1', 'x'), 'c')
  assert.equal(conversationToShow(listed, 'ws-1', 'gone'), 'c')
  assert.equal(conversationToShow(listed, 'ws-1', null), 'c')
  // A workspace with none yet has none to show.
  assert.equal(conversationToShow(listed, 'ws-3', null), null)
})

test('what is open in a session is read back trusting none of it', () => {
  const read = readView({
    texts: [{ kind: 'note', noteId: 'plan' }, { kind: 'note' }, 'x', { kind: 'empty' }, { kind: 'skill' }],
    papers: ['doc-001', 7, null, 'doc-002'],
  })
  assert.deepEqual(read.texts, [{ kind: 'note', noteId: 'plan' }, { kind: 'skill' }])
  assert.deepEqual(read.papers, ['doc-001', 'doc-002'])
  assert.deepEqual(readView({ texts: 'all of them', papers: {} }), EMPTY_VIEW)
  // No more than can be kept open are kept: the latest opened.
  const many = Array.from({ length: MAX_OPEN + 5 }, (_unused, index) => `doc-${index}`)
  assert.deepEqual(readView({ papers: many }).papers, many.slice(-MAX_OPEN))
})

test('a text is told from another by what it is of', () => {
  assert.equal(targetKey({ kind: 'note', noteId: 'plan' }), 'note:plan')
  assert.equal(targetKey({ kind: 'summary', documentId: 'doc-002' }), 'summary:doc-002')
  assert.equal(targetKey({ kind: 'skill' }), 'skill:summary')
  assert.notEqual(targetKey({ kind: 'note', noteId: 'doc-002' }), targetKey({ kind: 'summary', documentId: 'doc-002' }))
})

test('opening adds to what is open, at the end, and only once', () => {
  const same = (id) => id
  const one = opened([], 'a', same)
  assert.deepEqual(one, ['a'])
  const two = opened(one, 'b', same)
  assert.deepEqual(two, ['a', 'b'])
  // Going back to one already open is not opening it again: the list does
  // not shuffle, and is the very same list.
  assert.equal(opened(two, 'a', same), two)
  // Texts are told apart by what they are of, not by being the same object.
  const texts = opened([{ kind: 'note', noteId: 'plan' }], { kind: 'note', noteId: 'plan' }, targetKey)
  assert.equal(texts.length, 1)
  // The one opened longest ago gives way when there are too many.
  let full = []
  for (let index = 0; index < MAX_OPEN + 2; index += 1) full = opened(full, `doc-${index}`, same)
  assert.equal(full.length, MAX_OPEN)
  assert.equal(full[0], 'doc-2')
  assert.equal(full.at(-1), `doc-${MAX_OPEN + 1}`)
})

test('closing takes one away, and says where to go from the one on show', () => {
  const same = (id) => id
  const open = ['a', 'b', 'c']
  assert.deepEqual(closed(open, 'b', same), ['a', 'c'])
  assert.equal(closed(open, 'z', same), open, 'closing what is not open changed the list')
  assert.deepEqual(open, ['a', 'b', 'c'], 'the list given was changed in place')
  // The one opened after it takes its place; the last one hands over to the one before.
  assert.equal(besideClosed(open, 'a', same), 'b')
  assert.equal(besideClosed(open, 'b', same), 'c')
  assert.equal(besideClosed(open, 'c', same), 'b')
  // The only one open leaves nothing; so does one that was not open.
  assert.equal(besideClosed(['a'], 'a', same), null)
  assert.equal(besideClosed(open, 'z', same), null)
})
