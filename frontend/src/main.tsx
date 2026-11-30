import { render } from 'preact'

import { AddPaper } from './AddPaper'
import { App } from './App'
import { ADD_PATH } from './bookmarklet'
import './styles.css'
// Bundled with the package; nothing is fetched from a CDN at runtime.
import 'katex/dist/katex.min.css'

const root = document.getElementById('app')
// Adding a paper from the web is a page of its own, opened beside the paper's
// and closed again: none of the application is started for it.
const adding = window.location.pathname.replace(/\/+$/, '') === ADD_PATH
if (root) render(adding ? <AddPaper /> : <App />, root)
