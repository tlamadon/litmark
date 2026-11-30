/**
 * The "Add to Litmark" bookmark: its script run on stand-ins for a paper's
 * page, and what Litmark makes of the address the script opens.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ADD_PATH, bookmarklet, bookmarkletSource, offeredIn } from './bundle/bookmarklet.mjs'

const ORIGIN = 'https://litmark.example:10000'

/** Press the bookmark on a page, and say what it opened. */
function press({ href, title = '', contentType = 'text/html', meta = {} }) {
  const opened = []
  const document = {
    title,
    contentType,
    querySelector: (selector) => {
      const name = /^meta\[name="(.+)"\]$/.exec(selector)?.[1]
      return name in meta ? { content: meta[name] } : null
    },
  }
  const window = { open: (...args) => opened.push(args) }
  // As a browser runs a bookmark: the address, decoded, as a script of the page.
  const address = bookmarklet(ORIGIN)
  assert.ok(address.startsWith('javascript:'))
  const script = decodeURIComponent(address.slice('javascript:'.length))
  assert.equal(script, bookmarkletSource(ORIGIN))
  new Function('document', 'location', 'window', 'URL', script)(document, { href }, window, URL)
  assert.equal(opened.length, 1)
  const [url, target] = opened[0]
  assert.equal(target, '_blank')
  const parsed = new URL(url)
  assert.equal(parsed.origin + parsed.pathname, ORIGIN + ADD_PATH)
  return offeredIn(parsed.search)
}

test('on a page that names its PDF, the bookmark sends the page, the PDF and the title', () => {
  const offered = press({
    href: 'https://www.nber.org/papers/w12345',
    title: 'Mobility | NBER',
    meta: {
      citation_pdf_url: 'https://www.nber.org/system/files/working_papers/w12345/w12345.pdf',
      citation_title: 'Mobility Restrictions & Wage Growth',
    },
  })
  assert.deepEqual(offered, {
    page: 'https://www.nber.org/papers/w12345',
    pdf: 'https://www.nber.org/system/files/working_papers/w12345/w12345.pdf',
    title: 'Mobility Restrictions & Wage Growth',
  })
})

test('a PDF named from where the page is, is found from there', () => {
  const offered = press({
    href: 'https://journal.example/articles/42?view=abstract',
    meta: { citation_pdf_url: '/articles/42.pdf' },
  })
  assert.equal(offered.pdf, 'https://journal.example/articles/42.pdf')
})

test('a page that is the PDF is its own', () => {
  const offered = press({
    href: 'https://author.example/jmp.pdf#page=3',
    contentType: 'application/pdf',
  })
  assert.equal(offered.pdf, 'https://author.example/jmp.pdf#page=3')
  assert.equal(offered.title, '')
})

test('a page that names no PDF sends itself, and the name it goes by', () => {
  const offered = press({ href: 'https://arxiv.org/abs/2401.01234', title: '  A paper\n on arXiv ' })
  assert.deepEqual(offered, {
    page: 'https://arxiv.org/abs/2401.01234',
    pdf: '',
    title: 'A paper on arXiv',
  })
})

test('nothing but an address of the web is taken from the address opened', () => {
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'not an address', '']) {
    const offered = offeredIn(`?url=${encodeURIComponent(bad)}&pdf=${encodeURIComponent(bad)}`)
    assert.deepEqual(offered, { page: '', pdf: '', title: '' }, bad)
  }
  assert.equal(offeredIn('').page, '')
  assert.equal(offeredIn(`?title=${'x'.repeat(900)}`).title.length, 300)
})
