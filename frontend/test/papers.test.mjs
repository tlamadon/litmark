/** Papers put in the order they are offered in: the open ones first. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openFirst } from './bundle/papers.mjs'

const papers = ['doc-001', 'doc-002', 'doc-003', 'doc-004'].map((document_id) => ({ document_id }))
const ids = (list) => list.map((paper) => paper.document_id)

test('the open papers come first, in the order they are given; the rest as they were', () => {
  assert.deepEqual(ids(openFirst(papers, ['doc-003', 'doc-002'])), ['doc-003', 'doc-002', 'doc-001', 'doc-004'])
})

test('a paper named twice is listed once, and one that is gone is not listed', () => {
  // The one on screen is given first and is among the open ones too.
  assert.deepEqual(ids(openFirst(papers, ['doc-004', 'doc-002', 'doc-004', 'doc-999'])), [
    'doc-004', 'doc-002', 'doc-001', 'doc-003',
  ])
})

test('with none open the papers are as they were, and the list given is left alone', () => {
  const before = ids(papers)
  assert.deepEqual(ids(openFirst(papers, [])), before)
  openFirst(papers, ['doc-004'])
  assert.deepEqual(ids(papers), before)
})
