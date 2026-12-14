/** What is said before a paper is taken out of the library. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { removalSays } from './bundle/removal.mjs'

const uses = (over = {}) => ({
  document_id: 'doc-001', name: 'Kreps (2026)', notes: [], summaries: [], passages: 0,
  has_summary: false, comments: 0, strokes: 0, busy: null, ...over,
})
const note = (title, count = 1) => ({ note_id: title.toLowerCase(), title, count })
const paper = (name) => ({ document_id: name, name, count: 1 })

test('a paper nothing refers to, with nothing of its own, has nothing said of it', () => {
  assert.deepEqual(removalSays(uses(), []), { refers: [], goes: null })
})

test('what refers to it is named: the notes, the other summaries, the workspaces', () => {
  const one = removalSays(uses({ notes: [note('Identification')], summaries: [paper('Olley & Pakes (1996)')] }), ['Minimum wage'])
  assert.deepEqual(one.refers, [
    'The note “Identification” refers to it.',
    'The summary of Olley & Pakes (1996) names it.',
    'It is open in the workspace “Minimum wage”.',
  ])
  // Several of each are counted, and the first few named.
  const many = removalSays(
    uses({
      notes: [note('A'), note('B'), note('C'), note('D'), note('E')],
      summaries: [paper('X (2001)'), paper('Y (2002)')],
    }),
    ['One', 'Two'],
  )
  assert.deepEqual(many.refers, [
    '5 notes refer to it: “A”, “B”, “C” and 2 more.',
    'The summaries of 2 other papers name it: X (2001) and Y (2002).',
    'It is open in 2 other workspaces: “One” and “Two”.',
  ])
})

test('what is its own goes with it, and is said in good grammar', () => {
  const goes = (over) => removalSays(uses(over), []).goes
  assert.equal(goes({ has_summary: true }), 'Its summary goes with it.')
  assert.equal(goes({ comments: 1 }), 'Your comment on it goes with it.')
  assert.equal(goes({ comments: 3 }), 'Your 3 comments on it go with it.')
  assert.equal(goes({ strokes: 12 }), 'What you drew on it goes with it.')
  assert.equal(goes({ has_summary: true, comments: 1 }), 'Its summary and your comment on it go with it.')
  assert.equal(
    goes({ has_summary: true, comments: 2, strokes: 1 }),
    'Its summary, your 2 comments on it and what you drew on it go with it.',
  )
})
