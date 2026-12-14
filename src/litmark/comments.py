"""Comments on a paper: what the reader said of a passage, kept in its summary.

A comment is not a record of its own. It is two things the project already
keeps: a reference to the passage, in ``references.json`` like any other, and
a line of the paper's summary that cites it —

    ## Comments

    - [p. 12](source:ref-034) Why is mobility exogenous here?

— one item of a list to each comment, beginning with the link to its passage,
under a heading of the summary's own. So a comment is read, edited, searched,
synced and undone as the rest of the summary is; the passage it is about is
marked on the page as every cited passage is; and what would be needed to set
the comments in the margin of the paper — which passage, and what was said of
it — is read from the Markdown, as which note cites a reference already is.

The section is the reader's. A summary written again by an agent keeps it.
"""

from __future__ import annotations

import re

HEADING = "## Comments"

_HEADING_RE = re.compile(r"^##[ \t]+comments[ \t]*$", re.IGNORECASE | re.MULTILINE)
# What ends the section: the next heading at its level or above.
_NEXT_RE = re.compile(r"^#{1,2}[ \t]+\S", re.MULTILINE)


def _span(text: str) -> tuple[int, int, int] | None:
    """Where the section is: its heading's start, its body's start, its end."""
    heading = _HEADING_RE.search(text)
    if not heading:
        return None
    following = _NEXT_RE.search(text, heading.end())
    return heading.start(), heading.end(), following.start() if following else len(text)


def comment_item(link: str, comment: str) -> str:
    """A comment as an item of the list: its passage, then what was said of it.

    Lines after the first are set in under the item, so a comment of several
    lines, or several paragraphs, is still one item and not the end of the list.
    """
    lines = [line.rstrip() for line in comment.replace("\r\n", "\n").strip().split("\n")]
    kept: list[str] = []
    for line in lines:
        # One empty line between paragraphs, however many were typed.
        if not line and kept and not kept[-1]:
            continue
        kept.append(line)
    first, *rest = kept
    item = f"- {link} {first}".rstrip()
    return "\n".join([item, *(f"  {line}" if line else "" for line in rest)])


def add_comment(text: str | None, link: str, comment: str) -> str:
    """The summary with one more comment: last in the section, which is made if need be."""
    item = comment_item(link, comment)
    text = text or ""
    span = _span(text)
    if span is None:
        before = text.rstrip()
        return f"{before}\n\n{HEADING}\n\n{item}\n" if before else f"{HEADING}\n\n{item}\n"
    _start, body, end = span
    head = text[:body]
    listed = text[body:end].strip("\n").rstrip()
    after = text[end:]
    section = f"{head}\n\n{listed}\n{item}\n" if listed else f"{head}\n\n{item}\n"
    return f"{section}\n{after}" if after else section


def comments_in(text: str | None) -> int:
    """How many comments a summary holds: the items of its section."""
    text = text or ""
    span = _span(text)
    if span is None:
        return 0
    _start, body, end = span
    return sum(1 for line in text[body:end].splitlines() if line.startswith("- "))


def without_comments(text: str | None) -> str:
    """The summary proper: what is written of the paper, apart from the comments."""
    text = text or ""
    span = _span(text)
    if span is None:
        return text
    start, _body, end = span
    return text[:start] + text[end:]


def keep_comments(before: str | None, after: str) -> tuple[str, bool]:
    """A rewritten summary, with the comments the one it replaces had.

    A summary written again from the paper has no comments in it: they were
    the reader's, not the paper's. If the new text has no section of them and
    the old one had comments, the section is carried over to the end of the
    new text as it was. A new text with a section of its own is taken at its
    word. Returns the text to write, and whether anything was carried over.
    """
    if not before:
        return after, False
    span = _span(before)
    if span is None or _span(after) is not None:
        return after, False
    start, body, end = span
    if not before[body:end].strip():
        return after, False
    section = before[start:end].strip()
    return f"{after.rstrip()}\n\n{section}\n", True
