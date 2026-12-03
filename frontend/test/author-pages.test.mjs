/** The authors as the page finds and shows them. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  authorLookup,
  matchAuthors,
  paperLookup,
  parseSpellings,
  shownAddress,
  webAddress,
} from './bundle/authorPages.mjs'

const author = (name, more = {}) => ({
  author_id: name.toLowerCase().replace(/\W+/g, '-'),
  name,
  aliases: [],
  homepage: null,
  affiliation: null,
  note: null,
  recorded: false,
  document_ids: [],
  ...more,
})
const AUTHORS = [
  author('Max Müller', { affiliation: 'University of Bonn' }),
  author('Steven Olley', { aliases: ['G. Steven Olley'] }),
  author('Ariel Pakes', { affiliation: 'Harvard University' }),
]
const names = (list) => list.map((item) => item.name)

test('an author is found by a name, another spelling of it, or where they work', () => {
  assert.deepEqual(names(matchAuthors(AUTHORS, 'pakes')), ['Ariel Pakes'])
  // Whatever the case or the accents, and every word typed has to be there.
  assert.deepEqual(names(matchAuthors(AUTHORS, 'MULLER bonn')), ['Max Müller'])
  assert.deepEqual(names(matchAuthors(AUTHORS, 'muller harvard')), [])
  assert.deepEqual(names(matchAuthors(AUTHORS, 'g. steven')), ['Steven Olley'])
  assert.deepEqual(names(matchAuthors(AUTHORS, 'university')), ['Max Müller', 'Ariel Pakes'])
  assert.deepEqual(names(matchAuthors(AUTHORS, '  ')), names(AUTHORS))
})

test('an address is shown by its site, and followed only if it is of the web', () => {
  assert.equal(shownAddress('https://www.scholar.harvard.edu/pakes/'), 'scholar.harvard.edu/pakes')
  assert.equal(shownAddress('https://doi.org/10.2307/2171831'), 'doi.org/10.2307/2171831')
  assert.equal(
    shownAddress('https://www.nber.org/system/files/working_papers/w34987/w34987.pdf'),
    'nber.org',
  )
  assert.equal(shownAddress('not an address'), 'not an address')
  assert.equal(webAddress('https://a.org/x'), 'https://a.org/x')
  assert.equal(webAddress('javascript:alert(1)'), null)
  assert.equal(webAddress(null), null)
})

test('what is not recorded is looked for with enough to tell a namesake apart', () => {
  const query = (url) => new URL(url).searchParams.get('q')
  assert.equal(query(authorLookup(AUTHORS[2])), 'Ariel Pakes Harvard University')
  assert.equal(query(authorLookup(AUTHORS[1], 'The Dynamics of Productivity')), 'Steven Olley "The Dynamics of Productivity"')
  assert.equal(query(authorLookup(AUTHORS[1])), 'Steven Olley')
  assert.equal(query(paperLookup('Paired movers', 'Isaac Sorkin and Lucas Warwar')), '"Paired movers" Isaac Sorkin and Lucas Warwar')
  assert.equal(query(paperLookup('Paired movers')), '"Paired movers"')
})

test('other spellings are typed between semicolons: a comma is part of a name', () => {
  assert.deepEqual(parseSpellings(' G. Steven Olley ;Olley,  Steven;; '), ['G. Steven Olley', 'Olley, Steven'])
  assert.deepEqual(parseSpellings(''), [])
})
