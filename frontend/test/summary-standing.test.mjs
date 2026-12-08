/** Where a paper's summary stands, as the page of the summary says it. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { summaryStanding } from './bundle/summaryStanding.mjs'

const facts = (over = {}) => ({
  extraction: 'ok', status: 'none', error: null, run: null, written: false, agentReady: true, ...over,
})
const run = (status) => ({ status, conversation_id: 'conv-background' })

test('a paper just added says each step on its way to a summary', () => {
  // Its text first: nothing can be written of a paper that has not been read.
  const reading = summaryStanding(facts({ extraction: 'running' }))
  assert.deepEqual([reading.kind, reading.working, reading.watch], ['reading', true, undefined])
  assert.match(reading.says, /text is being read\. Its summary is written after that/)
  assert.equal(summaryStanding(facts({ extraction: 'pending' })).kind, 'reading')
  // With no agent nothing is promised of a summary.
  assert.ok(!/summary/.test(summaryStanding(facts({ extraction: 'pending', agentReady: false })).says))

  // Then its turn is waited for, and the agent can be seen at what it is doing instead.
  const queued = summaryStanding(facts({ status: 'queued', run: run('queued') }))
  assert.deepEqual([queued.kind, queued.working, queued.watch], ['queued', true, 'conv-background'])
  assert.match(queued.says, /waiting its turn/)

  // Then it is written, and that can be watched.
  const writing = summaryStanding(facts({ status: 'queued', run: run('running') }))
  assert.deepEqual([writing.kind, writing.working, writing.watch], ['writing', true, 'conv-background'])
  assert.match(writing.says, /appears here when it is done/)

  // And once it is there, nothing needs saying — even a moment before its run has ended.
  assert.equal(summaryStanding(facts({ status: 'ready', written: true })), null)
  assert.equal(summaryStanding(facts({ status: 'ready', written: true, run: run('running') })), null)
})

test('a summary being written again says the one on the page is the one before', () => {
  const again = summaryStanding(facts({ status: 'queued', written: true, run: run('running') }))
  assert.equal(again.kind, 'writing')
  assert.match(again.says, /written again\. What is here is the one before/)
  const waiting = summaryStanding(facts({ status: 'queued', written: true, run: run('queued') }))
  assert.match(waiting.says, /A new summary is waiting its turn/)
})

test('queued with no run to be found is still said to be waiting, with nothing to watch', () => {
  const lagging = summaryStanding(facts({ status: 'queued' }))
  assert.deepEqual([lagging.kind, lagging.working, lagging.watch], ['queued', true, undefined])
})

test('a summary there is none of says why, and what can be done from here', () => {
  const failed = summaryStanding(facts({ status: 'failed', error: 'The run finished without writing a summary.' }))
  assert.deepEqual([failed.kind, failed.working, failed.act], ['failed', false, 'retry'])
  assert.equal(failed.detail, 'The run finished without writing a summary.')
  // With no agent there is nothing to try again with.
  assert.equal(summaryStanding(facts({ status: 'failed', agentReady: false })).act, undefined)

  const none = summaryStanding(facts())
  assert.deepEqual([none.kind, none.act], ['none', 'write'])
  const noAgent = summaryStanding(facts({ agentReady: false }))
  assert.equal(noAgent.act, undefined)
  assert.match(noAgent.says, /no agent set up/)

  const scan = summaryStanding(facts({ status: 'unavailable', error: 'No text could be extracted, so no summary can be written.' }))
  assert.deepEqual([scan.kind, scan.act], ['unavailable', undefined])
  assert.match(scan.says, /No text could be extracted/)
  const unread = summaryStanding(facts({ extraction: 'failed' }))
  assert.equal(unread.kind, 'unavailable')
  assert.match(unread.says, /The PDF can still be read/)

  // The reader's comments, kept in the same file, are not a summary: one that
  // failed still says so over them. And one written by hand is not nagged about.
  assert.equal(summaryStanding(facts({ status: 'failed', written: false })).kind, 'failed')
  assert.equal(summaryStanding(facts({ status: 'failed', written: true })), null)
  assert.equal(summaryStanding(facts({ status: 'none', written: true })), null)
})
