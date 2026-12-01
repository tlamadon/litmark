"""An index of what the papers say: their text in passages, and their sections.

Searching the library meant reading every page of every paper again for each
question, folding its text as it went, and answering with a page: one hit to
a page, and the page to be read whole to see what it said. Three things here
stand in for that.

**Passages.** A page is cut into pieces of about a paragraph, where its lines
leave a gap or the column changes, and a search answers with those: the few
sentences that bear on the question, to be quoted from as they are.

**A full-text index** of the passages, in SQLite's FTS5 — which Python comes
with, so there is no service to run and nothing to install. Words are matched
by their stems (*restriction* finds *restrictions*) and ranked by BM25. A
question is asked three ways, each filling what the last left: the words as a
phrase, then all of them anywhere in a passage, then any of them.

**A map of each paper's sections**: its headings and the pages they are on,
from the PDF's own outline where it has one and otherwise from headings found
in the text, so "where is the identification argument" is looked up, not
searched for.

All of it is derived from the extracted text, kept beside the operational
state under ``.research/`` and never synced: lose the file and it is made
again, a paper at a time, the next time something is looked for. A paper is
indexed anew when its extracted text changes.
"""

from __future__ import annotations

import contextlib
import logging
import re
import sqlite3
import statistics
import threading
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .extraction import DocumentExtraction, PageExtraction, normalize_text

log = logging.getLogger(__name__)

# Raised when what is kept, or how a page is cut, changes: every paper is then
# indexed again.
INDEX_VERSION = 1

# A passage is about a paragraph. Shorter pieces — a heading, a caption — are
# joined to what follows them; longer ones are cut where a sentence ends.
TARGET_WORDS = 150
MAX_WORDS = 230
MIN_WORDS = 40

# A gap between lines this many times the usual one starts a new block.
GAP_FACTOR = 1.6

# From one paper, in a search of several: so that one long paper that uses a
# word on every page does not crowd the others out.
PER_DOCUMENT = 4

# How near the head and the foot of a page a heading is not looked for: a
# running head and a page number are there. Text can begin 6% down the page.
HEAD_OF_PAGE = 0.04
FOOT_OF_PAGE = 0.94
# How many pages past the start of the last section listed its passages are
# still said to be in it. A paper's outline often stops at its conclusion,
# with appendices after it that are in no section the outline names.
LAST_SECTION_PAGES = 5

OUTLINE = "outline"
HEADINGS = "headings"
MAX_SECTIONS = 300

_WORD = re.compile(r"\w+", re.UNICODE)
# Where one sentence ends and the next begins: after its stop, before a capital.
_SENTENCE_BREAK = re.compile(r"[.!?][\"'”’)\]]*\s+(?=[A-Z“\"(\[])")


@dataclass(frozen=True)
class Passage:
    """A piece of a page: where it is in the page's text, and what it says."""

    page_number: int
    start: int
    end: int
    # As it is read: ligatures and words broken over a line folded.
    text: str


@dataclass(frozen=True)
class Section:
    title: str
    level: int
    page_number: int
    # The page's printed number, where the PDF gives one.
    page_label: str | None = None


@dataclass(frozen=True)
class Found:
    """A passage a search found, best first."""

    document_id: str
    page_number: int
    page_label: str | None
    text: str
    section: str | None
    score: float
    # How it was found: 3 the words as a phrase, 2 all of them, 1 some of them.
    tier: int


def fts5_available() -> bool:
    try:
        connection = sqlite3.connect(":memory:")
        try:
            connection.execute("CREATE VIRTUAL TABLE probe USING fts5(text)")
        finally:
            connection.close()
    except sqlite3.Error:
        return False
    return True


# ---------------------------------------------------------------- passages


def _line_tops(page: PageExtraction) -> list[tuple[float, float] | None]:
    """Each line's top and height on the page, where its characters say."""
    tops: list[tuple[float, float] | None] = []
    for line in page.lines:
        boxes = [box for box in line.boxes if box]
        if not boxes:
            tops.append(None)
            continue
        top = min(box[1] for box in boxes)
        bottom = max(box[3] for box in boxes)
        tops.append((top, max(bottom - top, 0.0)))
    return tops


def _blocks(page: PageExtraction) -> list[list[int]]:
    """The lines of a page in runs that belong together, by the room between them."""
    count = len(page.lines)
    if count == 0:
        return []
    tops = _line_tops(page) if page.upright else [None] * count
    steps = [
        after[0] - before[0]
        for before, after in zip(tops, tops[1:], strict=False)
        if before and after and after[0] > before[0]
    ]
    usual = statistics.median(steps) if steps else 0.0
    blocks: list[list[int]] = [[0]]
    for index in range(1, count):
        before, here = tops[index - 1], tops[index]
        new = False
        if before and here and usual > 0:
            step = here[0] - before[0]
            # More room than between two lines of a paragraph; or back up the
            # page, where the next column, a footnote or a table begins.
            new = step > usual * GAP_FACTOR or step < -usual * 0.5
        if new:
            blocks.append([index])
        else:
            blocks[-1].append(index)
    return blocks


def _words(text: str) -> int:
    return len(_WORD.findall(text))


def _cut(text: str, start: int, end: int) -> list[tuple[int, int]]:
    """A run of text in pieces no longer than a passage, each ending with a sentence.

    A paragraph of a paper is seldom set apart by room on the page — it is
    indented — so a run of lines can be a whole column. It is cut after the
    first sentence to bring a piece to the length of a passage; and where one
    sentence is longer than a passage may be, between two of its words.
    """
    if _words(text[start:end]) <= MAX_WORDS:
        return [(start, end)]
    breaks = [start + match.end() for match in _SENTENCE_BREAK.finditer(text[start:end])]
    pieces: list[tuple[int, int]] = []
    begun = start
    for at in [*breaks, end]:
        if at < end and _words(text[begun:at]) < TARGET_WORDS:
            continue
        if at > begun:
            pieces.append((begun, at))
        begun = at
    cut: list[tuple[int, int]] = []
    for begun, ended in pieces:
        words = list(_WORD.finditer(text[begun:ended]))
        while len(words) > MAX_WORDS:
            at = begun + words[MAX_WORDS].start()
            cut.append((begun, at))
            words = words[MAX_WORDS:]
            begun = at
        cut.append((begun, ended))
    return cut


def passages_of(page: PageExtraction) -> list[Passage]:
    """A page cut into passages of about a paragraph, in the order it is read."""
    lines = page.lines
    if not lines:
        return []
    text = page.text
    starts: list[int] = []
    at = 0
    for line in lines:
        starts.append(at)
        at += len(line.text) + 1

    # The runs of lines that belong together, each in pieces of a passage's length.
    pieces: list[tuple[int, int]] = []
    for block in _blocks(page):
        pieces.extend(_cut(text, starts[block[0]], starts[block[-1]] + len(lines[block[-1]].text)))

    # A short piece is joined to the one after it: a heading goes with the
    # paragraph it heads, and is then found with it.
    # However long that one is: a heading on its own is found for its words
    # and says nothing, so a passage may run a little over for the sake of one.
    joined: list[tuple[int, int]] = []
    carried: tuple[int, int] | None = None
    for piece in pieces:
        carried = piece if carried is None else (carried[0], piece[1])
        if _words(text[carried[0] : carried[1]]) >= MIN_WORDS:
            joined.append(carried)
            carried = None
    if carried is not None:
        # What is left at the foot of the page goes with the passage before it.
        if joined:
            joined[-1] = (joined[-1][0], carried[1])
        else:
            joined.append(carried)

    passages: list[Passage] = []
    for start, end in joined:
        said = normalize_text(text[start:end]).text.strip()
        # A table of contents, with its rows of dots, has every word of the
        # paper's headings in it and says nothing: it answers no question.
        if said and said.count(". .") < 6:
            passages.append(Passage(page.page_number, start, end, said))
    return passages


# ---------------------------------------------------------------- sections

_NUMBERED = re.compile(r"^(\d{1,2}(?:\.\d{1,2}){0,2})\.?\s+(\S.{1,78})$")
_ROMAN = re.compile(r"^(X{0,2}(?:IX|IV|V?I{0,3}))\.\s+(\S.{1,78})$")
_NAMED = re.compile(
    r"^(abstract|introduction|conclusions?|concluding remarks|references|bibliography|"
    r"acknowledge?ments?|(?:online |web |supplementa(?:l|ry) )?appendi(?:x|ces)"
    r"(?: [A-Z0-9]{1,3})?(?:[.:]? .{1,70})?)$",
    re.IGNORECASE,
)
_ROMANS = {
    numeral: value
    for value, numeral in enumerate(
        "I II III IV V VI VII VIII IX X XI XII XIII XIV XV XVI XVII XVIII XIX XX".split(), start=1
    )
}


def _looks_like_a_title(text: str) -> bool:
    words = text.split()
    if not 1 <= len(words) <= 12 or text[-1] in ".,;:":
        return False
    letters = [char for char in text if char.isalpha()]
    # Words, mostly: not a row of a table, nor an equation with its number.
    return len(letters) >= 3 and len(letters) >= 0.6 * len(text.replace(" ", ""))


def sections_from_text(pages: Iterable[PageExtraction]) -> list[Section]:
    """The headings of a paper, found in its text when its PDF lists none.

    A line is taken for a heading when it is numbered as one and the numbers
    follow on — ``1 Introduction``, ``2 Data``, ``2.1 Sample``; ``I.``, ``II.``
    — or is one of the names every paper uses (Abstract, References, Appendix
    A). It has to be set no smaller than the page's text, clear of the head
    and foot of the page, and not said again on other pages, as a running head
    is. Numbers that do not follow on are what stops a row of a table, a list
    or a year from being taken for one: it is a guess, kept cautious, and
    said to be one wherever it is given.
    """
    candidates: list[tuple[Section, str, tuple[int, ...] | None]] = []
    for page in pages:
        if not page.upright or not page.lines:
            continue
        tops = _line_tops(page)
        heights = [top[1] for top in tops if top and top[1] > 0]
        usual = statistics.median(heights) if heights else 0.0
        on_page: list[tuple[int, tuple[Section, str, tuple[int, ...] | None]]] = []
        for index, (line, top) in enumerate(zip(page.lines, tops, strict=True)):
            text = " ".join(normalize_text(line.text).text.split())
            if not 3 <= len(text) <= 90 or top is None:
                continue
            # Clear of the very head and foot of the page, and no smaller
            # than its text: not a page number, a footnote or a table's cell.
            if top[0] < HEAD_OF_PAGE or top[0] > FOOT_OF_PAGE or (usual and top[1] < usual * 0.97):
                continue
            numbered = _NUMBERED.match(text)
            if numbered and _looks_like_a_title(numbered.group(2)):
                numbers = tuple(int(part) for part in numbered.group(1).split("."))
                section = Section(text, len(numbers), page.page_number)
                on_page.append((index, (section, numbered.group(2).lower(), numbers)))
                continue
            roman = _ROMAN.match(text)
            if roman and roman.group(1) in _ROMANS and _looks_like_a_title(roman.group(2)):
                section = Section(text, 1, page.page_number)
                on_page.append((index, (section, roman.group(2).lower(), (_ROMANS[roman.group(1)],))))
                continue
            named = _NAMED.match(text) and text[0].isupper() and len(text.split()) <= 8
            if named and _looks_like_a_title(text):
                on_page.append((index, (Section(text, 1, page.page_number), text.lower(), None)))
        # Three lines running that each look like a heading are the rows of a
        # table or the items of a list, numbered as headings are.
        lines_taken = {index for index, _candidate in on_page}
        for index, candidate in on_page:
            run = 1
            for step in (-1, 1):
                at = index + step
                while at in lines_taken:
                    run += 1
                    at += step
            if run < 3:
                candidates.append(candidate)

    # A running head says the same thing page after page.
    said: dict[str, set[int]] = {}
    for section, key, _numbers in candidates:
        said.setdefault(key, set()).add(section.page_number)

    sections: list[Section] = []
    last: tuple[int, ...] = ()
    for section, key, numbers in candidates:
        if len(said[key]) >= 3:
            continue
        if numbers is not None:
            if len(numbers) == 1:
                # The next one on; or the first found, which may be the second.
                follows = numbers[0] == last[0] + 1 if last else numbers[0] <= 2
            else:
                # 2.1 under 2, 2.2 after 2.1, 2.1.1 under 2.1.
                parent, own = numbers[:-1], numbers[-1]
                within = last[: len(parent)] == parent
                before = last[len(parent)] if within and len(last) > len(parent) else 0
                follows = within and own == before + 1
            if not follows:
                continue
            last = numbers
        sections.append(section)
        if len(sections) >= MAX_SECTIONS:
            break
    # One heading is no map of a paper, and is as likely to be something else.
    return sections if len(sections) >= 2 else []


def outline_of_pdf(path: Path) -> list[dict[str, Any]] | None:
    """The PDF's own table of contents: titles, how deep, and the page each is on.

    ``None`` when the file cannot be asked — it is not here, or cannot be read
    — which is not the same as its having none (an empty list).
    """
    try:
        from pypdf import PdfReader

        reader = PdfReader(str(path))
        entries: list[dict[str, Any]] = []

        def walk(items: Any, level: int) -> None:
            for item in items:
                if len(entries) >= MAX_SECTIONS:
                    return
                if isinstance(item, list):
                    walk(item, level + 1)
                    continue
                try:
                    title = " ".join(str(item.title or "").split())
                    number = reader.get_destination_page_number(item)
                except Exception:  # noqa: BLE001 - an entry that leads nowhere is left out
                    continue
                if title and number is not None and number >= 0:
                    entries.append({"title": title, "level": level, "page_number": number + 1})

        walk(reader.outline, 1)
        return entries
    except Exception as exc:  # noqa: BLE001 - a paper without a map is still a paper
        log.info("No outline read from %s: %s", path.name, exc)
        return None


def sections_of(extraction: DocumentExtraction, outline: list[dict[str, Any]] | None) -> tuple[str | None, list[Section]]:
    """A paper's sections and where they were got from: its outline, else its text."""
    listed = [
        Section(str(entry["title"]), int(entry.get("level", 1)), int(entry["page_number"]))
        for entry in outline or []
        if entry.get("title") and 1 <= int(entry.get("page_number", 0)) <= max(extraction.page_count, 1)
    ]
    if len(listed) >= 2:
        return OUTLINE, listed[:MAX_SECTIONS]
    found = sections_from_text(extraction.pages)
    return (HEADINGS, found) if found else (None, [])


def _section_starts(sections: list[Section], extraction: DocumentExtraction) -> list[tuple[int, int, str]]:
    """Where each section begins, as far as can be told: its page, and how far into it."""
    pages = {page.page_number: page for page in extraction.pages}
    starts: list[tuple[int, int, str]] = []
    for section in sections:
        page = pages.get(section.page_number)
        offset = 0
        if page is not None and page.text:
            folded = normalize_text(page.text)
            wanted = normalize_text(section.title).text.strip().lower()
            found = folded.lowered.find(wanted) if wanted else -1
            if found >= 0:
                offset = folded.offsets[found]
        starts.append((section.page_number, offset, section.title))
    return starts


# ------------------------------------------------------------------- index

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS indexed(
    document_id TEXT PRIMARY KEY, stamp TEXT NOT NULL, source TEXT
);
CREATE TABLE IF NOT EXISTS passages(
    id INTEGER PRIMARY KEY,
    document_id TEXT NOT NULL,
    page_number INTEGER NOT NULL,
    page_label TEXT,
    ordinal INTEGER NOT NULL,
    start INTEGER NOT NULL,
    end INTEGER NOT NULL,
    section TEXT
);
CREATE INDEX IF NOT EXISTS passages_document ON passages(document_id);
-- What each passage says, under the same number as the passage.
CREATE VIRTUAL TABLE IF NOT EXISTS passage_words USING fts5(
    text, tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TABLE IF NOT EXISTS sections(
    document_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    level INTEGER NOT NULL,
    title TEXT NOT NULL,
    page_number INTEGER NOT NULL,
    page_label TEXT,
    PRIMARY KEY(document_id, ordinal)
);
"""


def query_terms(query: str) -> list[str]:
    """The words of a question, as the index knows words."""
    return [term for term in _WORD.findall(normalize_text(query or "").text.lower()) if term]


class TextIndex:
    """The index file, and what is asked of it. Safe to use from several threads."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.RLock()
        self._ready = False
        self.available = fts5_available()

    @contextlib.contextmanager
    def _open(self) -> Iterator[sqlite3.Connection]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(str(self.path), timeout=30)
        try:
            if not self._ready:
                self._prepare(connection)
            yield connection
            connection.commit()
        finally:
            connection.close()

    def _prepare(self, connection: sqlite3.Connection) -> None:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.executescript(_SCHEMA)
        row = connection.execute("SELECT value FROM meta WHERE key = 'version'").fetchone()
        if row is None or row[0] != str(INDEX_VERSION):
            # Made by another version of this: nothing in it is to be trusted.
            for table in ("indexed", "passages", "sections", "passage_words"):
                connection.execute(f"DELETE FROM {table}")  # noqa: S608 - names from the line above
            connection.execute(
                "INSERT OR REPLACE INTO meta(key, value) VALUES('version', ?)", (str(INDEX_VERSION),)
            )
        connection.commit()
        self._ready = True

    # ---------------------------------------------------------- keeping it

    def stamps(self) -> dict[str, str]:
        """What each indexed paper was indexed from."""
        with self._lock, self._open() as connection:
            return dict(connection.execute("SELECT document_id, stamp FROM indexed"))

    def put(
        self,
        document_id: str,
        stamp: str,
        extraction: DocumentExtraction,
        outline: list[dict[str, Any]] | None,
    ) -> None:
        """Index a paper from its extracted text, in place of what was there for it."""
        source, sections = sections_of(extraction, outline)
        starts = _section_starts(sections, extraction)
        labels = {page.page_number: page.page_label for page in extraction.pages}
        rows: list[tuple[int, int, int, int, str | None, str]] = []
        ordinal = 0
        for page in extraction.pages:
            for passage in passages_of(page):
                # The section it is in: the one its middle is in, so a passage
                # that begins with the end of one section is of the next.
                middle = (passage.start + passage.end) // 2
                inside: str | None = None
                for at, (number, offset, title) in enumerate(starts):
                    if (number, offset) > (passage.page_number, middle):
                        break
                    last_listed = at == len(starts) - 1
                    beyond = passage.page_number - number > LAST_SECTION_PAGES
                    inside = None if last_listed and beyond else title
                rows.append(
                    (passage.page_number, ordinal, passage.start, passage.end, inside, passage.text)
                )
                ordinal += 1
        with self._lock, self._open() as connection:
            self._forget(connection, document_id)
            for page_number, number, start, end, inside, text in rows:
                cursor = connection.execute(
                    "INSERT INTO passages"
                    "(document_id, page_number, page_label, ordinal, start, end, section) "
                    "VALUES(?, ?, ?, ?, ?, ?, ?)",
                    (document_id, page_number, labels.get(page_number), number, start, end, inside),
                )
                connection.execute(
                    "INSERT INTO passage_words(rowid, text) VALUES(?, ?)", (cursor.lastrowid, text)
                )
            connection.executemany(
                "INSERT INTO sections(document_id, ordinal, level, title, page_number, page_label) "
                "VALUES(?, ?, ?, ?, ?, ?)",
                [
                    (
                        document_id,
                        index,
                        section.level,
                        section.title,
                        section.page_number,
                        labels.get(section.page_number),
                    )
                    for index, section in enumerate(sections)
                ],
            )
            connection.execute(
                "INSERT OR REPLACE INTO indexed(document_id, stamp, source) VALUES(?, ?, ?)",
                (document_id, stamp, source),
            )

    def _forget(self, connection: sqlite3.Connection, document_id: str) -> None:
        connection.execute(
            "DELETE FROM passage_words WHERE rowid IN "
            "(SELECT id FROM passages WHERE document_id = ?)",
            (document_id,),
        )
        connection.execute("DELETE FROM passages WHERE document_id = ?", (document_id,))
        connection.execute("DELETE FROM sections WHERE document_id = ?", (document_id,))
        connection.execute("DELETE FROM indexed WHERE document_id = ?", (document_id,))

    def remove(self, document_id: str) -> None:
        with self._lock, self._open() as connection:
            self._forget(connection, document_id)

    # ---------------------------------------------------------- asking it

    def sections(self, document_id: str) -> tuple[str | None, list[Section]]:
        with self._lock, self._open() as connection:
            row = connection.execute(
                "SELECT source FROM indexed WHERE document_id = ?", (document_id,)
            ).fetchone()
            listed = connection.execute(
                "SELECT title, level, page_number, page_label FROM sections "
                "WHERE document_id = ? ORDER BY ordinal",
                (document_id,),
            ).fetchall()
        return (row[0] if row else None), [Section(*entry) for entry in listed]

    def search(
        self,
        query: str,
        *,
        document_ids: Iterable[str] | None = None,
        limit: int = 20,
    ) -> list[Found]:
        """The passages that best answer a question, best first.

        Asked three ways, each filling what the one before left: the words as
        a phrase, all of them in one passage, any of them. Within each, BM25.
        """
        terms = query_terms(query)
        if not terms:
            return []
        only = None if document_ids is None else sorted(set(document_ids))
        if only is not None and not only:
            return []
        quoted = [f'"{term}"' for term in terms]
        asked = [(3, '"' + " ".join(terms) + '"')] if len(terms) > 1 else []
        asked.append((2, " AND ".join(quoted)))
        if len(terms) > 1:
            asked.append((1, " OR ".join(quoted)))
        cap = limit if only is not None and len(only) == 1 else min(limit, PER_DOCUMENT)

        within = ""
        arguments: list[Any] = []
        if only is not None:
            within = f" AND p.document_id IN ({', '.join('?' for _ in only)})"
            arguments = list(only)

        found: list[Found] = []
        seen: set[int] = set()
        taken: dict[str, int] = {}
        with self._lock, self._open() as connection:
            for tier, match in asked:
                if len(found) >= limit:
                    break
                rows = connection.execute(
                    "SELECT p.id, p.document_id, p.page_number, p.page_label, "
                    "passage_words.text, p.section, bm25(passage_words) AS rank "
                    "FROM passage_words JOIN passages p ON p.id = passage_words.rowid "
                    f"WHERE passage_words MATCH ?{within} "  # noqa: S608 - only placeholders are added
                    "ORDER BY rank LIMIT ?",
                    (match, *arguments, max(limit * 8, 80)),
                ).fetchall()
                for rowid, document_id, page_number, label, text, section, rank in rows:
                    if rowid in seen or taken.get(document_id, 0) >= cap:
                        continue
                    seen.add(rowid)
                    taken[document_id] = taken.get(document_id, 0) + 1
                    found.append(
                        Found(
                            document_id,
                            page_number,
                            label,
                            text,
                            section,
                            tier + min(-rank, 99) / 100,
                            tier,
                        )
                    )
                    if len(found) >= limit:
                        break
        return found
