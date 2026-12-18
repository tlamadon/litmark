/**
 * Real-browser checks against a running server.
 *
 * These cover the criteria nothing else can answer: Markdown live preview
 * (A2), opening a citation to a highlighted PDF passage at more than one
 * zoom level (A6/A8), and drawing on a page with the pen.
 *
 * Firefox, not Chromium: headless Chromium cannot reach loopback HTTP in every
 * sandbox — it returns an empty document where curl succeeds — so it silently
 * verifies nothing. See test/marionette.mjs.
 *
 * Run against a project that has at least one note containing a `source:`
 * citation:
 *
 *   LITMARK_BASE_URL=http://127.0.0.1:8765/ npm run test:browser
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { click, launchFirefox, navigate, script, waitFor } from './marionette.mjs'

const BASE_URL = process.env.LITMARK_BASE_URL
const describeOrSkip = BASE_URL ? describe : describe.skip

describeOrSkip('the application in Firefox', () => {
  let firefox
  let client

  before(async () => {
    firefox = await launchFirefox({ binary: process.env.LITMARK_FIREFOX ?? 'firefox' })
    client = firefox.client
    await navigate(client, BASE_URL)
    // The page holds an SSE connection open, so wait on the UI, not on load.
    await waitFor(client, `!!document.querySelector('.home, .body')`, {
      timeoutMs: 30000,
      label: 'the application to render',
    })
    // A project that has been worked in starts on the page of workspaces:
    // into one of them, where everything below happens.
    if (await script(client, `return !!document.querySelector('.home')`)) {
      await script(
        client,
        `(document.querySelector('.home .ws-card a.ws-card-open') ??
          document.querySelector('.home [data-action="new-workspace"]')).click()`,
      )
    }
    await waitFor(client, `!!document.querySelector('.body > .sidebar')`, {
      timeoutMs: 30000,
      label: 'the workspace, with the panel at its side',
    })
  })

  after(async () => {
    await firefox?.close()
  })

  /**
   * The library, laid over whatever is open. A session comes back with what
   * was on screen in it, so the library is not always what is shown first.
   */
  const showLibrary = async () => {
    if (!(await script(client, `return !!document.querySelector('.library')`))) {
      await click(client, '[data-action="library"]')
    }
    await waitFor(client, `!!document.querySelector('.library')`, { label: 'the library' })
  }

  test('renders the project shell', async () => {
    // The workspace on screen is named in the bar, beside the way home to the
    // project, and has an address of its own. Neither a row of them nor the
    // project's name takes room there.
    const bar = await script(
      client,
      `return {
         home: document.querySelector('.topbar [data-action="home"]')?.getAttribute('title') ?? null,
         name: document.querySelector('.topbar .ws-name')?.textContent ?? null,
         path: window.location.pathname,
         others: document.querySelectorAll('.topbar h1, .topbar .sessions').length,
       }`,
    )
    assert.ok(bar.home, 'there is no way home to the project')
    assert.ok(bar.name, 'the workspace on screen is not named')
    assert.match(bar.path, /^\/w\/ws-[0-9a-f]+$/)
    assert.equal(bar.others, 0)

    await showLibrary()
    const cards = await script(
      client,
      `return [...document.querySelectorAll('.library .card strong')].map((n) => n.textContent)`,
    )
    assert.ok(cards.length > 0, 'the library listed nothing')
  })

  test('the event stream connects, so live updates work', async () => {
    // "Reconnecting…" showing steadily means the SSE response never opened.
    await waitFor(client, `!document.querySelector('.badge.warn')`, {
      timeoutMs: 10000,
      label: 'the reconnecting badge to clear',
    })
  })

  test('a note opens for reading, and a click does not start an edit', async () => {
    await showLibrary()
    await click(client, '.library [data-show="notes"]')
    await waitFor(client, `!!document.querySelector('.library .card.note')`, { label: 'the notes' })
    await click(client, '.library .card.note .card-open')
    await waitFor(client, `!!document.querySelector('.cm-content')`, {
      label: 'the editor to mount',
    })
    assert.ok(
      await script(client, `return !!document.querySelector('.editor.reading')`),
      'the note did not open in reading mode',
    )
    // Click on a line of prose, and on the heading: reading, neither opens
    // the Markdown under the click, and nothing becomes editable.
    await script(
      client,
      `for (const line of document.querySelectorAll('.cm-content .cm-line')) {
         const box = line.getBoundingClientRect()
         if (box.width === 0) continue
         const at = { bubbles: true, cancelable: true, view: window, clientX: box.left + 12, clientY: box.top + box.height / 2, detail: 1 }
         line.dispatchEvent(new MouseEvent('mousedown', at))
         line.dispatchEvent(new MouseEvent('mouseup', at))
         line.dispatchEvent(new MouseEvent('click', at))
       }`,
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
    const after = await script(
      client,
      `return {
         reading: !!document.querySelector('.editor.reading'),
         editable: document.querySelector('.cm-content').getAttribute('contenteditable'),
         text: document.querySelector('.cm-content').textContent,
       }`,
    )
    assert.ok(after.reading, 'a click left reading mode')
    assert.equal(after.editable, 'false', 'the text is editable while reading')
    assert.ok(!after.text.includes('](source:'), `a click opened a citation's syntax: ${after.text.slice(0, 200)}`)
    assert.ok(!/(^|\n)#/.test(after.text), `a click opened a heading's syntax: ${after.text.slice(0, 80)}`)
  })

  test('double-clicking the text starts editing there, and Escape goes back to reading', async () => {
    const where = await script(
      client,
      `const line = [...document.querySelectorAll('.cm-content .cm-line')].find(
         (n) => n.textContent.trim().length > 20 && !n.classList.contains('cm-heading'),
       )
       const box = line.getBoundingClientRect()
       const at = { bubbles: true, cancelable: true, view: window, clientX: box.left + 40, clientY: box.top + box.height / 2, detail: 2 }
       line.dispatchEvent(new MouseEvent('dblclick', at))
       return line.textContent.slice(0, 30)`,
    )
    await waitFor(client, `!document.querySelector('.editor.reading')`, {
      timeoutMs: 5000,
      label: `editing to start after a double-click on "${where}"`,
    })
    const editing = await script(
      client,
      `return {
         editable: document.querySelector('.cm-content').getAttribute('contenteditable'),
         focused: document.querySelector('.cm-editor').classList.contains('cm-focused'),
         pressed: document.querySelector('.mode-tabs [data-mode="edit"]').getAttribute('aria-pressed'),
       }`,
    )
    assert.equal(editing.editable, 'true', 'double-clicking did not make the text editable')
    assert.ok(editing.focused, 'the editor does not have the keyboard after a double-click')
    assert.equal(editing.pressed, 'true', 'the mode switch does not show Edit')

    await script(
      client,
      `document.querySelector('.cm-content').dispatchEvent(
         new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }),
       )`,
    )
    await waitFor(client, `!!document.querySelector('.editor.reading')`, {
      timeoutMs: 5000,
      label: 'Escape to return to reading',
    })
  })

  test('A2: Markdown renders in place, and Source mode shows the text', async () => {
    await waitFor(client, `!!document.querySelector('.cm-content')`, {
      label: 'the editor to mount',
    })
    // Revealing syntax around the cursor, and the Source view, belong to editing.
    await click(client, '.mode-tabs [data-mode="edit"]')
    await waitFor(client, `!document.querySelector('.editor.reading')`, { label: 'edit mode' })
    assert.ok(
      await script(client, `return !!document.querySelector('.cm-heading')`),
      'no heading decoration was applied',
    )

    // Move the cursor onto a body line, so the heading's own markers hide.
    await script(
      client,
      `const el = document.querySelector('.cm-content');
       const line = [...el.querySelectorAll('.cm-line')].find(
         (n) => !n.textContent.trim().startsWith('#') && n.textContent.trim().length > 20,
       );
       if (line) {
         const range = document.createRange();
         range.setStart(line.firstChild ?? line, 0);
         range.collapse(true);
         const sel = window.getSelection();
         sel.removeAllRanges();
         sel.addRange(range);
       }
       return true;`,
    )
    await new Promise((resolve) => setTimeout(resolve, 300))

    const heading = await script(
      client,
      `return document.querySelector('.cm-heading')?.textContent ?? ''`,
    )
    assert.ok(!heading.trimStart().startsWith('#'), `heading markers still visible: ${heading}`)

    await click(client, '.editor-actions .toggle:not(.open-source)')
    await new Promise((resolve) => setTimeout(resolve, 300))
    const source = await script(
      client,
      `return document.querySelector('.cm-content')?.textContent ?? ''`,
    )
    assert.ok(source.includes('#'), 'Source mode did not reveal the Markdown syntax')
    assert.ok(source.includes('(source:'), 'Source mode did not reveal the citation syntax')

    await click(client, '.editor-actions .toggle:not(.open-source)')
    await new Promise((resolve) => setTimeout(resolve, 300))
  })

  test('a plain click on a citation arms the visible Open source action', async () => {
    assert.ok(
      await script(client, `return !!document.querySelector('.cm-source-link')`),
      'the open note contains no citation to click',
    )

    // A rendered citation is an atomic range; a plain click must still put the
    // cursor inside it rather than leaving the action disabled.
    await click(client, '.cm-source-link')
    await waitFor(client, `!document.querySelector('[data-action="open-source"]')?.disabled`, {
      timeoutMs: 5000,
      label: 'the Open source action to become enabled',
    })
    const label = await script(
      client,
      `return document.querySelector('[data-action="open-source"]')?.textContent ?? ''`,
    )
    assert.match(label, /Open source · ref-/, `unexpected action label: ${label}`)
  })

  test('A6/A8: opening a citation highlights the passage in the PDF', async () => {
    await click(client, '[data-action="open-source"]')

    await waitFor(client, `!!document.querySelector('.pdf canvas')`, {
      timeoutMs: 30000,
      label: 'the PDF canvas to render',
    })
    const canvas = await script(
      client,
      `const c = document.querySelector('.pdf canvas');
       return c ? { width: c.width, height: c.height } : null`,
    )
    assert.ok(canvas.width > 100 && canvas.height > 100, `PDF not drawn: ${JSON.stringify(canvas)}`)

    const highlights = await waitFor(
      client,
      `return (() => {
         const nodes = [...document.querySelectorAll('.pdf-highlight')]
         return nodes.length
           ? nodes.map((n) => ({
               left: parseFloat(n.style.left),
               top: parseFloat(n.style.top),
               width: parseFloat(n.style.width),
               height: parseFloat(n.style.height),
             }))
           : null
       })()`,
      { timeoutMs: 20000, label: 'a highlight overlay' },
    )
    for (const rect of highlights) {
      assert.ok(rect.width > 1 && rect.height > 1, `degenerate highlight: ${JSON.stringify(rect)}`)
      assert.ok(
        rect.left >= 0 && rect.top >= 0,
        `highlight outside the page: ${JSON.stringify(rect)}`,
      )
    }
  })

  test('reading, one click on a citation opens what it cites', async () => {
    await click(client, '.mode-tabs [data-mode="read"]')
    await waitFor(client, `!!document.querySelector('.editor.reading')`, { label: 'reading mode' })
    // Put the paper away, so that opening it again is plainly the click's doing.
    await click(client, '.pdf-bar button[title="Close the paper"]')
    await waitFor(client, `!document.querySelector('.pdf')`, { label: 'the source panel to close' })

    await click(client, '.cm-source-link')
    await waitFor(client, `!!document.querySelector('.pdf canvas')`, {
      timeoutMs: 30000,
      label: 'the cited paper to open from a single click',
    })
    await waitFor(client, `!!document.querySelector('.pdf-highlight.active')`, {
      timeoutMs: 15000,
      label: 'the cited passage to be highlighted',
    })
    const state = await script(
      client,
      `return {
         reading: !!document.querySelector('.editor.reading'),
         text: document.querySelector('.cm-content').textContent,
         active: !!document.querySelector('.cm-citation.active'),
       }`,
    )
    assert.ok(state.reading, 'opening a citation left reading mode')
    assert.ok(!state.text.includes('](source:'), 'the click opened the citation for editing')
    assert.ok(state.active, 'the citation that was opened is not picked out in the note')
  })

  test('the document scrolls continuously, rendering pages lazily', async () => {
    const layout = await script(
      client,
      `return (() => {
         const scroll = document.querySelector('.pdf-scroll')
         const pages = [...document.querySelectorAll('.pdf-page')]
         return {
           pages: pages.length,
           drawn: pages.filter((p) => {
             const c = p.querySelector('canvas')
             return c && c.width > 0
           }).length,
           scrollHeight: scroll.scrollHeight,
           clientHeight: scroll.clientHeight,
           numbered: pages.map((p) => Number(p.dataset.page)),
         }
       })()`,
    )
    assert.ok(layout.pages > 1, 'only one page was laid out; the view is not continuous')
    assert.deepEqual(
      layout.numbered,
      Array.from({ length: layout.pages }, (_unused, index) => index + 1),
      'pages are not laid out in order',
    )
    assert.ok(
      layout.scrollHeight > layout.clientHeight,
      'the page stack does not exceed the viewport, so nothing can scroll',
    )
    assert.ok(layout.drawn >= 1, 'no page was rasterised')
  })

  test('scrolling updates the page indicator', async () => {
    const target = await script(
      client,
      `return (() => {
         const page = [...document.querySelectorAll('.pdf-page')].find(
           (n) => n.dataset.page === '2',
         )
         if (!page) return null
         page.scrollIntoView({ block: 'start' })
         return 2
       })()`,
    )
    if (target === null) return // single-page fixture

    // The indicator is measured from element rectangles, not the observer's
    // ratio, which a generous rootMargin would inflate to 1 for every page.
    await waitFor(client, `document.querySelector('.pdf-controls input')?.value === '2'`, {
      timeoutMs: 8000,
      label: 'the page indicator to follow the scroll',
    })
  })

  test('every mark in the document is shown, coloured by where it is cited', async () => {
    const tones = await script(
      client,
      `return (() => {
         const out = {}
         for (const node of document.querySelectorAll('.pdf-highlight')) {
           const tone = node.dataset.tone
           out[tone] = (out[tone] ?? 0) + 1
         }
         return out
       })()`,
    )
    const total = Object.values(tones).reduce((sum, n) => sum + n, 0)
    assert.ok(total > 1, `expected marks beyond the active one, saw ${JSON.stringify(tones)}`)

    // Marks from more than one origin must be distinguishable.
    const distinct = Object.keys(tones).filter((tone) => tones[tone] > 0)
    assert.ok(distinct.length >= 2, `only one kind of mark is drawn: ${distinct.join(', ')}`)

    const legend = await script(
      client,
      `return [...document.querySelectorAll('.pdf-legend .key')].map((n) => n.textContent.trim())`,
    )
    assert.ok(legend.length >= 2, `the key does not explain the colours: ${legend.join(' | ')}`)

    // The colours must actually differ, not merely carry different classes.
    const colours = await script(
      client,
      `return (() => {
         const seen = {}
         for (const node of document.querySelectorAll('.pdf-highlight')) {
           seen[node.dataset.tone] = getComputedStyle(node).backgroundColor
         }
         return seen
       })()`,
    )
    const values = Object.values(colours)
    assert.equal(
      new Set(values).size,
      values.length,
      `two mark kinds render identically: ${JSON.stringify(colours)}`,
    )
  })

  test('a mark carries a tooltip naming where it is cited', async () => {
    const titles = await script(
      client,
      `return [...document.querySelectorAll('.pdf-highlight')].map((n) => n.title).filter(Boolean)`,
    )
    assert.ok(titles.length > 0, 'marks carry no tooltip')
    assert.ok(
      titles.some((title) => /ref-/.test(title)),
      `tooltips do not name the reference: ${titles[0]}`,
    )
  })

  test('A6: the highlight stays on the passage across zoom levels', async () => {
    const measure = `(() => {
      const c = document.querySelector('.pdf canvas')
      const h = document.querySelector('.pdf-highlight')
      if (!c || !h) return null
      // The page as it is on screen. (The canvas fills its page by stylesheet,
      // so it has no inline size of its own to read.)
      const box = c.getBoundingClientRect()
      return {
        pageWidth: box.width,
        pageHeight: box.height,
        left: parseFloat(h.style.left),
        top: parseFloat(h.style.top),
        width: parseFloat(h.style.width),
      }
    })()`

    const before = await script(client, `return ${measure}`)
    assert.ok(before, 'no highlight to measure')

    await click(client, '.pdf-controls button[title="Zoom in"]')
    await waitFor(
      client,
      `return (() => {
         const c = document.querySelector('.pdf canvas')
         return c && c.getBoundingClientRect().width > ${before.pageWidth + 1}
       })()`,
      { timeoutMs: 15000, label: 'the page to grow after zooming in' },
    )
    await new Promise((resolve) => setTimeout(resolve, 400))

    const after = await script(client, `return ${measure}`)
    assert.ok(after, 'the highlight disappeared after zooming')

    // Normalized geometry means the highlight's position relative to the page
    // is invariant under zoom. Drift here is a coordinate-conversion bug.
    const relative = (m) => ({
      left: m.left / m.pageWidth,
      top: m.top / m.pageHeight,
      width: m.width / m.pageWidth,
    })
    const a = relative(before)
    const b = relative(after)
    assert.ok(Math.abs(a.left - b.left) < 0.01, `x drifted: ${a.left} -> ${b.left}`)
    assert.ok(Math.abs(a.top - b.top) < 0.01, `y drifted: ${a.top} -> ${b.top}`)
    assert.ok(Math.abs(a.width - b.width) < 0.01, `width drifted: ${a.width} -> ${b.width}`)
  })

  test('every page in view is drawn, wherever the document is scrolled', async () => {
    // Which pages have a picture with ink on it, among those in view. A page
    // can be laid out, sized, and numbered, and still be blank.
    const blankInView = `(() => {
      const scroll = document.querySelector('.pdf-scroll')
      const view = scroll.getBoundingClientRect()
      const blank = []
      for (const page of document.querySelectorAll('.pdf-page')) {
        const box = page.getBoundingClientRect()
        const shown = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top)
        if (shown <= 20) continue
        const canvas = page.querySelector('canvas')
        let inked = false
        if (canvas && canvas.width > 0 && canvas.height > 0) {
          const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
          for (let i = 0; i < data.length; i += 4 * 97) {
            if (data[i] < 200) { inked = true; break }
          }
        }
        if (!inked) blank.push(Number(page.dataset.page))
      }
      return blank
    })()`

    // The top, the middle, the end, and back: a page that scrolled away and
    // came back must be drawn again, and one sharing the view with another
    // must be drawn at all.
    for (const fraction of [0, 0.5, 1, 0.25, 0]) {
      await script(
        client,
        `const scroll = document.querySelector('.pdf-scroll')
         scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) * arguments[0]`,
        [fraction],
      )
      await waitFor(client, `${blankInView}.length === 0`, {
        timeoutMs: 15000,
        label: `every page in view to be drawn at ${Math.round(fraction * 100)}% (blank: see last)`,
      })
    }
    const pagesInView = await script(
      client,
      `return (() => {
         const view = document.querySelector('.pdf-scroll').getBoundingClientRect()
         return [...document.querySelectorAll('.pdf-page')].filter((page) => {
           const box = page.getBoundingClientRect()
           return Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top) > 20
         }).length
       })()`,
    )
    assert.ok(pagesInView >= 1, 'no page is in view at the top of the document')
  })

  test('the text one selects is the size of the text one sees', async () => {
    // PDF.js sizes its text-layer spans as a multiple of a custom property the
    // page must define. Without it they fall back to the page's font size, and
    // a selection covers the wrong part of the page.
    const sizes = await waitFor(
      client,
      `(() => {
         const page = [...document.querySelectorAll('.pdf-page')].find((p) =>
           p.querySelector('.pdf-text-layer span'),
         )
         if (!page) return null
         const span = page.querySelector('.pdf-text-layer span')
         const declared = /\\*\\s*([\\d.]+)px/.exec(span.style.fontSize)
         return {
           factor: Number(getComputedStyle(page).getPropertyValue('--scale-factor')),
           declaredPx: declared ? Number(declared[1]) : null,
           computedPx: parseFloat(getComputedStyle(span).fontSize),
           inline: span.style.fontSize,
         }
       })()`,
      { timeoutMs: 15000, label: 'a text layer to be built' },
    )
    assert.ok(sizes.factor > 0, `the page defines no scale for its text layer: ${JSON.stringify(sizes)}`)
    if (sizes.declaredPx !== null) {
      const expected = sizes.declaredPx * sizes.factor
      assert.ok(
        Math.abs(sizes.computedPx - expected) < 1,
        `text-layer spans are ${sizes.computedPx}px, expected ${expected.toFixed(1)}px: ${JSON.stringify(sizes)}`,
      )
    }
  })

  test('A13: the library writes a bibliography and reports what it found', async () => {
    // Over to the library, which is laid over what is open, and back afterwards.
    await showLibrary()
    await click(client, '.library [data-show="papers"]')
    const actions = await script(
      client,
      `return [...document.querySelectorAll('.library-head button, .library-head a')].map((n) =>
         n.textContent.trim(),
       )`,
    )
    assert.ok(actions.includes('Write .bib'), `no bibliography action: ${actions.join(' | ')}`)

    await script(
      client,
      `[...document.querySelectorAll('.library-head button')]
         .find((n) => n.textContent.trim() === 'Write .bib').click()`,
    )
    const banner = await waitFor(
      client,
      `return document.querySelector('.banner span')?.textContent ?? null`,
      { timeoutMs: 10000, label: 'the bibliography result banner' },
    )
    assert.match(banner, /references\.bib/, `unexpected banner: ${banner}`)
    assert.match(banner, /entr(y|ies)/, `the banner does not report a count: ${banner}`)

    // The download link must carry the session credential, or the browser
    // fetches it without the header the API requires and gets a 401.
    const href = await script(
      client,
      `return document.querySelector('.library-head a')?.getAttribute('href') ?? ''`,
    )
    assert.match(href, /format=bibtex/, `unexpected download link: ${href}`)
    assert.match(href, /token=./, `the download link carries no credential: ${href}`)

    // What was open kept its place underneath.
    await click(client, '[data-action="library"]')
    await waitFor(client, `!!document.querySelector('.cm-content') && !!document.querySelector('.pdf')`, {
      label: 'the note and the paper to be back',
    })
  })

  test('a highlight in the paper leads to where it is cited', async (t) => {
    // The other direction of A6: from the passage back to the sentence that
    // cites it. Needs a passage cited somewhere other than the note that is
    // open — in another note, or in a summary.
    const reference = await script(
      client,
      `return document.querySelector('.pdf-highlight[data-tone="other-note"]')?.dataset.reference ?? null`,
    )
    if (!reference) {
      t.skip('no passage in the open paper is cited outside the open note')
      return
    }
    const before = await script(
      client,
      `return document.querySelector('.editor-title')?.textContent ?? ''`,
    )

    // Where the cursor is, and whether the editor has the keyboard, beforehand.
    await script(client, `document.activeElement?.blur?.()`)

    await click(client, `.pdf-highlight[data-reference="${reference}"]`)
    const landed = await waitFor(
      client,
      `(() => {
         const mark = document.querySelector('.cm-citation.active.revealed')
         if (!mark) return null
         const at = mark.getBoundingClientRect()
         const view = document.querySelector('.cm-scroller').getBoundingClientRect()
         const middle = (at.top + at.bottom) / 2
         return {
           title: document.querySelector('.editor-title')?.textContent ?? '',
           inView: at.top >= view.top && at.bottom <= view.bottom,
           // Centred, when the note is long enough to scroll that far.
           offCentre: Math.abs(middle - (view.top + view.bottom) / 2) / view.height,
           scrolled: document.querySelector('.cm-scroller').scrollTop,
           colour: getComputedStyle(mark).backgroundColor,
           focused: document.querySelector('.cm-editor').classList.contains('cm-focused'),
           editing: (window.getSelection()?.toString() ?? '').length > 0,
           syntaxShown: mark.textContent.includes('](source:'),
         }
       })()`,
      { timeoutMs: 10000, label: `the citation of ${reference} to be marked in the editor` },
    )
    assert.notEqual(landed.title, before, 'the note that cites the passage was not opened')
    assert.ok(landed.inView, `the citation is marked but out of view: ${JSON.stringify(landed)}`)
    if (landed.scrolled > 0) {
      assert.ok(landed.offCentre < 0.2, `the citation is not centred: ${JSON.stringify(landed)}`)
    }
    // Shown, not entered: no cursor put there, no keyboard taken, no syntax opened.
    assert.equal(landed.focused, false, 'going to a citation took the keyboard focus')
    assert.equal(landed.editing, false, 'going to a citation selected text in the note')
    assert.equal(landed.syntaxShown, false, 'the citation was opened for editing')

    // The passage on show is one colour on both sides; other citations another.
    const colours = await script(
      client,
      `return (() => {
         const of = (selector) => {
           const node = document.querySelector(selector)
           return node ? getComputedStyle(node).backgroundColor : null
         }
         return {
           noteActive: of('.cm-citation.active'),
           pdfActive: of('.pdf-highlight.active'),
           pdfOther: of('.pdf-highlight.other-note'),
         }
       })()`,
    )
    assert.equal(colours.noteActive, colours.pdfActive, JSON.stringify(colours))
    assert.notEqual(colours.noteActive, colours.pdfOther, JSON.stringify(colours))
  })

  test('citations not on show carry the colour of the paper\'s other highlights', async () => {
    const colours = await script(
      client,
      `return (() => {
         const other = document.querySelector('.cm-citation.other')
         const pdf = document.querySelector('.pdf-highlight.other-note')
         return other && pdf
           ? { note: getComputedStyle(other).backgroundColor, pdf: getComputedStyle(pdf).backgroundColor }
           : null
       })()`,
    )
    if (colours === null) return // nothing else is cited in the open note
    assert.equal(colours.note, colours.pdf, JSON.stringify(colours))
  })

  test('closing the sidebar gives its room to the note', async () => {
    const width = `return Math.round(document.querySelector('.main').getBoundingClientRect().width)`
    const before = await script(client, width)
    await click(client, '.body > .sidebar [data-action="hide-sidebar"]')
    await waitFor(client, `!document.querySelector('.sidebar')`, { label: 'the sidebar to close' })
    const after = await script(client, width)
    await click(client, '[data-action="show-sidebar"]')
    await waitFor(client, `!!document.querySelector('.sidebar')`, { label: 'the sidebar to reopen' })
    assert.ok(
      after > before,
      `the note is ${after}px wide with the sidebar closed and ${before}px with it open`,
    )
    assert.equal(await script(client, width), before, 'reopening the sidebar did not restore the layout')
  })

  test('a table is drawn as one, and shown as written to be edited', async (t) => {
    await click(client, '.mode-tabs [data-mode="read"]')
    await waitFor(client, `!!document.querySelector('.editor.reading')`, { label: 'reading mode' })
    const drawn = await script(
      client,
      `const table = document.querySelector('.cm-content .cm-table-wrap table')
       return table && {
         cells: table.querySelectorAll('th, td').length,
         height: Math.round(table.getBoundingClientRect().height),
         // No cell broken in the middle of a word to save a column.
         wrap: getComputedStyle(table.querySelector('td')).overflowWrap,
         bars: document.querySelector('.cm-content').textContent.includes('|'),
       }`,
    )
    if (!drawn) {
      t.skip('the open note has no table')
      return
    }
    assert.ok(drawn.cells >= 2 && drawn.height > 20, JSON.stringify(drawn))
    assert.equal(drawn.wrap, 'normal', JSON.stringify(drawn))
    assert.ok(!drawn.bars, 'the bars the table is written with are still on show')

    // Editing, a click on the table is a wish to change it: its lines appear.
    await click(client, '.mode-tabs [data-mode="edit"]')
    await waitFor(client, `!document.querySelector('.editor.reading')`, { label: 'edit mode' })
    await click(client, '.cm-table-wrap td')
    const written = await waitFor(
      client,
      `(() => {
         const lines = [...document.querySelectorAll('.cm-table-source')].map((n) => n.textContent)
         return lines.length >= 2 ? lines : null
       })()`,
      { label: 'the table as written' },
    )
    assert.ok(written[0].includes('|') && /^[|:\\s-]+$/.test(written[1]), written.join(' / '))

    // And reading again, it is a table again.
    await click(client, '.mode-tabs [data-mode="read"]')
    await waitFor(
      client,
      `!!document.querySelector('.cm-table-wrap table') && !document.querySelector('.cm-table-source')`,
      { label: 'the table to be drawn again' },
    )
  })

  test('an equation wider than the text scrolls within itself, and the text keeps its width', async (t) => {
    if (!(await script(client, `return !!document.querySelector('.editor .cm-content')`))) {
      // No text on screen: the first note there is.
      await showLibrary()
      await click(client, '.library [data-show="notes"]')
      if (!(await script(client, `return !!document.querySelector('.library .card.note .card-open')`))) {
        t.skip('needs a note')
        return
      }
      await click(client, '.library .card.note .card-open')
      await waitFor(client, `!!document.querySelector('.editor .cm-content')`, { label: 'the note to open' })
    }
    await click(client, '.mode-tabs [data-mode="edit"]')
    await waitFor(client, `!document.querySelector('.editor.reading')`, { label: 'edit mode' })
    // Longer than any pane is wide, with nowhere in it to be broken.
    const marker = `wide-equation-${Date.now()}`
    const terms = Array.from({ length: 40 }, (_, n) => `\\beta_{${n}} x_{${n}}`).join(' + ')
    await script(
      client,
      `const content = document.querySelector('.cm-content')
       content.focus()
       const selection = window.getSelection()
       selection.selectAllChildren(content)
       selection.collapseToEnd()
       document.execCommand('insertText', false, '\\n\\n${marker}\\n\\n$$y = ' + arguments[0] + '$$\\n\\nAfter it.\\n')`,
      [terms],
    )
    try {
      // Reading, it is drawn; and it is what is looked at.
      await click(client, '.mode-tabs [data-mode="read"]')
      await waitFor(client, `!!document.querySelector('.editor.reading')`, { label: 'reading mode' })
      await script(
        client,
        `const scroller = document.querySelector('.cm-scroller'); scroller.scrollTop = scroller.scrollHeight`,
      )
      const drawn = await waitFor(
        client,
        `(() => {
           const equation = [...document.querySelectorAll('.cm-math-display .katex-display')].pop()
           if (!equation || !equation.textContent.includes('39')) return null
           const scroller = document.querySelector('.cm-scroller')
           const view = scroller.getBoundingClientRect()
           const lines = [...document.querySelectorAll('.cm-content .cm-line')].map((line) => line.getBoundingClientRect())
           return {
             // The equation is longer than the room it has, and has it to scroll in.
             equation: [equation.clientWidth, equation.scrollWidth],
             // Nothing of the text is wider than the pane for it.
             text: Math.round(Math.max(...lines.map((line) => line.width))),
             pane: scroller.clientWidth,
             sideways: scroller.scrollWidth - scroller.clientWidth,
             pastTheEdge: lines.some((line) => line.right > view.right + 1),
           }
         })()`,
        { label: 'the long equation to be drawn' },
      )
      assert.ok(drawn.equation[1] > drawn.equation[0] + 50, `the equation is not wider than its room: ${JSON.stringify(drawn)}`)
      assert.ok(drawn.text <= drawn.pane, `the text is wider than its pane: ${JSON.stringify(drawn)}`)
      assert.equal(drawn.sideways, 0, `the text scrolls sideways: ${JSON.stringify(drawn)}`)
      assert.equal(drawn.pastTheEdge, false, JSON.stringify(drawn))
      // Scrolled, within itself, to its end.
      const scrolled = await script(
        client,
        `const equation = [...document.querySelectorAll('.cm-math-display .katex-display')].pop()
         equation.scrollLeft = 1e6
         return [Math.round(equation.scrollLeft), equation.scrollWidth - equation.clientWidth]`,
      )
      assert.ok(scrolled[0] > 0 && Math.abs(scrolled[0] - scrolled[1]) <= 2, JSON.stringify(scrolled))
    } finally {
      // Taken out again, by the editor's own undo: the note is left as it was found.
      await click(client, '.mode-tabs [data-mode="edit"]')
      await waitFor(client, `!document.querySelector('.editor.reading')`, { label: 'edit mode' })
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const there = await script(
          client,
          `document.querySelector('.cm-content').focus()
           return document.querySelector('.cm-content').textContent.includes(arguments[0])`,
          [marker],
        )
        if (!there) break
        await client.command('WebDriver:PerformActions', {
          actions: [
            {
              type: 'key',
              id: 'keys',
              actions: [
                { type: 'keyDown', value: '' },
                { type: 'keyDown', value: 'z' },
                { type: 'keyUp', value: 'z' },
                { type: 'keyUp', value: '' },
              ],
            },
          ],
        })
        await client.command('WebDriver:ReleaseActions', {})
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      await script(client, `document.querySelector('.cm-scroller').scrollTop = 0`)
      await click(client, '.mode-tabs [data-mode="read"]')
      // What was typed and taken back is saved as taken back before anything else is done.
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  })

  test('a workspace comes back with what was on screen in it', async () => {
    // Whatever is open now belongs to the workspace on screen. Note it, start
    // another from the page that lists them, and come back.
    const seen = `(() => ({
      path: window.location.pathname,
      title: document.querySelector('.editor-title')?.textContent ?? null,
      paper: document.querySelector('.pdf-title')?.textContent ?? null,
      library: !!document.querySelector('.library'),
    }))()`
    const first = await script(client, `return ${seen}`)
    assert.ok(first.title || first.paper, `nothing is open to come back to: ${JSON.stringify(first)}`)

    const home = async () => {
      await click(client, '.topbar [data-action="home"]')
      await waitFor(client, `!!document.querySelector('.home') && window.location.pathname === '/'`, {
        label: 'the page of workspaces',
      })
    }
    await home()
    await click(client, '.home [data-action="new-workspace"]')
    const second = await waitFor(
      client,
      `(() => { const now = ${seen}; return /^\\/w\\//.test(now.path) && now.path !== ${JSON.stringify(first.path)} ? now : null })()`,
      { label: 'a new workspace, at an address of its own' },
    )
    // Its own conversation, and nothing open: where something is opened from
    // — which is put away again with nothing opened.
    assert.deepEqual([second.title, second.paper, second.library], [null, null, true])
    await click(client, '.library [data-action="cancel-open"]')
    await waitFor(client, `!document.querySelector('.library') && !!document.querySelector('.empty-main')`, {
      label: 'the view to open from to be put away',
    })

    // Back by its card: the note, and the paper beside it, as they were.
    await home()
    assert.equal(
      await script(client, `return document.querySelectorAll('.home .ws-card').length >= 2`),
      true,
    )
    await click(client, `.home .ws-card a[href="${first.path}"]`)
    const back = await waitFor(
      client,
      // The note is read from the server again, so it is a moment behind the paper.
      `(() => { const now = ${seen}; return JSON.stringify(now) === ${JSON.stringify(JSON.stringify(first))} ? now : null })()`,
      { label: `the first workspace to come back as it was: ${JSON.stringify(first)}` },
    )
    assert.deepEqual(back, first)

    // And by a reload at its address, as in a window of its own: the server
    // was told what was on screen.
    await script(client, `return new Promise((resolve) => setTimeout(resolve, 1200))`)
    await navigate(client, new URL(first.path, BASE_URL).href)
    const reloaded = await waitFor(
      client,
      `(() => { const now = ${seen}; return JSON.stringify(now) === ${JSON.stringify(JSON.stringify(first))} ? now : null })()`,
      { timeoutMs: 30000, label: `the workspace to be restored after a reload: ${JSON.stringify(first)}` },
    )
    assert.deepEqual(reloaded, first)
  })

  test('what was typed just before leaving a note is saved', async (t) => {
    const openNotes = async () => {
      await showLibrary()
      await click(client, '.library [data-show="notes"]')
      await waitFor(client, `!!document.querySelector('.library .card.note')`, { label: 'the notes' })
    }
    await openNotes()
    const notes = await script(
      client,
      `return [...document.querySelectorAll('.library .card.note')].map((n) => n.dataset.note)`,
    )
    if (notes.length < 2) {
      t.skip('needs two notes to leave one for the other')
      return
    }
    const noteId = notes[0]
    await click(client, `.library .card.note[data-note="${noteId}"] .card-open`)
    await waitFor(client, `!!document.querySelector('.cm-content')`, { label: 'the note to open' })
    await click(client, '.mode-tabs [data-mode="edit"]')
    await waitFor(client, `!document.querySelector('.editor.reading')`, { label: 'edit mode' })
    const marker = `typed-then-left-${Date.now()}`

    // Type, and leave at once: well inside the autosave delay.
    await script(
      client,
      `const content = document.querySelector('.cm-content')
       content.focus()
       const selection = window.getSelection()
       selection.selectAllChildren(content)
       selection.collapseToEnd()
       document.execCommand('insertText', false, ' ' + arguments[0])
       document.querySelector('[data-action="library"]').click()`,
      [marker],
    )
    await openNotes()
    await click(client, `.library .card.note[data-note="${notes[1]}"] .card-open`)
    await waitFor(client, `!!document.querySelector('.cm-content')`, { label: 'the other note to open' })
    const saved = await waitFor(
      client,
      `(() => {
         const token = document.querySelector('meta[name="litmark-token"]').content
         const request = new XMLHttpRequest()
         request.open('GET', '/api/notes/' + encodeURIComponent(${JSON.stringify('NOTE')}), false)
         request.setRequestHeader('x-litmark-token', token)
         request.send()
         return request.status === 200 && JSON.parse(request.responseText).text.includes(${JSON.stringify('MARK')})
       })()`
        .replace(JSON.stringify('NOTE'), JSON.stringify(noteId))
        .replace(JSON.stringify('MARK'), JSON.stringify(marker)),
      { timeoutMs: 8000, label: `the text typed into ${noteId} to reach the file` },
    )
    assert.ok(saved)
    // And it went to the note it was typed in, not the one now open.
    const open = await script(client, `return document.querySelector('.cm-content')?.textContent ?? ''`)
    assert.ok(!open.includes(marker), 'the text typed in one note appears in the other')
  })

  // ------------------------------------------------------------------ ink

  /** A paper on screen, opened from the library if none is. */
  const showPaper = async () => {
    if (await script(client, `return !!document.querySelector('.pdf .pdf-page canvas')`)) return
    await showLibrary()
    await click(client, '.library [data-show="papers"]')
    await waitFor(client, `!!document.querySelector('.library .card.paper')`, { label: 'the papers' })
    await click(client, '.library .card.paper .card-open')
    await waitFor(client, `!!document.querySelector('.pdf .pdf-page canvas')`, {
      timeoutMs: 30000,
      label: 'a page of the paper to be drawn',
    })
  }

  const takeUpThePen = async () => {
    if (!(await script(client, `return !!document.querySelector('.pdf.inking')`))) {
      await waitFor(client, `!document.querySelector('[data-action="ink"]').disabled`, {
        label: 'the ink on the paper to be read',
      })
      await click(client, '[data-action="ink"]')
    }
    await waitFor(client, `!!document.querySelector('.pdf-ink.drawing')`, { label: 'the pen to be out' })
    await click(client, '.ink-bar [data-tool="pen"]')
    await waitFor(client, `!!document.querySelector('.pdf-ink.drawing.pen')`, { label: 'the pen to be in hand' })
  }

  /** The strokes on screen: which page, and where on it as fractions of the page. */
  const strokesShown = `(() => [...document.querySelectorAll('.pdf-ink path[data-stroke]')].map((path) => {
    const page = path.closest('.pdf-page').getBoundingClientRect()
    const box = path.getBoundingClientRect()
    return {
      id: path.dataset.stroke,
      page: Number(path.closest('.pdf-page').dataset.page),
      left: (box.left - page.left) / page.width,
      top: (box.top - page.top) / page.height,
      right: (box.right - page.left) / page.width,
      bottom: (box.bottom - page.top) / page.height,
    }
  }))()`

  /** Press, move and lift on a page, as a mouse, a pen or a finger would. */
  const stroke = (page, points, pointerType = 'mouse') =>
    script(
      client,
      `const [page, points, pointerType] = arguments
       const node = document.querySelector('.pdf-page[data-page="' + page + '"]')
       const layer = node.querySelector('.pdf-ink')
       const box = node.getBoundingClientRect()
       const fire = (name, [x, y], buttons) => layer.dispatchEvent(new PointerEvent(name, {
         bubbles: true, cancelable: true, view: window, pointerId: 5, pointerType, isPrimary: true,
         button: name === 'pointermove' ? -1 : 0, buttons,
         clientX: box.left + x * box.width, clientY: box.top + y * box.height,
       }))
       fire('pointerdown', points[0], 1)
       for (const point of points.slice(1)) fire('pointermove', point, 1)
       fire('pointerup', points[points.length - 1], 0)`,
      [page, points, pointerType],
    )

  /** What the server holds for the paper on screen: the ids of its strokes. */
  const strokesSaved = `(() => {
    const href = document.querySelector('[data-action="download-pdf"]').getAttribute('href')
    const request = new XMLHttpRequest()
    request.open('GET', href.split('/pdf?')[0] + '/ink', false)
    request.setRequestHeader('x-litmark-token', document.querySelector('meta[name="litmark-token"]').content)
    request.send()
    return request.status === 200 ? JSON.parse(request.responseText).strokes.map((s) => s.id) : null
  })()`

  test('ink: the pen draws where it is put, stays there at any zoom, and is there after a reload', async () => {
    await showPaper()
    await takeUpThePen()
    const page = await script(
      client,
      `return Number(document.querySelector('.pdf-ink.drawing').closest('.pdf-page').dataset.page)`,
    )
    const before = (await script(client, `return ${strokesShown}`)).map((item) => item.id)

    // A finger does not draw: it is left to scroll the paper.
    await stroke(page, [[0.2, 0.6], [0.5, 0.62], [0.8, 0.6]], 'touch')
    assert.deepEqual(
      (await script(client, `return ${strokesShown}`)).map((item) => item.id),
      before,
      'a touch left ink on the page',
    )

    await stroke(page, [[0.25, 0.3], [0.45, 0.34], [0.65, 0.3]])
    const drawn = await waitFor(
      client,
      `(() => ${strokesShown}.find((item) => !${JSON.stringify(before)}.includes(item.id)) ?? null)()`,
      { timeoutMs: 5000, label: 'the stroke to appear on the page' },
    )
    assert.equal(drawn.page, page)
    const near = (a, b) => Math.abs(a - b) < 0.012
    assert.ok(
      near(drawn.left, 0.25) && near(drawn.right, 0.65) && near(drawn.top, 0.3) && near(drawn.bottom, 0.34),
      `the stroke is not where it was drawn: ${JSON.stringify(drawn)}`,
    )

    // Kept as fractions of the page, so zooming moves the page and the ink together.
    const shown = `(() => ${strokesShown}.find((item) => item.id === ${JSON.stringify(drawn.id)}) ?? null)()`
    const same = (a, b) =>
      ['left', 'top', 'right', 'bottom'].every((side) => Math.abs(a[side] - b[side]) < 0.005)
    for (const zoom of [1, 2]) {
      const width = await script(client, `return document.querySelector('.pdf-page').getBoundingClientRect().width`)
      await click(client, '.pdf-controls button[title="Zoom in"]')
      await waitFor(
        client,
        `document.querySelector('.pdf-page').getBoundingClientRect().width > ${width + 1}`,
        { timeoutMs: 15000, label: 'the page to grow after zooming in' },
      )
      const zoomed = await waitFor(client, shown, { label: 'the stroke after zooming' })
      assert.ok(same(zoomed, drawn), `the stroke moved at zoom step ${zoom}: ${JSON.stringify(zoomed)}`)
    }
    await click(client, '.pdf-controls .fit')

    await waitFor(client, `(${strokesSaved} ?? []).includes(${JSON.stringify(drawn.id)})`, {
      timeoutMs: 8000,
      label: 'the stroke to reach the server',
    })
    const path = await script(client, `return window.location.pathname`)
    // Long enough for the session to have told the server what is on screen.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    await navigate(client, new URL(path, BASE_URL).href)
    const reloaded = await waitFor(client, shown, {
      timeoutMs: 30000,
      label: 'the stroke to be on the page after a reload',
    })
    assert.ok(same(reloaded, drawn), `the stroke moved over a reload: ${JSON.stringify(reloaded)}`)
    // And with the pen away it is only a picture: the page under it is as it was.
    assert.equal(
      await script(client, `return getComputedStyle(document.querySelector('.pdf-ink')).pointerEvents`),
      'none',
    )

    // Rubbed out again, so the project is left as it was found; undo and redo on the way.
    await takeUpThePen()
    await click(client, '.ink-bar [data-tool="eraser"]')
    await waitFor(client, `!!document.querySelector('.pdf-ink.drawing.eraser')`, { label: 'the eraser to be in hand' })
    await stroke(page, [[0.45, 0.25], [0.45, 0.4]])
    await waitFor(client, `!${shown}`, { timeoutMs: 5000, label: 'the eraser to rub the stroke out' })
    await click(client, '[data-action="ink-undo"]')
    await waitFor(client, shown, { timeoutMs: 5000, label: 'undo to bring the stroke back' })
    await click(client, '[data-action="ink-redo"]')
    await waitFor(client, `!${shown}`, { timeoutMs: 5000, label: 'redo to rub it out again' })
    await waitFor(client, `!(${strokesSaved} ?? ['?']).includes(${JSON.stringify(drawn.id)})`, {
      timeoutMs: 8000,
      label: 'the rubbing-out to reach the server',
    })
  })

  /**
   * A real press, drag and release along a line of the paper, through the
   * browser's own handling of them: what starts a selection, and what the ✦
   * listens for. False when no line of text is in view to drag along.
   */
  const dragAcross = async (selector) => {
    const line = await script(
      client,
      `const view = document.querySelector('.pdf-scroll').getBoundingClientRect()
       // A line wholly in view, and really what is under the pointer at both
       // ends of the drag: not one that reaches under the edge of the panel,
       // nor one under a mark, which takes the press for itself.
       const onPage = (x, y) => {
         const under = document.elementFromPoint(x, y)
         return !!under?.closest('.pdf-page') && !under.closest('.pdf-highlight')
       }
       const span = [...document.querySelectorAll(arguments[0])].find((node) => {
         const box = node.getBoundingClientRect()
         const y = box.top + box.height / 2
         return (
           node.textContent.trim().length > 20 &&
           box.width > 60 && box.width > box.height * 4 &&
           box.top > view.top + 10 && box.bottom < view.bottom - 10 &&
           box.left > view.left + 4 && box.right < view.right - 20 &&
           onPage(box.left + 4, y) && onPage(box.right - 4, y)
         )
       })
       if (!span) return null
       const box = span.getBoundingClientRect()
       return { from: Math.round(box.left + 4), to: Math.round(box.right - 4), y: Math.round(box.top + box.height / 2) }`,
      [selector],
    )
    if (!line) return false
    await client.command('WebDriver:PerformActions', {
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', duration: 0, x: line.from, y: line.y },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerMove', duration: 60, x: Math.round((line.from + line.to) / 2), y: line.y },
            { type: 'pointerMove', duration: 60, x: line.to, y: line.y },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    })
    await client.command('WebDriver:ReleaseActions', {})
    await new Promise((resolve) => setTimeout(resolve, 400))
    return true
  }

  test('ink: the rectangle and the lasso mark a piece of the page off, and it is copied as a picture', async () => {
    await showPaper()
    await takeUpThePen()
    const page = await script(
      client,
      `return Number(document.querySelector('.pdf-ink.drawing').closest('.pdf-page').dataset.page)`,
    )
    /** The piece marked off: where its outline is, as fractions of its page. */
    const marked = `(() => {
      const path = document.querySelector('.pdf-ink svg.snip path.marked')
      if (!path) return null
      const page = path.closest('.pdf-page').getBoundingClientRect()
      const box = path.getBoundingClientRect()
      return {
        page: Number(path.closest('.pdf-page').dataset.page),
        left: (box.left - page.left) / page.width,
        top: (box.top - page.top) / page.height,
        right: (box.right - page.left) / page.width,
        bottom: (box.bottom - page.top) / page.height,
      }
    })()`
    const near = (a, b) => Math.abs(a - b) < 0.012
    const strokesBefore = (await script(client, `return ${strokesShown}`)).length

    await click(client, '.ink-bar [data-tool="rect"]')
    await waitFor(client, `!!document.querySelector('.pdf-ink.drawing.rect')`, { label: 'the rectangle to be in hand' })

    // A finger marks nothing off, as it draws nothing.
    await stroke(page, [[0.2, 0.2], [0.6, 0.4]], 'touch')
    assert.equal(await script(client, `return ${marked}`), null, 'a touch marked a piece off')

    // Dragged from the bottom-right corner: a rectangle all the same.
    await stroke(page, [[0.6, 0.4], [0.4, 0.3], [0.2, 0.2]])
    const piece = await waitFor(client, marked, { timeoutMs: 5000, label: 'the piece to be marked off' })
    assert.equal(piece.page, page)
    assert.ok(
      near(piece.left, 0.2) && near(piece.top, 0.2) && near(piece.right, 0.6) && near(piece.bottom, 0.4),
      `the rectangle is not where it was dragged: ${JSON.stringify(piece)}`,
    )
    assert.equal(
      (await script(client, `return ${strokesShown}`)).length,
      strokesBefore,
      'marking a piece off left ink on the page',
    )

    // Copied where the browser lends its clipboard; shown by itself, to be
    // saved, where it does not. A picture either way.
    await click(client, '[data-action="snip-copy"]')
    const outcome = await waitFor(
      client,
      `(() => {
        const said = document.querySelector('.snip-actions .said')?.textContent ?? ''
        const picture = document.querySelector('body > .snip-sheet .snip-picture')
        if (said === 'Copied') return { copied: true }
        if (picture && picture.complete && picture.naturalWidth > 0) {
          const page = document.querySelector('.pdf-ink svg.snip').closest('.pdf-page').getBoundingClientRect()
          return {
            copied: false,
            said: picture.closest('.snip-card').textContent,
            shape: picture.naturalWidth / picture.naturalHeight,
            asked: (0.4 * page.width) / (0.2 * page.height),
            width: picture.naturalWidth,
          }
        }
        return null
      })()`,
      { timeoutMs: 20000, label: 'the piece to be copied, or shown to be' },
    )
    if (!outcome.copied) {
      assert.match(outcome.said, /not served over HTTPS/)
      assert.ok(Math.abs(outcome.shape / outcome.asked - 1) < 0.02, `the picture is not the piece's shape: ${JSON.stringify(outcome)}`)
      assert.ok(outcome.width >= 800, `the picture is no sharper than the screen: ${outcome.width}px wide`)
      await click(client, '[data-action="snip-sheet-close"]')
      await waitFor(client, `!document.querySelector('.snip-sheet')`, { label: 'the picture to be put away' })
    }

    // Escape lets go of the piece, and leaves the pen out.
    await script(client, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await waitFor(client, `${marked} === null`, { label: 'the piece to be let go of' })
    assert.ok(await script(client, `return !!document.querySelector('.pdf.inking')`), 'Escape put the pen away with a piece marked off')

    // The lasso: what the line goes round, wherever it wanders.
    await click(client, '.ink-bar [data-tool="lasso"]')
    await waitFor(client, `!!document.querySelector('.pdf-ink.drawing.lasso')`, { label: 'the lasso to be in hand' })
    await stroke(page, [[0.3, 0.5], [0.5, 0.45], [0.7, 0.55], [0.6, 0.7], [0.35, 0.65]])
    const looped = await waitFor(client, marked, { timeoutMs: 5000, label: 'the lasso to mark a piece off' })
    assert.ok(
      near(looped.left, 0.3) && near(looped.top, 0.45) && near(looped.right, 0.7) && near(looped.bottom, 0.7),
      `the lasso is not where it was drawn: ${JSON.stringify(looped)}`,
    )
    assert.ok(await script(client, `return !!document.querySelector('[data-action="snip-save"]')`))

    // Taking up something that draws lets go of it.
    await click(client, '.ink-bar [data-tool="pen"]')
    await waitFor(client, `${marked} === null`, { label: 'the piece to go with the lasso' })
    await script(client, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  })

  test('ink: a page is turned on its side with everything on it, and is drawn on where the pen is put', async () => {
    await showPaper()
    await takeUpThePen()
    // The page the button turns: the one most in view, which it names.
    const page = await script(
      client,
      `return Number(/page (\\d+)/.exec(document.querySelector('[data-action="turn-page"]').title)[1])`,
    )
    const boxOf = `(() => {
      const box = document.querySelector('.pdf-page[data-page="${page}"]').getBoundingClientRect()
      return { width: box.width, height: box.height }
    })()`
    const turnOf = `(() => {
      const sheet = document.querySelector('.pdf-page[data-page="${page}"] .pdf-sheet')
      return (/rotate\\((\\d+)deg\\)/.exec(sheet.style.transform) ?? [0, 0])[1] | 0
    })()`
    /** What the server holds for the paper: its pages' turns, and its strokes. */
    const kept = `(() => {
      const href = document.querySelector('[data-action="download-pdf"]').getAttribute('href')
      const request = new XMLHttpRequest()
      request.open('GET', href.split('/pdf?')[0] + '/ink', false)
      request.setRequestHeader('x-litmark-token', document.querySelector('meta[name="litmark-token"]').content)
      request.send()
      return request.status === 200 ? JSON.parse(request.responseText) : null
    })()`
    const upright = await script(client, `return ${boxOf}`)
    assert.equal(await script(client, `return ${turnOf}`), 0, 'the page was turned before the test began')
    const before = (await script(client, `return ${strokesShown}`)).map((item) => item.id)

    await click(client, '[data-action="turn-page"]')
    await waitFor(client, `${turnOf} === 90`, { label: 'the page to be turned a quarter' })
    // On its side it is as wide as it was, and so less tall: it stays in the column.
    const turned = await script(client, `return ${boxOf}`)
    assert.ok(Math.abs(turned.width - upright.width) <= 2, `turned, the page is another width: ${JSON.stringify(turned)}`)
    assert.ok(
      Math.abs(turned.height / turned.width - upright.width / upright.height) < 0.02,
      `turned, the page is not the shape of the page on its side: ${JSON.stringify(turned)}`,
    )
    await waitFor(client, `!!document.querySelector('.pdf-page[data-page="${page}"] canvas')`, {
      timeoutMs: 20000,
      label: 'the turned page to be drawn',
    })

    // The pen draws where it is put on the page as it is shown…
    await stroke(page, [[0.2, 0.3], [0.4, 0.3], [0.6, 0.3]])
    const drawn = await waitFor(
      client,
      `(() => ${strokesShown}.find((item) => !${JSON.stringify(before)}.includes(item.id)) ?? null)()`,
      { timeoutMs: 5000, label: 'the stroke to appear on the turned page' },
    )
    const near = (a, b) => Math.abs(a - b) < 0.012
    assert.ok(
      near(drawn.left, 0.2) && near(drawn.right, 0.6) && near(drawn.top, 0.3) && near(drawn.bottom, 0.3),
      `the stroke is not where it was drawn on the turned page: ${JSON.stringify(drawn)}`,
    )
    // …and is kept in the coordinates of the page as the PDF has it, with the turn beside it.
    const saved = await waitFor(
      client,
      `(() => { const ink = ${kept}; return ink && ink.rotations[${page}] === 90 && ink.strokes.some((s) => s.id === ${JSON.stringify(drawn.id)}) ? ink : null })()`,
      { timeoutMs: 10000, label: 'the turn and the stroke to be saved' },
    )
    const points = saved.strokes.find((item) => item.id === drawn.id).points
    assert.ok(
      near(points[0][0], 0.3) && near(points[0][1], 0.8) && near(points.at(-1)[0], 0.3) && near(points.at(-1)[1], 0.4),
      `the stroke is not kept in the upright page's coordinates: ${JSON.stringify(points)}`,
    )

    // What is offered for a piece marked off is upright on a page that is not.
    await click(client, '.ink-bar [data-tool="rect"]')
    await stroke(page, [[0.1, 0.2], [0.4, 0.3], [0.7, 0.45]])
    const bar = await waitFor(
      client,
      `(() => {
        const bar = document.querySelector('.snip-actions')?.getBoundingClientRect()
        if (!bar) return null
        const page = document.querySelector('.pdf-page[data-page="${page}"]').getBoundingClientRect()
        return { right: (bar.right - page.left) / page.width, top: (bar.top - page.top) / page.height, wide: bar.width > bar.height }
      })()`,
      { timeoutMs: 5000, label: 'the piece to be marked off on the turned page' },
    )
    assert.ok(bar.wide && near(bar.right, 0.7) && bar.top > 0.45, `not under the piece's corner, upright: ${JSON.stringify(bar)}`)
    await script(client, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)

    // A second press is for the same page, though the next one may now be more in view.
    await click(client, '[data-action="turn-page"]')
    await waitFor(client, `${turnOf} === 180`, { label: 'the same page to be turned again' })

    // After a reload the page is as it was left.
    await waitFor(client, `(() => { const ink = ${kept}; return !!ink && ink.rotations[${page}] === 180 })()`, {
      timeoutMs: 10000,
      label: 'the second turn to be saved',
    })
    await navigate(client, await script(client, `return window.location.href`))
    await waitFor(client, `!!document.querySelector('.pdf-page[data-page="${page}"] .pdf-sheet')`, {
      timeoutMs: 30000,
      label: 'the paper to be open again',
    })
    await waitFor(client, `${turnOf} === 180`, { timeoutMs: 15000, label: 'the page to be turned as it was left' })

    // Upright again, and the stroke rubbed out: the paper as the test found it.
    await takeUpThePen()
    await click(client, '[data-action="turn-page"]')
    await waitFor(client, `${turnOf} === 270`, { label: 'a third quarter' })
    await click(client, '[data-action="turn-page"]')
    await waitFor(client, `${turnOf} === 0`, { label: 'the page to be upright again' })
    const back = await script(client, `return ${boxOf}`)
    assert.ok(Math.abs(back.height - upright.height) <= 2, 'upright again, the page is another size')
    await waitFor(client, `(() => { const ink = ${kept}; return !!ink && Object.keys(ink.rotations).length === 0 })()`, {
      timeoutMs: 10000,
      label: 'no page to be kept as turned',
    })
    await script(client, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  })

  test('ink: several pages are picked out in the overview and turned together', async (t) => {
    await showPaper()
    const pages = await script(client, `return document.querySelectorAll('.pdf-scroll .pdf-page').length`)
    if (pages < 2) {
      t.skip('the paper has one page')
      return
    }
    await waitFor(client, `!document.querySelector('[data-action="ink"]').disabled`, {
      label: 'the ink on the paper to be read',
    })
    const turnsShown = `(() => Object.fromEntries([...document.querySelectorAll('.pdf-overview .pdf-thumb')].slice(0, 3).map((thumb) => [thumb.dataset.page, Number(thumb.dataset.turn)])))()`
    const sheetTurn = (page) => `(() => {
      const sheet = document.querySelector('.pdf-scroll .pdf-page[data-page="${page}"] .pdf-sheet')
      return (/rotate\\((\\d+)deg\\)/.exec(sheet.style.transform) ?? [0, 0])[1] | 0
    })()`

    await click(client, '[data-action="overview"]')
    await waitFor(client, `!!document.querySelector('.pdf-overview .pdf-thumb')`, { label: 'the overview' })
    assert.deepEqual(await script(client, `return ${turnsShown}`), { 1: 0, 2: 0, ...(pages > 2 ? { 3: 0 } : {}) })

    // Picking pages out: a press on a page no longer goes to it.
    await click(client, '[data-action="overview-select"]')
    assert.ok(await script(client, `return document.querySelector('[data-action="overview-turn"]').disabled`))
    await click(client, '.pdf-overview .pdf-thumb:not(.blank)[data-page="1"]')
    await click(client, '.pdf-overview .pdf-thumb:not(.blank)[data-page="2"]')
    assert.ok(await script(client, `return !!document.querySelector('.pdf-overview')`), 'a press on a page left the overview')
    assert.equal(await script(client, `return document.querySelectorAll('.pdf-overview .pdf-thumb.picked').length`), 2)

    await click(client, '[data-action="overview-turn"]')
    await waitFor(
      client,
      `(() => { const shown = ${turnsShown}; return shown[1] === 90 && shown[2] === 90 })()`,
      { label: 'both pages to be turned in the overview' },
    )
    // A small page on its side is as wide as the others.
    const widths = await script(
      client,
      `return [...document.querySelectorAll('.pdf-overview .pdf-thumb-page')].slice(0, 2).map((node) => Math.round(node.getBoundingClientRect().width))`,
    )
    assert.ok(Math.abs(widths[0] - widths[1]) <= 1, `turned, the small pages are not one width: ${widths}`)
    if (pages > 2) assert.equal((await script(client, `return ${turnsShown}`))[3], 0, 'a page not picked out was turned')

    // Escape leaves the picking, and the overview stays; again, and it is put away.
    await script(client, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await waitFor(client, `!!document.querySelector('[data-action="overview-select"]')`, { label: 'the picking to be left' })
    assert.ok(await script(client, `return !!document.querySelector('.pdf-overview')`))
    await script(client, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await waitFor(client, `!document.querySelector('.pdf-overview')`, { label: 'the overview to be put away' })

    // The pages themselves are turned.
    assert.equal(await script(client, `return ${sheetTurn(1)}`), 90)
    assert.equal(await script(client, `return ${sheetTurn(2)}`), 90)

    // Three more quarters, and the paper is as the test found it.
    await click(client, '[data-action="overview"]')
    await click(client, '[data-action="overview-select"]')
    await click(client, '.pdf-overview .pdf-thumb:not(.blank)[data-page="1"]')
    await click(client, '.pdf-overview .pdf-thumb:not(.blank)[data-page="2"]')
    for (const turn of [180, 270, 0]) {
      await click(client, '[data-action="overview-turn"]')
      await waitFor(
        client,
        `(() => { const shown = ${turnsShown}; return shown[1] === ${turn} && shown[2] === ${turn} })()`,
        { label: `the pages to be turned to ${turn}` },
      )
    }
    await click(client, '[data-action="overview-done"]')
    await script(client, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await waitFor(client, `!document.querySelector('.pdf-overview')`, { label: 'the overview to be put away' })
  })

  test('ink: a blank page is added to write on, and a page is taken out and brought back', async (t) => {
    await showPaper()
    const pages = await script(client, `return document.querySelectorAll('.pdf-scroll .pdf-page:not(.blank)').length`)
    if (pages < 2) {
      t.skip('the paper has one page')
      return
    }
    await waitFor(client, `!document.querySelector('[data-action="ink"]').disabled`, {
      label: 'the ink on the paper to be read',
    })
    /** What the server holds for the paper. */
    const kept = `(() => {
      const href = document.querySelector('[data-action="download-pdf"]').getAttribute('href')
      const request = new XMLHttpRequest()
      request.open('GET', href.split('/pdf?')[0] + '/ink', false)
      request.setRequestHeader('x-litmark-token', document.querySelector('meta[name="litmark-token"]').content)
      request.send()
      return request.status === 200 ? JSON.parse(request.responseText) : null
    })()`
    /** The pages of the paper as it is read, in order: each by what it is called. */
    const read = `(() => [...document.querySelectorAll('.pdf-scroll .pdf-page')].map((node) => node.dataset.label ?? node.dataset.page))()`
    /** The small pages, in order, and which are taken out. */
    const small = `(() => [...document.querySelectorAll('.pdf-overview .pdf-thumb')].map((node) => node.dataset.leaf + (node.classList.contains('hidden') ? '-' : '')))()`
    const numbers = Array.from({ length: pages }, (_unused, index) => String(index + 1))
    assert.deepEqual(await script(client, `return ${read}`), numbers, 'the paper was not as its PDF before the test began')
    const escape = `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`

    // A blank page after page 1: it is called 1a, and the pages keep their numbers.
    await click(client, '[data-action="overview"]')
    await waitFor(client, `!!document.querySelector('.pdf-overview .pdf-thumb')`, { label: 'the overview' })
    await click(client, '[data-action="overview-select"]')
    await click(client, '.pdf-overview .pdf-thumb:not(.blank)[data-page="1"]')
    await click(client, '[data-action="overview-blank"]')
    await waitFor(client, `${small}.join() === ${JSON.stringify(['1', '1a', ...numbers.slice(1)].join())}`, {
      label: 'the blank page among the small pages',
    })
    await script(client, escape)
    await script(client, escape)
    await waitFor(client, `!document.querySelector('.pdf-overview')`, { label: 'the overview to be put away' })
    assert.deepEqual(await script(client, `return ${read}`), ['1', '1a', ...numbers.slice(1)])
    const sheet = await script(client, `return document.querySelector('.pdf-scroll .pdf-page.blank').dataset.sheet`)
    // The size of the page it comes after.
    const sizes = await script(
      client,
      `return ['.pdf-page[data-page="1"]', '.pdf-page.blank'].map((sel) => { const b = document.querySelector('.pdf-scroll ' + sel).getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)] })`,
    )
    assert.deepEqual(sizes[1], sizes[0], 'the blank page is not the size of the page before it')

    // It is written on like any page, and what is written names it.
    await takeUpThePen()
    await script(
      client,
      `const layer = document.querySelector('.pdf-scroll .pdf-page.blank .pdf-ink')
       layer.scrollIntoView({ block: 'center' })
       const box = layer.getBoundingClientRect()
       const fire = (name, [x, y], buttons) => layer.dispatchEvent(new PointerEvent(name, {
         bubbles: true, cancelable: true, view: window, pointerId: 5, pointerType: 'mouse', isPrimary: true,
         button: name === 'pointermove' ? -1 : 0, buttons,
         clientX: box.left + x * box.width, clientY: box.top + y * box.height,
       }))
       fire('pointerdown', [0.2, 0.2], 1); fire('pointermove', [0.4, 0.25], 1); fire('pointermove', [0.6, 0.2], 1); fire('pointerup', [0.6, 0.2], 0)`,
    )
    await waitFor(client, `!!document.querySelector('.pdf-scroll .pdf-page.blank .pdf-ink path[data-stroke]')`, {
      timeoutMs: 5000,
      label: 'the stroke on the blank page',
    })
    const saved = await waitFor(
      client,
      `(() => { const ink = ${kept}; return ink && ink.strokes.some((s) => s.sheet === ${JSON.stringify(sheet)}) ? ink : null })()`,
      { timeoutMs: 10000, label: 'the blank page and its stroke to be saved' },
    )
    assert.deepEqual(saved.inserted, [{ id: sheet, after: 1 }])
    await script(client, escape)

    // Page 2 taken out: not among the pages read, still among the small ones, faint.
    await click(client, '[data-action="overview"]')
    await click(client, '[data-action="overview-select"]')
    await click(client, '.pdf-overview .pdf-thumb:not(.blank)[data-page="2"]')
    await click(client, '[data-action="overview-delete"]')
    await waitFor(client, `${small}.includes('2-')`, { label: 'page 2 to be taken out' })
    assert.deepEqual(await script(client, `return ${read}`), ['1', '1a', ...numbers.slice(2)])
    await waitFor(client, `(() => { const ink = ${kept}; return !!ink && ink.hidden.join() === '2' })()`, {
      timeoutMs: 10000,
      label: 'the page taken out to be saved',
    })
    // Picked out alone, a page taken out is offered to be brought back.
    await click(client, '[data-action="overview-restore"]')
    await waitFor(client, `!${small}.includes('2-')`, { label: 'page 2 to be brought back' })
    assert.deepEqual(await script(client, `return ${read}`), ['1', '1a', ...numbers.slice(1)])

    // One page needs no picking out: without Select the buttons are for the page being read.
    await click(client, '[data-action="overview-done"]')
    const reading = await script(client, `return document.querySelector('.pdf-overview .pdf-thumb.current').dataset.leaf`)
    assert.match(reading, /^[0-9]+$/, 'the page being read is not marked among the small pages')
    assert.equal(await script(client, `return document.querySelector('.pdf-overview-bar .count').textContent`), 'Page ' + reading)
    await click(client, '[data-action="overview-delete"]')
    await waitFor(client, `${small}.includes(${JSON.stringify(reading + '-')})`, { label: 'the page being read to be taken out' })
    await click(client, '[data-action="overview-restore"]')
    await waitFor(client, `!${small}.includes(${JSON.stringify(reading + '-')})`, { label: 'the page being read to be brought back' })
    // The new one comes next to the page, before any already after it.
    const blanks = `document.querySelectorAll('.pdf-overview .pdf-thumb.blank').length`
    await click(client, '[data-action="overview-blank"]')
    await waitFor(client, `${blanks} === 2`, { label: 'a blank page after the page being read' })
    const turnOfReading = `document.querySelector('.pdf-overview .pdf-thumb[data-leaf="' + ${JSON.stringify(reading)} + '"]').dataset.turn`
    await click(client, '[data-action="overview-turn"]')
    await waitFor(client, `${turnOfReading} === '90'`, { label: 'the page being read to be turned' })
    for (let quarter = 0; quarter < 3; quarter += 1) await click(client, '[data-action="overview-turn"]')
    await waitFor(client, `${turnOfReading} === '0'`, { label: 'the page being read to be upright again' })
    // The empty blank page, picked out and taken out, is gone for good.
    await click(client, '[data-action="overview-select"]')
    await click(client, `.pdf-overview .pdf-thumb.blank[data-leaf="${reading}a"]`)
    await click(client, '[data-action="overview-delete"]')
    await waitFor(client, `${blanks} === 1 && !${small}.join().includes('-')`, {
      label: 'the empty blank page to be gone',
    })

    // The blank page, written on, is taken out the same way: kept, to be brought back.
    await click(client, '.pdf-overview .pdf-thumb.blank')
    await click(client, '[data-action="overview-delete"]')
    await waitFor(client, `${small}.includes('1a-')`, { label: 'the blank page to be taken out' })
    assert.deepEqual(await script(client, `return ${read}`), numbers)
    await script(client, escape)
    await script(client, escape)
    await waitFor(client, `!document.querySelector('.pdf-overview')`, { label: 'the overview to be put away' })
    const left = await waitFor(
      client,
      `(() => { const ink = ${kept}; return ink && ink.hidden.join() === ${JSON.stringify(sheet)} ? ink : null })()`,
      { timeoutMs: 10000, label: 'the blank page taken out to be saved' },
    )
    assert.deepEqual(left.hidden, [sheet])
    assert.ok(left.strokes.some((item) => item.sheet === sheet), 'what was written on the blank page went with it')
  })

  test('ink: drawing selects no text and offers nothing for it; with the pen away, text is selected through the ink', async () => {
    await showPaper()
    const seen = `(() => ({
      selected: String(window.getSelection()).trim().length,
      offered: !!document.querySelector('.passage-offer'),
      strokes: document.querySelectorAll('.pdf-ink path[data-stroke]').length,
    }))()`

    // With the pen away, the drag is a selection, and something is offered for it.
    if (await script(client, `return !!document.querySelector('.pdf.inking')`)) {
      await click(client, '[data-action="ink"]')
    }
    await waitFor(client, `!!document.querySelector('.pdf-text-layer span')`, { label: 'the text of a page' })
    if (!(await dragAcross('.pdf-text-layer span'))) return // a paper with no text in view
    const reading = await script(client, `return ${seen}`)
    assert.ok(reading.selected > 0, `a drag over the text selected nothing: ${JSON.stringify(reading)}`)

    // Taking up the pen lets go of the passage, and of what was offered for it.
    await takeUpThePen()
    const taken = await script(client, `return ${seen}`)
    assert.deepEqual([taken.selected, taken.offered], [0, false], JSON.stringify(taken))

    // The same drag now draws. Nothing is selected, nothing is offered.
    await dragAcross('.pdf-text-layer span')
    const drawing = await script(client, `return ${seen}`)
    assert.equal(drawing.strokes, reading.strokes + 1, `the drag drew no stroke: ${JSON.stringify(drawing)}`)
    assert.deepEqual([drawing.selected, drawing.offered], [0, false], JSON.stringify(drawing))

    // Taken back, and the pen put away: the viewer is as it was.
    await click(client, '[data-action="ink-undo"]')
    await waitFor(client, `${seen}.strokes === ${reading.strokes}`, { label: 'the stroke to be undone' })
    await click(client, '[data-action="ink"]')
    await waitFor(client, `!document.querySelector('.ink-bar')`, { label: 'the pen to be away' })
    await new Promise((resolve) => setTimeout(resolve, 1200))
  })

  test('a passage of the paper is marked, and commented on in its summary, from where it is selected', async (t) => {
    await showPaper()
    if (await script(client, `return !!document.querySelector('.pdf.inking')`)) {
      await click(client, '[data-action="ink"]')
    }
    await waitFor(client, `!!document.querySelector('.pdf-text-layer span')`, { label: 'the text of a page' })
    await waitFor(client, `!document.querySelector('[data-action="ink"]').disabled`, {
      label: 'the ink on the paper to be read',
    })
    if (!(await dragAcross('.pdf-text-layer span'))) {
      t.skip('needs a paper with a line of text in view')
      return
    }
    await waitFor(client, `!!document.querySelector('.passage-offer [data-action="comment"]')`, {
      label: 'what can be done with the passage',
    })
    // Asked about, commented on, marked: and no longer cited from here.
    const offered = await script(
      client,
      `return [...document.querySelectorAll('.passage-offer button')].map((b) => b.dataset.action)`,
    )
    assert.deepEqual(
      offered.filter((action) => action !== 'ask-about'),
      ['comment', 'highlight'],
      JSON.stringify(offered),
    )

    // Highlight: the passage is marked where it is, and is no longer selected.
    const marksShown = `document.querySelectorAll('.pdf-ink path.text-mark[data-stroke]').length`
    const before = await script(client, `return ${marksShown}`)
    await click(client, '.passage-offer [data-action="highlight"]')
    await waitFor(client, `${marksShown} === ${before + 1}`, { label: 'the passage to be marked' })
    const marked = await script(
      client,
      `const paths = document.querySelectorAll('.pdf-ink path.text-mark[data-stroke]')
       const path = paths[paths.length - 1]
       const box = path.getBoundingClientRect()
       return {
         selected: String(window.getSelection()).trim().length,
         offered: !!document.querySelector('.passage-offer'),
         under: [...document.querySelectorAll('.pdf-text-layer span')].some((span) => {
           const text = span.getBoundingClientRect()
           const y = text.top + text.height / 2
           return span.textContent.trim() && y > box.top && y < box.bottom &&
             text.left < box.right && text.right > box.left
         }),
       }`,
    )
    assert.deepEqual(marked, { selected: 0, offered: false, under: true }, JSON.stringify(marked))
    // Taken back, with the pen's own undo: the paper is left as it was found.
    await takeUpThePen()
    await click(client, '[data-action="ink-undo"]')
    await waitFor(client, `${marksShown} === ${before}`, { label: 'the mark to be undone' })
    await click(client, '[data-action="ink"]')
    await waitFor(client, `!document.querySelector('.ink-bar')`, { label: 'the pen to be away' })

    // Comment: what is said of the passage is kept in the paper's summary.
    const summaryOf = `(() => {
      const href = document.querySelector('[data-action="download-pdf"]').getAttribute('href')
      const request = new XMLHttpRequest()
      request.open('GET', href.split('/pdf?')[0] + '/summary', false)
      request.setRequestHeader('x-litmark-token', document.querySelector('meta[name="litmark-token"]').content)
      request.send()
      return JSON.parse(request.responseText)
    })()`
    const summary = await script(client, `return ${summaryOf}`)
    // The same line each time this is run, selected whether or not it is under
    // a mark by now: a passage has one reference, so nothing piles up on it.
    await script(
      client,
      `const span = [...document.querySelectorAll('.pdf-text-layer span')].find(
         (node) => node.textContent.trim().length > 20 && node.firstChild?.nodeType === Node.TEXT_NODE,
       )
       const text = span.firstChild
       window.getSelection().setBaseAndExtent(text, 0, text, text.data.length)
       span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, view: window }))`,
    )
    await waitFor(client, `!!document.querySelector('.passage-offer [data-action="comment"]')`, {
      label: 'the passage to be offered',
    })
    await click(client, '.passage-offer [data-action="comment"]')
    await waitFor(client, `document.activeElement?.matches('.ask-box[data-kind="comment"] textarea')`, {
      label: 'the box for the comment, ready to be typed in',
    })
    const said = `said-of-the-passage-${Date.now()}`
    await script(
      client,
      `const box = document.querySelector('.ask-box textarea')
       const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
       set.call(box, arguments[0])
       box.dispatchEvent(new Event('input', { bubbles: true }))`,
      [said],
    )
    await waitFor(client, `!document.querySelector('.ask-box button[type="submit"]').disabled`, {
      label: 'the comment to be taken in',
    })
    await click(client, '.ask-box button[type="submit"]')
    await waitFor(client, `!document.querySelector('.ask-box')`, { label: 'the comment to be kept' })
    try {
      const after = await script(client, `return ${summaryOf}`)
      // The last item of the Comments section: the link to the passage, then the comment.
      const item = new RegExp(
        `## Comments\\n[\\s\\S]*\\n- \\[p\\. [^\\]]+\\]\\(source:(ref-[0-9a-z-]+)\\) ${said}\\n$`,
      ).exec(after.text)
      assert.ok(item, `the comment is not the last of the summary's comments:\n${after.text}`)
      assert.ok(after.text.startsWith((summary.text ?? '').trimEnd()), 'the summary itself was changed')
      // And the passage is marked on the page as the one just written on.
      await waitFor(
        client,
        `!!document.querySelector('.pdf-highlight.active[data-reference="${item[1]}"]')`,
        { label: 'the passage commented on to be marked' },
      )
    } finally {
      // The summary as it was. The reference to the passage stays, the same
      // one each time this is run.
      await script(
        client,
        `const href = document.querySelector('[data-action="download-pdf"]').getAttribute('href')
         const request = new XMLHttpRequest()
         const now = ${summaryOf}
         request.open('PUT', href.split('/pdf?')[0] + '/summary', false)
         request.setRequestHeader('x-litmark-token', document.querySelector('meta[name="litmark-token"]').content)
         request.setRequestHeader('content-type', 'application/json')
         request.send(JSON.stringify({ text: arguments[0], expected_revision: now.revision }))`,
        [summary.text ?? ''],
      )
    }
  })

  test('Ctrl-F over the paper finds a phrase through all of it; over the text, opens the text\'s own search', async (t) => {
    await showPaper()
    if (await script(client, `return !!document.querySelector('.pdf.inking')`)) {
      await click(client, '[data-action="ink"]')
    }
    await waitFor(client, `!!document.querySelector('.pdf-text-layer span')`, { label: 'the text of a page' })
    /** The pointer put over something, and Ctrl-F pressed: as a reader would. */
    const findOver = async (selector) => {
      const at = await script(
        client,
        `const box = document.querySelector(arguments[0]).getBoundingClientRect()
         return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }`,
        [selector],
      )
      await client.command('WebDriver:PerformActions', {
        actions: [
          {
            type: 'pointer',
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            actions: [{ type: 'pointerMove', duration: 0, x: at.x, y: at.y }],
          },
          {
            type: 'key',
            id: 'keys',
            actions: [
              { type: 'pause', duration: 50 },
              { type: 'keyDown', value: '' },
              { type: 'keyDown', value: 'f' },
              { type: 'keyUp', value: 'f' },
              { type: 'keyUp', value: '' },
            ],
          },
        ],
      })
      await client.command('WebDriver:ReleaseActions', {})
    }
    /** Typed into the box that has the keyboard, as the page hears typing. */
    const typeInto = (selector, value) =>
      script(
        client,
        `const box = document.querySelector(arguments[0])
         const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
         set.call(box, arguments[1])
         box.dispatchEvent(new Event('input', { bubbles: true }))`,
        [selector, value],
      )

    // Nothing is selected, and the keyboard is nowhere: what the pointer is over decides.
    await script(client, `window.getSelection().removeAllRanges(); document.activeElement?.blur()`)
    await findOver('.pdf-scroll')
    await waitFor(client, `document.activeElement?.matches('.find-bar input')`, {
      label: 'the line for finding in the paper, with the keyboard in it',
    })
    // A word the page has, typed in another case than it is written in.
    const word = await script(
      client,
      `const words = [...document.querySelectorAll('.pdf-text-layer span')]
         .flatMap((span) => span.textContent.split(/[^A-Za-z]+/))
         .filter((word) => word.length >= 6)
       return words[0] ?? null`,
    )
    if (!word) {
      t.skip('needs a paper with words on the page in view')
      return
    }
    await typeInto('.find-bar input', word.toUpperCase())
    await waitFor(client, `!!document.querySelector('.pdf-find.current')`, { label: 'the phrase to be found' })
    const found = await script(
      client,
      `const current = document.querySelector('.pdf-find.current').getBoundingClientRect()
       const view = document.querySelector('.pdf-scroll').getBoundingClientRect()
       // Under the place the view is at are the words that were looked for.
       const under = [...document.querySelectorAll('.pdf-text-layer span')].find((span) => {
         const box = span.getBoundingClientRect()
         const y = current.top + current.height / 2
         return y > box.top && y < box.bottom && box.left < current.right && box.right > current.left
       })
       return {
         says: document.querySelector('.find-says').textContent,
         places: document.querySelectorAll('.pdf-find').length,
         inView: current.top >= view.top && current.bottom <= view.bottom,
         under: under ? under.textContent.toLowerCase() : null,
       }`,
    )
    assert.match(found.says, /^1 of /, JSON.stringify(found))
    assert.ok(found.places >= 1 && found.inView, JSON.stringify(found))
    assert.ok(found.under?.includes(word.toLowerCase()), `the place marked is not over “${word}”: ${JSON.stringify(found)}`)

    await typeInto('.find-bar input', 'qqzzxxqq')
    await waitFor(client, `document.querySelector('.find-says')?.textContent === 'Not found'`, {
      label: 'a phrase that is not in the paper to be said not to be',
    })
    assert.equal(await script(client, `return document.querySelectorAll('.pdf-find').length`), 0)
    await click(client, '[data-action="find-close"]')
    await waitFor(client, `!document.querySelector('.find-bar')`, { label: 'the search to be put away' })

    // Over a text that is being read, the same key opens the editor's search of it.
    if (!(await script(client, `return !!document.querySelector('.editor[data-find] .cm-content')`))) return
    await script(client, `window.getSelection().removeAllRanges(); document.activeElement?.blur()`)
    await findOver('.editor-surface')
    await waitFor(client, `document.activeElement?.matches('.editor .cm-search input[name="search"]')`, {
      label: 'the search of the text, with the keyboard in it',
    })
    assert.equal(await script(client, `return !!document.querySelector('.find-bar')`), false)
    await click(client, '.editor .cm-search button[name="close"]')
    await waitFor(client, `!document.querySelector('.editor .cm-search')`, { label: 'the search of the text to be closed' })
  })

  test('ink: in a narrow panel the tools have a line of their own, and nothing in the bar is pushed out', async (t) => {
    await showPaper()
    const panel = await script(client, `return document.querySelector('.pdf').getBoundingClientRect().width`)
    if (panel < 350) {
      // Dragged narrower than the paper is ever opened at: the bar does not
      // fit there with or without the pen.
      t.skip(`the paper's panel is ${Math.round(panel)}px wide`)
      return
    }
    await takeUpThePen()
    const bars = await script(
      client,
      `return [...document.querySelectorAll('.pdf-bar')].map((bar) => {
         const edge = bar.getBoundingClientRect()
         return {
           width: Math.round(edge.width),
           out: [...bar.children].filter((node) => {
             const box = node.getBoundingClientRect()
             return box.width > 0 && (box.right > edge.right + 0.5 || box.left < edge.left - 0.5)
           }).map((node) => node.className || node.tagName),
         }
       })`,
    )
    assert.equal(bars.length, 2, 'the tools are not on a line of their own')
    for (const bar of bars) assert.deepEqual(bar.out, [], `pushed out of a ${bar.width}px bar`)
    for (const control of ['.pdf-controls .close', '[data-action="download-pdf"]', '[aria-label="Page number"]']) {
      assert.ok(
        await script(client, `const n = document.querySelector(arguments[0]); return !!n && n.getBoundingClientRect().width > 0`, [control]),
        `${control} is not on show`,
      )
    }
    await click(client, '[data-action="ink"]')
  })

  test('the lines at the top of the panes are one height, ruled off at one place', async (t) => {
    await showPaper()
    // Read, the text's bar is one line at any width: edited, in a narrow pane, it is two.
    if (await script(client, `return !!document.querySelector('.editor-bar .mode-tabs [data-mode="read"]')`)) {
      await click(client, '.editor-bar .mode-tabs [data-mode="read"]')
    }
    const seen = await script(
      client,
      `const edges = (node) => {
         const box = node.getBoundingClientRect()
         return { top: Math.round(box.top * 10) / 10, bottom: Math.round(box.bottom * 10) / 10 }
       }
       const lines = Object.entries({
         'the panel beside': '.body > .sidebar > .panel-head',
         'a folded panel': '.rail .rail-mark',
         'the text': '.main .editor-bar',
         'the paper': '.source .pdf-bar:not(.ink-bar)',
         'the chat': '.chat-head',
       }).flatMap(([name, selector]) => {
         const node = document.querySelector(selector)
         return node ? [{ name, ...edges(node), rule: getComputedStyle(node).borderBottomWidth }] : []
       })
       const pressed = [
         '.editor-bar .back-step', '.editor-bar .mode-tabs',
         '.source .pdf-bar:not(.ink-bar) button', '.source .pdf-bar:not(.ink-bar) .download', '.source .pdf-bar input',
         '.chat-head .conv-button', '.chat-head .ghost.icon', '.chat-head .view-tabs',
       ].flatMap((selector) => [...document.querySelectorAll(selector)]
         .filter((node) => node.getBoundingClientRect().width > 0)
         .map((node) => ({ selector, ...edges(node) })))
       const face = (selector) => {
         const node = document.querySelector(selector)
         if (!node || node.getBoundingClientRect().width === 0) return []
         const style = getComputedStyle(node)
         return [{ selector, family: style.fontFamily, size: style.fontSize, weight: style.fontWeight }]
       }
       return {
         lines,
         pressed,
         names: ['.editor-title', '.pdf-title', '.chat-head .conv-label'].flatMap(face),
       }`,
    )
    if (seen.lines.length < 3) {
      t.skip(`only ${seen.lines.map((line) => line.name).join(', ')} on show`)
      return
    }
    const [first] = seen.lines
    for (const line of seen.lines) {
      assert.deepEqual(
        [line.top, line.bottom, line.rule],
        [first.top, first.bottom, '1px'],
        `${line.name} is not on the line of ${first.name}: ${JSON.stringify(seen.lines)}`,
      )
    }
    // What is pressed on them is one height, and sits at one height.
    for (const control of seen.pressed) {
      assert.deepEqual(
        [control.top, control.bottom],
        [seen.pressed[0].top, seen.pressed[0].bottom],
        `${control.selector} is not the size of ${seen.pressed[0].selector}`,
      )
    }
    // What is in each pane is named in one face.
    for (const name of seen.names) {
      assert.deepEqual(
        [name.family, name.size, name.weight],
        [seen.names[0].family, seen.names[0].size, seen.names[0].weight],
        `${name.selector} is not set as ${seen.names[0].selector} is`,
      )
    }
  })
})

/**
 * The same application at the size of a phone.
 *
 * Headless Firefox will not make a window that narrow, so the page is replaced
 * by a frame of the size wanted, holding the application again, and that frame
 * is what is driven. It is a window like any other to the page inside it:
 * its own width, its own media queries, its own selection.
 */
describeOrSkip('the application on a phone, in Firefox', () => {
  const WIDTH = 390
  const HEIGHT = 760
  let firefox
  let client

  /** Run a script against the frame: `W` is its window, `D` its document. */
  const inFrame = (body, args = []) =>
    script(
      client,
      `const W = document.querySelector('iframe').contentWindow; const D = W.document;
       const one = (selector) => D.querySelector(selector);
       const all = (selector) => [...D.querySelectorAll(selector)];
       ${body}`,
      args,
    )
  const waitInFrame = async (expression, label, timeoutMs = 20000) => {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      last = await inFrame(`return (${expression})`).catch(() => null)
      if (last) return last
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(last)})`)
  }
  /** A press, as the page sees one: down, up, click, where the element is. */
  const press = async (selector) => {
    const ok = await inFrame(
      `const node = one(arguments[0]); if (!node) return false;
       const box = node.getBoundingClientRect();
       const at = { bubbles: true, cancelable: true, view: W, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
       node.dispatchEvent(new W.MouseEvent('mousedown', at));
       node.dispatchEvent(new W.MouseEvent('mouseup', at));
       node.dispatchEvent(new W.MouseEvent('click', at));
       return true`,
      [selector],
    )
    if (!ok) throw new Error(`no element matched ${selector}`)
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  /** Which pane is on show, and what the bar along the bottom says. */
  const where = () =>
    inFrame(
      `return {
         phone: one('.shell').classList.contains('phone'),
         library: !!one('.body > .library'),
         on: all('.body > .pane').filter((pane) => W.getComputedStyle(pane).visibility === 'visible').map((pane) => pane.classList[0]),
         tab: one('.phone-tab[aria-current="page"]')?.dataset.tab ?? null,
       }`,
    )

  before(async () => {
    firefox = await launchFirefox({ binary: process.env.LITMARK_FIREFOX ?? 'firefox', port: 2831 })
    client = firefox.client
    await navigate(client, BASE_URL)
    await script(
      client,
      `document.documentElement.innerHTML = '<body style="margin:0"><iframe src="/" style="width:${WIDTH}px;height:${HEIGHT}px;border:0;display:block"></iframe></body>'`,
    )
    await waitInFrame(`!!D.querySelector('.home, .body')`, 'the application to render in the frame', 30000)
    // Into a workspace, from the page that lists them.
    if (await inFrame(`return !!one('.home')`)) {
      await press(`.home .ws-card a.ws-card-open`).catch(() => press('.home [data-action="new-workspace"]'))
    }
    await waitInFrame(`!!one('.shell.phone .phone-bar')`, 'the workspace to open in the frame', 30000)
  })

  after(async () => {
    await firefox?.close()
  })

  /** A note from the library: the first one, which is to hold a citation. */
  const openTheNote = async () => {
    // To the library by way of the Notes tab: from its empty pane, or from the
    // list of what is open that a press on the tab already on lets up.
    if (!(await where()).library) {
      if ((await where()).tab !== 'text') await press('.phone-tab[data-tab="text"]')
      if (await inFrame(`return !!one('.main .empty-pane')`)) {
        await press('.main [data-action="open-from-library"]')
      } else {
        // Not at once: the second press of a double tap is not a request for the list.
        await new Promise((resolve) => setTimeout(resolve, 800))
        await press('.phone-tab[data-tab="text"]')
        await waitInFrame(`!!one('.open-list')`, 'the list of what is open')
        await press('.open-list [data-action="open-another"]')
      }
    }
    await waitInFrame(`!!one('.body > .library')`, 'the library')
    await press('.library [data-show="notes"]')
    await waitInFrame(`!!one('.library .card.note')`, 'the notes')
    await press('.library .card.note .card-open')
    await waitInFrame(`!!one('.main .cm-content')`, 'the note to open')
  }

  test('one pane fills the window, under a bar afloat at the bottom that says which', async () => {
    await openTheNote()
    const seen = await where()
    assert.ok(seen.phone, 'a window 390 wide is not laid out as a phone')
    assert.deepEqual(seen.on, ['main'], 'more than the text is on show, or less')
    assert.equal(seen.tab, 'text')
    const layout = await inFrame(
      `const box = (selector) => { const b = one(selector).getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right), Math.round(b.top), Math.round(b.bottom)] }
       return {
         window: [W.innerWidth, W.innerHeight],
         page: [D.documentElement.scrollWidth, D.documentElement.scrollHeight],
         text: box('.body > .main'), tabs: box('.phone-tabs'), top: box('.topbar'), name: box('.topbar .ws-name'),
         title: one('.main .pane-title-text').textContent, info: box('.main [data-action="about"]'),
         mark: box('.phone-tabs-mark'), on: box('.phone-tab[aria-current="page"]'),
         topbarFits: one('.topbar').scrollWidth <= one('.topbar').clientWidth,
         inTopBar: all('.topbar h1, .topbar [data-action="library"], .topbar [data-action="about"], .topbar .sessions').length,
         besideTabs: one('.phone-bar').children.length - 1,
         rails: all('.rail, .sidebar').length,
         targets: all('.phone-tab, .topbar [data-action="home"], .main [data-action="about"]').map((node) => { const b = node.getBoundingClientRect(); return Math.min(b.width, b.height) }),
       }`,
    )
    assert.deepEqual(layout.page, layout.window, 'the page itself scrolls')
    assert.deepEqual(layout.text.slice(0, 2), [0, WIDTH], 'the text does not fill the width')
    assert.equal(layout.text[3], HEIGHT, 'the pane does not run to the foot of the window')
    // The bar floats: a capsule inset from the edges, with the tabs and nothing beside them.
    assert.ok(layout.tabs[0] >= 8 && layout.tabs[1] <= WIDTH - 8, `the bar is not inset: ${JSON.stringify(layout)}`)
    assert.equal(layout.besideTabs, 0, 'something is beside the tabs')
    assert.ok(layout.tabs[3] <= HEIGHT - 8 && layout.tabs[2] > HEIGHT - 90, `the bar is not afloat at the bottom: ${layout.tabs}`)
    assert.ok(layout.targets.every((size) => size >= 44), `a target is under 44px: ${layout.targets}`)
    // The mark is under the tab that is on.
    assert.ok(Math.abs(layout.mark[0] - layout.on[0]) <= 1 && Math.abs(layout.mark[1] - layout.on[1]) <= 1, `the mark is not on the tab: ${layout.mark} | ${layout.on}`)
    // The top bar is one slim line — the way home and the workspace's name — and fits.
    assert.ok(layout.topbarFits, 'the top bar does not fit')
    assert.equal(layout.inTopBar, 0, 'the project, the library, the way to the panel or a row of workspaces is in the top bar')
    assert.ok(layout.name[0] >= 44 && layout.name[1] <= WIDTH - 8, `the workspace's name is not in the bar: ${layout.name}`)
    assert.ok(layout.top[3] - layout.top[2] <= 52, `the top bar takes ${layout.top[3] - layout.top[2]}px of the work's room`)
    // What is open is named in the pane's own line, with the way to the panel about it at the far end.
    assert.ok(layout.title.length > 0, 'the text is not named in its pane')
    assert.ok(layout.info[1] <= WIDTH && layout.info[1] >= WIDTH - 16 && layout.info[2] >= layout.top[3] - 1, `the way to the panel is not at the end of the text's line: ${layout.info}`)
    assert.equal(layout.rails, 0, 'the strips and the panel of a wide window are here')

    // Nothing of the note is left under the bar: scrolled to its end, the
    // last line is above it.
    const end = await inFrame(
      `const scroller = one('.main .cm-scroller'); scroller.scrollTop = scroller.scrollHeight
       const lines = all('.main .cm-line').filter((line) => line.textContent.trim())
       return [Math.round(lines[lines.length - 1].getBoundingClientRect().bottom), Math.round(one('.phone-tabs').getBoundingClientRect().top)]`,
    )
    assert.ok(end[0] <= end[1], `the end of the note is under the bar: ${end}`)

    // The chat is a tab away, the whole width, with its message box above the bar.
    await press('.phone-tab[data-tab="chat"]')
    assert.deepEqual((await where()).on, ['chat-drawer'])
    const chat = await inFrame(
      `const send = one('.composer-actions button.primary').getBoundingClientRect()
       const box = one('.composer textarea').getBoundingClientRect()
       return { send: [Math.round(send.left), Math.round(send.right), Math.round(send.bottom)], box: [Math.round(box.left), Math.round(box.right), Math.round(box.bottom)], bar: Math.round(one('.phone-tabs').getBoundingClientRect().top) }`,
    )
    assert.ok(chat.box[0] >= 0 && chat.box[1] <= WIDTH && chat.box[2] <= chat.bar, `the message box is cut off, or under the bar: ${JSON.stringify(chat)}`)
    assert.ok(chat.send[0] >= 0 && chat.send[1] <= WIDTH && chat.send[2] <= chat.bar, `Send is cut off, or under the bar: ${JSON.stringify(chat)}`)
    await press('.phone-tab[data-tab="text"]')
  })

  test('a citation leads to the paper and a highlight back, each pane where it was left', async () => {
    await openTheNote()
    await waitInFrame(`!!one('.main .cm-source-link')`, 'a citation in the note')
    // Somewhere down the note, so that there is a place to be kept.
    const text = await inFrame(
      `const scroller = one('.main .cm-scroller'); scroller.scrollTop = 40; return Math.round(scroller.scrollTop)`,
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
    const cited = await inFrame(
      `const link = one('.main .cm-source-link'); link.scrollIntoView({ block: 'nearest' }); return Math.round(one('.main .cm-scroller').scrollTop)`,
    )
    await press('.main .cm-source-link')
    await waitInFrame(`!!one('.pdf-highlight.active')`, 'the passage to be marked in the paper')
    await waitInFrame(`!!one('.pdf-highlight.active').closest('.pdf-page').querySelector('canvas')`, 'the page to be drawn')
    await new Promise((resolve) => setTimeout(resolve, 800))
    let seen = await where()
    assert.deepEqual([seen.on, seen.tab], [['source'], 'paper'], 'the citation did not lead to the Paper tab')

    // Shown for the first time, the paper is fitted to the window it is shown
    // in — it was laid out there while hidden — and the passage is in view.
    const paper = await inFrame(
      `const scroller = one('.pdf-scroll'); const view = scroller.getBoundingClientRect()
       const mark = one('.pdf-highlight.active').getBoundingClientRect()
       return {
         room: scroller.clientWidth, page: Math.round(one('.pdf-page').getBoundingClientRect().width),
         inView: mark.top >= view.top && mark.bottom <= view.bottom,
         top: Math.round(scroller.scrollTop),
         reference: one('.pdf-highlight.active').dataset.reference,
       }`,
    )
    assert.ok(Math.abs(paper.page - (paper.room - 24)) <= 2, `the page is not fitted: ${JSON.stringify(paper)}`)
    assert.ok(paper.inView, 'the passage is not in view')
    // The pane says which paper it is: the tab no longer does.
    const title = await inFrame(
      `const name = one('.source .pane-title-text'); const box = name.getBoundingClientRect()
       return { text: name.textContent, width: Math.round(box.width), right: Math.round(box.right) }`,
    )
    assert.ok(title.text.length > 0 && title.width > 100 && title.right <= WIDTH, `the paper is not named: ${JSON.stringify(title)}`)

    // To the text and back: both are where they were left.
    await press('.phone-tab[data-tab="text"]')
    assert.equal(await inFrame(`return Math.round(one('.main .cm-scroller').scrollTop)`), cited, `the text moved (it was at ${text} before the citation was brought into view)`)
    await press('.phone-tab[data-tab="paper"]')
    assert.equal(await inFrame(`return Math.round(one('.pdf-scroll').scrollTop)`), paper.top, 'the paper moved')

    // The highlight is the way back, to where the passage is cited.
    await inFrame(`one('.main .cm-scroller').scrollTop = 0`)
    await press(`.pdf-highlight[data-reference="${paper.reference}"]`)
    await new Promise((resolve) => setTimeout(resolve, 500))
    seen = await where()
    assert.deepEqual([seen.on, seen.tab], [['main'], 'text'], 'the highlight did not lead to the Text tab')
    assert.ok(
      await inFrame(
        `const mark = one('.main .cm-citation.revealed'); if (!mark) return false
         const box = mark.getBoundingClientRect(); const view = one('.main .cm-scroller').getBoundingClientRect()
         return box.top >= view.top && box.bottom <= view.bottom`,
      ),
      'the citation is not marked and in view',
    )
  })
})
