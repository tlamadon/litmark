/**
 * A piece of a page marked off, without a page: what the rectangle and the
 * lasso leave when the pen lifts, what is too small to be meant, and how
 * sharply a piece is drawn.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  boundsOf,
  isSnipTool,
  MIN_SNIP,
  onPage,
  outlinePath,
  rectOutline,
  snipScale,
  worthSnipping,
} from './bundle/pdf/snip.mjs'

test('a rectangle is its four corners, whichever way it was dragged', () => {
  const corners = [
    [0.2, 0.1],
    [0.6, 0.1],
    [0.6, 0.5],
    [0.2, 0.5],
  ]
  assert.deepEqual(rectOutline([0.2, 0.1], [0.6, 0.5]), corners)
  assert.deepEqual(rectOutline([0.6, 0.5], [0.2, 0.1]), corners)
  assert.deepEqual(rectOutline([0.6, 0.1], [0.2, 0.5]), corners)
})

test('a pen dragged off the page marks off no more than the page', () => {
  assert.deepEqual(onPage([-0.2, 1.4]), [0, 1])
  assert.deepEqual(boundsOf(rectOutline([-0.5, 0.25], [1.5, 2])), [0, 0.25, 1, 1])
})

test('the bounds of a lasso hold every point of it', () => {
  const lasso = [
    [0.3, 0.2],
    [0.7, 0.25],
    [0.65, 0.6],
    [0.25, 0.55],
  ]
  assert.deepEqual(boundsOf(lasso), [0.25, 0.2, 0.7, 0.6])
  assert.deepEqual(boundsOf([]), [0, 0, 0, 0])
})

test('a slip of the pen marks nothing off', () => {
  assert.equal(worthSnipping([[0.5, 0.5]]), false)
  assert.equal(worthSnipping([[0.5, 0.5], [0.6, 0.6]]), false)
  // Wide enough and no height to speak of.
  assert.equal(worthSnipping(rectOutline([0.2, 0.5], [0.8, 0.5 + MIN_SNIP / 4])), false)
  assert.equal(worthSnipping(rectOutline([0.2, 0.2], [0.4, 0.4])), true)
})

test('how tall a piece is counts in units of the page\'s width', () => {
  // Half of what is asked on a square page, enough on one twice as tall.
  const thin = rectOutline([0.2, 0.5], [0.8, 0.5 + MIN_SNIP * 0.6])
  assert.equal(worthSnipping(thin, 1), false)
  assert.equal(worthSnipping(thin, 2), true)
})

test('an outline is a closed path in the page\'s pixels', () => {
  assert.equal(
    outlinePath(rectOutline([0.25, 0.5], [0.75, 1]), 200, 400),
    'M50 200L150 200L150 400L50 400Z',
  )
  assert.equal(outlinePath([], 200, 400), '')
})

test('a small piece is drawn finer than a large one, within bounds', () => {
  // A line of an equation: as fine as it gets.
  assert.equal(snipScale(100, 20), 6)
  // A whole page: no coarser than twice the points.
  assert.equal(snipScale(612, 792), 2.0202020202020203)
  assert.equal(snipScale(1600, 1600), 2)
  // A sheet too large for a canvas at that: as fine as one holds.
  const scale = snipScale(3000, 3000)
  assert.ok(scale < 2)
  assert.ok(3000 * 3000 * scale * scale <= 4096 * 4096 + 1)
})

test('the rectangle and the lasso are told from what draws', () => {
  assert.equal(isSnipTool('rect'), true)
  assert.equal(isSnipTool('lasso'), true)
  assert.equal(isSnipTool('pen'), false)
  assert.equal(isSnipTool('eraser'), false)
  assert.equal(isSnipTool(null), false)
})
