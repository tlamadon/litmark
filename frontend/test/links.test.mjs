/**
 * The links a paper carries in its pages, apart from the page: which of its
 * annotations are links, which link a point is in, and where on its page a
 * destination is.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { linkAt, linksOf, pointOf } from './bundle/pdf/links.mjs'

// A letter page as it is displayed: the PDF counts up from the foot of the
// page, the page as displayed down from its top.
const WIDTH = 612
const HEIGHT = 792
const toViewport = ([x0, y0, x1, y1]) => [x0, HEIGHT - y0, x1, HEIGHT - y1]

test('the links of a page are its link annotations that lead somewhere', () => {
  const links = linksOf(
    [
      { subtype: 'Link', rect: [72, 700, 144, 712], dest: 'appendix.B' },
      { subtype: 'Link', rect: [72, 600, 144, 612], dest: [{ num: 9, gen: 0 }, { name: 'XYZ' }, 72, 720, null] },
      { subtype: 'Link', rect: [72, 500, 300, 512], url: 'https://doi.org/10.1000/xyz' },
      // Not links, or links to nothing that is followed here.
      { subtype: 'Text', rect: [72, 400, 90, 418] },
      { subtype: 'Link', rect: [72, 300, 144, 312] },
      { subtype: 'Link', rect: [72, 200, 144, 212], url: 'file:///etc/passwd' },
      { subtype: 'Link', rect: [72, 100, 144, 112], url: 'javascript:alert(1)' },
      { subtype: 'Link', rect: [72, 100, 72, 112], dest: 'no-room' },
      { subtype: 'Link', dest: 'no-rectangle' },
    ],
    toViewport,
    WIDTH,
    HEIGHT,
  )
  assert.deepEqual(
    links.map((link) => link.dest ?? link.url),
    ['appendix.B', [{ num: 9, gen: 0 }, { name: 'XYZ' }, 72, 720, null], 'https://doi.org/10.1000/xyz'],
  )
  // Where it is, as fractions of the page from its top left, left before right.
  const [x0, y0, x1, y1] = links[0].rect
  assert.ok(Math.abs(x0 - 72 / WIDTH) < 1e-9 && Math.abs(x1 - 144 / WIDTH) < 1e-9)
  assert.ok(Math.abs(y0 - (HEIGHT - 712) / HEIGHT) < 1e-9 && Math.abs(y1 - (HEIGHT - 700) / HEIGHT) < 1e-9)
  assert.ok(x0 < x1 && y0 < y1)
})

test('a page with no size has no links to be found on it', () => {
  assert.deepEqual(linksOf([{ subtype: 'Link', rect: [0, 0, 10, 10], dest: 'x' }], toViewport, 0, 0), [])
})

test('a point is in the link it is over, and the smaller of two', () => {
  const line = { rect: [0.1, 0.1, 0.9, 0.12], dest: 'line' }
  const word = { rect: [0.4, 0.1, 0.5, 0.12], dest: 'word' }
  const other = { rect: [0.1, 0.5, 0.3, 0.52], url: 'https://example.org/' }
  for (const links of [[line, word, other], [word, other, line]]) {
    assert.equal(linkAt(links, 0.45, 0.11), word)
    assert.equal(linkAt(links, 0.2, 0.11), line)
    assert.equal(linkAt(links, 0.2, 0.51), other)
    assert.equal(linkAt(links, 0.2, 0.3), null)
    assert.equal(linkAt(links, 0.95, 0.11), null)
  }
  assert.equal(linkAt([], 0.5, 0.5), null)
})

test('a destination says where on its page it is, when it says', () => {
  const page = { num: 9, gen: 0 }
  assert.deepEqual(pointOf([page, { name: 'XYZ' }, 72, 720, null]), { x: 72, y: 720 })
  // A height and nothing across: the left of the page.
  assert.deepEqual(pointOf([page, { name: 'XYZ' }, null, 500, 0]), { x: 0, y: 500 })
  assert.deepEqual(pointOf([page, { name: 'FitH' }, 640]), { x: 0, y: 640 })
  assert.deepEqual(pointOf([page, { name: 'FitBH' }, 640]), { x: 0, y: 640 })
  // A rectangle: left, bottom, right, top — its top left corner.
  assert.deepEqual(pointOf([page, { name: 'FitR' }, 50, 100, 400, 300]), { x: 50, y: 300 })
  // The page and no more: the whole of it, or a height left as it is.
  assert.equal(pointOf([page, { name: 'Fit' }]), null)
  assert.equal(pointOf([page, { name: 'FitV' }, 72]), null)
  assert.equal(pointOf([page, { name: 'XYZ' }, 72, null, null]), null)
  assert.equal(pointOf([page]), null)
})
