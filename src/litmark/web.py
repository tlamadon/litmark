"""The agent looking at the web, when the reader allows it.

What is kept of an author is the address of their page, and of a paper the
address it is public at (`authors.py`). Somebody has to find those, and an
agent that cannot look is no help: it can only write down what it is given.
So the agent may search the web and read a page it finds — if the reader says
so: ``always``, ``ask`` (the default: the first search of a reply waits for a
yes in the conversation, which then holds for the rest of that reply), or
``never``.

Two things are meant by looking, and they are not done the same way.

- **Searching** is the agent runtime's own tool: the query goes to the model
  provider's search and results come back. Nothing here makes the request, so
  it reaches nothing on this machine or its network. It is loaded only for a
  conversation with the reader, never for background work, and a hook asks
  here before each search is made (`agent/claude_sdk.py`).
- **Reading a page** is done here, through the same narrow fetch a paper is
  downloaded by (`downloads.py`): ``http``/``https`` only, only hosts on the
  public internet, checked on the connection actually made and again at each
  redirect. A page comes back as its text, with its links written out, cut to
  a length an agent can read.

The agent reads untrusted text — papers, and now pages. A page is handed over
marked as that, and what leaves the machine is said to the reader first: the
words searched for, the address read.
"""

from __future__ import annotations

import re
import urllib.parse
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Any

from . import downloads
from .downloads import ALWAYS, ASK, NEVER
from .errors import InvalidInput

MODES = (ALWAYS, ASK, NEVER)
DEFAULT_MODE = ASK

# What the agent may ask leave for, as it is said to the reader.
SEARCH = "search"
READ = "read"

MAX_PAGE_BYTES = 3 * 1024 * 1024
# About ten thousand words: a personal page or a paper's landing page, whole.
MAX_PAGE_CHARS = 40_000
MAX_QUERY_CHARS = 400


def mode_of(settings: dict[str, Any]) -> str:
    """Whether the agent may look at the web: ``[agent] web`` in project.toml."""
    agent = settings.get("agent")
    value = str(agent.get("web", DEFAULT_MODE)).lower() if isinstance(agent, dict) else DEFAULT_MODE
    return value if value in MODES else DEFAULT_MODE


@dataclass
class Page:
    url: str
    title: str | None
    text: str
    truncated: bool


def read_page(url: str, *, timeout: float = downloads.FETCH_SECONDS) -> Page:
    """Fetch a public page and give its text. Raises ``InvalidInput`` with the reason."""
    target = urllib.parse.urlunsplit(downloads.check_url(url))
    got = downloads.fetch(
        target,
        accept="text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5",
        max_bytes=MAX_PAGE_BYTES,
        too_large=f"The page at {target} is too large to read here.",
        timeout=timeout,
    )
    kind = got.headers.get_content_type()
    if b"%PDF-" in got.data[:1024] or kind == "application/pdf":
        raise InvalidInput(
            f"{got.url} is a PDF, not a page. If the reader wants this paper in the "
            "library, add it with download_paper."
        )
    if kind not in ("text/html", "application/xhtml+xml", "text/plain"):
        raise InvalidInput(f"What {got.url} returned is not a page that can be read (it is {kind}).")
    charset = got.headers.get_content_charset() or _declared_charset(got.data) or "utf-8"
    try:
        source = got.data.decode(charset, errors="replace")
    except LookupError:
        source = got.data.decode("utf-8", errors="replace")
    if kind == "text/plain":
        title, text = None, _tidy(source)
    else:
        title, text = page_text(source, base=got.url)
    truncated = len(text) > MAX_PAGE_CHARS
    return Page(url=got.url, title=title, text=text[:MAX_PAGE_CHARS], truncated=truncated)


_CHARSET_RE = re.compile(rb"<meta[^>]+charset\s*=\s*[\"']?\s*([A-Za-z0-9_\-]+)", re.IGNORECASE)


def _declared_charset(data: bytes) -> str | None:
    match = _CHARSET_RE.search(data[:4096])
    return match.group(1).decode("ascii", "replace") if match else None


# What is on a page and is not what it says.
_SKIPPED = {"script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "select"}
# What begins on a line of its own.
_BLOCKS = {
    "p", "div", "section", "article", "main", "header", "footer", "nav", "aside", "ul", "ol",
    "li", "table", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "dl", "dt",
    "dd", "form", "figure", "figcaption", "address", "hr", "br",
}  # fmt: skip
_HEADINGS = {"h1": "# ", "h2": "## ", "h3": "### ", "h4": "#### ", "h5": "#### ", "h6": "#### "}


class _PageText(HTMLParser):
    """A page as what it says: its words, a line to a block, its links written out."""

    def __init__(self, base: str) -> None:
        super().__init__(convert_charrefs=True)
        self.base = base
        self.parts: list[str] = []
        self.title: list[str] = []
        self._skipping = 0
        self._in_title = False
        # The link being read: where it goes, and where its words begin.
        self._link: tuple[str, int] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _SKIPPED:
            self._skipping += 1
            return
        if self._skipping:
            return
        if tag == "title":
            self._in_title = True
        elif tag in _BLOCKS:
            self.parts.append("\n")
            if tag == "li":
                self.parts.append("- ")
            elif tag in _HEADINGS:
                self.parts.append(_HEADINGS[tag])
        elif tag in ("td", "th"):
            self.parts.append(" | ")
        elif tag == "a":
            self._end_link()
            href = _followable(dict(attrs).get("href"), self.base)
            if href:
                self._link = (href, len(self.parts))

    def handle_endtag(self, tag: str) -> None:
        if tag in _SKIPPED:
            self._skipping = max(0, self._skipping - 1)
            return
        if self._skipping:
            return
        if tag == "title":
            self._in_title = False
        elif tag == "a":
            self._end_link()
        elif tag in _BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skipping:
            return
        if self._in_title:
            self.title.append(data)
        else:
            # Where a line ends in the markup is nothing to the page: only its
            # blocks begin a line.
            self.parts.append(re.sub(r"\s+", " ", data))

    def _end_link(self) -> None:
        if self._link is None:
            return
        href, start = self._link
        self._link = None
        words = " ".join("".join(self.parts[start:]).split())
        del self.parts[start:]
        # Words that are only the address again say it once.
        if not words or words == href:
            self.parts.append(f"<{href}>")
        else:
            self.parts.append(f"[{words}]({href})")


def _followable(href: str | None, base: str) -> str | None:
    """A link as an address of the web that could be gone to; ``None`` for any other."""
    if not href or href.startswith(("#", "javascript:", "mailto:", "tel:", "data:")):
        return None
    try:
        absolute = urllib.parse.urljoin(base, href.strip())
        parts = urllib.parse.urlsplit(absolute)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    return urllib.parse.urlunsplit(parts._replace(fragment=""))


def _tidy(text: str) -> str:
    lines = [" ".join(line.split()) for line in text.replace("\r", "\n").split("\n")]
    # A block to a line and nothing between them: the markup's own spacing is
    # of no use to a reader of the text, and a page is long enough.
    return "\n".join(line for line in lines if line)


def page_text(html: str, *, base: str) -> tuple[str | None, str]:
    """``(title, text)`` of a page: what a reader of it would read, and where its links go."""
    parser = _PageText(base)
    try:
        parser.feed(html)
        parser.close()
    except Exception:  # noqa: BLE001 - what was read before the markup broke is still the page
        pass
    parser._end_link()
    title = " ".join("".join(parser.title).split()) or None
    return title, _tidy("".join(parser.parts))
