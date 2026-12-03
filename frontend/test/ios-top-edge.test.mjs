/**
 * The band at the top edge for an iPhone's home-screen application.
 *
 * What it is for cannot be seen here — the blur it stops is the system's, on
 * a device — so what is held to is what is reported to make it count: a real
 * element, there from the first frame, fixed at the top edge across the page,
 * tall enough, with a colour; and shown only in a home-screen application on
 * iOS, where it covers nothing.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const html = readFileSync(join(here, '..', 'index.html'), 'utf8')
const css = readFileSync(join(here, '..', 'src', 'styles.css'), 'utf8')

test('the band is in the page itself, before the application, and says nothing', () => {
  const body = html.slice(html.indexOf('<body>'))
  const band = body.indexOf('<div class="ios-top-edge" aria-hidden="true"></div>')
  assert.ok(band > 0, 'no band in index.html')
  assert.ok(band < body.indexOf('<div id="app">'), 'the band comes after the application')
})

test('it is shown only in a home-screen application on iOS, fixed at the top edge', () => {
  // Hidden, unless both hold.
  assert.match(css, /\n\.ios-top-edge \{\n  display: none;\n\}/)
  const shown = css.slice(css.indexOf('@media (display-mode: standalone) {\n  @supports (-webkit-touch-callout: none) {\n    .ios-top-edge {'))
  const rule = shown.slice(0, shown.indexOf('}'))
  for (const line of [
    'display: block;',
    'position: fixed;',
    'top: 0;',
    'left: 0;',
    'right: 0;',
    // More than the ten pixels it takes to count, whatever the status bar's height.
    'height: max(12px, env(safe-area-inset-top, 0px));',
    'background-color: var(--bg);',
    // A colour to be read, painted nowhere: it cannot cover the page.
    'background-clip: text;',
    'pointer-events: none;',
  ]) {
    assert.ok(rule.includes(line), `the band's rule lacks: ${line}`)
  }
})
