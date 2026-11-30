/**
 * Duo: which two of the three panes are seated, and who gives way.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  broughtBack,
  LAYOUTS,
  putAway,
  rememberLayout,
  seated,
  seatsIn,
  storedLayout,
  touched,
} from './bundle/seats.mjs'

const ALL = ['text', 'paper', 'chat']
const none = new Set()

test('the panes worked in latest are seated, in the order of the layout', () => {
  // Nothing worked in yet: the first two of the layout.
  assert.deepEqual(seated(ALL, none, []), ['text', 'paper'])
  assert.deepEqual(seated(ALL, none, ['chat', 'text', 'paper']), ['text', 'chat'])
  assert.deepEqual(seated(ALL, none, ['chat', 'paper', 'text']), ['paper', 'chat'])
  // One never worked in comes after those that were.
  assert.deepEqual(seated(ALL, none, ['chat']), ['text', 'chat'])
  assert.deepEqual(seated(ALL, none, ['paper']), ['text', 'paper'])
})

test('with two panes or one, all of them are seated', () => {
  assert.deepEqual(seated(['text', 'chat'], none, ['chat']), ['text', 'chat'])
  assert.deepEqual(seated(['chat', 'paper'], none, []), ['paper', 'chat'])
  assert.deepEqual(seated(['chat'], none, []), ['chat'])
  // A pane with nothing in it is not seated, however lately it was worked in.
  assert.deepEqual(seated(['text', 'chat'], none, ['paper', 'chat', 'text']), ['text', 'chat'])
})

test('the pane worked in stays, and what is summoned from it takes the other seat', () => {
  // In the note, with the paper beside it: a passage is asked about.
  let recent = touched(touched([], 'paper'), 'text')
  assert.deepEqual(seated(ALL, none, recent), ['text', 'paper'])
  recent = touched(recent, 'chat')
  assert.deepEqual(seated(ALL, none, recent), ['text', 'chat'], 'the note gave way, not the paper')
  // In the chat now: an answer names a page of the paper.
  recent = touched(touched(recent, 'chat'), 'paper')
  assert.deepEqual(seated(ALL, none, recent), ['paper', 'chat'])
  // In the paper: a highlight leads back to the note.
  recent = touched(touched(recent, 'paper'), 'text')
  assert.deepEqual(seated(ALL, none, recent), ['text', 'paper'])
})

test('working in the pane already latest changes nothing', () => {
  const recent = ['chat', 'text']
  assert.equal(touched(recent, 'chat'), recent)
  assert.deepEqual(touched(recent, 'text'), ['text', 'chat'])
  assert.deepEqual(touched(recent, 'paper'), ['paper', 'chat', 'text'])
})

test('a pane put away by hand stays out, and the third has its seat', () => {
  const recent = ['text', 'paper', 'chat']
  let away = putAway(none, 'text', seated(ALL, none, recent))
  assert.deepEqual(seated(ALL, away, recent), ['paper', 'chat'])
  // Worked in elsewhere, it is still out.
  assert.deepEqual(seated(ALL, away, touched(recent, 'chat')), ['paper', 'chat'])
  // Asked for again, it is back, in the seat of the one worked in least lately.
  away = broughtBack(away, 'text')
  assert.deepEqual(seated(ALL, away, touched(touched(recent, 'chat'), 'text')), ['text', 'chat'])
})

test('the last pane on show cannot be put away, and a window is never left empty', () => {
  const two = ['text', 'chat']
  const away = putAway(none, 'chat', seated(two, none, []))
  assert.deepEqual(seated(two, away, []), ['text'])
  // The one left is asked to go too: it stays.
  assert.equal(putAway(away, 'text', seated(two, away, [])), away)
  // A pane that is not seated is not put away by being asked to go.
  assert.equal(putAway(none, 'chat', ['text', 'paper']), none)
  // Should everything present be away all the same, the latest is seated.
  assert.deepEqual(seated(two, new Set(two), ['chat', 'text']), ['chat'])
  // What was away and is gone leaves the others seated.
  assert.deepEqual(seated(['chat'], new Set(['text']), []), ['chat'])
})

test('three seats hold all three, until one is put away by hand', () => {
  assert.deepEqual(seated(ALL, none, [], 3), ALL)
  assert.deepEqual(seated(ALL, none, ['chat', 'paper', 'text'], 3), ALL, 'the order is the layout\'s')
  assert.deepEqual(seated(['text', 'chat'], none, [], 3), ['text', 'chat'])
  const away = putAway(none, 'paper', seated(ALL, none, [], 3))
  assert.deepEqual(seated(ALL, away, [], 3), ['text', 'chat'])
})

test('the layouts, and which of them seat the panes', () => {
  assert.deepEqual(LAYOUTS, ['uno', 'duo', 'trio', 'full'])
  // Duo and Trio share the width between so many panes; Uno is the single
  // pane of focus, and Full the panes at widths of their own.
  assert.deepEqual(LAYOUTS.map(seatsIn), [null, 2, 3, null])
})

test('the layout is remembered by the window, where it may remember', () => {
  const held = new Map()
  const storage = {
    getItem: (key) => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: (key) => void held.delete(key),
  }
  // All three with the panel at their side is the way a window starts.
  assert.equal(storedLayout(storage), 'full')
  for (const layout of LAYOUTS) {
    rememberLayout(storage, layout)
    assert.equal(storedLayout(storage), layout)
  }
  held.set('litmark:layout', 'quattro')
  assert.equal(storedLayout(storage), 'full', 'a layout there is not was taken for one')
  assert.equal(storedLayout(null), 'full')

  // A window that remembers only the two switches there used to be is in
  // what they said, and forgets them once a layout is chosen.
  held.clear()
  held.set('litmark:duo', '1')
  assert.equal(storedLayout(storage), 'duo')
  held.set('litmark:focus', '1')
  assert.equal(storedLayout(storage), 'uno', 'focus was the one that had the window')
  rememberLayout(storage, 'trio')
  assert.deepEqual([...held], [['litmark:layout', 'trio']])

  const refusing = {
    getItem() {
      throw new Error('refused')
    },
    setItem() {
      throw new Error('refused')
    },
    removeItem() {
      throw new Error('refused')
    },
  }
  assert.equal(storedLayout(refusing), 'full')
  rememberLayout(refusing, 'duo')
})
