/**
 * A page turned on its side, without a page: where a place on it is shown,
 * where a place in the window is on it, and what becomes of a window's turns
 * when another window saved first.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  frameOf,
  fromView,
  NO_TURNS,
  readTurns,
  rebaseTurns,
  rectFromView,
  rectToView,
  sameTurns,
  toView,
  turnedOnce,
  turnedScale,
  turnedSize,
  turnOf,
  turnTransform,
  withTurn,
} from './bundle/pdf/turn.mjs'

const TURNS = [0, 90, 180, 270]
const close = (a, b) => a.every((value, index) => Math.abs(value - b[index]) < 1e-9)

test('a quarter clockwise takes the top-left corner to the top-right', () => {
  assert.deepEqual(toView([0, 0], 90), [1, 0])
  assert.deepEqual(toView([1, 0], 90), [1, 1])
  assert.deepEqual(toView([0, 1], 90), [0, 0])
  assert.deepEqual(toView([0, 0], 180), [1, 1])
  assert.deepEqual(toView([0, 0], 270), [0, 1])
  assert.deepEqual(toView([0.2, 0.7], 0), [0.2, 0.7])
})

test('a place shown is turned back to where it is on the page', () => {
  for (const turn of TURNS) {
    for (const point of [[0.1, 0.3], [0.9, 0.25], [0.5, 0.5], [0, 1]]) {
      assert.ok(close(fromView(toView(point, turn), turn), point), `${turn}: ${point}`)
      assert.ok(close(toView(fromView(point, turn), turn), point), `${turn}: ${point}`)
    }
  }
})

test('a rectangle turned is still a rectangle, with its corners in order', () => {
  assert.ok(close(rectToView([0.1, 0.2, 0.4, 0.3], 90), [0.7, 0.1, 0.8, 0.4]))
  for (const turn of TURNS) {
    const rect = [0.1, 0.2, 0.4, 0.3]
    const shown = rectToView(rect, turn)
    assert.ok(shown[0] <= shown[2] && shown[1] <= shown[3])
    assert.ok(close(rectFromView(shown, turn), rect), String(turn))
  }
})

test('four quarters come back to upright', () => {
  assert.equal(turnedOnce(0), 90)
  assert.equal(turnedOnce(270), 0)
  assert.equal(turnedOnce(turnedOnce(turnedOnce(turnedOnce(90)))), 90)
})

test('a page on its side takes the room its other side had, and is drawn as wide as it was', () => {
  const page = { width: 600, height: 800 }
  assert.deepEqual(turnedSize(page, 90), { width: 800, height: 600 })
  assert.deepEqual(turnedSize(page, 180), page)
  assert.equal(turnedScale(page, 180), 1)
  // Drawn at three quarters, its long side is as wide as its short side was.
  assert.equal(turnedScale(page, 270), 0.75)
  assert.equal(turnedSize(page, 270).width * turnedScale(page, 270), page.width)
})

test('the transform lays the upright page into the room it has turned', () => {
  assert.equal(turnTransform(300, 400, 0), undefined)
  assert.equal(turnTransform(300, 400, 90), 'translate(400px, 0) rotate(90deg)')
  assert.equal(turnTransform(300, 400, 180), 'translate(300px, 400px) rotate(180deg)')
  assert.equal(turnTransform(300, 400, 270), 'translate(0, 300px) rotate(270deg)')
})

test('the window is read as the upright page, wherever the page is and however it is turned', () => {
  // An upright page of 300 by 400, shown a quarter round at (50, 20): 400 wide, 300 tall.
  const frame = frameOf({ left: 50, top: 20, width: 400, height: 300 }, 300, 400, 90)
  assert.deepEqual(frame.page, { left: 0, top: 0, width: 300, height: 400 })
  // The window's top-right corner of it is the page's top-left.
  assert.ok(close(frame.point(450, 20), [0, 0]))
  assert.ok(close(frame.point(450, 320), [300, 0]))
  assert.ok(close(frame.point(50, 20), [0, 400]))
  // A line of words running down the window is one running across the page.
  const line = frame.rect({ left: 400, top: 50, right: 410, bottom: 250 })
  assert.ok(close(line, [30, 40, 230, 50]), String(line))

  const upright = frameOf({ left: 50, top: 20, width: 300, height: 400 }, 300, 400, 0)
  assert.ok(close(upright.point(80, 60), [30, 40]))
  assert.ok(close(upright.rect({ left: 80, top: 60, right: 180, bottom: 70 }), [30, 40, 130, 50]))
})

test('an upright page is not named among the turns', () => {
  const turns = withTurn(withTurn(NO_TURNS, 3, 90), 5, 270)
  assert.deepEqual(turns, { 3: 90, 5: 270 })
  assert.equal(turnOf(turns, 3), 90)
  assert.equal(turnOf(turns, 4), 0)
  assert.deepEqual(withTurn(turns, 3, 0), { 5: 270 })
  assert.equal(sameTurns({ 3: 90 }, { 3: 90 }), true)
  assert.equal(sameTurns({ 3: 90 }, {}), false)
  assert.equal(sameTurns({}, {}), true)
})

test('a page turned here keeps its turn over what another window saved; the rest take theirs', () => {
  const saved = { 2: 90 }
  // Here page 4 was turned; there page 2 was put upright and page 7 turned.
  assert.deepEqual(rebaseTurns(saved, { 2: 90, 4: 180 }, { 7: 270 }), { 4: 180, 7: 270 })
  // Here page 2 was put upright; there it was turned further.
  assert.deepEqual(rebaseTurns(saved, {}, { 2: 180 }), {})
  // Nothing turned here: theirs.
  assert.deepEqual(rebaseTurns(saved, saved, { 2: 270 }), { 2: 270 })
})

test('turns from the server are made sure of', () => {
  assert.deepEqual(readTurns({ 3: 90, 4: 0, 5: 45, x: 90, 0: 90, 6: '90' }), { 3: 90 })
  assert.deepEqual(readTurns(undefined), {})
  assert.deepEqual(readTurns(null), {})
})
