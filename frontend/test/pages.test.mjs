/**
 * The pages of a paper as they are read, without a paper: where blank pages
 * come and what they are called, what is hidden, and what becomes of a
 * window's changes when another window saved first.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  leafOfStroke,
  leavesOf,
  letterOf,
  NO_LAYOUT,
  readLayout,
  rebaseLayout,
  sameLayout,
  turned,
  visible,
  withBlanksAfter,
  withHidden,
  withoutSheets,
} from './bundle/pdf/pages.mjs'

const A = 'pg-aaaaaaaa'
const B = 'pg-bbbbbbbb'
const C = 'pg-cccccccc'
const layout = (more = {}) => ({ ...NO_LAYOUT, ...more })
const labels = (leaves) => leaves.map((leaf) => leaf.label)

test('with nothing done to it, a paper is its pages by number', () => {
  const leaves = leavesOf(3, NO_LAYOUT)
  assert.deepEqual(labels(leaves), ['1', '2', '3'])
  assert.deepEqual(leaves.map((leaf) => leaf.key), [1, 2, 3])
  assert.ok(leaves.every((leaf) => !leaf.blank && !leaf.hidden))
})

test('a blank page is called by the page it comes after, and the pages keep their numbers', () => {
  const leaves = leavesOf(3, layout({ inserted: [{ id: A, after: 0 }, { id: B, after: 2 }, { id: C, after: 2 }] }))
  assert.deepEqual(labels(leaves), ['0a', '1', '2', '2a', '2b', '3'])
  assert.deepEqual(leaves.map((leaf) => leaf.key), [A, 1, 2, B, C, 3])
  assert.deepEqual(leaves.filter((leaf) => leaf.blank).map((leaf) => leaf.page), [0, 2, 2])
})

test('a blank page after a page the paper does not have comes at the end', () => {
  assert.deepEqual(labels(leavesOf(2, layout({ inserted: [{ id: A, after: 9 }] }))), ['1', '2', '2a'])
})

test('past z the letters go on', () => {
  assert.deepEqual([0, 1, 25, 26, 27, 52].map(letterOf), ['a', 'b', 'z', 'aa', 'ab', 'ba'])
})

test('a hidden page is among the pages still, and not among those read', () => {
  const leaves = leavesOf(3, layout({ inserted: [{ id: A, after: 1 }], hidden: [2, A] }))
  assert.deepEqual(labels(leaves), ['1', '1a', '2', '3'])
  assert.deepEqual(labels(visible(leaves)), ['1', '3'])
})

test('a stroke is on the blank page it names, or on its page', () => {
  assert.equal(leafOfStroke({ page: 3 }), 3)
  assert.equal(leafOfStroke({ page: 3, sheet: A }), A)
})

test('a blank page is added after each page picked out, next to it', () => {
  const start = layout({ inserted: [{ id: A, after: 2 }] })
  const leaves = leavesOf(3, start)
  // After page 2, before the blank page already after it; and after page 3.
  const after = withBlanksAfter(start, leaves, [2, 3], [B, C])
  assert.deepEqual(leavesOf(3, after).map((leaf) => leaf.key), [1, 2, B, A, 3, C])
  // After a blank page: next to it.
  const next = withBlanksAfter(start, leaves, [A], [B])
  assert.deepEqual(leavesOf(3, next).map((leaf) => leaf.key), [1, 2, A, B, 3])
})

test('pages are hidden and brought back, and only pages of the PDF are turned', () => {
  const start = layout({ inserted: [{ id: A, after: 1 }] })
  const hidden = withHidden(start, [3, A, 1], true)
  assert.deepEqual(hidden.hidden, [1, 3, A])
  assert.deepEqual(withHidden(hidden, [A, 1], false).hidden, [3])
  assert.deepEqual(turned(start, [2, A, 2]).turns, { 2: 180 })
})

test('a blank page taken out for good is neither a page nor a hidden one', () => {
  const start = layout({ inserted: [{ id: A, after: 1 }, { id: B, after: 2 }], hidden: [2, A, B] })
  assert.deepEqual(withoutSheets(start, [A]), { turns: {}, inserted: [{ id: B, after: 2 }], hidden: [2, B] })
  assert.equal(withoutSheets(start, []), start)
})

test('what was done here is put on what another window saved', () => {
  const saved = layout({ inserted: [{ id: A, after: 1 }], hidden: [2], turns: { 1: 90 } })
  // Here: a blank page added after 3, page 2 brought back, page 4 hidden.
  const local = layout({ inserted: [{ id: A, after: 1 }, { id: B, after: 3 }], hidden: [4], turns: { 1: 90 } })
  // There: a blank page added after 2, page 5 hidden, page 1 put upright.
  const theirs = layout({ inserted: [{ id: A, after: 1 }, { id: C, after: 2 }], hidden: [2, 5], turns: {} })
  const both = rebaseLayout(saved, local, theirs)
  assert.deepEqual(both.inserted.map((sheet) => sheet.id), [A, C, B])
  assert.deepEqual(both.hidden, [4, 5])
  assert.deepEqual(both.turns, {})
  // Nothing done here: theirs.
  assert.ok(sameLayout(rebaseLayout(saved, saved, theirs), theirs))
})

test('a blank page taken out here stays out, and one taken out there is not hidden here', () => {
  const saved = layout({ inserted: [{ id: A, after: 1 }, { id: B, after: 2 }] })
  const local = layout({ inserted: [{ id: B, after: 2 }], hidden: [B] })
  const theirs = layout({ inserted: [{ id: A, after: 1 }] })
  const both = rebaseLayout(saved, local, theirs)
  assert.deepEqual(both.inserted, [])
  assert.deepEqual(both.hidden, [])
})

test('the layout from the server is made sure of', () => {
  const read = readLayout({
    rotations: { 2: 90, 3: 45 },
    inserted: [{ id: A, after: 1 }, { id: 5, after: 1 }, { id: B, after: -1 }, null],
    hidden: [3, 'pg-unknown00', A, 0, 3],
  })
  assert.deepEqual(read, { turns: { 2: 90 }, inserted: [{ id: A, after: 1 }], hidden: [3, A] })
  assert.ok(sameLayout(readLayout({}), NO_LAYOUT))
})
