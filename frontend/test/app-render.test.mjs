/**
 * Executes the real application bundle in a DOM.
 *
 * This is the check that was missing: the server can serve every asset with a
 * 200 and the page can still be blank, because nothing had ever *run* the
 * JavaScript. Any import-time or first-render exception fails here.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { JSDOM } from 'jsdom'

import { mediaMatches } from './media.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const STATE = {
  project: { name: 'Demo', root: '/tmp/demo', schema_version: 1 },
  agent: {
    backend: 'claude',
    installed: true,
    authenticated: true,
    ready: true,
    message: 'ready',
    detail: null,
    models: ['opus', 'sonnet', 'haiku'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    default_model: 'claude-opus-5',
    default_effort: null,
  },
  documents: [
    {
      document_id: 'doc-001',
      sha256: 'abc',
      original_filename: 'paper.pdf',
      display_title: 'A Paper',
      title: 'A Paper',
      authors: null,
      year: null,
      page_count: 2,
      byte_size: 1000,
      imported_at: '2026-01-01T00:00:00Z',
      tags: ['field:labor', 'jmp:2026'],
      searchable: true,
      extraction: { status: 'ok', quality: 'ok', warnings: [], error: null },
      summary: { status: 'ready', error: null, generated_at: null },
      summary_text: '## Summary\n\nSomething [cited](source:ref-001).',
      summary_revision: 'rev-s',
    },
  ],
  tags: [
    { tag: 'field:labor', count: 1 },
    { tag: 'jmp:2026', count: 1 },
  ],
  notes: [
    { note_id: 'welcome', title: 'Welcome', revision: 'rev-1', modified_at: '2026-01-01T00:00:00Z' },
  ],
  conversations: [],
  latest_seq: 9,
}

const CONVERSATION = {
  conversation_id: 'conv-1',
  title: 'What does the paper assume?',
  kind: 'chat',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  turn_count: 1,
  status: 'idle',
  last_run_status: 'succeeded',
  resumable: true,
  model: 'haiku',
  effort: 'low',
  workspace_id: 'ws-1',
}
STATE.conversations = [CONVERSATION]
// The workspace it is had in: one line of work, not named yet.
const WORKSPACE = {
  workspace_id: 'ws-1',
  title: '',
  untitled: true,
  view: null,
  closed: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}
STATE.workspaces = [WORKSPACE]

// One finished turn, as the server keeps it: the request and its durable
// events. The chat is drawn from these, so a reload shows what the turn did.
const event = (seq, type, payload = {}) => ({
  seq,
  type,
  conversation_id: 'conv-1',
  run_id: 'run-1',
  created_at: '2026-01-01T00:00:00Z',
  ...payload,
})
const TURN = {
  run_id: 'run-1',
  status: 'succeeded',
  kind: 'chat',
  label: null,
  error: null,
  usage: { num_turns: 3, duration_ms: 5600, cost_usd: 0.0425 },
  started_at: '2026-01-01T00:00:00Z',
  ended_at: '2026-01-01T00:00:06Z',
  message: {
    message_id: 'msg-1',
    role: 'user',
    content: 'What does the paper assume?',
    run_id: 'run-1',
    context: { note_id: 'welcome', document_ids: ['doc-001'] },
    created_at: '2026-01-01T00:00:00Z',
  },
  reply: null,
  events: [
    event(1, 'run_started', { kind: 'chat' }),
    event(2, 'tool_started', { tool: 'read_pages', tool_use_id: 't1', input: { document_id: 'doc-001', pages: [1, 2] } }),
    event(3, 'tool_finished', { tool: 'read_pages', tool_use_id: 't1', is_error: false, result: { pages: [{}, {}] } }),
    event(4, 'tool_started', { tool: 'resolve_source', tool_use_id: 't2', input: { document_id: 'doc-001', page_number: 2, quote: 'orthogonal to the timing' } }),
    event(5, 'tool_finished', { tool: 'resolve_source', tool_use_id: 't2', is_error: false, result: { status: 'resolved', reference_id: 'ref-001', quote: 'orthogonal to the timing' } }),
    event(6, 'text_delta', { text: 'It assumes **orthogonality** [p. 2](source:ref-001).', final: true }),
    event(7, 'tool_started', { tool: 'patch_note', tool_use_id: 't3', input: { note_id: 'welcome', old_text: 'a', new_text: 'b' } }),
    event(8, 'tool_finished', { tool: 'patch_note', tool_use_id: 't3', is_error: false, result: { ok: true, title: 'Welcome' } }),
    event(9, 'file_changed', { change_id: 'chg-1', target_kind: 'note', target_id: 'welcome', summary: 'Patched note' }),
    event(10, 'done', { terminal_reason: 'endTurn', status: 'succeeded' }),
  ],
}

const ROUTES = new Map([
  ['/api/state', STATE],
  ['/api/notes/welcome', { note_id: 'welcome', title: 'Welcome', revision: 'rev-1', modified_at: '2026-01-01T00:00:00Z', text: '# Welcome\n\nHello **world**.\n' }],
  ['/api/sync', {
    git: { enabled: true, automatic: true, state: 'dirty', message: '2 changes to save', branch: 'main', remote: 'https://example.com/me/research.git', dirty: 2, ahead: 0, behind: 0, conflict: null, last_commit: { sha: 'abc1234', subject: 'Update note welcome', committed_at: '2026-01-01T00:00:00Z' }, synced_at: null },
    storage: { enabled: true, backend: 's3', where: 's3://papers/library', problem: null, prefetch: false, documents: 1, pdfs_here: 0, synced_at: null, error: null },
    running: false,
  }],
  ['/api/conversations', { conversations: [CONVERSATION] }],
  ['/api/workspaces', { workspaces: [WORKSPACE] }],
  ['/api/conversations/conv-1', { ...CONVERSATION, backend_session_id: 'abc', messages: [], runs: [], turns: [TURN], latest_seq: 10 }],
  ['/api/changes', { changes: [{ change_id: 'chg-1', target_kind: 'note', target_id: 'welcome', origin: 'agent', summary: 'Patched note', base_revision: null, new_revision: 'rev-2', undoable: true, undone_at: null, created_at: '2026-01-01T00:00:05Z' }] }],
])

function buildDom({ serverToken = 'test-token', routes = ROUTES, width = null, height = 0, touch = false, at = '/w/ws-1' } = {}) {
  const html = readFileSync(join(here, '..', '..', 'src', 'litmark', 'static', 'index.html'), 'utf8')
    .replace('<meta name="litmark-token" content="">', '<meta name="litmark-token" content="test-token">')
    // The bundle is injected manually below, so strip the script tags.
    .replace(/<script[^>]*><\/script>/g, '')
    .replace(/<link[^>]*>/g, '')

  const dom = new JSDOM(html, {
    // In the workspace, unless a test asks for the page that lists them.
    url: `http://127.0.0.1:8765${at}`,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  })
  const { window } = dom

  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    const path = url.replace('http://127.0.0.1:8765', '').split('?')[0]
    // The page itself, as the server serves it now: with its current credential.
    if (path === '/') {
      return { ok: true, status: 200, text: async () => `<html><head><meta name="litmark-token" content="${serverToken}"></head></html>` }
    }
    // The API accepts only the server's current credential.
    const sent = init.headers?.get?.('x-litmark-token')
    if (sent !== serverToken) {
      window.refusals = (window.refusals ?? 0) + 1
      return { ok: false, status: 401, text: async () => JSON.stringify({ error: { code: 'unauthorized', message: 'Missing or invalid session credential.' } }) }
    }
    window.requests.push(`${init.method ?? 'GET'} ${path}`)
    // What was on screen in a workspace is kept with it.
    const workspaces = () => routes.get('/api/workspaces')?.workspaces ?? []
    const keepWorkspaces = (next) => routes.set('/api/workspaces', { workspaces: next })
    const workspaceView = /^\/api\/workspaces\/([^/]+)\/view$/.exec(path)
    if (init.method === 'PUT' && workspaceView) {
      const { view } = JSON.parse(init.body)
      window.views.push({ workspace: workspaceView[1], view })
      keepWorkspaces(workspaces().map((w) => (w.workspace_id === workspaceView[1] ? { ...w, view } : w)))
      return { ok: true, status: 204, text: async () => '' }
    }
    // A new workspace begins with a conversation of its own.
    if (init.method === 'POST' && path === '/api/workspaces') {
      const workspace = {
        ...WORKSPACE,
        workspace_id: `ws-${workspaces().length + 1}`,
        title: JSON.parse(init.body).title ?? '',
        view: null,
      }
      workspace.untitled = !workspace.title
      const conversation = {
        ...CONVERSATION,
        conversation_id: `conv-${routes.get('/api/conversations').conversations.length + 1}`,
        title: 'New conversation',
        untitled: true,
        turn_count: 0,
        last_run_status: null,
        workspace_id: workspace.workspace_id,
      }
      keepWorkspaces([workspace, ...workspaces()])
      routes.set('/api/conversations', {
        conversations: [conversation, ...routes.get('/api/conversations').conversations],
      })
      routes.set(`/api/conversations/${conversation.conversation_id}`, { ...conversation, messages: [], runs: [], turns: [], latest_seq: 10 })
      return { ok: true, status: 201, text: async () => JSON.stringify({ workspace, conversation }) }
    }
    const workspaceNamed = /^\/api\/workspaces\/([^/]+)$/.exec(path)
    if (init.method === 'PATCH' && workspaceNamed) {
      const change = JSON.parse(init.body)
      keepWorkspaces(
        workspaces().map((w) =>
          w.workspace_id !== workspaceNamed[1]
            ? w
            : {
                ...w,
                ...(change.title ? { title: change.title, untitled: false } : {}),
                ...(typeof change.closed === 'boolean' ? { closed: change.closed } : {}),
              },
        ),
      )
      return { ok: true, status: 200, text: async () => JSON.stringify(workspaces().find((w) => w.workspace_id === workspaceNamed[1])) }
    }
    if (init.method === 'DELETE' && workspaceNamed) {
      keepWorkspaces(workspaces().filter((w) => w.workspace_id !== workspaceNamed[1]))
      // Its conversations are kept, in no workspace.
      const list = routes.get('/api/conversations')
      routes.set('/api/conversations', {
        conversations: list.conversations.map((c) =>
          c.workspace_id === workspaceNamed[1] ? { ...c, workspace_id: null } : c,
        ),
      })
      return { ok: true, status: 200, text: async () => JSON.stringify({ workspace_id: workspaceNamed[1], deleted: true, conversations: [] }) }
    }
    // The view a session had before there were workspaces: still taken, by an older page.
    const viewOf = /^\/api\/conversations\/([^/]+)\/view$/.exec(path)
    if (init.method === 'PUT' && viewOf) {
      const list = routes.get('/api/conversations')
      routes.set('/api/conversations', {
        conversations: list.conversations.map((c) =>
          c.conversation_id === viewOf[1] ? { ...c, view: JSON.parse(init.body).view } : c,
        ),
      })
      return { ok: true, status: 204, text: async () => '' }
    }
    // What the agent may do beyond the project is kept with the project.
    if (init.method === 'PUT' && path === '/api/settings') {
      const change = JSON.parse(init.body)
      window.leaves.push(change)
      const before = routes.get('/api/state')
      const settings = { downloads: 'ask', web: 'ask', ...before.settings, ...change }
      routes.set('/api/state', { ...before, settings })
      // The server announces it, and every window reads the state again.
      setTimeout(
        () => window.sources.at(-1)?.emit({ seq: 900 + window.leaves.length, type: 'settings_updated', ...settings }),
        0,
      )
      return { ok: true, status: 200, text: async () => JSON.stringify(settings) }
    }
    // What answers in a session is kept with its conversation too.
    const agentOf = /^\/api\/conversations\/([^/]+)\/agent$/.exec(path)
    if (init.method === 'PUT' && agentOf) {
      window.choices.push(JSON.parse(init.body))
      return { ok: true, status: 200, text: async () => JSON.stringify({ ...CONVERSATION, ...JSON.parse(init.body) }) }
    }
    if (init.method === 'POST' && path === '/api/conversations') {
      const created = {
        ...CONVERSATION,
        conversation_id: `conv-${routes.get('/api/conversations').conversations.length + 1}`,
        title: 'New conversation',
        untitled: true,
        turn_count: 0,
        last_run_status: null,
        // Begun in the workspace it was asked for in.
        workspace_id: JSON.parse(init.body ?? '{}').workspace_id ?? null,
      }
      routes.set('/api/conversations', {
        conversations: [created, ...routes.get('/api/conversations').conversations],
      })
      routes.set(`/api/conversations/${created.conversation_id}`, { ...created, messages: [], runs: [], turns: [], latest_seq: 10 })
      return { ok: true, status: 201, text: async () => JSON.stringify(routes.get(`/api/conversations/${created.conversation_id}`)) }
    }
    // A conversation renamed, or brought over from another workspace.
    const named = /^\/api\/conversations\/([^/]+)$/.exec(path)
    if (init.method === 'PATCH' && named && typeof JSON.parse(init.body).workspace_id === 'string') {
      const list = routes.get('/api/conversations')
      const workspace_id = JSON.parse(init.body).workspace_id || null
      routes.set('/api/conversations', {
        conversations: list.conversations.map((c) =>
          c.conversation_id === named[1] ? { ...c, workspace_id } : c,
        ),
      })
      return { ok: true, status: 200, text: async () => JSON.stringify({ conversation_id: named[1], workspace_id }) }
    }
    // A session put away, or brought back: its conversation is marked so.
    if (init.method === 'PATCH' && named && typeof JSON.parse(init.body).closed === 'boolean') {
      const list = routes.get('/api/conversations')
      const closed = JSON.parse(init.body).closed
      routes.set('/api/conversations', {
        conversations: list.conversations.map((c) =>
          c.conversation_id === named[1] ? { ...c, closed } : c,
        ),
      })
      return { ok: true, status: 200, text: async () => JSON.stringify({ conversation_id: named[1], closed }) }
    }
    if (init.method === 'PATCH' && named && JSON.parse(init.body).title) {
      const list = routes.get('/api/conversations')
      const title = JSON.parse(init.body).title
      routes.set('/api/conversations', {
        conversations: list.conversations.map((c) =>
          c.conversation_id === named[1] ? { ...c, title, untitled: false } : c,
        ),
      })
      return { ok: true, status: 200, text: async () => JSON.stringify({ conversation_id: named[1], title }) }
    }
    if (init.method === 'DELETE' && routes.has(path)) {
      // Gone from the server: from its own address, and from the list of notes.
      routes.delete(path)
      const state = routes.get('/api/state')
      routes.set('/api/state', {
        ...state,
        notes: state.notes.filter((note) => `/api/notes/${note.note_id}` !== path),
      })
      return { ok: true, status: 204, text: async () => '' }
    }
    // What goes with a note, and what goes with a paper, are asked at one address.
    const body =
      path === '/api/related'
        ? routes.get(url.includes('note_id=') ? '/api/related?note' : '/api/related?paper')
        : routes.get(path)
    if (body === undefined) {
      return { ok: false, status: 404, text: async () => JSON.stringify({ error: { code: 'not_found', message: path } }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(body) }
  }
  window.streams = []
  window.requests = []
  window.views = []
  window.choices = []
  window.leaves = []
  window.sources = []
  class FakeEventSource {
    constructor(url) {
      window.streams.push(url)
      window.sources.push(this)
      this.onopen = null
      this.onerror = null
      this.onmessage = null
      this.listeners = new Map()
    }
    addEventListener(name, listener) {
      this.listeners.set(name, listener)
    }
    /** What the server would send: one event, named by its type. */
    emit(event) {
      this.listeners.get(event.type)?.({ data: JSON.stringify(event) })
    }
    close() {}
  }
  window.EventSource = FakeEventSource
  if (width !== null) {
    // A window of a given size: what the layout asks of it is answered from that.
    window.matchMedia = (query) => ({
      matches: mediaMatches(query, { width, height, touch }),
      addEventListener() {},
      removeEventListener() {},
    })
  } else if (!window.matchMedia) {
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  }
  window.scrollTo = () => {}
  return dom
}

test('the built application bundle runs and renders without throwing', async (t) => {
  const dom = buildDom()
  const { window } = dom
  // The application keeps timers going (it asks after its sync status now and
  // then); closing the window stops them, so the test run can end.
  t.after(() => window.close())
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))

  const bundle = readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8')

  // Run the bundle exactly as the browser would.
  let thrown = null
  try {
    window.eval(bundle)
  } catch (error) {
    thrown = error
  }

  assert.equal(thrown, null, `the bundle threw on load: ${thrown?.stack ?? thrown}`)

  // Give the mounted component its first effects and resolved fetches.
  await new Promise((resolve) => setTimeout(resolve, 300))

  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)

  const root = window.document.getElementById('app')
  assert.ok(root, 'the mount point is missing')
  assert.ok(root.innerHTML.length > 0, 'the application rendered nothing into #app')
  const text = root.textContent ?? ''
  assert.ok(!text.includes('Opening the project…'), `stuck on the loading state: ${text.slice(0, 200)}`)
  // In a workspace the project asks nothing of the bar but the way back to it.
  assert.ok(
    (root.querySelector('.topbar [data-action="home"]')?.getAttribute('title') ?? '').includes('Demo'),
    `no way home to the project: ${text.slice(0, 300)}`,
  )
  assert.equal(root.querySelector('.topbar .ws-name')?.textContent, 'What does the paper assume?')

  // The earlier turn is drawn from its events: the request, each step in the
  // reader's terms, the prose, and the edit with a way to undo it.
  const turn = root.querySelector('.turn')
  assert.ok(turn, 'the conversation rendered no turn')
  const said = turn.textContent ?? ''
  assert.ok(said.includes('What does the paper assume?'), said)
  assert.ok(said.includes('A Paper, pp. 1–2'), `read step missing: ${said}`)
  assert.ok(said.includes('cited'), `citation step missing: ${said}`)
  assert.ok(said.includes('It assumes orthogonality'), `reply missing: ${said}`)
  assert.ok(turn.querySelector('.prose [data-source-ref="ref-001"]'), 'the citation is not a link')
  assert.ok(turn.querySelector('.turn-change'), 'the edit is not listed')
  assert.ok((turn.querySelector('.turn-change')?.textContent ?? '').includes('Undo'), 'no undo offered')
  assert.ok(said.includes('3 steps'), `usage missing: ${said}`)
  assert.equal(root.querySelector('.turn-badge'), null, 'a finished turn needs no badge')
  // Tags: every one in use is a filter, grouped by what comes before its
  // colon, and each paper shows its own.
  const filter = root.querySelector('.tag-filter')
  assert.ok(filter, 'no tag filter')
  const groups = [...filter.querySelectorAll('.tag-group-name')].map((node) => node.textContent)
  assert.deepEqual(groups, ['field', 'jmp'])
  assert.ok((filter.textContent ?? '').includes('labor1'), filter.textContent)
  const own = [...root.querySelectorAll('.card.paper .card-tags .tag')].map((node) => node.textContent)
  assert.deepEqual(own, ['field:labor', 'jmp:2026'])
  // Nothing is open yet: what is on the page is the library, papers first.
  assert.ok(root.querySelector('.library'), 'the library is not where one starts')
  assert.equal(root.querySelector('.cm-content'), null, 'something was opened unasked')
  assert.deepEqual(
    [...root.querySelectorAll('.library .mode-tabs button')].map((node) => node.textContent),
    ['Papers 1', 'Notes 1', 'Authors 0'],
  )

  // Where the project stands with git is said in the top bar.
  const syncButton = root.querySelector('.sync-button')
  assert.ok(syncButton, 'no sync indicator')
  assert.ok((syncButton.textContent ?? '').includes('2 to save'), syncButton.textContent)

  // No password is asked for here, so there is no session to offer to end.
  assert.equal(root.querySelector('[data-action="sign-out"]'), null)

  // A server that says nothing of its version is not given one.
  assert.equal(root.querySelector('.topbar .version'), null)

  // No recogniser in this browser: no microphone, rather than one that fails.
  assert.equal(root.querySelector('.mic-button'), null)

  const header = root.querySelector('.conv-button')?.textContent ?? ''
  assert.ok(header.includes('What does the paper assume?'), `conversation not named: ${header}`)

  // No reply here said how full the agent's context is, so there is no ring to say it.
  assert.equal(root.querySelector('.composer [data-setting="context"]'), null)
  // The composer says what answers in this session, and its menu changes it.
  const agentButton = root.querySelector('[data-setting="agent"]')
  assert.ok(agentButton, 'no model and effort button')
  assert.ok((agentButton.textContent ?? '').includes('haiku · low'), agentButton.textContent)
  agentButton.click()
  await new Promise((resolve) => setTimeout(resolve, 20))
  // In the same menu, and first in it: what the agent may do beyond the
  // project — look at the web, download a paper — each asked about until said
  // otherwise. Nothing else in the composer sets them.
  assert.equal(root.querySelector('.composer [data-setting="downloads"]'), null, 'downloads have a control of their own')
  const leave = () =>
    [...root.querySelectorAll('.agent-menu .agent-leave')].map((row) => [
      row.querySelector('.agent-leave-name').textContent,
      [...row.querySelectorAll('button')].map((node) => node.textContent),
      row.querySelector('button[aria-checked="true"]')?.dataset.mode,
    ])
  assert.deepEqual(leave(), [
    ['Web search', ['ask', 'always', 'never'], 'ask'],
    ['Downloads', ['ask', 'always', 'never'], 'ask'],
  ])
  root.querySelector('.agent-menu [data-leave="web"][data-mode="always"]').click()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(window.leaves, [{ web: 'always' }])
  // Left open, since the two are often set together; and the button says the web is on.
  assert.deepEqual(leave().map((row) => row[2]), ['always', 'ask'])
  assert.ok((agentButton.textContent ?? '').includes('haiku · low · web'), agentButton.textContent)
  root.querySelector('.agent-menu [data-leave="downloads"][data-mode="never"]').click()
  root.querySelector('.agent-menu [data-leave="web"][data-mode="never"]').click()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(window.leaves.slice(1), [{ downloads: 'never' }, { web: 'never' }])
  assert.ok((agentButton.textContent ?? '').includes('haiku · low · no web'), agentButton.textContent)
  // What is already so is not said again.
  root.querySelector('.agent-menu [data-leave="web"][data-mode="never"]').click()
  assert.equal(window.leaves.length, 3)

  const options = [...root.querySelectorAll('.agent-menu .agent-option[role="menuitemradio"]')]
  assert.deepEqual(
    options.map((node) => (node.textContent ?? '').replace('✓', '').trim()),
    ['Default (claude-opus-5)', 'opus', 'sonnet', 'haiku', 'Other…', 'Default', 'low', 'medium', 'high', 'xhigh', 'max'],
  )
  assert.deepEqual(
    options.filter((node) => node.getAttribute('aria-checked') === 'true').map((node) => (node.textContent ?? '').replace('✓', '').trim()),
    ['haiku', 'low'],
  )
  options[1].click()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(window.choices, [{ model: 'opus', effort: 'low' }])
  assert.equal(root.querySelector('.agent-menu'), null, 'the menu stayed open after a choice')
  assert.ok(
    (root.querySelector('[data-setting="agent"]')?.textContent ?? '').includes('opus · low'),
    'the new choice is not shown',
  )
})

test('the composer takes dictation where the browser has a recogniser', async (t) => {
  const dom = buildDom()
  const { window } = dom
  t.after(() => window.close())
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  // A recogniser standing in for the browser's: the test says what it heard.
  const recognitions = []
  window.webkitSpeechRecognition = class {
    constructor() {
      this.started = false
      this.stopped = false
      recognitions.push(this)
    }
    start() {
      this.started = true
    }
    stop() {
      this.stopped = true
    }
    hear(...phrases) {
      this.onresult?.({ results: phrases.map((transcript) => [{ transcript }]) })
    }
  }
  // What is sent, as sent.
  const sent = []
  const fetch = window.fetch
  window.fetch = async (input, init = {}) => {
    if (init.method === 'POST' && String(input).endsWith('/messages')) sent.push(JSON.parse(init.body))
    return fetch(input, init)
  }
  const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  await settle(300)

  const root = window.document.getElementById('app')
  const input = root.querySelector('.composer textarea')
  const mic = root.querySelector('.composer .mic-button')
  assert.ok(mic, 'no microphone in the composer')
  assert.equal(mic.getAttribute('aria-pressed'), 'false')

  // What is typed stays; what is heard goes in at the caret, a space between.
  input.value = 'Look at'
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await settle()
  input.setSelectionRange(7, 7)
  mic.click()
  await settle()
  assert.equal(recognitions.length, 1)
  assert.ok(recognitions[0].started, 'the recogniser was not started')
  assert.equal(mic.getAttribute('aria-pressed'), 'true')
  assert.ok(mic.classList.contains('listening'))
  // Provisional words, then the settled ones in their place.
  recognitions[0].hear('the second')
  await settle()
  assert.equal(input.value, 'Look at the second')
  recognitions[0].hear('the second ', ' table please')
  await settle()
  assert.equal(input.value, 'Look at the second table please')

  // Esc stops the microphone, and only that.
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle()
  assert.ok(recognitions[0].stopped, 'Esc did not stop the recogniser')
  assert.equal(mic.getAttribute('aria-pressed'), 'false')
  // A result arriving after it was stopped is not typed in.
  recognitions[0].hear('ignored')
  await settle()
  assert.equal(input.value, 'Look at the second table please')

  // Sending while it listens stops it, and sends what was shown.
  mic.click()
  await settle()
  recognitions[1].hear('now')
  await settle()
  assert.equal(input.value, 'Look at the second table please now')
  root.querySelector('.composer-actions button.primary').click()
  await settle(100)
  assert.ok(recognitions[1].stopped, 'sending did not stop the recogniser')
  assert.equal(sent.length, 1, 'nothing was sent')
  assert.equal(sent[0].prompt, 'Look at the second table please now')

  // A refusal is said in words, where the hint is.
  const again = root.querySelector('.composer .mic-button')
  again.click()
  await settle()
  recognitions[2].onerror({ error: 'audio-capture' })
  await settle()
  assert.equal(root.querySelector('.composer-error')?.textContent, 'No microphone was found.')
  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('a page left open across a server restart picks up the new credential', async (t) => {
  // The page was loaded with one credential; the server has since restarted
  // and accepts only another. Without recovery every request is refused and
  // the page sits there looking frozen, though the server is fine.
  const dom = buildDom({ serverToken: 'after-the-restart' })
  const { window } = dom
  t.after(() => window.close())
  const errors = []
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))

  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  await new Promise((resolve) => setTimeout(resolve, 400))

  const root = window.document.getElementById('app')
  const text = root.textContent ?? ''
  assert.ok(window.refusals > 0, 'the stale credential was never refused: the test proves nothing')
  assert.deepEqual(errors, [], `requests failed for good: ${errors.map((e) => e?.message ?? e).join(' | ')}`)
  assert.ok(root.querySelector('.topbar .ws-name'), `the project never loaded: ${text.slice(0, 200)}`)
  assert.ok(root.querySelector('.turn'), 'the conversation never loaded')
  // The event stream is opened with the credential the server accepts now.
  assert.ok(window.streams.length > 0, 'no event stream was opened')
  assert.ok(
    window.streams.at(-1).includes('token=after-the-restart'),
    `the stream still carries the old credential: ${window.streams.at(-1)}`,
  )
})

test('the library, what is open, and the panel about it', async (t) => {
  // Two papers whose authors someone has said, and one still known only by its title.
  const named = (id, label, year, title) => ({
    ...STATE.documents[0],
    document_id: id,
    display_title: title,
    title,
    label,
    year,
    tags: [],
  })
  const state = {
    ...STATE,
    documents: [
      { ...STATE.documents[0], label: null },
      named('doc-002', 'Olley & Pakes (1992)', 1992, 'The Dynamics of Productivity'),
      named('doc-003', 'Levinsohn & Petrin (2003)', 2003, 'Estimating Production Functions'),
    ],
  }
  const text = [
    '# Welcome',
    '',
    'This extends [Olley–Pakes (1996)](paper:doc-002), as Levinsohn and Petrin (2003) do.',
    '',
    '## What is missing',
    '',
    'See also [one that is gone](paper:doc-404).',
    '',
    '| Paper | Proxy | N |',
    '|:--|:-:|--:|',
    '| [OP](paper:doc-002) | **investment** | 12 |',
    '| LP | materials [p. 2](source:ref-001) | 7 |',
    '',
    '```',
    '# not a heading',
    '```',
    '',
  ].join('\n')
  const routes = new Map(ROUTES)
  routes.set('/api/state', { ...state, auth: { password: true } })
  routes.set('/api/version', {
    version: '0.3.1',
    checks_for_updates: true,
    latest: '0.4.0',
    update_available: true,
    release_url: 'https://github.com/tlamadon/litmark/releases/tag/v0.4.0',
  })
  routes.set('/api/notes/welcome', { ...ROUTES.get('/api/notes/welcome'), text })
  routes.set('/api/related?note', { papers: [{ document_id: 'doc-002', count: 2 }] })
  routes.set('/api/documents/doc-003/summary', { document_id: 'doc-003', text: '## Summary\n\nUses intermediate inputs.\n', revision: 'rev-3', status: 'ready' })
  routes.set('/api/documents/doc-002/summary', { document_id: 'doc-002', text: '## Summary\n\nA dynamic model of the industry.\n', revision: 'rev-2', status: 'ready' })
  routes.set('/api/documents/doc-002/summarize', { queued: true, reason: null })
  routes.set('/api/skills/summary', {
    name: 'summary',
    text: '# How to summarize a paper\n\nLead with the identification strategy.\n\n## Length\n\nAt most 120 words.\n',
    revision: 'rev-skill',
    customised: true,
  })
  routes.set('/api/changes', {
    changes: [
      { change_id: 'chg-7', target_kind: 'skill', target_id: 'summary', origin: 'agent', summary: 'Learned: lead with identification.', base_revision: 'a', new_revision: 'rev-skill', undoable: true, undone_at: null, created_at: '2026-01-01T00:00:05Z' },
    ],
  })
  routes.set('/api/related?paper', {
    notes: [{ note_id: 'welcome', title: 'Welcome', count: 1 }],
    mentions: [],
    mentioned_by: [{ document_id: 'doc-003', count: 1 }],
    same_tags: [],
  })
  const dom = buildDom({ routes })
  const { window } = dom
  t.after(() => window.close())
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  const type = (input, value) => {
    input.value = value
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  await settle(300)
  const root = window.document.getElementById('app')
  const cards = (kind) =>
    [...root.querySelectorAll(`.library .card.${kind}`)].map((card) => [
      card.querySelector('strong')?.textContent,
      card.querySelector('.card-title')?.textContent ?? null,
    ])
  const sectionsOf = (where) =>
    Object.fromEntries(
      [...root.querySelectorAll(`${where} section:not(.open-tree)`)]
        .filter((section) => section.querySelector('h3'))
        .map((section) => [
          section.querySelector('h3').textContent,
          [...section.querySelectorAll('li')].map((item) => item.textContent),
        ]),
    )
  // What the thing on show is tied to: in the panel of the session, under what is open.
  const sections = () => sectionsOf('.body > .session-panel')
  // The one on show of a kind, in the panel of the session, and its contents under it.
  const onShow = (kind) => {
    const row = root.querySelector(`.session-panel .open-tree[data-kind="${kind}"] .open-rows > li.on`)
    return row
      ? [
          row.querySelector('.open-row-label').textContent,
          [...row.querySelectorAll('.toc li')].map((item) => item.textContent),
        ]
      : null
  }
  // What goes with the thing in a pane is let down from the end of its bar.
  const about = async (pane) => {
    click(root.querySelector(`${pane} [data-action="about"]`))
    await settle(50)
    return root.querySelector(`${pane} .about-pop`)
  }
  const putAway = async () => {
    click(root.querySelector('.open-list-backdrop'))
    await settle(80)
    assert.equal(root.querySelector('.about-pop'), null)
  }

  // The version running is in the top bar, with a mark beside it that leads
  // to the later release there is.
  assert.equal(root.querySelector('.topbar .version-number')?.textContent, 'v0.3.1')
  const update = root.querySelector('.topbar a.version-update')
  assert.equal(update?.getAttribute('href'), 'https://github.com/tlamadon/litmark/releases/tag/v0.4.0')
  assert.ok(update.getAttribute('title').includes('0.4.0'), update.getAttribute('title'))
  // The page is the one the server sent: nothing to reload for.
  assert.equal(root.querySelector('.topbar [data-action="reload"]'), null)

  // Behind a password, the way to end the session is in the top bar.
  assert.equal(root.querySelector('.topbar [data-action="sign-out"]')?.textContent, 'Sign out')

  // ---- the library: a paper is named as it is cited, with its title beneath.
  // Most recently added first, which for papers added together is as they came.
  assert.deepEqual(cards('paper'), [
    ['A Paper', null],
    ['Olley & Pakes (1992)', 'The Dynamics of Productivity'],
    ['Levinsohn & Petrin (2003)', 'Estimating Production Functions'],
  ])
  assert.deepEqual(cards('note'), [], 'notes are on their own tab')
  // What is typed narrows both at once, by whatever a paper is known by.
  type(root.querySelector('.library-tools input'), 'pakes 1992')
  await settle(50)
  assert.deepEqual(cards('paper'), [['Olley & Pakes (1992)', 'The Dynamics of Productivity']])
  type(root.querySelector('.library-tools input'), 'welc')
  await settle(50)
  assert.deepEqual([cards('paper'), cards('note')], [[], [['Welcome', null]]])
  type(root.querySelector('.library-tools input'), '')
  // A tag in the panel narrows the papers to those carrying it.
  click([...root.querySelectorAll('.sidebar .tag-filter .tag')].find((tag) => tag.textContent.startsWith('labor')))
  await settle(50)
  assert.deepEqual(cards('paper'), [['A Paper', null]])
  click(root.querySelector('.library-head .tag.on'))
  await settle(50)
  assert.equal(cards('paper').length, 3)

  // ---- the summarizing skill: how the agent has learned to summarize, one
  // click from the library, open to be read and changed like a note.
  click(root.querySelector('.library [data-action="open-skill"]'))
  await settle()
  assert.equal(root.querySelector('.editor-bar .editor-title')?.textContent, 'How papers are summarized')
  assert.ok((root.querySelector('.cm-content')?.textContent ?? '').includes('Lead with the identification strategy.'))
  // The panel at the side is the session's: what is open in it, and the
  // contents of the one on show under it.
  assert.equal(root.querySelector('.body > .sidebar .panel-head h3')?.textContent, 'Session')
  assert.deepEqual(onShow('text'), ['How papers are summarized', ['How to summarize a paper', 'Length']])
  assert.equal(root.querySelector('.body > .sidebar .about'), null, 'what a thing is called is said at the side')
  assert.equal(root.querySelector('.body > .sidebar details.changes'), null)
  // What goes with it is let down from the end of its own bar.
  const skillAbout = await about('.main')
  assert.equal(skillAbout?.querySelector('.about strong')?.textContent, 'How papers are summarized')
  assert.ok((skillAbout.querySelector('.about')?.textContent ?? '').includes('Tell it in the chat'))
  // What it learned is on the record, named for what it is, with a way back.
  click(skillAbout.querySelector('details.changes summary'))
  skillAbout.querySelector('details.changes').open = true
  skillAbout.querySelector('details.changes').dispatchEvent(new window.Event('toggle'))
  await settle(100)
  const learned = root.querySelector('.about-pop details.changes li')?.textContent ?? ''
  assert.ok(learned.includes('how papers are summarized'), learned)
  assert.ok(learned.includes('Learned: lead with identification.') && learned.includes('Undo'), learned)
  await putAway()
  click(root.querySelector('[data-action="library"]'))
  await settle(50)

  // ---- a note, opened from its card
  click(root.querySelector('.library [data-show="notes"]'))
  await settle(50)
  click(root.querySelector('.card.note[data-note="welcome"] .card-open'))
  await settle()
  assert.equal(root.querySelector('.library'), null, 'the library stayed in the way')
  // It is named in the editor's own bar: no line is spent on a heading above it.
  assert.equal(root.querySelector('.editor-bar .editor-title')?.textContent, 'Welcome')
  assert.equal(root.querySelector('.main-head'), null)

  // A link written into the note names its paper, and says so when the paper
  // is gone. Words that merely read like a citation are left as words.
  const links = [...root.querySelectorAll('.cm-paper-link')].map((node) => [
    node.textContent,
    node.classList.contains('missing'),
    node.title,
  ])
  assert.deepEqual(links.slice(0, 2), [
    ['Olley–Pakes (1996)', false, 'The Dynamics of Productivity — open the paper'],
    ['one that is gone', true, 'This paper is not in the library (any more)'],
  ])

  // A table is drawn as one — not as the bars and dashes it is written in —
  // with its columns set as the rule says, and its cells as inline Markdown.
  const table = root.querySelector('.cm-content .cm-table-wrap table')
  assert.ok(table, 'the table is still shown as written')
  assert.deepEqual(
    [...table.querySelectorAll('tr')].map((row) => [...row.children].map((cell) => cell.textContent)),
    [
      ['Paper', 'Proxy', 'N'],
      ['OP', 'investment', '12'],
      ['LP', 'materials p. 2', '7'],
    ],
  )
  assert.deepEqual(
    [...table.querySelectorAll('th')].map((cell) => cell.style.textAlign),
    ['left', 'center', 'right'],
  )
  assert.ok(table.querySelector('td strong'), 'a cell is not rendered as Markdown')
  assert.ok(table.querySelector('.cm-paper-link[data-paper="doc-002"]:not(.missing)'))
  assert.ok(table.querySelector('.cm-source-link[data-source-ref="ref-001"]'))
  assert.ok(!(root.querySelector('.cm-content')?.textContent ?? '').includes('|:--|'))
  const line = root.querySelector('.cm-content')?.textContent ?? ''
  assert.ok(line.includes('as Levinsohn and Petrin (2003) do.'), line)

  // The note is the one on show in the panel, with its headings under it,
  // and under what is open, the papers it is tied to.
  assert.deepEqual(onShow('text'), ['Welcome', ['Welcome', 'What is missing']])
  assert.deepEqual(sections(), { 'Papers in this note': ['Olley & Pakes (1992)×2'] })

  // ---- a click on the link opens the paper beside the note, under one line of header
  root
    .querySelector('.cm-paper-link:not(.missing)')
    .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  await settle(100)
  const bar = root.querySelector('aside.source .pdf-bar')
  assert.ok(bar, 'the paper did not open')
  assert.equal(bar.querySelector('.pdf-title').textContent, 'Olley & Pakes (1992)')
  assert.ok(bar.querySelector('input[aria-label="Page number"]'), 'the page is not in the same bar')
  assert.ok(bar.querySelector('.close'), 'the way out is not in the same bar')
  assert.equal(root.querySelectorAll('aside.source header').length, 1)

  // ---- the library again, and back: what was open kept its place
  click(root.querySelector('[data-action="library"]'))
  await settle(50)
  assert.ok(root.querySelector('.library') && !root.querySelector('.cm-content'))
  click(root.querySelector('[data-action="library"]'))
  await settle(100)
  assert.ok(root.querySelector('.cm-content') && root.querySelector('aside.source .pdf-bar'))

  // ---- workspaces: the work under way is a workspace, with an address of its
  // own, and what is on screen is kept with it. It asks nothing of the bar but
  // its name and the way home.
  const workspaceName = () => root.querySelector('.topbar .ws-name')?.textContent
  assert.equal(window.location.pathname, '/w/ws-1')
  assert.equal(workspaceName(), 'What does the paper assume?')
  assert.equal(root.querySelector('.topbar .sessions'), null, 'a row of them is in the bar')
  assert.equal(root.querySelector('.topbar h1'), null, 'the project has a place in the bar')
  await settle(900) // The view is told a moment after it settles.
  const keptIn = (id) => routes.get('/api/workspaces').workspaces.find((w) => w.workspace_id === id).view
  // (No page: nothing lays a paper out here, so none is ever in view. A paper
  // opened from a link in the text is shown, not attached to what is asked.)
  // With it, what was opened in the workspace and not closed: the skill and
  // the note, in the order they were opened, and the paper; the tags its
  // papers were narrowed by; and the conversation on show.
  assert.deepEqual(keptIn('ws-1'), {
    target: { kind: 'note', noteId: 'welcome' },
    documentId: 'doc-002',
    page: null,
    attached: [],
    library: false,
    texts: [{ kind: 'skill' }, { kind: 'note', noteId: 'welcome' }],
    papers: ['doc-002'],
    tags: [],
    conversation: 'conv-1',
  })
  assert.ok(
    !window.requests.some((request) => /^PUT \/api\/conversations\/[^/]+\/view$/.test(request)),
    'the view was told of a conversation',
  )

  // The way home leads to the page that lists them: one card, saying what it holds.
  const cardsAtHome = () =>
    [...root.querySelectorAll('.home .ws-card')].map((card) => [
      card.dataset.workspace,
      card.querySelector('.ws-card-name').textContent,
    ])
  const goHome = async () => {
    click(root.querySelector('.topbar [data-action="home"]'))
    await settle(150)
    assert.equal(window.location.pathname, '/')
  }
  const openCard = async (id) => {
    click(root.querySelector(`.home .ws-card[data-workspace="${id}"] a.ws-card-open`))
    await settle(300)
    assert.equal(window.location.pathname, `/w/${id}`)
  }
  await goHome()
  assert.equal(root.querySelector('.body'), null, 'a workspace is on screen at the page that lists them')
  // Its head says what this is — the mark and the name — with the way to
  // where it is kept beside them, under the mark of the place, and not under
  // the name. The page says which project these are of.
  const brand = root.querySelector('.topbar h1.brand')
  assert.equal(brand?.textContent, 'Litmark')
  assert.ok(brand.querySelector('svg'), 'the mark is not beside the name')
  assert.equal(brand.querySelector('a'), null, 'the name is the link')
  const github = root.querySelector('.topbar a[data-action="github"]')
  assert.equal(github?.getAttribute('href'), 'https://github.com/tlamadon/litmark')
  assert.equal(github.getAttribute('target'), '_blank')
  assert.equal(github.getAttribute('aria-label'), 'Litmark on GitHub')
  assert.ok(github.querySelector('svg'))
  assert.equal(root.querySelector('.home .home-project')?.textContent, 'Demo')
  assert.deepEqual(cardsAtHome(), [['ws-1', 'What does the paper assume?']])
  const card = root.querySelector('.home .ws-card')
  assert.equal(card.querySelector('a.ws-card-open').getAttribute('href'), '/w/ws-1')
  assert.ok(card.textContent.includes('Welcome') && card.textContent.includes('Olley & Pakes (1992)'), card.textContent)
  assert.ok(card.textContent.includes('1 conversation'), card.textContent)

  // A new workspace starts with nothing open: its own conversation, and the
  // view something is opened from — which is put away with nothing opened.
  click(root.querySelector('.home [data-action="new-workspace"]'))
  await settle(300)
  assert.equal(window.location.pathname, '/w/ws-2')
  assert.ok(root.querySelector('.library') && !root.querySelector('.cm-content'))
  assert.equal(root.querySelector('aside.source'), null)
  assert.equal(workspaceName(), 'New workspace')
  click(root.querySelector('.library [data-action="cancel-open"]'))
  await settle(50)
  assert.equal(root.querySelector('.library'), null, 'there is no way out of where something is opened from')
  assert.ok(root.querySelector('.body > .main.empty-main') && root.querySelector('.body > .chat-drawer'))
  click(root.querySelector('.empty-main [data-action="open-from-library"]'))
  await settle(50)
  assert.ok(root.querySelector('.library'))
  // Until something is asked in it, it goes by what is open in it.
  click(root.querySelector('.card.paper[data-document="doc-003"] .card-open'))
  await settle(300)
  assert.equal(workspaceName(), 'Levinsohn & Petrin (2003)')
  // Where a paper is opened from, its papers are narrowed by a tag: its own to keep.
  click(root.querySelector('[data-action="library"]'))
  await settle(50)
  click([...root.querySelectorAll('.body > .sidebar .tag-filter .tag')].find((tag) => tag.textContent.startsWith('labor')))
  await settle(50)
  click(root.querySelector('.library [data-action="cancel-open"]'))
  await settle(50)

  // It is renamed where its name is: double-click, type, Enter. Escape gives up.
  const renameHere = () =>
    root
      .querySelector('.topbar .ws-name')
      .dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  const press = (node, key) =>
    node.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  renameHere()
  await settle(80)
  let nameField = root.querySelector('.topbar .ws-name input.session-name')
  assert.equal(nameField?.value, 'Levinsohn & Petrin (2003)')
  type(nameField, 'Given up on')
  press(nameField, 'Escape')
  await settle(50)
  assert.equal(workspaceName(), 'Levinsohn & Petrin (2003)')
  assert.ok(!window.requests.some((request) => request.startsWith('PATCH')), 'renamed unasked')
  renameHere()
  await settle(80)
  nameField = root.querySelector('.topbar .ws-name input.session-name')
  type(nameField, '  Proxy variables  ')
  press(nameField, 'Enter')
  await settle(200)
  assert.equal(root.querySelector('input.session-name'), null)
  assert.equal(workspaceName(), 'Proxy variables')
  assert.equal(
    window.requests.filter((request) => request === 'PATCH /api/workspaces/ws-2').length,
    1,
    'the name is kept once',
  )

  // Its conversations are its own: the chat lists none of the other
  // workspace's. That one is there to be brought over, under where it is.
  const inMenu = () =>
    [...root.querySelectorAll('.chat-head .conv-menu .conv-list .menu-item')].map(
      (item) => item.dataset.conversation,
    )
  assert.equal(root.querySelector('.chat-head .conv-label')?.textContent, 'New conversation')
  click(root.querySelector('.chat-head .conv-button'))
  await settle(80)
  assert.deepEqual(inMenu(), [], 'the conversation of another workspace is listed in this one')
  click(root.querySelector('.chat-head .conv-menu [data-action="import-conversation"]'))
  await settle(80)
  assert.deepEqual(
    [...root.querySelectorAll('.chat-head .conv-menu .menu-section')].map((node) => node.textContent),
    ['What does the paper assume?'],
  )
  assert.deepEqual(inMenu(), ['conv-1'])
  click(root.querySelector('.chat-head .conv-menu [data-action="import-back"]'))
  await settle(80)
  assert.ok(root.querySelector('.chat-head .conv-menu [data-action="new-conversation"]'))
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle(80)
  assert.equal(root.querySelector('.chat-head .conv-menu'), null)
  assert.ok(!window.requests.some((request) => request === 'PATCH /api/conversations/conv-1'), 'brought over unasked')

  // Going back to the first is going back to the work: the note, and the
  // paper beside it — and where a paper is opened from, no tag narrowing them.
  await settle(900)
  await goHome()
  assert.deepEqual(cardsAtHome(), [
    ['ws-2', 'Proxy variables'],
    ['ws-1', 'What does the paper assume?'],
  ])
  await openCard('ws-1')
  assert.equal(root.querySelector('.editor-bar .editor-title')?.textContent, 'Welcome')
  assert.equal(root.querySelector('aside.source .pdf-title')?.textContent, 'Olley & Pakes (1992)')
  assert.equal(root.querySelector('.library'), null, 'a workspace is come back to at what something is opened from')
  assert.equal(root.querySelector('.chat-head .conv-label')?.textContent, 'What does the paper assume?')
  const tagsOn = () =>
    [...root.querySelectorAll('.body > .sidebar .tag-filter .tag')]
      .filter((tag) => tag.classList.contains('on') || tag.getAttribute('aria-pressed') === 'true')
      .map((tag) => tag.textContent)
  click(root.querySelector('[data-action="library"]'))
  await settle(50)
  assert.deepEqual(tagsOn(), [])
  // Escape puts it away, as Cancel does.
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle(50)
  assert.equal(root.querySelector('.library'), null)
  // And the other kept its own: what was open, and the tag its papers were narrowed by.
  await goHome()
  await openCard('ws-2')
  assert.equal(
    root.querySelector('.editor-bar .editor-title')?.textContent,
    'Summary — Levinsohn & Petrin (2003)',
  )
  assert.deepEqual(keptIn('ws-2').tags.length, 1)
  click(root.querySelector('[data-action="library"]'))
  await settle(50)
  assert.equal(tagsOn().length, 1, 'the tags of a workspace were not kept with it')
  click(root.querySelector('.library [data-action="cancel-open"]'))
  await settle(50)
  await goHome()
  await openCard('ws-1')

  // ---- in a wide window the name on a pane's bar is pressed for what else of
  // its kind is open in the session, as the chat's is for the conversations.
  const listed = () =>
    [...root.querySelectorAll('.open-list li')].map((item) => [
      item.querySelector('.open-item').textContent,
      item.classList.contains('on'),
    ])
  assert.equal(root.querySelector('.open-list'), null)
  click(root.querySelector('.main .editor-bar [data-action="open-list"]'))
  await settle(80)
  assert.equal(root.querySelector('.main .open-list')?.dataset.kind, 'text')
  assert.deepEqual(listed().filter(([, on]) => on), [['Welcome', true]], JSON.stringify(listed()))
  // Pressed anywhere else, it is put away, and nothing has changed.
  click(root.querySelector('.open-list-backdrop'))
  await settle(80)
  assert.equal(root.querySelector('.open-list'), null)
  assert.equal(root.querySelector('.editor-bar .editor-title')?.textContent, 'Welcome')
  click(root.querySelector('aside.source .pdf-bar [data-action="open-list"]'))
  await settle(80)
  assert.equal(root.querySelector('aside.source .open-list')?.dataset.kind, 'paper')
  assert.deepEqual(
    listed().filter(([, on]) => on),
    [['Olley & Pakes (1992)', true]],
    JSON.stringify(listed()),
  )
  // Escape puts it away too, and the paper is as it was.
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle(80)
  assert.equal(root.querySelector('.open-list'), null)
  assert.equal(root.querySelector('aside.source .pdf-title')?.textContent, 'Olley & Pakes (1992)')

  // ---- deleting is asked for, confirmed, and then the note is gone from the
  // page; the paper that was beside it is what is left, and the panel is about it.
  const noteAbout = await about('.main')
  assert.equal(noteAbout?.querySelector('.about strong')?.textContent, 'Welcome')
  click(noteAbout.querySelector('[data-action="delete-note"]'))
  await settle(80)
  assert.ok(!window.requests.some((request) => request.startsWith('DELETE')), 'deleted unasked')
  assert.ok((root.querySelector('.entry-confirm')?.textContent ?? '').includes('Recent edits'))
  click(root.querySelector('[data-action="confirm-delete-note"]'))
  await settle()
  assert.ok(window.requests.includes('DELETE /api/notes/welcome'), window.requests.join('\n'))
  assert.equal(root.querySelector('.cm-content'), null, 'the deleted note is still on the page')
  assert.equal(root.querySelector('.about-pop'), null, 'what went with the note outlived it')
  assert.equal(onShow('text'), null)
  assert.equal(onShow('paper')?.[0], 'Olley & Pakes (1992)')
  const paperAbout = await about('aside.source')
  assert.equal(paperAbout?.querySelector('.about strong')?.textContent, 'Olley & Pakes (1992)')
  // With it, what is written about the paper: its summary first, then the
  // notes that cite or name it — listed once, not again under what it is tied to.
  const written = [...paperAbout.querySelectorAll('.paper-notes .related button')].map((row) => [
    row.dataset.action ?? null,
    row.querySelector('span').textContent,
  ])
  assert.equal(paperAbout.querySelector('.paper-notes h3')?.textContent, 'Notes on this paper')
  assert.deepEqual(written.slice(1), [[null, 'Welcome']], JSON.stringify(written))
  assert.equal(written[0][1], 'Summary')
  assert.ok(['open-summary', 'write-summary'].includes(written[0][0]), written[0][0])
  assert.ok(
    ![...paperAbout.querySelectorAll('section:not(.paper-notes) h3')].some((h) => h.textContent === 'Notes about it'),
    'the notes about the paper are listed twice',
  )
  // The summary is opened from there, beside the paper.
  click(paperAbout.querySelector('.paper-notes .related button'))
  await settle(300)
  assert.equal(root.querySelector('.about-pop'), null, 'what goes with the paper stayed down')
  assert.equal(root.querySelector('.editor-bar .editor-title')?.textContent, 'Summary — Olley & Pakes (1992)')
  assert.equal(root.querySelector('aside.source .pdf-title')?.textContent, 'Olley & Pakes (1992)')
  // And the texts put away again from the panel of the session, one after
  // another — the one beside taking the place of the one closed — until the
  // paper is what is left.
  for (let left = 4; left > 0 && onShow('text') !== null; left -= 1) {
    click(root.querySelector('.session-panel .open-tree[data-kind="text"] .open-rows > li.on .open-row-close'))
    await settle(100)
  }
  assert.equal(onShow('text'), null)
  assert.deepEqual(sections(), {
    'Notes about it': ['Welcome'],
    'Mentioned by': ['Levinsohn & Petrin (2003)'],
  })
  click(root.querySelector('[data-action="library"]'))
  await settle(50)
  click(root.querySelector('.library [data-show="notes"]'))
  await settle(50)
  assert.deepEqual(cards('note'), [], 'the note is still listed')

  // What there is to set up around the project has a page of its own, a press
  // from the bar: the page of workspaces is left to the work.
  click(root.querySelector('.topbar [data-action="home"]'))
  await settle(250)
  assert.equal(root.querySelector('.home .setup-item'), null, 'the page of workspaces still lists what is set up')
  const first = root.querySelector('.home .ws-card:not(.away)').dataset.workspace
  click(root.querySelector('.topbar [data-action="settings"]'))
  await settle(250)
  assert.equal(window.location.pathname, '/settings')
  assert.equal(root.querySelector('.home'), null)
  assert.equal(root.querySelector('.settings h2')?.textContent, 'Settings')
  assert.deepEqual(
    [...root.querySelectorAll('.settings .setup-item')].map((item) => item.dataset.setup),
    ['agent', 'skill', 'web', 'downloads', 'bookmark', 'mcp', 'storage', 'git'],
  )
  // The agent here is ready; and whether it may look at the web, or fetch a
  // paper from it, is set from this page too.
  assert.equal(root.querySelector('.settings .setup-item[data-setup="agent"]').dataset.state, 'on')
  assert.equal(root.querySelector('.settings [data-action="settings-downloads"]').value, 'ask')
  assert.equal(root.querySelector('.settings [data-action="settings-web"]').value, 'ask')
  // The summarizing skill is said to have been learned from the reader, as
  // here it has, and is a press away: opened in a workspace — this page is in
  // none — as the text on show there, not under where something is opened from.
  const skillCard = root.querySelector('.settings .setup-item[data-setup="skill"]')
  assert.equal(skillCard.dataset.state, 'on')
  assert.equal(skillCard.querySelector('h4').getAttribute('title'), 'Learned from you')
  click(skillCard.querySelector('[data-action="open-skill"]'))
  await settle(400)
  assert.equal(window.location.pathname, `/w/${first}`, 'not the workspace worked in latest')
  assert.equal(root.querySelector('.settings'), null)
  assert.equal(root.querySelector('.editor-bar .editor-title')?.textContent, 'How papers are summarized')
  assert.equal(root.querySelector('.library'), null, 'where something is opened from is over the skill')
  // The way back from the settings is to the page of workspaces.
  click(root.querySelector('.topbar [data-action="settings"]'))
  await settle(250)
  click(root.querySelector('.settings [data-action="settings-back"]'))
  await settle(250)
  assert.equal(window.location.pathname, '/')
  assert.ok(root.querySelector('.home'), 'not the page of workspaces')

  // On that page, over the cards, is a box to find something in. What is
  // typed narrows the workspaces, the papers and the notes together.
  const find = root.querySelector('.home [data-action="home-find"]')
  // How much there is to find, which is also the way to all of it: the library by itself.
  assert.match(root.querySelector('.home .home-counts').textContent, /^Library · \d+ papers? · \d+ notes?$/)
  const foundIn = (kind) =>
    [...root.querySelectorAll(`.home-found [data-found="${kind}"] .found-row strong`)].map((n) => n.textContent)
  type(find, 'levinsohn')
  await settle(100)
  assert.equal(root.querySelector('.home .ws-cards'), null, 'the cards are still under what was found')
  assert.deepEqual(foundIn('papers'), ['Levinsohn & Petrin (2003)'])
  assert.deepEqual(foundIn('notes'), [])
  type(find, 'zzzz')
  await settle(100)
  assert.ok(root.querySelector('.home-found .home-none'), 'nothing found is not said')
  type(find, '')
  await settle(100)
  assert.ok(root.querySelector('.home .ws-cards'), 'with nothing typed the cards are not back')
  // A paper found is opened: where it is open already, or in a new workspace,
  // as its row says; and it is then what is on screen there.
  type(find, 'levinsohn')
  await settle(100)
  const row = root.querySelector('.home-found [data-found="papers"] li')
  const where = row.querySelector('.found-where').textContent
  const before = routes.get('/api/workspaces').workspaces.length
  click(row.querySelector('.found-row'))
  await settle(500)
  assert.match(window.location.pathname, /^\/w\/ws-\d+$/)
  assert.equal(
    routes.get('/api/workspaces').workspaces.length,
    where === 'in a new workspace' ? before + 1 : before,
    `it said "${where}"`,
  )
  assert.equal(root.querySelector('aside.source .pdf-title')?.textContent, 'Levinsohn & Petrin (2003)')
  assert.equal(root.querySelector('.library'), null, 'where something is opened from is over the paper')
  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('the agent is signed in again from the settings page, before its sign-in ends', async (t) => {
  const PAGE = 'https://claude.ai/oauth/authorize?code=true&state=xyz'
  const account = (over = {}) => ({
    known: true,
    signed_in: true,
    method: 'claude.ai',
    by: 'sign-in',
    email: 'reader@example.org',
    organization: null,
    plan: 'max',
    // Three days and a half from now: said as "in 3 days".
    expires_at: new Date(Date.now() + 3.5 * 86_400_000).toISOString(),
    environment: [],
    set_aside: [],
    signing_in: null,
    // Made at a terminal where the server runs, as on a workstation: not this page's to end.
    made_here: false,
    ...over,
  })
  const routes = new Map(ROUTES)
  routes.set('/api/state', { ...STATE, agent: { ...STATE.agent, account: account() } })
  routes.set('/api/agent/account', account())
  routes.set('/api/agent/sign-in', { url: PAGE, expires_in_seconds: 900 })
  routes.set('/api/skills/summary', { name: 'summary', text: '# How\n', revision: 'r', customised: false })
  const dom = buildDom({ routes })
  const { window } = dom
  t.after(() => window.close())
  // The stand-in for the server takes one code, refuses one for how it looks, and says so.
  const handed = []
  const renewed = account({ made_here: true, expires_at: new Date(Date.now() + 400 * 86_400_000).toISOString() })
  const ask = window.fetch
  window.fetch = async (input, init = {}) => {
    const path = String(typeof input === 'string' ? input : input.url).split('?')[0]
    if (init.method === 'POST' && path === '/api/agent/sign-in/code') {
      const { code } = JSON.parse(init.body)
      handed.push(code)
      if (!code.includes('#')) {
        routes.set('/api/agent/account', account({ signing_in: { url: PAGE } }))
        return { ok: false, status: 422, text: async () => JSON.stringify({ error: { code: 'invalid_input', message: 'That doesn\'t look like the full code.' } }) }
      }
      routes.set('/api/agent/account', renewed)
      routes.set('/api/state', { ...routes.get('/api/state'), agent: { ...STATE.agent, account: renewed } })
      routes.set(path, renewed)
    }
    return ask(input, init)
  }
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  const type = (input, value) => {
    input.value = value
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  await settle(300)
  const root = window.document.getElementById('app')

  // ---- said in the bar while there is still time, and a press from where it is put right.
  const badge = root.querySelector('.topbar [data-action="agent-settings"]')
  assert.equal(badge?.dataset.reason, 'sign-in-ending')
  assert.equal(badge.textContent, 'Agent sign-in ends in 3 days')
  click(badge)
  await settle(300)
  assert.equal(window.location.pathname, '/settings')
  const agent = () => root.querySelector('.settings .setup-item[data-setup="agent"]')
  assert.equal(agent().dataset.state, 'partial')
  assert.equal(
    agent().querySelector('.setup-says').textContent,
    'Ready, signed in as reader@example.org — the sign-in ends in 3 days',
  )
  // A sign-in made at a terminal is not this page's to end: no way to is offered.
  assert.equal(agent().querySelector('[data-action="agent-sign-out"]'), null)
  assert.equal(agent().querySelector('.sign-in-steps'), null, 'a sign-in was begun unasked')
  assert.ok(!window.requests.includes('POST /api/agent/sign-in'))

  // ---- two steps: a page to open, where the reader is, and a code to bring back.
  const begin = agent().querySelector('[data-action="agent-sign-in"]')
  assert.equal(begin.textContent, 'Sign in again')
  click(begin)
  await settle(100)
  assert.ok(window.requests.includes('POST /api/agent/sign-in'))
  const page = agent().querySelector('[data-action="agent-sign-in-page"]')
  assert.equal(page.getAttribute('href'), PAGE)
  assert.equal(page.getAttribute('target'), '_blank')
  assert.equal(page.getAttribute('rel'), 'noopener noreferrer')
  const finish = agent().querySelector('[data-action="agent-sign-in-finish"]')
  assert.equal(finish.disabled, true, 'there is nothing to hand over yet')

  // A code that is not all of it is said to be so, and the same sign-in still waits.
  type(agent().querySelector('.sign-in-steps input'), '  half-of-it ')
  await settle(50)
  agent().querySelector('.sign-in-steps').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  await settle(150)
  assert.match(agent().querySelector('.conv-problem').textContent, /full code/)
  assert.ok(agent().querySelector('.sign-in-steps'), 'the sign-in was let go of over a mistyped code')

  type(agent().querySelector('.sign-in-steps input'), 'whole#code')
  await settle(50)
  agent().querySelector('.sign-in-steps').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  await settle(300)
  // Handed over as typed, without what was around it.
  assert.deepEqual(handed, ['half-of-it', 'whole#code'])
  assert.equal(agent().querySelector('.sign-in-steps'), null)
  assert.equal(agent().querySelector('.conv-problem'), null)
  assert.equal(agent().dataset.state, 'on')
  assert.equal(agent().querySelector('.setup-says').textContent, 'Ready: signed in as reader@example.org')
  // Made from this page now, it can be ended from it.
  assert.ok(agent().querySelector('[data-action="agent-sign-out"]'))

  // ---- back at work, the bar has nothing to say of it.
  click(root.querySelector('.settings [data-action="settings-back"]'))
  await settle(300)
  assert.equal(root.querySelector('.topbar [data-action="agent-settings"]'), null)
  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('a paper added from its page is opened from there, in a workspace or a new one', async (t) => {
  const added = {
    ...STATE.documents[0],
    document_id: 'doc-002',
    display_title: 'The Dynamics of Productivity',
    title: 'The Dynamics of Productivity',
    label: 'Olley & Pakes (1996)',
    tags: [],
    extraction: { status: 'pending', quality: null, warnings: [], error: null },
    summary: { status: 'none', error: null, generated_at: null },
    summary_text: null,
  }
  const named = { ...WORKSPACE, workspace_id: 'ws-2', title: 'Minimum wage', untitled: false, updated_at: '2026-01-02T00:00:00Z' }
  const away = { ...WORKSPACE, workspace_id: 'ws-3', title: 'Put away', untitled: false, closed: true }
  const routesFor = () => {
    const routes = new Map(ROUTES)
    routes.set('/api/state', { ...STATE, documents: [STATE.documents[0], added], workspaces: [named, WORKSPACE, away] })
    routes.set('/api/workspaces', { workspaces: [named, WORKSPACE, away] })
    routes.set('/api/documents/fetch', { document: added, duplicate: false, url: 'https://example.org/op.pdf' })
    routes.set('/api/documents/doc-002/summary', { document_id: 'doc-002', text: null, revision: null, status: 'none', error: null, run: null, written: false, extraction_status: 'pending' })
    routes.set('/api/related?paper', { notes: [], mentions: [], mentioned_by: [], same_tags: [] })
    return routes
  }
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const run = (dom) => {
    const errors = []
    dom.window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
    dom.window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
    dom.window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
    return errors
  }

  // ---- the page the bookmark opens: the paper is added, and then there is somewhere to go with it.
  const adding = buildDom({ routes: routesFor(), at: '/add?url=https%3A%2F%2Fexample.org%2Fop&pdf=https%3A%2F%2Fexample.org%2Fop.pdf' })
  t.after(() => adding.window.close())
  const addErrors = run(adding)
  await settle(100)
  const page = adding.window.document.getElementById('app')
  assert.equal(page.querySelector('.add-open'), null, 'somewhere to open it is offered before there is a paper')
  page.querySelector('.add-card form').dispatchEvent(new adding.window.Event('submit', { bubbles: true, cancelable: true }))
  await settle(250)
  assert.ok(adding.window.requests.includes('POST /api/documents/fetch'))
  assert.equal(page.querySelector('.add-paper-title').textContent, 'Olley & Pakes (1996)')
  // The workspaces not put away, the one worked in latest first and marked as the
  // likely one, each by the name it goes by; and a new one.
  const places = [...page.querySelectorAll('.add-open a')].map((link) => [
    link.dataset.workspace,
    link.textContent,
    link.getAttribute('href'),
    link.className,
  ])
  assert.deepEqual(places, [
    ['ws-2', 'Minimum wage', '/w/ws-2?open=doc-002', 'primary'],
    ['ws-1', 'What does the paper assume?', '/w/ws-1?open=doc-002', 'ghost'],
    ['new', 'A new workspace', '/?open=doc-002', 'ghost'],
  ])
  assert.equal(page.querySelector('.add-waiting'), null, 'the list is there, and is still said to be looked for')
  assert.deepEqual(addErrors, [], `runtime errors: ${addErrors.map((e) => e?.stack ?? e).join('\n')}`)

  // ---- a project that is a while saying what workspaces it has: the page says
  // it is looking, with something that moves, and does not pass for one with nowhere to go.
  const slow = buildDom({ routes: routesFor(), at: '/add?url=https%3A%2F%2Fexample.org%2Fop.pdf' })
  t.after(() => slow.window.close())
  const answer = slow.window.fetch
  let tell
  const told = new Promise((resolve) => (tell = resolve))
  slow.window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.split('?')[0].endsWith('/api/state')) await told
    return answer(input, init)
  }
  const slowErrors = run(slow)
  await settle(100)
  const waiting = slow.window.document.getElementById('app')
  waiting.querySelector('.add-card form').dispatchEvent(new slow.window.Event('submit', { bubbles: true, cancelable: true }))
  await settle(250)
  assert.equal(waiting.querySelector('.add-paper-title').textContent, 'Olley & Pakes (1996)')
  assert.match(waiting.querySelector('.add-waiting[role="status"]')?.textContent ?? '', /Looking for your workspaces/)
  assert.ok(waiting.querySelector('.add-waiting .add-spinner'), 'nothing moves while the list is waited for')
  assert.equal(waiting.querySelector('.add-open'), null)
  assert.equal(waiting.querySelector('.add-done a[href="/"]'), null, 'the plain way in is offered while the list is on its way')
  tell()
  await settle(250)
  assert.equal(waiting.querySelector('.add-waiting'), null)
  assert.deepEqual(
    [...waiting.querySelectorAll('.add-open a')].map((link) => link.dataset.workspace),
    ['ws-2', 'ws-1', 'new'],
  )
  assert.deepEqual(slowErrors, [], `runtime errors: ${slowErrors.map((e) => e?.stack ?? e).join('\n')}`)

  // ---- gone to a workspace that way, the paper is opened in it; and the
  // address is the workspace's alone, so that a reload opens nothing again.
  const there = buildDom({ routes: routesFor(), at: '/w/ws-1?open=doc-002' })
  t.after(() => there.window.close())
  const thereErrors = run(there)
  await settle(500)
  const root = there.window.document.getElementById('app')
  assert.equal(there.window.location.pathname + there.window.location.search, '/w/ws-1')
  assert.equal(root.querySelector('aside.source .pdf-title')?.textContent, 'Olley & Pakes (1996)')
  assert.equal(root.querySelector('.library'), null, 'where something is opened from is over the paper')
  assert.ok(!there.window.requests.includes('POST /api/workspaces'), 'a workspace was made unasked')
  // Its text is still being read: the page of its summary says so, and is not just empty.
  const notice = root.querySelector('.main .summary-notice')
  assert.equal(notice?.dataset.standing, 'reading')
  assert.match(notice.textContent, /text is being read/)
  assert.deepEqual(thereErrors, [], `runtime errors: ${thereErrors.map((e) => e?.stack ?? e).join('\n')}`)

  // ---- with no workspace named, a new one is made for it.
  const fresh = buildDom({ routes: routesFor(), at: '/?open=doc-002' })
  t.after(() => fresh.window.close())
  const freshErrors = run(fresh)
  await settle(600)
  assert.ok(fresh.window.requests.includes('POST /api/workspaces'), fresh.window.requests.join('\n'))
  assert.match(fresh.window.location.pathname, /^\/w\/ws-\d+$/)
  assert.equal(fresh.window.location.search, '')
  assert.equal(
    fresh.window.document.querySelector('#app aside.source .pdf-title')?.textContent,
    'Olley & Pakes (1996)',
  )
  assert.deepEqual(freshErrors, [], `runtime errors: ${freshErrors.map((e) => e?.stack ?? e).join('\n')}`)

  // ---- a paper that is not there, or an address that asks for something
  // else than a paper, opens nothing and makes nothing.
  const none = buildDom({ routes: routesFor(), at: '/?open=doc-404' })
  t.after(() => none.window.close())
  run(none)
  await settle(400)
  assert.ok(!none.window.requests.includes('POST /api/workspaces'))
  assert.equal(none.window.location.pathname + none.window.location.search, '/')
})

test('the library is looked through by itself, and what is looked at is opened in a workspace', async (t) => {
  const paper = { ...STATE.documents[0], label: 'Olley & Pakes (1996)' }
  const other = { ...WORKSPACE, workspace_id: 'ws-2', title: 'Minimum wage', untitled: false, updated_at: '2026-01-02T00:00:00Z', view: { papers: ['doc-001'], documentId: 'doc-001' } }
  const routes = new Map(ROUTES)
  routes.set('/api/state', { ...STATE, documents: [paper], workspaces: [WORKSPACE, other] })
  routes.set('/api/workspaces', { workspaces: [WORKSPACE, other] })
  routes.set('/api/documents/doc-001/summary', { document_id: 'doc-001', text: null, revision: null, status: 'none', error: null, written: false, run: null, extraction_status: 'ok', extraction_quality: 'ok', extraction_warnings: [] })
  routes.set('/api/related?paper', { notes: [], mentions: [], mentioned_by: [], same_tags: [] })
  // Come to by its own address: the library, and no workspace made or opened for it.
  const dom = buildDom({ routes, at: '/library' })
  const { window } = dom
  t.after(() => window.close())
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  await settle(300)
  const root = window.document.getElementById('app')
  const page = () => root.querySelector('.library-page')
  assert.equal(window.location.pathname, '/library')
  assert.ok(page()?.querySelector('.library'), 'the library is not on the page')
  assert.equal(page().querySelector('.open-head h2').textContent, 'Library')
  assert.equal(root.querySelector('.home'), null)
  assert.ok(!window.requests.includes('POST /api/workspaces'), 'a workspace was made for looking through the library')
  assert.equal(root.querySelector('.composer'), null, 'there is an agent to ask, in no workspace')

  // ---- a paper chosen there is looked at, over the library: not opened, and in no workspace.
  click(page().querySelector('.card.paper .card-open'))
  await settle(300)
  const look = () => root.querySelector('.peek')
  assert.ok(look()?.classList.contains('peek-paper'), 'the paper is not looked at')
  assert.equal(look().querySelector('.peek-title').textContent, 'Olley & Pakes (1996)')
  assert.equal(window.location.pathname, '/library')
  assert.ok(page().querySelector('.library'), 'the library is gone from under it')

  // ---- to work on it is to open it in a workspace: where it is open already first, and a new one.
  const openIt = look().querySelector('.peek-open')
  assert.equal(openIt.textContent, 'Open in a workspace')
  assert.equal(look().querySelector('.look-open'), null)
  click(openIt)
  await settle(100)
  assert.deepEqual(
    [...look().querySelectorAll('.look-open button')].map((button) => [button.dataset.workspace, button.textContent]),
    [
      ['ws-2', 'Minimum wage · open there'],
      ['ws-1', 'What does the paper assume?'],
      ['new', 'A new workspace'],
    ],
  )
  click(look().querySelector('.look-open [data-workspace="ws-1"]'))
  await settle(500)
  assert.equal(window.location.pathname, '/w/ws-1')
  assert.equal(look(), null)
  assert.equal(page(), null)
  assert.equal(root.querySelector('aside.source .pdf-title')?.textContent, 'Olley & Pakes (1996)')
  assert.ok(root.querySelector('.composer'), 'the workspace has no agent to ask')
  assert.ok(!window.requests.includes('POST /api/workspaces'), 'a workspace was made unasked')

  // ---- from the page of workspaces the library is a press away, and home is one back.
  click(root.querySelector('[data-action="home"]'))
  await settle(300)
  assert.equal(window.location.pathname, '/')
  click(root.querySelector('.home [data-action="library"]'))
  await settle(300)
  assert.equal(window.location.pathname, '/library')
  assert.ok(page()?.querySelector('.library'))
  assert.equal(look(), null, 'what was looked at before is still over it')
  // A note is looked at the same way, as it reads.
  click(page().querySelector('[data-show="notes"]'))
  await settle(100)
  click(page().querySelector('.card.note .card-open'))
  await settle(300)
  assert.ok(look()?.classList.contains('peek-text'), 'the note is not looked at')
  click(look().querySelector('[aria-label="Close"], .peek-head .ghost.icon:last-child'))
  await settle(100)
  assert.equal(look(), null)
  click(page().querySelector('[data-action="home"]'))
  await settle(300)
  assert.equal(window.location.pathname, '/')
  assert.ok(root.querySelector('.home'))
  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('a paper is removed from the library once what refers to it has been said', async (t) => {
  const paper = { ...STATE.documents[0], label: 'Olley & Pakes (1996)', summary: { status: 'ready', error: null, generated_at: null }, summary_text: 'A dynamic model.' }
  const other = { ...WORKSPACE, workspace_id: 'ws-2', title: 'Minimum wage', untitled: false, view: { papers: ['doc-001'], documentId: 'doc-001' } }
  const routes = new Map(ROUTES)
  routes.set('/api/state', { ...STATE, documents: [paper], workspaces: [WORKSPACE, other] })
  routes.set('/api/workspaces', { workspaces: [WORKSPACE, other] })
  routes.set('/api/documents/doc-001/summary', { document_id: 'doc-001', text: '## Summary\n\nA dynamic model.\n', revision: 'rev-1', status: 'ready', error: null, written: true, run: null, extraction_status: 'ok', extraction_quality: 'ok', extraction_warnings: [] })
  routes.set('/api/related?paper', { notes: [], mentions: [], mentioned_by: [], same_tags: [] })
  const uses = {
    document_id: 'doc-001', name: 'Olley & Pakes (1996)',
    notes: [{ note_id: 'welcome', title: 'Welcome', count: 2 }],
    summaries: [], passages: 3, has_summary: true, comments: 2, strokes: 0, busy: null,
  }
  routes.set('/api/documents/doc-001/uses', uses)
  const dom = buildDom({ routes })
  const { window } = dom
  t.after(() => window.close())
  // The server takes the paper out, and says what it did.
  const answer = window.fetch
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (init.method === 'DELETE' && url.split('?')[0].endsWith('/api/documents/doc-001')) {
      window.requests.push('DELETE /api/documents/doc-001')
      routes.set('/api/state', { ...routes.get('/api/state'), documents: [] })
      routes.set('/api/changes', {
        changes: [{ change_id: 'chg-9', target_kind: 'document', target_id: 'doc-001', origin: 'user', summary: 'Removed Olley & Pakes (1996) from the library', base_revision: null, new_revision: null, undoable: true, undone_at: null, created_at: '2026-01-01T00:00:09Z' }],
      })
      return { ok: true, status: 200, text: async () => JSON.stringify({ deleted: 'doc-001', name: uses.name, change_id: 'chg-9', references_marked_missing: [], uses }) }
    }
    return answer(input, init)
  }
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  await settle(300)
  const root = window.document.getElementById('app')

  click(root.querySelector('.library .card.paper .card-open'))
  await settle(300)
  assert.ok((root.querySelector('.main .cm-content')?.textContent ?? '').includes('A dynamic model.'))
  // What goes with the paper is let down from the end of its bar: the way to remove it is there.
  click(root.querySelector('.main [data-action="about"]'))
  await settle(100)
  const removal = () => root.querySelector('.paper-removal')
  const offer = root.querySelector('[data-action="remove-paper"]')
  assert.equal(offer?.textContent, 'Remove from library')
  assert.equal(removal(), null, 'it is asked about before it is asked for')

  // ---- asked for: nothing is removed; what refers to it is looked up and said.
  click(offer)
  await settle(200)
  assert.ok(window.requests.includes('GET /api/documents/doc-001/uses'), window.requests.join('\n'))
  assert.ok(!window.requests.includes('DELETE /api/documents/doc-001'))
  assert.match(removal().textContent, /Remove this paper from the library\?/)
  assert.deepEqual(
    [...removal().querySelectorAll('.removal-refers li')].map((line) => line.textContent),
    ['The note “Welcome” refers to it.', 'It is open in the workspace “Minimum wage”.'],
  )
  assert.match(removal().textContent, /their links to it will say that it is gone/)
  assert.match(removal().textContent, /Its summary and your 2 comments on it go with it\./)
  assert.match(removal().textContent, /brought back from Recent edits/)

  // ---- thought better of: it is as it was.
  click([...removal().querySelectorAll('button')].find((button) => button.textContent === 'Cancel'))
  await settle(50)
  assert.equal(removal(), null)
  assert.ok(!window.requests.includes('DELETE /api/documents/doc-001'))

  // ---- confirmed: it is taken out, and is no longer open here.
  click(root.querySelector('[data-action="remove-paper"]'))
  await settle(200)
  click(removal().querySelector('[data-action="confirm-remove-paper"]'))
  await settle(500)
  assert.ok(window.requests.includes('DELETE /api/documents/doc-001'), window.requests.join('\n'))
  assert.equal(root.querySelector('.main .cm-content'), null, 'its summary is still on the page')
  assert.equal(root.querySelector('aside.source .pdf-title'), null, 'the paper is still open beside it')
  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('a summary on its way says where it stands, and leads to the agent writing it', async (t) => {
  const BACKGROUND = { ...CONVERSATION, conversation_id: 'conv-bg', title: 'Background work', kind: 'system', workspace_id: null }
  const paper = (summary) => ({ ...STATE.documents[0], label: 'Olley & Pakes (1996)', summary: { status: summary, error: null, generated_at: null }, summary_text: null })
  const routes = new Map(ROUTES)
  routes.set('/api/state', { ...STATE, documents: [paper('queued')], conversations: [CONVERSATION, BACKGROUND] })
  routes.set('/api/conversations', { conversations: [CONVERSATION, BACKGROUND] })
  routes.set('/api/conversations/conv-bg', { ...BACKGROUND, backend_session_id: null, messages: [], runs: [], turns: [], latest_seq: 10 })
  const standing = (over) => ({
    document_id: 'doc-001', text: null, revision: null, status: 'queued', error: null, written: false,
    extraction_status: 'ok', extraction_quality: 'ok', extraction_warnings: [],
    run: { run_id: 'run-9', status: 'queued', conversation_id: 'conv-bg', since: '2026-01-01T00:00:00Z' },
    ...over,
  })
  routes.set('/api/documents/doc-001/summary', standing())
  routes.set('/api/documents/doc-001/summarize', { queued: true, run_id: 'run-10', status: 'queued' })
  routes.set('/api/related?paper', { notes: [], mentions: [], mentioned_by: [], same_tags: [] })
  const dom = buildDom({ routes })
  const { window } = dom
  t.after(() => window.close())
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  await settle(300)
  const root = window.document.getElementById('app')
  const notice = () => root.querySelector('.main .summary-notice')
  const told = (seq, type, more = {}) =>
    window.sources.at(-1).emit({ seq, type, conversation_id: 'conv-bg', run_id: 'run-9', ...more })

  click(root.querySelector('.library .card.paper .card-open'))
  await settle(300)
  // ---- waiting its turn: said, with the way to see what the agent is at instead.
  assert.equal(notice()?.dataset.standing, 'queued')
  assert.match(notice().textContent, /waiting its turn/)
  assert.ok(notice().classList.contains('working'))
  // And the steps to it, under that: which are done, which it is at, which are to come.
  const steps = () =>
    [...notice().querySelectorAll('.summary-steps li')].map((step) => `${step.dataset.state}: ${step.textContent.replace(' (done)', '')}`)
  assert.deepEqual(steps(), [
    'done: ✓Text taken out of the PDF',
    'now: Waiting its turn',
    'todo: Reading the paper',
    'todo: Citing passages',
    'todo: Writing the summary',
  ])
  assert.equal(notice().querySelector('.summary-steps li[aria-current="step"]').dataset.step, 'turn')

  // ---- begun: every window hears of the run, and the page says it is being written.
  routes.set('/api/documents/doc-001/summary', standing({ run: { run_id: 'run-9', status: 'running', conversation_id: 'conv-bg', since: '2026-01-01T00:00:00Z' } }))
  told(30, 'run_started', { kind: 'summary', label: 'Summary of A Paper' })
  await settle(250)
  assert.equal(notice()?.dataset.standing, 'writing')
  assert.match(notice().textContent, /is being written\. It appears here when it is done/)
  const watch = notice().querySelector('[data-action="watch-summary"]')
  assert.equal(watch.textContent, 'Watch it being written')
  click(watch)
  await settle(300)
  // The agent's own account of it, in the chat: the conversation background work is had in.
  assert.ok(window.requests.includes('GET /api/conversations/conv-bg'), window.requests.join('\n'))
  assert.ok((root.querySelector('.composer')?.textContent ?? '').includes('Work the application started itself'))

  // ---- as the run takes its steps, the page asks how far it has got, and says:
  // once for several steps that come together, and not for the steps of another run.
  const running = (progress) =>
    standing({ run: { run_id: 'run-9', status: 'running', conversation_id: 'conv-bg', since: '2026-01-01T00:00:00Z', progress } })
  const asked = () => window.requests.filter((request) => request === 'GET /api/documents/doc-001/summary').length
  routes.set('/api/documents/doc-001/summary', running({ step: 'reading', pages_read: 12, pages: 42, passages: 0 }))
  const before = asked()
  told(40, 'tool_started', { run_id: 'run-other', tool: 'read_pages' })
  await settle(600)
  assert.equal(asked(), before, 'another run took a step, and the summary was asked for')
  told(41, 'tool_started', { tool: 'read_pages', tool_use_id: 't1', input: { document_id: 'doc-001', pages: [1, 2] } })
  told(42, 'tool_finished', { tool: 'read_pages', tool_use_id: 't1', is_error: false, result: {} })
  told(43, 'tool_started', { tool: 'read_pages', tool_use_id: 't2', input: { document_id: 'doc-001', pages: [3] } })
  await settle(700)
  assert.equal(asked(), before + 1)
  assert.deepEqual(steps().slice(1), [
    'done: ✓Its turn came',
    'now: Reading the paper · 12 of 42 pages',
    'todo: Citing passages',
    'todo: Writing the summary',
  ])
  routes.set('/api/documents/doc-001/summary', running({ step: 'writing', pages_read: 20, pages: 42, passages: 9 }))
  told(44, 'tool_started', { tool: 'write_summary', tool_use_id: 't3', input: { document_id: 'doc-001' } })
  await settle(700)
  assert.deepEqual(steps().slice(2), ['done: ✓Read 20 of 42 pages', 'done: ✓Cited 9 passages', 'now: Writing the summary'])
  // What is said aloud is the sentence, which changes with the standing: not the counts.
  assert.match(notice().querySelector('[role="status"]').textContent, /is being written/)
  assert.equal(notice().querySelector('.summary-steps [role="status"]'), null)

  // ---- written: the notice is gone, and the summary is what is on the page.
  routes.set('/api/documents/doc-001/summary', standing({ text: '## Summary\n\nA dynamic model.\n', revision: 'rev-2', status: 'ready', written: true, run: null }))
  routes.set('/api/state', { ...routes.get('/api/state'), documents: [paper('ready')] })
  told(51, 'file_changed', { change_id: 'chg-2', target_kind: 'summary', target_id: 'doc-001', summary: 'Wrote the summary' })
  told(52, 'done', { terminal_reason: 'endTurn', status: 'succeeded' })
  await settle(400)
  assert.equal(notice(), null, 'it is still said to be on its way')
  assert.ok((root.querySelector('.main .cm-content')?.textContent ?? '').includes('A dynamic model.'))

  // ---- one that failed says so, and is tried again from where it is said.
  routes.set('/api/documents/doc-001/summary', standing({ status: 'failed', error: 'The run finished without writing a summary.', run: null }))
  routes.set('/api/state', { ...routes.get('/api/state'), documents: [paper('failed')] })
  told(53, 'document_updated', { document_ids: ['doc-001'], conversation_id: null, run_id: null })
  await settle(400)
  assert.equal(notice()?.dataset.standing, 'failed')
  assert.match(notice().textContent, /could not be written\. The run finished without writing a summary\./)
  click(notice().querySelector('[data-action="write-summary-here"]'))
  await settle(100)
  assert.ok(window.requests.includes('POST /api/documents/doc-001/summarize'))
  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('the ring beside the message box says how full the context is, and a press on it compacts', async (t) => {
  const routes = new Map(ROUTES)
  // The reply on record ended with the agent's context three quarters full.
  const said = { ...TURN, usage: { ...TURN.usage, context: { tokens: 150_000, max: 200_000 } } }
  routes.set('/api/conversations/conv-1', { ...ROUTES.get('/api/conversations/conv-1'), turns: [said] })
  routes.set('/api/conversations/conv-1/compact', { run_id: 'run-2', conversation_id: 'conv-1', status: 'queued' })
  const dom = buildDom({ routes })
  const { window } = dom
  t.after(() => window.close())
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  await settle(300)
  const root = window.document.getElementById('app')
  const ring = () => root.querySelector('.composer [data-setting="context"]')
  const told = (seq, type, more = {}) =>
    window.sources.at(-1).emit({ seq, type, conversation_id: 'conv-1', run_id: 'run-2', ...more })

  // ---- a ring, filled as the context is, and saying so by more than its arc.
  assert.ok(ring(), 'no ring for a conversation whose reply said how full its context is')
  assert.equal(ring().dataset.tone, 'warn')
  assert.match(ring().getAttribute('aria-label'), /150k of 200k tokens · 75%/)
  const arc = () => ring().querySelector('.context-used').getAttribute('stroke-dasharray').split(' ').map(Number)
  assert.ok(Math.abs(arc()[0] / arc()[1] - 0.75) < 0.01, `the arc is not three quarters: ${arc()}`)
  assert.equal(root.querySelector('.context-menu'), null)

  // ---- pressed, it says the figures and what compacting is; nothing is done by the press itself.
  click(ring())
  await settle(50)
  const menu = root.querySelector('.context-menu')
  assert.equal(menu.querySelector('.context-says').textContent, '150k of 200k tokens · 75%')
  assert.match(menu.textContent, /the conversation here stays as it is/)
  assert.ok(!window.requests.includes('POST /api/conversations/conv-1/compact'), 'compacted on the press')
  const compact = menu.querySelector('[data-action="compact"]')
  assert.equal(compact.textContent, 'Compact now')
  click(compact)
  await settle(100)
  assert.ok(window.requests.includes('POST /api/conversations/conv-1/compact'))
  assert.equal(root.querySelector('.context-menu'), null, 'the menu stayed open once it was asked for')

  // ---- it is a turn of the conversation like any other: named, and saying what came of it.
  told(40, 'run_queued', { kind: 'compact', label: 'Compacting the conversation', started_at: '2026-01-01T00:01:00Z' })
  told(41, 'run_started', { kind: 'compact', label: 'Compacting the conversation' })
  await settle(100)
  const turn = () => [...root.querySelectorAll('.chat .turn')].at(-1)
  assert.equal(turn().querySelector('.turn-prompt').textContent, 'Compacting the conversation')
  // While it is at it the ring still says what the last reply said.
  assert.match(ring().getAttribute('aria-label'), /150k of 200k/)
  told(42, 'notice', { kind: 'compacted', trigger: 'manual', before: 150_000, after: 6_100, message: 'The conversation was compacted from about 150k tokens to 6.1k: what was said is kept as a summary.' })
  told(43, 'done', { terminal_reason: 'endTurn', status: 'succeeded', usage: { context: { tokens: 6_100, max: 200_000 } } })
  await settle(200)
  assert.match(turn().textContent, /compacted from about 150k tokens to 6\.1k/)
  // ---- and the ring is as full as the compacting left it.
  assert.match(ring().getAttribute('aria-label'), /6\.1k of 200k tokens · 3%/)
  assert.equal(ring().dataset.tone, 'ok')
  assert.ok(arc()[0] / arc()[1] < 0.05)
  // The turn before it is still there: what was said is untouched.
  assert.equal(root.querySelectorAll('.chat .turn').length, 2)
  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('authors: who wrote a paper, what is kept of them, and the way to their page', async (t) => {
  const paper = (id, label, title, more) => ({
    ...STATE.documents[0],
    document_id: id,
    display_title: title,
    title,
    label,
    tags: [],
    ...more,
  })
  const olley = { author_id: 'steven-olley', name: 'Steven Olley' }
  const pakes = { author_id: 'ariel-pakes', name: 'Ariel Pakes' }
  const kept = (who, more) => ({
    ...who,
    aliases: [],
    homepage: null,
    affiliation: null,
    note: null,
    details_by: null,
    recorded: false,
    document_ids: [],
    ...more,
  })
  const state = {
    ...STATE,
    documents: [
      paper('doc-002', 'Olley & Pakes (1996)', 'The Dynamics of Productivity', {
        authors: 'Steven Olley and Ariel Pakes',
        author_list: [olley, pakes],
        year: 1996,
        url: 'https://doi.org/10.2307/2171831',
      }),
      paper('doc-003', 'Pakes (1991)', 'Dynamic Structural Models', {
        authors: 'Ariel Pakes',
        author_list: [pakes],
        year: 1991,
        url: null,
      }),
    ],
    // By surname, as the server gives them.
    authors: [
      kept(olley, { document_ids: ['doc-002'] }),
      kept(pakes, {
        homepage: 'https://scholar.harvard.edu/pakes',
        affiliation: 'Harvard University',
        details_by: 'user',
        recorded: true,
        document_ids: ['doc-002', 'doc-003'],
      }),
    ],
  }
  const routes = new Map(ROUTES)
  routes.set('/api/state', state)
  routes.set('/api/documents/doc-002/summary', { document_id: 'doc-002', text: '## Summary\n\nA dynamic model.\n', revision: 'rev-2', status: 'ready' })
  routes.set('/api/related?paper', { notes: [], mentions: [], mentioned_by: [], same_tags: [] })
  routes.set('/api/changes', {
    changes: [
      { change_id: 'chg-9', target_kind: 'author', target_id: 'ariel-pakes', origin: 'mcp:claude-code', summary: 'Set details: Ariel Pakes', base_revision: null, new_revision: null, undoable: false, undone_at: null, created_at: '2026-01-01T00:00:05Z' },
    ],
  })
  const dom = buildDom({ routes })
  const { window } = dom
  t.after(() => window.close())
  // What is said of an author is sent as it was typed, and then the authors are read again.
  const said = []
  const ask = window.fetch
  window.fetch = async (input, init = {}) => {
    const path = String(typeof input === 'string' ? input : input.url).split('?')[0]
    if (init.method === 'PUT' && path.startsWith('/api/authors/')) {
      const details = JSON.parse(init.body)
      said.push([path, details])
      const before = routes.get('/api/state')
      const authors = before.authors.map((author) =>
        `/api/authors/${author.author_id}` === path ? { ...author, ...details, recorded: true } : author,
      )
      routes.set('/api/state', { ...before, authors })
      routes.set(path, authors.find((author) => `/api/authors/${author.author_id}` === path))
    }
    return ask(input, init)
  }
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  const type = (input, value) => {
    input.value = value
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  await settle(300)
  const root = window.document.getElementById('app')
  const cards = (kind) =>
    [...root.querySelectorAll(`.library .card.${kind}`)].map((card) => [
      card.querySelector('strong')?.textContent,
      card.querySelector('.card-title')?.textContent ?? null,
    ])
  // A link out of the application: where it goes, and that it tells the site nothing.
  const outside = (node) => {
    assert.ok(node, 'no link out')
    assert.equal(node.getAttribute('target'), '_blank')
    assert.equal(node.getAttribute('rel'), 'noopener noreferrer')
    return node.getAttribute('href')
  }

  // ---- the library has the authors beside the papers and the notes: nobody
  // entered them, the papers name them.
  assert.deepEqual(
    [...root.querySelectorAll('.library .mode-tabs button')].map((node) => node.textContent),
    ['Papers 2', 'Notes 1', 'Authors 2'],
  )
  assert.deepEqual(cards('author'), [], 'the authors are on their own tab')
  click(root.querySelector('.library [data-show="authors"]'))
  await settle(50)
  assert.deepEqual(cards('author'), [
    ['Steven Olley', null],
    ['Ariel Pakes', 'Harvard University'],
  ])
  assert.deepEqual(cards('paper'), [])
  // An author whose page is known is one press from it, from the list itself.
  const pakesCard = root.querySelector('.card.author[data-author="ariel-pakes"]')
  assert.equal(outside(pakesCard.querySelector('a.outside')), 'https://scholar.harvard.edu/pakes')
  assert.ok(pakesCard.textContent.includes('2 papers'), pakesCard.textContent)
  assert.equal(root.querySelector('.card.author[data-author="steven-olley"] a.outside'), null)

  // What is typed finds an author with the papers and the notes, by where they work too.
  type(root.querySelector('.library-tools input'), 'harvard')
  await settle(50)
  assert.deepEqual([cards('paper'), cards('author')], [[], [['Ariel Pakes', 'Harvard University']]])
  type(root.querySelector('.library-tools input'), 'dynamics')
  await settle(50)
  assert.equal(cards('paper').length, 1)
  assert.equal(root.querySelector('[data-section="authors"]'), null, 'authors are listed where none matched')
  type(root.querySelector('.library-tools input'), '')
  await settle(50)

  // ---- one author: nothing kept of Olley yet, so what there is to do is fill it in.
  click(root.querySelector('.card.author[data-author="steven-olley"] .card-open'))
  await settle(50)
  const entry = () => root.querySelector('.library .author-entry')
  assert.equal(entry()?.querySelector('.author-name')?.textContent, 'Steven Olley')
  // No page is recorded: the way to look for one, with a paper of theirs to tell a namesake by.
  const lookup = new URL(outside(entry().querySelector('.author-fact a.outside')))
  assert.equal(lookup.searchParams.get('q'), 'Steven Olley "The Dynamics of Productivity"')
  // Their papers, each with where it is public.
  assert.deepEqual(cards('paper'), [['Olley & Pakes (1996)', 'The Dynamics of Productivity']])
  assert.equal(outside(entry().querySelector('.card.paper a.outside')), 'https://doi.org/10.2307/2171831')
  const form = entry().querySelector('form.author-form')
  assert.ok(form, 'nothing to fill in')
  const [homepage, affiliation] = form.querySelectorAll('input')
  type(homepage, 'https://example.org/olley')
  type(affiliation, 'US Census Bureau')
  await settle(50)
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  await settle()
  // Only what was changed is said.
  assert.deepEqual(said, [
    ['/api/authors/steven-olley', { homepage: 'https://example.org/olley', affiliation: 'US Census Bureau' }],
  ])
  assert.equal(entry().querySelector('form'), null, 'the form stayed open')
  assert.equal(outside(entry().querySelector('.author-fact a.outside')), 'https://example.org/olley')
  assert.ok(entry().textContent.includes('US Census Bureau'))
  assert.ok(entry().querySelector('[data-action="forget-author"]'), 'what is kept cannot be taken away')

  // ---- from a paper: who wrote it, each a way to what is kept of them and to their page.
  click(entry().querySelector('.card.paper .card-open'))
  await settle(300)
  assert.equal(root.querySelector('.library'), null)
  click(root.querySelector('aside.source [data-action="about"]'))
  await settle(50)
  const about = root.querySelector('aside.source .about-pop')
  assert.equal(about?.querySelector('.about strong')?.textContent, 'Olley & Pakes (1996)')
  const writers = [...about.querySelectorAll('.paper-authors li')]
  assert.deepEqual(
    writers.map((item) => [item.querySelector('button').textContent, item.querySelector('a.outside')?.getAttribute('href') ?? null]),
    [
      ['Steven Olley', 'https://example.org/olley'],
      ['Ariel Pakes', 'https://scholar.harvard.edu/pakes'],
    ],
  )
  assert.equal(outside(about.querySelector('.paper-link a.outside')), 'https://doi.org/10.2307/2171831')
  // An edit to an author made from elsewhere is in the record, under their name.
  about.querySelector('details.changes').open = true
  const edit = about.querySelector('details.changes li')
  assert.ok(edit.textContent.includes('Ariel Pakes') && edit.textContent.includes('claude-code'), edit.textContent)
  // The public link is set with the rest of what the paper is.
  click([...about.querySelectorAll('.entry-actions button')].find((button) => button.textContent === 'Details'))
  await settle(50)
  const fields = [...about.querySelectorAll('.details-form label')].map((label) => label.firstChild.textContent.trim())
  assert.deepEqual(fields, ['Authors', 'Year', 'Title', 'Public link'])
  assert.equal(about.querySelector('.details-form label:last-of-type input').value, 'https://doi.org/10.2307/2171831')

  // A name pressed goes to that author, in the library; the paper keeps its place underneath.
  click(writers[1].querySelector('button'))
  await settle(100)
  assert.equal(root.querySelector('.about-pop'), null, 'what goes with the paper stayed down')
  assert.equal(entry()?.dataset.author, 'ariel-pakes')
  assert.equal(entry().querySelector('.author-name').textContent, 'Ariel Pakes')
  assert.deepEqual(cards('paper').map(([name]) => name), ['Olley & Pakes (1996)', 'Pakes (1991)'])
  // A paper nobody has recorded the address of: the way to look for one.
  const second = entry().querySelector('.card.paper[data-document="doc-003"] a.outside')
  assert.equal(new URL(outside(second)).searchParams.get('q'), '"Dynamic Structural Models" Ariel Pakes')
  // Something is kept of Pakes: it is shown, and changed only when asked.
  assert.equal(entry().querySelector('form'), null)
  click(entry().querySelector('[data-action="all-authors"]'))
  await settle(50)
  assert.equal(entry(), null)
  assert.equal(cards('author').length, 2)
  // Left and come back to, the library is on the papers again, not on an author.
  click(root.querySelector('[data-action="library"]'))
  await settle(100)
  click(root.querySelector('[data-action="library"]'))
  await settle(100)
  assert.equal(cards('paper').length, 2)
  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('on a phone: the workspace named at the top, one pane at a time, and a bar afloat at the bottom', async (t) => {
  // A second workspace, holding other things: the summary of the paper, and
  // the paper; and its own conversation.
  const otherWork = {
    ...WORKSPACE,
    workspace_id: 'ws-2',
    title: 'The other line of work',
    untitled: false,
    view: { target: { kind: 'summary', documentId: 'doc-001' }, documentId: 'doc-001', page: 1, attached: [], library: false },
  }
  const other = {
    ...CONVERSATION,
    conversation_id: 'conv-2',
    title: 'New conversation',
    untitled: true,
    turn_count: 0,
    workspace_id: 'ws-2',
  }
  const routes = new Map(ROUTES)
  routes.set('/api/notes/welcome', {
    ...ROUTES.get('/api/notes/welcome'),
    text: '# Welcome\n\nHello **world**.\n\n## Further down\n\nMore.\n',
  })
  routes.set('/api/documents/doc-001/summary', { document_id: 'doc-001', text: '## Summary\n\nSomething.\n', revision: 'rev-s', status: 'ready' })
  routes.set('/api/related?note', { papers: [{ document_id: 'doc-001', count: 1 }] })
  routes.set('/api/related?paper', { notes: [], mentions: [], mentioned_by: [], same_tags: [] })
  routes.set('/api/state', { ...STATE, conversations: [CONVERSATION, other], workspaces: [WORKSPACE, otherWork], auth: { password: true } })
  routes.set('/api/conversations', { conversations: [CONVERSATION, other] })
  routes.set('/api/workspaces', { workspaces: [WORKSPACE, otherWork] })
  routes.set('/api/conversations/conv-2', { ...other, messages: [], runs: [], turns: [], latest_seq: 10 })
  routes.set('/api/conversations/conv-1/messages', { run_id: 'run-9', conversation_id: 'conv-1', status: 'queued' })
  routes.set('/api/version', { version: '0.3.8', checks_for_updates: false, latest: null, update_available: false, release_url: null })
  const dom = buildDom({ routes, width: 390 })
  const { window } = dom
  t.after(() => window.close())
  const errors = []
  window.addEventListener('error', (event) => errors.push(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => errors.push(event.reason))
  window.eval(readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8'))
  const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  await settle(300)
  const root = window.document.getElementById('app')
  const shell = root.querySelector('.shell')
  const tab = (name) => root.querySelector(`.phone-tab[data-tab="${name}"]`)
  /** Which of the three is on show; all three are there, hidden or not. */
  const panes = () =>
    Object.fromEntries(
      [...root.querySelectorAll('.body > .pane')].map((pane) => [
        pane.classList[0],
        pane.classList.contains('on'),
      ]),
    )
  /** For each tab: whether it is the one on, and whether there is nothing behind it. */
  const tabs = () =>
    [...root.querySelectorAll('.phone-tab')].map((node) => [
      node.dataset.tab,
      node.getAttribute('aria-current') === 'page',
      node.classList.contains('empty'),
    ])
  /** The number on each tab: how many of its kind are open in the session. */
  const counts = () =>
    [...root.querySelectorAll('.phone-tab')].map(
      (node) => node.querySelector('.phone-tab-count')?.textContent ?? null,
    )
  /** The list of what is open, when it is up: each one's name, and whether it is the one on show. */
  const listed = () =>
    [...root.querySelectorAll('.open-list li')].map((item) => [
      item.querySelector('.open-item').textContent,
      item.classList.contains('on'),
    ])
  const inLibrary = () => root.querySelector('.body > .library') !== null
  const libraryOn = () => root.querySelector('.library .mode-tabs button.on')?.dataset.show
  const cardOf = (name) =>
    [...root.querySelectorAll('.home .ws-card')].find((node) =>
      node.querySelector('.ws-card-name').textContent.includes(name),
    )
  /** Go to a workspace, or start one, from the page that lists them. */
  const pick = async (name) => {
    const home = root.querySelector('.topbar [data-action="home"]')
    if (home) {
      click(home)
      await settle(150)
    }
    if (name === 'New workspace') click(root.querySelector('.home [data-action="new-workspace"]'))
    else click(cardOf(name).querySelector('a.ws-card-open'))
  }

  // The shell knows it is a phone, and the stylesheet hangs off that.
  assert.ok(shell.classList.contains('phone'), shell.className)

  // The top bar is one slim line: the way home, and the name of the
  // workspace. Not the project, not the library, not a list of the others —
  // and not the way to the panel about what is on show, which is in the
  // pane's own line.
  assert.equal(root.querySelector('.topbar h1'), null, 'the project has a place in the bar')
  assert.equal(root.querySelector('.topbar [data-action="library"]'), null, 'the library is in the top bar')
  assert.equal(root.querySelector('.topbar .sessions'), null, 'a row of workspaces does not fit')
  assert.equal(root.querySelector('.topbar .conv-button'), null, 'the others are listed from the bar')
  assert.ok(root.querySelector('.topbar [data-action="home"]'), 'no way home')
  assert.equal(
    root.querySelector('.topbar .ws-name')?.textContent,
    'What does the paper assume?',
    'the workspace on screen is not named',
  )
  assert.equal(root.querySelector('.topbar [data-action="about"]'), null, 'the way to the panel is by the session')
  assert.equal(root.querySelector('.topbar .sync-button'), null)
  assert.equal(root.querySelector('.topbar [data-action="sign-out"]'), null)
  // The version is kept an eye on from there — its number is not drawn — and
  // speaks up only when the page has gone stale. It has not.
  assert.ok(root.querySelector('.topbar .version'), 'nothing in the top bar watches the version')
  assert.equal(root.querySelector('.topbar [data-action="reload"]'), null)
  // No panel at the side, no strips to fold things to, no edges to drag.
  assert.equal(root.querySelector('.sidebar'), null)
  assert.equal(root.querySelector('.rail'), null)
  assert.equal(root.querySelector('.chat-splitter, .source-splitter'), null)

  // The bar along the bottom: three tabs, each an icon and a short name, and
  // nothing else — the library is reached from the tabs themselves.
  const bar = root.querySelector('.phone-bar')
  assert.ok(bar, 'no bar along the bottom')
  assert.deepEqual(
    [...bar.querySelectorAll('.phone-tabs .phone-tab')].map((node) => [
      node.querySelector('.phone-tab-name').textContent,
      node.querySelectorAll('svg').length,
      node.children.length,
    ]),
    [['Notes', 1, 2], ['Papers', 1, 2], ['Chat', 1, 2]],
  )
  assert.equal(bar.children.length, 1, 'something is beside the tabs')
  assert.equal(root.querySelector('[data-action="library"]'), null, 'there is a Library button')

  // Nothing is open: the library is what is shown, and no tab is on. The two with nothing behind them are quieter — and not disabled.
  assert.ok(inLibrary(), 'the library is not where one starts')
  assert.equal(bar.querySelector('.phone-tabs').dataset.on, 'none')
  assert.deepEqual(tabs(), [['text', false, true], ['paper', false, true], ['chat', false, false]])
  assert.equal(bar.querySelector('[aria-disabled="true"], [disabled]'), null, 'a tab cannot be pressed')
  // All three panes are there already, hidden: each keeps its place from the start.
  assert.deepEqual(panes(), { main: false, source: false, 'chat-drawer': false })

  // An empty pane is a place to open something. Text: a note from the
  // library, on its notes, or a new one.
  click(tab('text'))
  await settle(30)
  assert.equal(inLibrary(), false, 'a tab did not put the library away')
  assert.deepEqual(panes(), { main: true, source: false, 'chat-drawer': false })
  assert.equal(bar.querySelector('.phone-tabs').dataset.on, 'text')
  const noText = root.querySelector('.main .empty-pane')
  assert.equal(noText?.querySelector('p').textContent, 'No note or summary open')
  assert.deepEqual([...noText.querySelectorAll('button')].map((node) => node.textContent), ['Open a note', 'New note'])
  click(noText.querySelector('[data-action="open-from-library"]'))
  await settle(30)
  assert.ok(inLibrary())
  assert.equal(libraryOn(), 'notes', 'the library did not open on the notes')
  // Paper: a paper from the library, on its papers.
  click(tab('paper'))
  await settle(30)
  assert.deepEqual(panes(), { main: false, source: true, 'chat-drawer': false })
  const noPaper = root.querySelector('.source .empty-pane')
  assert.equal(noPaper?.querySelector('p').textContent, 'No paper open')
  assert.deepEqual([...noPaper.querySelectorAll('button')].map((node) => node.textContent), ['Open a paper'])
  click(noPaper.querySelector('[data-action="open-from-library"]'))
  await settle(30)
  assert.equal(libraryOn(), 'papers', 'the library did not open on the papers')
  // Over the library the panel holds the tags to narrow the papers by: the
  // way to it is among the library's own tools.
  click(root.querySelector('.library [data-action="filters"]'))
  await settle(30)
  assert.equal(root.querySelector('.sheet')?.getAttribute('aria-label'), 'Tags')
  assert.ok(root.querySelector('.sheet .tag-filter'), 'the sheet over the library has no tags')
  click(root.querySelector('[data-action="close-about"]'))
  await settle(30)
  assert.equal(root.querySelector('.sheet'), null)

  // The chat, with nothing open. Its header is the one line every pane has:
  // what is being read — the question the answer was given to. The session
  // is named in the top bar, there is no edge to fold the chat to, and the
  // verbatim view is not offered here.
  click(tab('chat'))
  await settle(30)
  assert.equal(inLibrary(), false)
  assert.deepEqual(panes(), { main: false, source: false, 'chat-drawer': true })
  assert.equal(tab('chat').getAttribute('aria-current'), 'page')
  assert.ok(root.querySelector('.chat-drawer .turn'), 'the conversation is not drawn')
  assert.equal(root.querySelector('.chat-head'), null, 'the chat has the wide window\'s header')
  assert.equal(root.querySelector('.chat .pane-head .pane-title-text')?.textContent, 'What does the paper assume?')
  // One thing was asked: there is no list of them to let down.
  assert.equal(root.querySelector('.chat .pane-head button.pane-title'), null)
  // Beside it, the conversations of the workspace: this one, a new one, and
  // one to bring over from another workspace.
  click(root.querySelector('.chat .pane-head .conv-wrap.compact .conv-button'))
  await settle(30)
  const chats = root.querySelector('.chat .pane-head .conv-menu')
  assert.equal(chats?.querySelector('.conv-title')?.textContent, 'What does the paper assume?')
  assert.ok(chats.querySelector('[data-action="new-conversation"]') && chats.querySelector('[data-action="import-conversation"]'))
  // The other workspace's is not among them.
  assert.equal(chats.querySelector('.conv-list .menu-item'), null)
  click(root.querySelector('.chat .pane-head .conv-wrap.compact .conv-button'))
  await settle(30)
  assert.equal(root.querySelector('.conv-menu'), null)
  assert.equal(root.querySelector('.view-tabs'), null, 'the transcript is offered')
  assert.equal(root.querySelector('[data-action="hide-chat"]'), null)

  // The message box is folded to a line while the conversation is read; a
  // press on it opens it, with what goes with a message and the buttons.
  const composer = root.querySelector('.chat-drawer .composer')
  const message = composer.querySelector('textarea')
  assert.ok(composer.classList.contains('folded'), 'the message box is not folded')
  assert.equal(message.getAttribute('placeholder'), 'Ask the agent…')
  message.focus()
  await settle(30)
  assert.ok(!composer.classList.contains('folded'), 'a press on the message box did not open it')
  assert.ok(message.getAttribute('placeholder').startsWith('Ask about the papers'))
  // What is typed stays in it when it folds again, at a press anywhere else.
  message.value = 'half a thought'
  message.dispatchEvent(new window.Event('input', { bubbles: true }))
  await settle(30)
  composer.querySelector('.composer-actions').dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
  await settle(30)
  assert.ok(!composer.classList.contains('folded'), 'a press inside the message box folded it')
  root.querySelector('.chat-log').dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
  await settle(30)
  assert.ok(composer.classList.contains('folded'), 'a press on the conversation did not fold it')
  assert.equal(message.value, 'half a thought')
  assert.notEqual(window.document.activeElement, message, 'it kept the keyboard')
  // Sent, it folds: what comes next is read.
  message.focus()
  await settle(30)
  click(composer.querySelector('.composer-actions button.primary'))
  await settle(50)
  assert.ok(window.requests.includes('POST /api/conversations/conv-1/messages'), window.requests.join('\n'))
  assert.ok(composer.classList.contains('folded'), 'the message box stayed open after sending')
  assert.equal(message.value, '')
  window.sources.at(-1).emit({ seq: 20, type: 'done', conversation_id: 'conv-1', run_id: 'run-2' })
  await settle(30)
  assert.equal(tab('chat').dataset.sign, undefined, 'a reply read as it arrived was given a dot')

  // A note chosen in the library lands on Text, with the chat still there behind.
  click(tab('text'))
  await settle(30)
  click(root.querySelector('.main [data-action="open-from-library"]'))
  await settle(30)
  click(root.querySelector('.card.note[data-note="welcome"] .card-open'))
  await settle()
  assert.equal(inLibrary(), false)
  assert.deepEqual(panes(), { main: true, source: false, 'chat-drawer': false })
  assert.deepEqual(tabs(), [['text', true, false], ['paper', false, true], ['chat', false, false]])
  assert.equal(root.querySelector('.main .empty-pane'), null)
  assert.equal(root.querySelector('.main .pane-title-text')?.textContent, 'Welcome')
  assert.equal(root.querySelector('.main-head'), null, 'the narrow window\'s "Show the paper" is not the phone\'s')
  // Nothing was left to get here: there is no way back to draw.
  assert.equal(root.querySelector('.main [data-action="back"]'), null, 'a way back to nowhere')
  // One note is open in the session, and the tab says so; no paper is.
  assert.deepEqual(counts(), ['1', null, null])

  // A press on the tab already on lists what is open there — once the tab has
  // been on a moment. The second press of a double tap is not that.
  click(tab('chat'))
  await settle(10)
  click(tab('text'))
  await settle(10)
  click(tab('text'))
  await settle(30)
  assert.deepEqual(panes(), { main: true, source: false, 'chat-drawer': false })
  assert.equal(root.querySelector('.open-list'), null, 'a double tap opened the list')
  await settle(750)
  click(tab('text'))
  await settle(30)
  assert.deepEqual(listed(), [['Welcome', true]], 'the tab already on did not list what is open')
  assert.deepEqual(
    [...root.querySelectorAll('.open-list-foot button')].map((node) => node.textContent),
    ['Open another…', 'New note'],
  )
  // From there, the library on its notes for one that is not open yet.
  click(root.querySelector('.open-list [data-action="open-another"]'))
  await settle(30)
  assert.equal(root.querySelector('.open-list'), null)
  assert.ok(inLibrary())
  assert.equal(libraryOn(), 'notes')
  click(tab('text'))
  await settle(30)
  assert.equal(inLibrary(), false)

  // The other workspaces are on the page that lists them, which the way
  // home leads to: each a card that says what it holds. What is about the
  // project and this window, not about a workspace, is at the foot of it.
  click(root.querySelector('.topbar [data-action="home"]'))
  await settle(150)
  assert.equal(window.location.pathname, '/')
  assert.equal(root.querySelector('.phone-bar'), null, 'the bar of a workspace is on the page that lists them')
  assert.equal(root.querySelector('.topbar h1')?.textContent, 'Litmark')
  assert.equal(root.querySelector('.home .home-project')?.textContent, 'Demo')
  const held = (node) => [...node.querySelectorAll('.menu-holds .held')].map((item) => item.textContent)
  assert.deepEqual(held(cardOf('What does the paper assume?')), ['Welcome'])
  assert.deepEqual(held(cardOf('The other line of work')), ['Summary', 'A Paper'])
  // Where it stands with git, signing out, the version.
  const foot = root.querySelector('.home .home-foot')
  assert.ok((foot?.querySelector('.sync-button')?.textContent ?? '').includes('2 to save'))
  assert.equal(foot.querySelector('[data-action="sign-out"]')?.textContent, 'Sign out')
  assert.equal(root.querySelector('.topbar .version-number')?.textContent, 'v0.3.8')
  assert.ok(root.querySelector('.home [data-action="new-workspace"]'))
  // Put away, a workspace is off the page, and is still there to come back to.
  click(cardOf('The other line of work').querySelector('[data-action="put-away-workspace"]'))
  await settle(300)
  assert.ok(window.requests.includes('PATCH /api/workspaces/ws-2'), window.requests.join('\n'))
  assert.equal(root.querySelector('.home > .ws-cards .ws-card[data-workspace="ws-2"]'), null)
  assert.ok(root.querySelector('.home .home-away .ws-card[data-workspace="ws-2"]'), 'the workspace put away is gone')
  assert.ok(!window.requests.some((request) => request.startsWith('DELETE')), 'putting away deleted something')

  // Going to the other session changes the panes, not only the conversation:
  // its text is the one on show, and there is a paper behind Paper.
  await pick('The other line of work')
  await settle(300)
  assert.equal(window.location.pathname, '/w/ws-2')
  assert.equal(root.querySelector('.topbar .ws-name')?.textContent, 'The other line of work')
  // Gone to, a workspace that was put away is among the others again.
  assert.equal(routes.get('/api/workspaces').workspaces.find((w) => w.workspace_id === 'ws-2').closed, false)
  assert.deepEqual(panes(), { main: true, source: false, 'chat-drawer': false })
  assert.deepEqual(tabs(), [['text', true, false], ['paper', false, false], ['chat', false, false]])
  assert.equal(root.querySelector('.main .pane-title-text')?.textContent, 'Summary — A Paper')
  assert.equal(root.querySelector('.source .pane-title-text')?.textContent, 'A Paper', 'the paper is not named on its pane')
  assert.equal(root.querySelector('.source .empty-pane'), null)
  assert.equal(root.querySelector('.source > .back'), null, 'the narrow window\'s way back is not the phone\'s')
  click(tab('paper'))
  await settle(30)
  // And back: the first session's text, nothing behind Paper, on the tab it was left on.
  await pick('What does the paper assume?')
  await settle(300)
  assert.deepEqual(panes(), { main: true, source: false, 'chat-drawer': false })
  assert.deepEqual(tabs(), [['text', true, false], ['paper', false, true], ['chat', false, false]])
  assert.equal(root.querySelector('.main .pane-title-text')?.textContent, 'Welcome')
  await pick('The other line of work')
  await settle(300)
  assert.deepEqual(panes(), { main: false, source: true, 'chat-drawer': false }, 'not on the tab it was left on')
  await pick('What does the paper assume?')
  await settle(300)

  // The text's own line: its title, which is the handle on its contents, and
  // at the far end the way to the panel about it.
  const title = root.querySelector('.main .editor-bar .pane-title')
  assert.equal(title?.tagName, 'BUTTON', 'the title does not open the contents')
  click(title)
  await settle(30)
  assert.deepEqual(
    [...root.querySelectorAll('.main .contents-list li')].map((node) => node.textContent),
    ['Welcome', 'Further down'],
  )
  click(root.querySelectorAll('.main .contents-list button')[1])
  await settle(30)
  assert.equal(root.querySelector('.contents-list'), null, 'the contents stayed down')

  // The panel is a sheet, about the text whose line it was asked for from:
  // what the note is and what it is tied to. Not its contents, which are
  // under the title; not what is about the project.
  click(root.querySelector('.main [data-action="about"]'))
  await settle(50)
  const sheet = root.querySelector('.sheet')
  assert.ok(sheet, 'no sheet')
  assert.equal(sheet.getAttribute('aria-label'), 'About this text')
  assert.equal(sheet.querySelector('.about strong')?.textContent, 'Welcome')
  assert.equal(sheet.querySelector('.toc'), null, 'the contents are in the panel too')
  assert.equal(sheet.querySelector('.sheet-foot'), null)
  // An entry does what it does, and the sheet is put away.
  click([...sheet.querySelectorAll('.related button')][0])
  await settle()
  assert.equal(root.querySelector('.sheet'), null, 'the sheet stayed up')
  // A paper: its summary on Notes, the PDF behind the Papers tab.
  assert.deepEqual(panes(), { main: true, source: false, 'chat-drawer': false })
  assert.deepEqual(tabs(), [['text', true, false], ['paper', false, false], ['chat', false, false]])
  // The note was left for the summary: the way back is there now, where it
  // always was, before the title.
  const back = root.querySelector('.main .editor-bar [data-action="back"]')
  assert.ok(back && !back.disabled, 'no way back to the note')
  assert.equal(back.nextElementSibling, root.querySelector('.main .editor-bar .pane-title'))
  // The paper is named in its own line the same way, and the panel asked for
  // from there is about the paper.
  assert.equal(root.querySelector('.source .pane-head .pane-title-text')?.textContent, 'A Paper')
  assert.equal(root.querySelector('.source .pdf-bar .pdf-title'), null, 'the paper is named twice')
  click(root.querySelector('.source .pane-head [data-action="about"]'))
  await settle(50)
  assert.equal(root.querySelector('.sheet')?.getAttribute('aria-label'), 'About this paper')
  assert.equal(root.querySelector('.sheet .about strong')?.textContent, 'A Paper')
  click(root.querySelector('[data-action="close-about"]'))
  await settle(30)

  // Two texts are open in the session now, and a paper. The list has them in
  // the order they were opened, goes to either, and closes them.
  assert.deepEqual(counts(), ['2', '1', null])
  await settle(750)
  click(tab('text'))
  await settle(30)
  assert.deepEqual(listed(), [['Welcome', false], ['Summary — A Paper', true]])
  click(root.querySelector('.open-list li:first-child .open-item'))
  await settle()
  assert.equal(root.querySelector('.open-list'), null, 'the list stayed up')
  assert.equal(root.querySelector('.main .pane-title-text')?.textContent, 'Welcome')
  assert.deepEqual(counts(), ['2', '1', null], 'going to one closed another')
  // Closing the one on show goes to the one beside it; nothing is deleted.
  await settle(750)
  click(tab('text'))
  await settle(30)
  assert.deepEqual(listed(), [['Welcome', true], ['Summary — A Paper', false]])
  click(root.querySelector('.open-list li.on .open-close'))
  await settle()
  assert.equal(root.querySelector('.main .pane-title-text')?.textContent, 'Summary — A Paper')
  assert.deepEqual(listed(), [['Summary — A Paper', true]])
  assert.deepEqual(counts(), ['1', '1', null])
  assert.ok(!window.requests.some((request) => request.startsWith('DELETE')), 'closing deleted something')
  // The paper's own list; closing the only paper leaves the tab with nothing behind it.
  click(tab('paper'))
  await settle(800)
  click(tab('paper'))
  await settle(30)
  assert.deepEqual(listed(), [['A Paper', true]])
  click(root.querySelector('.open-list .open-close'))
  await settle()
  assert.deepEqual(counts(), ['1', null, null])
  assert.deepEqual(tabs(), [['text', true, false], ['paper', false, true], ['chat', false, false]])
  // Opened again from the panel, it is open again.
  click(root.querySelector('[data-action="about"]'))
  await settle(50)
  click([...root.querySelectorAll('.sheet .entry-actions .link')].find((node) => node.textContent === 'Read PDF'))
  await settle()
  assert.equal(root.querySelector('.sheet'), null)
  assert.deepEqual(counts(), ['1', '1', null])
  assert.deepEqual(panes(), { main: false, source: true, 'chat-drawer': false })
  // The sheet is put away by its own button, and by a press outside it.
  click(root.querySelector('[data-action="about"]'))
  await settle(30)
  click(root.querySelector('[data-action="close-about"]'))
  await settle(30)
  assert.equal(root.querySelector('.sheet'), null)
  click(root.querySelector('[data-action="about"]'))
  await settle(30)
  click(root.querySelector('.sheet .about'))
  await settle(30)
  assert.ok(root.querySelector('.sheet'), 'a press inside the sheet put it away')
  click(root.querySelector('.sheet-backdrop'))
  await settle(30)
  assert.equal(root.querySelector('.sheet'), null)

  // A run under way is said on the Chat tab, quietly, on its icon…
  const list = routes.get('/api/conversations').conversations
  const running = (status) =>
    list.map((c) => (c.conversation_id === 'conv-1' ? { ...c, status } : c))
  routes.set('/api/conversations', { conversations: running('running') })
  window.sources.at(-1).emit({ seq: 21, type: 'run_started', conversation_id: 'conv-1', run_id: 'run-3' })
  await settle(300)
  assert.equal(tab('chat').dataset.sign, 'working')
  assert.ok(tab('chat').querySelector('.phone-tab-icon .phone-tab-sign.working'), 'no sign of work on the icon')
  assert.ok(tab('chat').getAttribute('aria-label').includes('working'))
  // …and a reply that came in while the paper was being read leaves a dot there.
  routes.set('/api/conversations', { conversations: running('idle') })
  window.sources.at(-1).emit({ seq: 22, type: 'done', conversation_id: 'conv-1', run_id: 'run-3' })
  await settle(300)
  assert.equal(tab('chat').dataset.sign, 'answered')
  assert.ok(tab('chat').querySelector('.phone-tab-icon .phone-tab-sign.answered'), 'no dot on the icon')
  assert.deepEqual(panes(), { main: false, source: true, 'chat-drawer': false }, 'the reader was moved')
  // Looking at the chat is what clears it.
  click(tab('chat'))
  await settle(30)
  assert.equal(tab('chat').dataset.sign, undefined)

  // A new workspace has nothing in it yet: where something is opened from is what is shown.
  await pick('New workspace')
  await settle(300)
  assert.ok(inLibrary(), 'a new workspace did not start where something is opened from')
  assert.deepEqual(tabs(), [['text', false, true], ['paper', false, true], ['chat', false, false]])
  assert.ok(window.location.pathname.startsWith('/w/ws-'), window.location.pathname)
  // Put away with nothing opened, there is a pane to be in: an empty one.
  click(root.querySelector('.library [data-action="cancel-open"]'))
  await settle(50)
  assert.equal(inLibrary(), false, 'there is no way out of where something is opened from')
  assert.ok(root.querySelector('.main.pane.on .empty-pane'))
  // Which tab was on is this window's business: it is no part of the saved view.
  await settle(900)
  const saved = routes.get('/api/workspaces').workspaces.find((w) => w.workspace_id === 'ws-1')
  // What is open in the workspace is, with its tags and the conversation on show.
  assert.deepEqual(Object.keys(saved.view ?? {}).sort(), ['attached', 'conversation', 'documentId', 'library', 'page', 'papers', 'tags', 'target', 'texts'])
  assert.deepEqual(saved.view.texts, [{ kind: 'summary', documentId: 'doc-001' }])
  assert.deepEqual(saved.view.papers, ['doc-001'])

  assert.deepEqual(errors, [], `runtime errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`)
})

test('the layouts: Duo seats two, the one worked in kept; Trio three; Full the panel beside; Uno one', async (t) => {
  // A workspace with a note and a paper open in it: with the chat, three panes.
  const working = {
    ...WORKSPACE,
    view: { target: { kind: 'note', noteId: 'welcome' }, documentId: 'doc-001', page: 1, attached: [], library: false },
  }
  const routes = new Map(ROUTES)
  routes.set('/api/state', { ...STATE, workspaces: [working] })
  routes.set('/api/workspaces', { workspaces: [working] })
  const bundle = readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8')
  const open = async (width) => {
    const dom = buildDom({ routes: new Map(routes), width })
    t.after(() => dom.window.close())
    dom.window.eval(bundle)
    await new Promise((resolve) => setTimeout(resolve, 400))
    return dom.window
  }
  const window = await open(1400)
  const root = window.document.getElementById('app')
  const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  // Worked in: a press somewhere in the pane.
  const workIn = (pane) =>
    root.querySelector(`.body > [data-pane="${pane}"]`).dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
  const seated = () =>
    [...root.querySelectorAll('.body > [data-pane]')]
      .filter((pane) => !pane.classList.contains('out'))
      .map((pane) => pane.dataset.pane)
  const strips = () => [...root.querySelectorAll('.body > .seat-strip')].map((strip) => strip.dataset.action)
  const lit = () => [...root.querySelectorAll('.seat-tab.on')].map((tab) => tab.dataset.seat)

  /** Choose a layout from the menu in the top bar. */
  const layoutOf = (within) => within.querySelector('.topbar [data-action="layout"]')?.dataset.layout ?? null
  const pickLayout = async (layout, within = root, view = window) => {
    const press = (node) => node.dispatchEvent(new view.MouseEvent('click', { bubbles: true }))
    press(within.querySelector('.topbar [data-action="layout"]'))
    await settle(80)
    press(within.querySelector(`.topbar .layout-menu [data-layout="${layout}"]`))
    await settle()
    assert.equal(within.querySelector('.layout-menu'), null, 'the menu stayed down')
    assert.equal(layoutOf(within), layout)
  }

  // The way a window starts: all three side by side, the panel of the
  // session at their side, and one button that says so — no switches.
  assert.equal(layoutOf(root), 'full')
  assert.equal(root.querySelector('[data-action="duo"], [data-action="focus"]'), null)
  assert.deepEqual(seated(), ['text', 'paper', 'chat'])
  assert.equal(root.querySelector('.seat-tabs'), null)
  assert.ok(root.querySelector('.body > .session-panel'), 'the panel of the session is not beside the panes')
  click(root.querySelector('.topbar [data-action="layout"]'))
  await settle(80)
  assert.deepEqual(
    [...root.querySelectorAll('.layout-menu .menu-item')].map((item) => [
      item.dataset.layout,
      item.getAttribute('aria-checked'),
    ]),
    [['uno', 'false'], ['duo', 'false'], ['trio', 'false'], ['full', 'true']],
  )
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle(80)
  assert.equal(root.querySelector('.layout-menu'), null)

  await pickLayout('duo')
  assert.ok(root.querySelector('.shell').classList.contains('seats'))
  // Two are seated; the third is kept, out of sight, and has left a strip.
  assert.deepEqual(seated(), ['text', 'paper'])
  assert.deepEqual(strips(), ['show-chat'])
  assert.deepEqual(lit(), ['text', 'paper'])
  assert.ok(root.querySelector('.body > .chat-drawer.out .composer, .body > .chat-drawer.out textarea'), 'the chat was taken away, not hidden')
  // The panel of the session is laid over the panes from its strip, not set among them.
  assert.equal(root.querySelector('.body > .session-panel'), null)
  click(root.querySelector('[data-action="show-sidebar"]'))
  await settle()
  assert.ok(root.querySelector('.session-drawer .session-panel'))
  assert.deepEqual(seated(), ['text', 'paper'], 'asking for the panel moved a pane')
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle()
  assert.equal(root.querySelector('.session-drawer'), null)

  // Working in the paper, the chat is asked for: the note gives way, not the paper.
  workIn('paper')
  click(root.querySelector('[data-action="show-chat"]'))
  await settle()
  assert.deepEqual(seated(), ['paper', 'chat'])
  assert.deepEqual(strips(), ['show-text'])
  assert.ok((root.querySelector('.seat-strip-text')?.textContent ?? '').includes('Welcome'))
  assert.ok(root.querySelector('.body > .main.out .cm-content'), 'the note was taken away, not hidden')
  // Working in the chat, the note is asked for by its tab: the paper gives way.
  workIn('chat')
  click(root.querySelector('.seat-tab[data-seat="text"]'))
  await settle()
  assert.deepEqual(seated(), ['text', 'chat'])
  assert.deepEqual(strips(), ['show-paper'])
  // The chat put away by hand: the paper has its seat.
  click(root.querySelector('.seat-tab[data-seat="chat"]'))
  await settle()
  assert.deepEqual(seated(), ['text', 'paper'])
  // And it stays away, whichever of the others is worked in.
  workIn('text')
  workIn('paper')
  await settle()
  assert.deepEqual(seated(), ['text', 'paper'])
  // The paper put away too, the note is alone; it cannot be put away as well.
  click(root.querySelector('.seat-tab[data-seat="paper"]'))
  await settle()
  assert.deepEqual(seated(), ['text'])
  click(root.querySelector('.seat-tab[data-seat="text"]'))
  await settle()
  assert.deepEqual(seated(), ['text'])
  // Asked for again from the note's own list of what is open, the paper is back.
  click(root.querySelector('[data-action="show-paper"]'))
  await settle()
  assert.deepEqual(seated(), ['text', 'paper'])

  // Over the library there is the library and the chat, as ever; and back.
  click(root.querySelector('[data-action="library"]'))
  await settle()
  assert.equal(root.querySelector('.seat-tabs'), null)
  assert.ok(root.querySelector('.body > .library') && root.querySelector('.body > .chat-drawer:not(.out)'))
  click(root.querySelector('[data-action="library"]'))
  await settle()
  assert.deepEqual(seated(), ['text', 'paper'])

  // Trio seats all three, evenly: no edges to drag, the panel still laid
  // over them from its strip — and a pane can still be put away by hand.
  await pickLayout('trio')
  assert.ok(root.querySelector('.shell').classList.contains('seats'))
  assert.deepEqual(seated(), ['text', 'paper', 'chat'])
  assert.deepEqual(strips(), [])
  assert.deepEqual(lit(), ['text', 'paper', 'chat'])
  assert.equal(root.querySelector('.chat-splitter, .source-splitter'), null)
  assert.equal(root.querySelector('.body > .session-panel'), null)
  click(root.querySelector('.seat-tab[data-seat="chat"]'))
  await settle()
  assert.deepEqual(seated(), ['text', 'paper'])
  assert.deepEqual(strips(), ['show-chat'])
  click(root.querySelector('[data-action="show-chat"]'))
  await settle()
  assert.deepEqual(seated(), ['text', 'paper', 'chat'])

  // Full: the three side by side at widths of their own, and the panel beside them.
  await pickLayout('full')
  assert.equal(root.querySelector('.shell').classList.contains('seats'), false)
  assert.deepEqual(seated(), ['text', 'paper', 'chat'])
  assert.equal(root.querySelector('.seat-strip'), null)
  assert.equal(root.querySelector('.seat-tabs'), null)
  assert.ok(root.querySelector('.body > .session-panel') && root.querySelector('.chat-splitter'))

  // Uno is one thing at a time, in a window of any width: the bar along the
  // bottom to go between them, and the menu still there to choose more.
  await pickLayout('uno')
  const shell = root.querySelector('.shell')
  assert.ok(shell.classList.contains('phone') && shell.classList.contains('focus'), shell.className)
  assert.ok(root.querySelector('.phone-bar'))
  assert.equal(root.querySelectorAll('.body > .pane.on').length, 1)
  assert.equal(root.querySelector('.topbar [data-action="focus"]'), null, 'a switch stands where the menu should')
  await pickLayout('duo')
  assert.equal(root.querySelector('.shell').classList.contains('phone'), false)
  // Two again: the chat, worked in latest, and one of the others.
  assert.equal(seated().length, 2)
  assert.ok(seated().includes('chat'), seated().join(', '))

  // It is the window's to remember, and holds in one as wide as any: what
  // was chosen is what is had.
  assert.equal(window.localStorage.getItem('litmark:layout'), 'duo')
  const wide = await open(1800)
  const wideRoot = wide.document.getElementById('app')
  await pickLayout('duo', wideRoot, wide)
  assert.ok(wideRoot.querySelector('.shell').classList.contains('seats'))
  assert.equal(wideRoot.querySelectorAll('.body > [data-pane]:not(.out)').length, 2)

  // On a phone there is one pane whatever is chosen: no menu, and the switch
  // that is there says only whether a link opens over what is read.
  const small = await open(390)
  const smallRoot = small.document.getElementById('app')
  assert.equal(smallRoot.querySelector('[data-action="layout"]'), null)
  const focusSwitch = smallRoot.querySelector('.topbar [data-action="focus"]')
  assert.equal(focusSwitch?.getAttribute('aria-pressed'), 'false')
  focusSwitch.dispatchEvent(new small.MouseEvent('click', { bubbles: true }))
  await settle()
  assert.equal(smallRoot.querySelector('.topbar [data-action="focus"]').getAttribute('aria-pressed'), 'true')
  assert.ok(smallRoot.querySelector('.shell').classList.contains('focus'))
})

test('a tablet held upright has the one-pane layout; on its side, the panes side by side', async (t) => {
  const bundle = readFileSync(join(here, 'bundle', 'app.mjs'), 'utf8')
  const at = async (width, height = 0, touch = false) => {
    const dom = buildDom({ routes: new Map(ROUTES), width, height, touch })
    t.after(() => dom.window.close())
    dom.window.eval(bundle)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const root = dom.window.document.getElementById('app')
    return {
      phone: root.querySelector('.shell').classList.contains('phone'),
      bar: root.querySelector('.phone-bar') !== null,
      open: root.querySelector('.topbar [data-action="library"]') !== null,
      sidebar: root.querySelector('.body > .sidebar') !== null,
    }
  }
  const onePane = { phone: true, bar: true, open: false, sidebar: false }
  const sideBySide = { phone: false, bar: false, open: true, sidebar: true }
  // An iPad upright, and the last width on that side of the cutoff.
  assert.deepEqual(await at(820, 1180, true), onePane)
  assert.deepEqual(await at(899), onePane)
  // The cutoff itself, and an iPad on its side.
  assert.deepEqual(await at(900), sideBySide)
  assert.deepEqual(await at(1180, 820, true), sideBySide)
  // A large iPad is as wide upright as a small one on its side: upright it
  // has the one pane, and the small one on its side has not.
  assert.deepEqual(await at(1024, 1366, true), onePane)
  assert.deepEqual(await at(1024, 768, true), sideBySide)
  assert.deepEqual(await at(1366, 1024, true), sideBySide)
  // A window of that shape on a desk, worked by a mouse, is left as it was.
  assert.deepEqual(await at(1024, 1366, false), sideBySide)
})
