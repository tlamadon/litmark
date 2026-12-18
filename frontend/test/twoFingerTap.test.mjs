/** A tap with two fingers, told apart from a scroll, a pinch and one finger. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TwoFingerTap } from './bundle/pdf/twoFingerTap.mjs'

test('two fingers down together and up at once are a tap, whichever lifts last', () => {
  const tap = new TwoFingerTap()
  tap.down(1, 100, 100, 0)
  tap.down(2, 160, 100, 40)
  tap.move(1, 103, 102)
  assert.equal(tap.up(1, 150), false)
  assert.equal(tap.up(2, 170), true)
  // And again, afresh.
  tap.down(3, 100, 100, 1000)
  tap.down(4, 160, 100, 1010)
  assert.equal(tap.up(4, 1100), false)
  assert.equal(tap.up(3, 1120), true)
})

test('one finger is not a tap, nor three', () => {
  const one = new TwoFingerTap()
  one.down(1, 0, 0, 0)
  assert.equal(one.up(1, 50), false)
  const three = new TwoFingerTap()
  three.down(1, 0, 0, 0)
  three.down(2, 50, 0, 10)
  three.down(3, 100, 0, 20)
  assert.equal(three.up(1, 60), false)
  assert.equal(three.up(2, 60), false)
  assert.equal(three.up(3, 60), false)
})

test('fingers that move, stay down, come late or are taken by the browser are something else', () => {
  const moved = new TwoFingerTap()
  moved.down(1, 0, 0, 0)
  moved.down(2, 50, 0, 10)
  moved.move(2, 50, 40)
  moved.up(1, 100)
  assert.equal(moved.up(2, 110), false)

  const held = new TwoFingerTap()
  held.down(1, 0, 0, 0)
  held.down(2, 50, 0, 10)
  held.up(1, 900)
  assert.equal(held.up(2, 910), false)

  const late = new TwoFingerTap()
  late.down(1, 0, 0, 0)
  late.down(2, 50, 0, 300)
  late.up(1, 350)
  assert.equal(late.up(2, 360), false)

  const taken = new TwoFingerTap()
  taken.down(1, 0, 0, 0)
  taken.down(2, 50, 0, 10)
  taken.cancel(1)
  assert.equal(taken.up(2, 60), false)
  // What comes after is judged afresh.
  taken.down(5, 0, 0, 500)
  taken.down(6, 50, 0, 510)
  taken.up(5, 560)
  assert.equal(taken.up(6, 570), true)
})

test('one finger down, up, and down again with another is not two together', () => {
  const tap = new TwoFingerTap()
  tap.down(1, 0, 0, 0)
  tap.down(2, 50, 0, 10)
  tap.up(2, 40)
  tap.down(3, 50, 0, 60)
  tap.up(1, 100)
  assert.equal(tap.up(3, 110), false)
})
