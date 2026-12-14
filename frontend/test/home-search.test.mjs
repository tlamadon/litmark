/** Finding a workspace, a paper or a note from the page of workspaces. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { HOME_LIMIT, offeredFor, searchHome, wordsOf } from './bundle/homeSearch.mjs'

const paper = (id, name, title, over = {}) => ({
  id, name, title, authors: null, year: null, tags: [], filename: `${id}.pdf`, ...over,
})
const LISTS = {
  workspaces: [
    { id: 'ws-1', label: 'Production functions', closed: false, papers: ['doc-002'], notes: ['review'], holds: ['Olley & Pakes (1996)', 'Literature review'] },
    { id: 'ws-2', label: 'Job market 2026', closed: false, papers: ['doc-011', 'doc-002'], notes: [], holds: ['Srebot (2026)'] },
    { id: 'ws-3', label: 'Old reading', closed: true, papers: ['doc-003'], notes: [], holds: ['Levinsohn & Petrin (2003)'] },
  ],
  papers: [
    paper('doc-002', 'Olley & Pakes (1996)', 'The Dynamics of Productivity in the Telecommunications Equipment Industry', { authors: 'G. Steven Olley and Ariel Pakes', year: 1996 }),
    paper('doc-003', 'Levinsohn & Petrin (2003)', 'Estimating Production Functions Using Inputs to Control for Unobservables', { year: 2003, tags: ['field:io'] }),
    paper('doc-011', 'Srebot (2026)', 'Sorting into (In)formality: Job Offers and Worker Preferences', { authors: 'Carla Srebot', year: 2026, tags: ['jfr26'] }),
    paper('doc-020', 'Müller (2026)', 'Do Firms Know What Workers Want?', { authors: 'Max Müller', year: 2026, tags: ['jfr26'] }),
  ],
  notes: [
    { id: 'review', title: 'Production function estimation: a literature review' },
    { id: 'welcome', title: 'Welcome' },
  ],
}
const ids = (found) => ({
  workspaces: found.workspaces.map((w) => w.id),
  papers: found.papers.map((p) => p.item.id),
  notes: found.notes.map((n) => n.item.id),
})

test('with nothing typed there is nothing found: the page shows what it shows unasked', () => {
  assert.equal(searchHome('', LISTS), null)
  assert.equal(searchHome('   ', LISTS), null)
  assert.deepEqual(wordsOf('  Olley   PAKES '), ['olley', 'pakes'])
})

test('what is typed narrows the workspaces, the papers and the notes together', () => {
  assert.deepEqual(ids(searchHome('production', LISTS)), {
    // By its name; and no other workspace holds anything called that.
    workspaces: ['ws-1'],
    papers: ['doc-003'],
    notes: ['review'],
  })
  // Every word, wherever it is in what the thing is called: here an author and a year.
  assert.deepEqual(ids(searchHome('pakes 1996', LISTS)).papers, ['doc-002'])
  assert.deepEqual(ids(searchHome('olley levinsohn', LISTS)).papers, [])
})

test('a workspace is found by what is open in it, put away or not', () => {
  assert.deepEqual(ids(searchHome('srebot', LISTS)).workspaces, ['ws-2'])
  assert.deepEqual(ids(searchHome('levinsohn', LISTS)).workspaces, ['ws-3'])
})

test('a paper is found by its tags and its file, whatever the case or the accents', () => {
  assert.deepEqual(ids(searchHome('JFR26', LISTS)).papers, ['doc-011', 'doc-020'])
  assert.deepEqual(ids(searchHome('muller', LISTS)).papers, ['doc-020'])
  assert.deepEqual(ids(searchHome('doc-003.pdf', LISTS)).papers, ['doc-003'])
})

test('what has the words in its own name, in a row, comes first', () => {
  const papers = [
    paper('a', 'Card (1999)', 'Wage growth and the minimum of things'),
    paper('b', 'Krueger (1994)', 'Minimum Wage and Employment'),
  ]
  // Both have both words; only the second has them as they were typed.
  assert.deepEqual(ids(searchHome('minimum wage', { ...LISTS, papers })).papers, ['b', 'a'])
})

test('something found says where it is open already, in workspaces not put away', () => {
  const found = searchHome('1996', LISTS)
  assert.deepEqual(found.papers[0].openIn, [
    { id: 'ws-1', label: 'Production functions' },
    { id: 'ws-2', label: 'Job market 2026' },
  ])
  assert.deepEqual(searchHome('literature review', LISTS).notes[0].openIn, [
    { id: 'ws-1', label: 'Production functions' },
  ])
  // Open only in a workspace that was put away: as good as open in none.
  assert.deepEqual(searchHome('levinsohn', LISTS).papers[0].openIn, [])
  assert.deepEqual(searchHome('welcome', LISTS).notes[0].openIn, [])
})

test('past the first few, how many more there are is said', () => {
  const papers = Array.from({ length: HOME_LIMIT + 5 }, (_, n) => paper(`p${n}`, `Author ${n} (2026)`, `Wages, part ${n}`))
  const found = searchHome('wages', { ...LISTS, papers })
  assert.equal(found.papers.length, HOME_LIMIT)
  assert.equal(found.morePapers, 5)
  assert.equal(found.moreNotes, 0)
})

test('what is looked at in the library is offered the workspaces to open it in', () => {
  // Those not put away, as they are given, but for the ones that have it open already.
  assert.deepEqual(offeredFor(LISTS.workspaces, 'papers', 'doc-011'), [
    { id: 'ws-2', label: 'Job market 2026', holds: true },
    { id: 'ws-1', label: 'Production functions', holds: false },
  ])
  assert.deepEqual(offeredFor(LISTS.workspaces, 'papers', 'doc-002').map((one) => [one.id, one.holds]), [
    ['ws-1', true],
    ['ws-2', true],
  ])
  // One open only in a workspace put away is not said to be open anywhere.
  assert.deepEqual(offeredFor(LISTS.workspaces, 'papers', 'doc-003').map((one) => one.holds), [false, false])
  assert.deepEqual(offeredFor(LISTS.workspaces, 'notes', 'review').map((one) => [one.id, one.holds]), [
    ['ws-1', true],
    ['ws-2', false],
  ])
  // No more than a few by name; with no workspace, none — a new one is what is left.
  assert.equal(offeredFor(LISTS.workspaces, 'papers', 'doc-020', 1).length, 1)
  assert.deepEqual(offeredFor([], 'papers', 'doc-020'), [])
})
