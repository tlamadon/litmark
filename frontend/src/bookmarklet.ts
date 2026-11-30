/**
 * "Add to Litmark": a bookmark that sends the paper on the page being looked
 * at to this Litmark.
 *
 * A bookmark can hold a line of script in place of an address. Pressed on a
 * paper's page — arXiv, a journal, a working-paper series — it opens Litmark's
 * own page for adding a paper, in a new tab, saying which page it came from
 * and, where the page says, which file the paper is: publishers name the PDF
 * for search engines in a `citation_pdf_url` tag, and a page that is itself a
 * PDF is its own. Nothing is added by the bookmark. The page it opens shows
 * what would be fetched and waits to be told to — an address that opened
 * Litmark and imported at once would be one any site could send a reader to.
 *
 * The script runs in the other site's page, as it stands there: old-fashioned
 * on purpose, and one statement.
 */

/** Where the page for adding a paper is. */
export const ADD_PATH = '/add'

/** What a paper's page told the bookmark, as the page for adding a paper is given it. */
export interface Offered {
  /** The page the bookmark was pressed on. */
  page: string
  /** The paper's PDF, where the page named it. */
  pdf: string
  title: string
}

const web = (address: string): string => {
  try {
    const parsed = new URL(address)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : ''
  } catch {
    return ''
  }
}

/** Read what the bookmark sent out of the address it opened. Nothing in it is trusted. */
export function offeredIn(search: string): Offered {
  const params = new URLSearchParams(search)
  return {
    page: web(params.get('url') ?? ''),
    pdf: web(params.get('pdf') ?? ''),
    title: (params.get('title') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
  }
}

/** The script of the bookmark, for a Litmark served at `origin`. */
export function bookmarkletSource(origin: string): string {
  return (
    '(function(){' +
    'var d=document,l=location.href,' +
    "m=function(n){var e=d.querySelector('meta[name=\"'+n+'\"]');return(e&&e.content)||''}," +
    "p=m('citation_pdf_url');" +
    "if(p){try{p=new URL(p,l).href}catch(e){p=''}}" +
    "if(!p&&d.contentType==='application/pdf')p=l;" +
    `window.open(${JSON.stringify(origin + ADD_PATH)}+'?url='+encodeURIComponent(l)` +
    "+(p?'&pdf='+encodeURIComponent(p):'')" +
    "+'&title='+encodeURIComponent((m('citation_title')||d.title||'').slice(0,300)),'_blank')" +
    '})()'
  )
}

/** The bookmark's address: what is dragged to the bookmarks bar. */
export const bookmarklet = (origin: string): string =>
  `javascript:${encodeURIComponent(bookmarkletSource(origin))}`
