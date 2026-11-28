/**
 * The overview of a paper, apart from how it is drawn: how wide its pages are
 * shown, and how many go across.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  THUMB_GAP,
  THUMB_NARROWEST,
  THUMB_WIDEST,
  thumbsAcross,
  thumbWidth,
} from './bundle/pdf/thumbs.mjs'

test('a phone held upright has three pages across', () => {
  for (const available of [320, 375, 390, 430]) {
    assert.equal(thumbsAcross(available), 3, `at ${available}`)
    // And they fit, with the room between them and around them.
    assert.ok(3 * thumbWidth(available) + 4 * THUMB_GAP <= available, `at ${available}`)
  }
})

test('with more room there are more pages across, not larger ones', () => {
  assert.equal(thumbWidth(683), THUMB_WIDEST)
  assert.equal(thumbWidth(1400), THUMB_WIDEST)
  assert.equal(thumbsAcross(683), 3)
  assert.equal(thumbsAcross(820), 4)
  assert.equal(thumbsAcross(1024), 5)
  assert.ok(thumbsAcross(1400) > thumbsAcross(1024))
})

test('a page is never too small to tell from another, nor is there ever none across', () => {
  assert.equal(thumbWidth(200), THUMB_NARROWEST)
  assert.equal(thumbWidth(0), THUMB_NARROWEST)
  assert.equal(thumbsAcross(0), 1)
  assert.equal(thumbsAcross(90), 1)
})
