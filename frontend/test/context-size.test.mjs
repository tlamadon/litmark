/** How full the agent's context is, as the ring beside the message box says it. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { contextSize, latestContext, tokensSaid } from './bundle/chat/contextSize.mjs'

test('a count of tokens is said in as few figures as tell it', () => {
  assert.deepEqual(
    [0, 640, 1000, 4_200, 9_960, 48_200, 967_000, 1_000_000, 1_240_000].map(tokensSaid),
    ['0', '640', '1k', '4.2k', '10k', '48k', '967k', '1M', '1.2M'],
  )
})

test('how full it is, is of where it would be compacted unasked', () => {
  // Compacted by itself at 967k: that, not the window's own end, is where it is full.
  const size = contextSize({ tokens: 48_200, max: 1_000_000, compacts_at: 967_000 })
  assert.equal(size.says, '48k of 967k tokens · 5%')
  assert.deepEqual([size.tone, size.compactsItself, size.full], ['', true, 967_000])
  assert.ok(Math.abs(size.fraction - 48_200 / 967_000) < 1e-9)

  // Not compacted by itself: full at the end of the window.
  const plain = contextSize({ tokens: 150_000, max: 200_000 })
  assert.equal(plain.says, '150k of 200k tokens · 75%')
  assert.deepEqual([plain.tone, plain.compactsItself], ['warn', false])
  assert.equal(contextSize({ tokens: 190_000, max: 200_000 }).tone, 'full')
  // Never more than full, whatever was counted.
  assert.equal(contextSize({ tokens: 250_000, max: 200_000 }).fraction, 1)
  // Something in it, and too little to round to a figure: said as that, not as nothing.
  assert.equal(contextSize({ tokens: 1_469, max: 1_000_000 }).says, '1.5k of 1M tokens · <1%')
  assert.equal(contextSize({ tokens: 0, max: 200_000 }).says, '0 of 200k tokens · 0%')
})

test('figures that say nothing are not made a ring of', () => {
  for (const nothing of [null, undefined, { tokens: 5, max: 0 }, { tokens: -1, max: 10 }, {}]) {
    assert.equal(contextSize(nothing), null)
  }
  // A threshold that is no threshold is left out, and the window's end gone by.
  assert.equal(contextSize({ tokens: 10, max: 100, compacts_at: 500 }).full, 100)
})

test('a conversation is as full as its latest reply to say so said', () => {
  const turn = (context) => ({ usage: context === undefined ? null : { context } })
  assert.equal(latestContext([]), null)
  assert.equal(latestContext([turn(undefined), turn(null)]), null)
  const turns = [turn({ tokens: 22_000, max: 200_000 }), turn({ tokens: 40_000, max: 200_000 })]
  assert.equal(latestContext(turns).tokens, 40_000)
  // A reply under way has not said yet: the one before it is gone by.
  assert.equal(latestContext([...turns, turn(undefined)]).tokens, 40_000)
  // Compacted, it is as full as the compacting left it.
  assert.equal(latestContext([...turns, turn({ tokens: 4_000, max: 200_000 })]).tokens, 4_000)
})
