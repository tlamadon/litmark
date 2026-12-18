"""Ink on a paper's pages: what was drawn with the pen and the highlighter.

One file per paper, ``documents/<id>/ink.json``, kept in git with the notes.
A stroke is a line through points in the same coordinates as a reference's
rectangles — fractions of the page as it is displayed, origin top-left — so
it sits where it was drawn at any zoom, and on any machine.

Text marked with the text highlighter is kept with the strokes, as one of
them: where each line of the words is, in those same coordinates, and the
words themselves — so the file says what was marked, and not only where.

The stored PDF is never written to: it is addressed by its hash, and every
reference pins that hash. A copy with the ink on it is built when asked for,
as ``/Ink`` annotations — and ``/Highlight`` ones for marked text — which
other PDF applications show, and can move or remove.

A page turned on its side to be read — a table set across it — is kept here
too, as ``rotations``: quarters clockwise, by page number, for the pages that
are not upright. It is how the page is shown and nothing more: strokes and
references stay in the coordinates of the page as the PDF has it. The copy
with the ink on it has those pages turned.

Two more things done to a paper's pages by hand are kept the same way, and
for the same reason — the PDF is not written to, and a page number means what
it meant:

- ``inserted``: blank pages to write on, each with an id and the page it
  comes after (``0`` for before the first). A stroke on one names it as its
  ``sheet``. A blank page has no number of its own: the pages of the PDF keep
  theirs.
- ``hidden``: pages taken out of the way — pages of the PDF by number, blank
  pages by id. Nothing is deleted: a hidden page is still there to be cited,
  searched and brought back, and its ink is kept.

The copy with the ink on it has the blank pages in and the hidden pages out.
"""

from __future__ import annotations

import io
import json
import math
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .documents import DocumentStore
from .errors import InvalidInput, RevisionConflict
from .references import COORDINATE_SPACE
from .workspace import Workspace, revision_of

SCHEMA_VERSION = 1
FILENAME = "ink.json"

PEN = "pen"
HIGHLIGHTER = "highlighter"
# Not a line but words marked: a rectangle to each line of them.
TEXT = "text"
TOOLS = (PEN, HIGHLIGHTER, TEXT)

# Far more than a hand puts on a paper; what they stop is a request that is
# not ink at all from being written into the project.
MAX_STROKES = 20_000
MAX_POINTS = 5_000
# A stroke's width, as a fraction of the page's width.
MAX_WIDTH = 0.1
# The lines of one mark over text — a page has some sixty — and what it says.
MAX_RECTS = 2_000
MAX_TEXT = 10_000

# How a highlighter stroke lets the text under it show: here and in the viewer.
HIGHLIGHTER_OPACITY = 0.4
# How far from a point of a stroke the line starts to bend toward the next one,
# as a fraction of the page's width: `CORNER` in `frontend/src/pdf/ink.ts`.
CORNER = 0.003

# How far a page can be turned from how the PDF has it, clockwise.
TURNS = (90, 180, 270)

# More blank pages than a hand adds to a paper.
MAX_INSERTED = 500

_ID_RE = re.compile(r"^ink-[0-9a-z]{8,40}$")
_SHEET_RE = re.compile(r"^pg-[0-9a-z]{8,40}$")
_COLOR_RE = re.compile(r"^#[0-9a-f]{6}$")


@dataclass(frozen=True)
class Ink:
    """A paper's strokes, its pages' turns, and the revision of the file they were read from."""

    document_id: str
    revision: str | None
    strokes: list[dict[str, Any]]
    rotations: dict[int, int]
    inserted: list[dict[str, Any]]
    hidden: list[int | str]

    def to_json(self) -> dict[str, Any]:
        return {
            "document_id": self.document_id,
            "revision": self.revision,
            "strokes": self.strokes,
            # JSON has no numbers for names: page numbers as text.
            "rotations": {str(page): turn for page, turn in sorted(self.rotations.items())},
            "inserted": self.inserted,
            "hidden": self.hidden,
        }


class InkStore:
    def __init__(self, workspace: Workspace, documents: DocumentStore) -> None:
        self._workspace = workspace
        self._documents = documents

    def path(self, document_id: str) -> Path:
        return self._documents.dir_for(document_id) / FILENAME

    def read(self, document_id: str) -> Ink:
        """The strokes on a paper; none, and no revision, where nothing was drawn."""
        document = self._documents.get(document_id)
        path = self._workspace.resolve_inside(self.path(document_id))
        if not path.is_file():
            return Ink(document_id, None, [], {}, [], [])
        text = path.read_text(encoding="utf-8")
        try:
            payload = json.loads(text)
            raw = payload["strokes"]
            # Absent from a file written before pages could be turned, added or hidden.
            turned = payload.get("rotations", {})
            added = payload.get("inserted", [])
            out = payload.get("hidden", [])
        except (json.JSONDecodeError, KeyError, TypeError, AttributeError) as exc:
            # Said, rather than read as empty: the next save would then replace
            # a file that a merge or an editor damaged, and whatever is in it.
            raise InvalidInput(
                f"The ink on {document.display_title!r} could not be read: "
                f"{FILENAME} is not what Litmark wrote.",
                document_id=document_id,
            ) from exc
        inserted = validate_inserted(added, document.page_count)
        sheets = {sheet["id"] for sheet in inserted}
        return Ink(
            document_id,
            revision_of(text),
            validate_strokes(raw, document.page_count, sheets),
            validate_rotations(turned, document.page_count),
            inserted,
            validate_hidden(out, document.page_count, sheets),
        )

    def write(
        self,
        document_id: str,
        strokes: Sequence[Any],
        *,
        expected_revision: str | None,
        rotations: Any = None,
        inserted: Any = None,
        hidden: Any = None,
    ) -> str:
        """Replace a paper's strokes, if they are still as the writer read them.

        ``rotations`` replaces its pages' turns with them, ``inserted`` its
        blank pages and ``hidden`` the pages out of the way. Any of them left
        out — by a window opened before there was such a thing, which knows of
        none — stays as it is.

        Returns the new revision. No snapshot is kept in ``.research/history/``
        and no row in the record of edits: ink is saved every few strokes, and
        git holds its history.
        """
        document = self._documents.get(document_id)
        pages = document.page_count
        kept = self.read(document_id) if None in (rotations, inserted, hidden) else None
        turned = kept.rotations if rotations is None else validate_rotations(rotations, pages)  # type: ignore[union-attr]
        added = kept.inserted if inserted is None else validate_inserted(inserted, pages)  # type: ignore[union-attr]
        sheets = {sheet["id"] for sheet in added}
        out = kept.hidden if hidden is None else validate_hidden(hidden, pages, sheets)  # type: ignore[union-attr]
        # A blank page gone with the list it was in is no longer hidden either.
        out = [key for key in out if isinstance(key, int) or key in sheets]
        clean = validate_strokes(strokes, pages, sheets)
        text = serialize(document.sha256, clean, turned, added, out)
        try:
            revision, _previous = self._workspace.write_versioned(
                self.path(document_id),
                text,
                expected_revision=expected_revision,
                snapshot=False,
            )
        except RevisionConflict as conflict:
            # Without the two texts a note's conflict carries: the writer reads
            # the strokes again and replays its own, it does not compare files.
            raise RevisionConflict(
                "The ink on this paper changed since it was read.",
                expected_revision=expected_revision,
                actual_revision=conflict.details.get("actual_revision"),  # type: ignore[arg-type]
            ) from None
        return revision

    def annotated_pdf(self, document_id: str, pdf_path: Path) -> bytes:
        """A copy of the paper with its ink on it. The file at ``pdf_path`` is only read."""
        ink = self.read(document_id)
        return annotated_pdf(
            pdf_path.read_bytes(), ink.strokes, ink.rotations, ink.inserted, ink.hidden
        )


# ------------------------------------------------------------ validation


def validate_strokes(
    raw: Any, page_count: int | None = None, sheets: set[str] | None = None
) -> list[dict[str, Any]]:
    """Strokes as they are stored: checked, clamped to the page, rounded.

    ``sheets`` are the blank pages the paper has: a stroke that says it is on
    one must be on one of them.
    """
    if not isinstance(raw, list):
        raise InvalidInput("Ink is a list of strokes.")
    if len(raw) > MAX_STROKES:
        raise InvalidInput(f"More than {MAX_STROKES} strokes on one paper.")
    strokes: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, item in enumerate(raw):
        stroke = _validate_stroke(item, index, page_count)
        sheet = item.get("sheet")
        if sheet is not None:
            if not isinstance(sheet, str) or sheet not in (sheets or ()):
                raise InvalidInput(f"Stroke {index + 1} is on a blank page the paper does not have.")
            # After its page, so the lines that have none are as they were.
            stroke = {"id": stroke["id"], "page": stroke["page"], "sheet": sheet, **stroke}
        if stroke["id"] in seen:
            raise InvalidInput(f"Two strokes are called {stroke['id']!r}.")
        seen.add(stroke["id"])
        strokes.append(stroke)
    return strokes


def validate_rotations(raw: Any, page_count: int | None = None) -> dict[int, int]:
    """The turns of a paper's pages, as they are stored: only the pages not upright.

    Page numbers come as text, JSON having no other names. An upright page
    (``0``) is not kept; a turn that is not a quarter is refused.
    """
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise InvalidInput("The turns of the pages must be given by page number.")
    turned: dict[int, int] = {}
    for key, value in raw.items():
        try:
            page = int(key)
        except (TypeError, ValueError):
            raise InvalidInput(f"{key!r} is not a page number.") from None
        if page < 1 or (page_count is not None and page > page_count):
            raise InvalidInput(f"Page {page} is not a page of this paper.")
        if isinstance(value, bool) or not isinstance(value, int) or value % 360 not in (0, *TURNS):
            raise InvalidInput(f"Page {page} is turned by {value!r}: a page turns by quarters.")
        if value % 360:
            turned[page] = value % 360
    return dict(sorted(turned.items()))


def validate_inserted(raw: Any, page_count: int | None = None) -> list[dict[str, Any]]:
    """The blank pages added to a paper, in the order they are read in.

    Each has an id and the page of the PDF it comes after, ``0`` for before
    the first. Several after one page are in the order they are listed.
    """
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise InvalidInput("The blank pages of a paper are a list.")
    if len(raw) > MAX_INSERTED:
        raise InvalidInput(f"More than {MAX_INSERTED} blank pages in one paper.")
    sheets: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            raise InvalidInput("A blank page is given by its id and the page it comes after.")
        sheet_id, after = item.get("id"), item.get("after")
        if not isinstance(sheet_id, str) or not _SHEET_RE.match(sheet_id):
            raise InvalidInput("A blank page has no usable id.")
        if sheet_id in seen:
            raise InvalidInput(f"Two blank pages are called {sheet_id!r}.")
        if isinstance(after, bool) or not isinstance(after, int) or after < 0:
            raise InvalidInput(f"Blank page {sheet_id!r} comes after no page.")
        if page_count is not None and after > page_count:
            raise InvalidInput(f"Blank page {sheet_id!r} comes after page {after} of {page_count}.")
        seen.add(sheet_id)
        sheets.append({"id": sheet_id, "after": after})
    # By the page each comes after; those after one page stay in their order.
    return sorted(sheets, key=lambda sheet: sheet["after"])


def validate_hidden(
    raw: Any, page_count: int | None = None, sheets: set[str] | None = None
) -> list[int | str]:
    """The pages out of the way: pages of the PDF by number, then blank pages by id."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise InvalidInput("The hidden pages of a paper are a list.")
    pages: set[int] = set()
    blanks: set[str] = set()
    for key in raw:
        if isinstance(key, str):
            # One that names a blank page since gone is let go of, not refused:
            # another window may have removed it.
            if not _SHEET_RE.match(key):
                raise InvalidInput(f"{key!r} is neither a page number nor a blank page.")
            if sheets is None or key in sheets:
                blanks.add(key)
        elif isinstance(key, int) and not isinstance(key, bool):
            if key < 1 or (page_count is not None and key > page_count):
                raise InvalidInput(f"Page {key} is not a page of this paper.")
            pages.add(key)
        else:
            raise InvalidInput(f"{key!r} is neither a page number nor a blank page.")
    return [*sorted(pages), *sorted(blanks)]


def page_order(
    page_count: int,
    inserted: Sequence[dict[str, Any]] = (),
    hidden: Sequence[int | str] = (),
) -> list[int | str]:
    """The pages as they are read: those of the PDF by number and blank ones by id, hidden ones left out."""
    out = set(hidden)
    after: dict[int, list[str]] = {}
    for sheet in inserted:
        after.setdefault(min(int(sheet["after"]), page_count), []).append(sheet["id"])
    order: list[int | str] = list(after.get(0, []))
    for page in range(1, page_count + 1):
        order.append(page)
        order.extend(after.get(page, []))
    return [key for key in order if key not in out]


def _validate_stroke(item: Any, index: int, page_count: int | None) -> dict[str, Any]:
    where = f"Stroke {index + 1}"
    if not isinstance(item, dict):
        raise InvalidInput(f"{where} is not a stroke.")
    stroke_id = item.get("id")
    if not isinstance(stroke_id, str) or not _ID_RE.match(stroke_id):
        raise InvalidInput(f"{where} has no usable id.")
    page = item.get("page")
    if not isinstance(page, int) or isinstance(page, bool) or page < 1:
        raise InvalidInput(f"{where} is on no page.")
    if page_count and page > page_count:
        raise InvalidInput(f"{where} is on page {page} of a paper of {page_count}.")
    tool = item.get("tool")
    if tool not in TOOLS:
        raise InvalidInput(f"{where} was drawn with neither a pen nor a highlighter.")
    color = item.get("color")
    if not isinstance(color, str) or not _COLOR_RE.match(color.lower()):
        raise InvalidInput(f"{where} has a colour that is not #rrggbb.")
    if tool == TEXT:
        text = item.get("text", "")
        if not isinstance(text, str) or len(text) > MAX_TEXT:
            raise InvalidInput(f"{where} does not say what text it marks.")
        return {
            "id": stroke_id,
            "page": page,
            "tool": tool,
            "color": color.lower(),
            "rects": _validate_rects(item.get("rects"), where),
            "text": text,
        }
    width = _number(item.get("width"))
    if width is None or not 0 < width <= MAX_WIDTH:
        raise InvalidInput(f"{where} has no usable width.")
    points = item.get("points")
    if not isinstance(points, list) or not points:
        raise InvalidInput(f"{where} has no points.")
    if len(points) > MAX_POINTS:
        raise InvalidInput(f"{where} has more than {MAX_POINTS} points.")
    clean: list[list[float]] = []
    for point in points:
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            raise InvalidInput(f"{where} has a point that is not [x, y].")
        x, y = _number(point[0]), _number(point[1])
        if x is None or y is None:
            raise InvalidInput(f"{where} has a point that is not [x, y].")
        clean.append([_unit(x), _unit(y)])
    return {
        "id": stroke_id,
        "page": page,
        "tool": tool,
        "color": color.lower(),
        "width": round(width, 5),
        "points": clean,
    }


def _validate_rects(raw: Any, where: str) -> list[list[float]]:
    """The lines of a mark over text: on the page, left before right, top before bottom."""
    if not isinstance(raw, list) or not raw:
        raise InvalidInput(f"{where} marks no text.")
    if len(raw) > MAX_RECTS:
        raise InvalidInput(f"{where} has more than {MAX_RECTS} lines.")
    rects: list[list[float]] = []
    for rect in raw:
        if not isinstance(rect, (list, tuple)) or len(rect) != 4:
            raise InvalidInput(f"{where} has a line that is not [x0, y0, x1, y1].")
        values = [_number(value) for value in rect]
        if any(value is None for value in values):
            raise InvalidInput(f"{where} has a line that is not [x0, y0, x1, y1].")
        x0, y0, x1, y1 = (_unit(value) for value in values if value is not None)
        x0, x1 = min(x0, x1), max(x0, x1)
        y0, y1 = min(y0, y1), max(y0, y1)
        # A line of no size, once it is on the page, marks nothing.
        if x1 > x0 and y1 > y0:
            rects.append([x0, y0, x1, y1])
    if not rects:
        raise InvalidInput(f"{where} marks no text.")
    return rects


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _unit(value: float) -> float:
    """Inside the page, to the ten-thousandth: a twelfth of a pixel on a wide screen."""
    return round(min(1.0, max(0.0, value)), 4)


def serialize(
    document_sha256: str,
    strokes: Sequence[dict[str, Any]],
    rotations: dict[int, int] | None = None,
    inserted: Sequence[dict[str, Any]] | None = None,
    hidden: Sequence[int | str] | None = None,
) -> str:
    """The file's text: one stroke to a line, so a diff shows the strokes that changed.

    The pages' turns, the blank pages and the hidden ones are each a line of
    their own before the strokes, and only where there are any: a paper with
    none has the file it always had.
    """
    head = json.dumps(
        {
            "version": SCHEMA_VERSION,
            "coordinate_space": COORDINATE_SPACE,
            "document_sha256": document_sha256,
        },
        indent=2,
    )
    lines = ",\n".join(
        "    " + json.dumps(stroke, separators=(",", ":"), ensure_ascii=True) for stroke in strokes
    )
    body = f"[\n{lines}\n  ]" if strokes else "[]"
    turned = ""
    if rotations:
        named = {str(page): turn for page, turn in sorted(rotations.items())}
        turned = f',\n  "rotations": {json.dumps(named, separators=(", ", ": "))}'
    if inserted:
        turned += f',\n  "inserted": {json.dumps(list(inserted), separators=(", ", ": "))}'
    if hidden:
        turned += f',\n  "hidden": {json.dumps(list(hidden), separators=(", ", ": "))}'
    return f'{head[:-2]}{turned},\n  "strokes": {body}\n}}\n'


# ---------------------------------------------------------------- export


def annotated_pdf(
    data: bytes,
    strokes: Sequence[dict[str, Any]],
    rotations: dict[int, int] | None = None,
    inserted: Sequence[dict[str, Any]] | None = None,
    hidden: Sequence[int | str] | None = None,
) -> bytes:
    """The PDF in ``data`` with one ``/Ink`` annotation for each stroke.

    A page in ``rotations`` is turned in the copy, as it is read here. The
    strokes are placed first, on the page as the PDF has it — which is what
    their coordinates are of — and turn with it.

    The blank pages in ``inserted`` are in the copy where they are read, each
    the size of the page it comes after, with what was written on them; the
    pages in ``hidden`` are not in it.

    Annotations rather than marks drawn into the page: another application
    shows them, and can still move or delete them. Each carries an appearance
    stream, without which several readers — Preview among them — show nothing.

    Marked text is a ``/Highlight`` annotation: what another application makes
    when text is highlighted in it, and treats as that.
    """
    from pypdf import PdfReader, PdfWriter
    from pypdf.errors import PyPdfError

    try:
        writer = PdfWriter(clone_from=PdfReader(io.BytesIO(data)))
        count = len(writer.pages)
        # Where each page is in the copy as it is put together: the pages of
        # the PDF by number and the blank ones by id.
        order: list[int | str] = list(range(1, count + 1))
        for sheet in inserted or ():
            anchor = min(int(sheet["after"]), count)
            at = order.index(anchor) + 1 if anchor >= 1 else 0
            # After the blank pages already put after the same page.
            while at < len(order) and isinstance(order[at], str):
                at += 1
            like = _Placing.of(writer.pages[order.index(max(anchor, 1))]) if count else None
            width, height = like.displayed_size if like else (612.0, 792.0)
            writer.insert_blank_page(width=width, height=height, index=at)
            order.insert(at, sheet["id"])

        by_page: dict[int | str, list[dict[str, Any]]] = {}
        for stroke in strokes:
            by_page.setdefault(stroke.get("sheet") or int(stroke["page"]), []).append(stroke)
        for key, on_page in by_page.items():
            if key not in order:
                continue  # Drawn on a page this file does not have: nowhere to put it.
            index = order.index(key)
            placing = _Placing.of(writer.pages[index])
            # Pen lines last, so that they lie over the highlighter's strokes
            # and over marked text, as they do on screen.
            for stroke in sorted(on_page, key=lambda item: item["tool"] == PEN):
                make = _highlight_annotation if stroke["tool"] == TEXT else _ink_annotation
                writer.add_annotation(index, make(writer, stroke, placing))
        for number, turn in sorted((rotations or {}).items()):
            if number in order:
                writer.pages[order.index(number)].rotate(turn)
        # From the end, so that the pages before one taken out stay where they are.
        gone = set(hidden or ())
        for index in range(len(order) - 1, -1, -1):
            if order[index] in gone and len(writer.pages) > 1:
                writer.remove_page(index)
        out = io.BytesIO()
        writer.write(out)
    except PyPdfError as exc:
        raise InvalidInput(f"A copy with the ink on it could not be made: {exc}") from exc
    return out.getvalue()


@dataclass(frozen=True)
class _Placing:
    """Where the displayed page lies in the PDF's own coordinates.

    The way back from a stored point: the inverse of ``_visible_box`` and
    ``_rotate_box`` in ``extraction.py``, which take text from user space
    (origin bottom-left, before the page's rotation) to fractions of the page
    as displayed (crop box ∩ media box, rotated, origin top-left).
    """

    x0: float
    y0: float
    x1: float
    y1: float
    rotation: int

    @classmethod
    def of(cls, page: Any) -> _Placing:
        media = _box(page.mediabox)
        crop = _box(page.cropbox)
        x0, y0 = max(media[0], crop[0]), max(media[1], crop[1])
        x1, y1 = min(media[2], crop[2]), min(media[3], crop[3])
        if x1 - x0 <= 1 or y1 - y0 <= 1:
            x0, y0, x1, y1 = media
        return cls(x0, y0, x1, y1, int(page.rotation or 0) % 360)

    @property
    def displayed_size(self) -> tuple[float, float]:
        """The page as it is shown, in points: its width and its height."""
        width, height = self.x1 - self.x0, self.y1 - self.y0
        return (height, width) if self.rotation in (90, 270) else (width, height)

    @property
    def displayed_width(self) -> float:
        """The width the page is shown at, in points: what a stroke's width is a fraction of."""
        sideways = self.rotation in (90, 270)
        return (self.y1 - self.y0) if sideways else (self.x1 - self.x0)

    def to_user_space(self, u: float, v: float) -> tuple[float, float]:
        width, height = self.x1 - self.x0, self.y1 - self.y0
        if self.rotation == 90:
            return self.x0 + v * width, self.y0 + u * height
        if self.rotation == 180:
            return self.x1 - u * width, self.y0 + v * height
        if self.rotation == 270:
            return self.x1 - v * width, self.y1 - u * height
        return self.x0 + u * width, self.y1 - v * height


def _box(values: Any) -> tuple[float, float, float, float]:
    x0, y0, x1, y1 = (float(value) for value in values)
    return (min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))


def _ink_annotation(writer: Any, stroke: dict[str, Any], placing: _Placing) -> Any:
    from pypdf.generic import (
        ArrayObject,
        DecodedStreamObject,
        DictionaryObject,
        FloatObject,
        NameObject,
        NumberObject,
        TextStringObject,
    )

    def numbers(values: Sequence[float]) -> ArrayObject:
        return ArrayObject(FloatObject(round(value, 2)) for value in values)

    points = [placing.to_user_space(x, y) for x, y in stroke["points"]]
    width = max(0.1, float(stroke["width"]) * placing.displayed_width)
    reach = width / 2 + 1
    rect = [
        min(x for x, _ in points) - reach,
        min(y for _, y in points) - reach,
        max(x for x, _ in points) + reach,
        max(y for _, y in points) + reach,
    ]
    red, green, blue = (int(stroke["color"][i : i + 2], 16) / 255 for i in (1, 3, 5))
    marker = stroke["tool"] == HIGHLIGHTER

    # The appearance is drawn in the page's own coordinates: its box is the
    # annotation's rectangle, so nothing is scaled or moved on the way.
    content = [f"{red:.3f} {green:.3f} {blue:.3f} RG", f"{width:.2f} w", "1 J", "1 j"]
    if marker:
        content.insert(0, "/Marker gs")
    content.append(_path_operators(points, CORNER * placing.displayed_width))
    content.append("S")
    form = DecodedStreamObject()
    form.set_data(("q\n" + "\n".join(content) + "\nQ\n").encode("ascii"))
    form.update(
        {
            NameObject("/Type"): NameObject("/XObject"),
            NameObject("/Subtype"): NameObject("/Form"),
            NameObject("/BBox"): numbers(rect),
        }
    )
    if marker:
        state = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/ExtGState"),
                NameObject("/CA"): FloatObject(HIGHLIGHTER_OPACITY),
                NameObject("/ca"): FloatObject(HIGHLIGHTER_OPACITY),
                # Darkens the paper and leaves the letters black, as ink on paper does.
                NameObject("/BM"): NameObject("/Multiply"),
            }
        )
        form[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/ExtGState"): DictionaryObject({NameObject("/Marker"): state})}
        )

    annotation = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Annot"),
            NameObject("/Subtype"): NameObject("/Ink"),
            NameObject("/NM"): TextStringObject(stroke["id"]),
            NameObject("/Rect"): numbers(rect),
            NameObject("/InkList"): ArrayObject(
                [numbers([value for point in points for value in point])]
            ),
            NameObject("/C"): numbers([red, green, blue]),
            NameObject("/BS"): DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/Border"),
                    NameObject("/W"): FloatObject(round(width, 2)),
                    NameObject("/S"): NameObject("/S"),
                }
            ),
            # Printed with the page.
            NameObject("/F"): NumberObject(4),
            # A stream has to be an object of its own in the file; pypdf has no
            # public way to make it one ahead of the annotation that names it.
            NameObject("/AP"): DictionaryObject({NameObject("/N"): writer._add_object(form)}),
        }
    )
    if marker:
        # For an application that draws the stroke itself instead of using
        # the appearance given.
        annotation[NameObject("/CA")] = FloatObject(HIGHLIGHTER_OPACITY)
        annotation[NameObject("/BM")] = NameObject("/Multiply")
    return annotation


def _highlight_annotation(writer: Any, stroke: dict[str, Any], placing: _Placing) -> Any:
    """Marked text, as the annotation a PDF application makes of highlighted text."""
    from pypdf.generic import (
        ArrayObject,
        DecodedStreamObject,
        DictionaryObject,
        FloatObject,
        NameObject,
        NumberObject,
        TextStringObject,
    )

    def numbers(values: Sequence[float]) -> ArrayObject:
        return ArrayObject(FloatObject(round(value, 2)) for value in values)

    # Each line by its four corners as the page is displayed — top-left,
    # top-right, bottom-left, bottom-right, the order readers expect — so that
    # on a rotated page the mark still runs along the text.
    quads = [
        [
            placing.to_user_space(x0, y0),
            placing.to_user_space(x1, y0),
            placing.to_user_space(x0, y1),
            placing.to_user_space(x1, y1),
        ]
        for x0, y0, x1, y1 in stroke["rects"]
    ]
    corners = [corner for quad in quads for corner in quad]
    rect = [
        min(x for x, _ in corners),
        min(y for _, y in corners),
        max(x for x, _ in corners),
        max(y for _, y in corners),
    ]
    red, green, blue = (int(stroke["color"][i : i + 2], 16) / 255 for i in (1, 3, 5))

    content = ["/Marker gs", f"{red:.3f} {green:.3f} {blue:.3f} rg"]
    for top_left, top_right, bottom_left, bottom_right in quads:
        content.append(
            " ".join(
                f"{x:.2f} {y:.2f} {operator}"
                for (x, y), operator in (
                    (top_left, "m"),
                    (top_right, "l"),
                    (bottom_right, "l"),
                    (bottom_left, "l"),
                )
            )
            + " h"
        )
    content.append("f")
    form = DecodedStreamObject()
    form.set_data(("q\n" + "\n".join(content) + "\nQ\n").encode("ascii"))
    state = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/ExtGState"),
            NameObject("/CA"): FloatObject(HIGHLIGHTER_OPACITY),
            NameObject("/ca"): FloatObject(HIGHLIGHTER_OPACITY),
            # Darkens the paper and leaves the letters black, as ink on paper does.
            NameObject("/BM"): NameObject("/Multiply"),
        }
    )
    form.update(
        {
            NameObject("/Type"): NameObject("/XObject"),
            NameObject("/Subtype"): NameObject("/Form"),
            NameObject("/BBox"): numbers(rect),
            NameObject("/Resources"): DictionaryObject(
                {NameObject("/ExtGState"): DictionaryObject({NameObject("/Marker"): state})}
            ),
        }
    )
    return DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Annot"),
            NameObject("/Subtype"): NameObject("/Highlight"),
            NameObject("/NM"): TextStringObject(stroke["id"]),
            NameObject("/Rect"): numbers(rect),
            NameObject("/QuadPoints"): numbers(
                [value for quad in quads for corner in quad for value in corner]
            ),
            NameObject("/C"): numbers([red, green, blue]),
            # For an application that draws the mark itself instead of using
            # the appearance given.
            NameObject("/CA"): FloatObject(HIGHLIGHTER_OPACITY),
            # What it marks: shown by a reader beside the mark, and found by a search.
            NameObject("/Contents"): TextStringObject(stroke.get("text", "")),
            # Printed with the page.
            NameObject("/F"): NumberObject(4),
            NameObject("/AP"): DictionaryObject({NameObject("/N"): writer._add_object(form)}),
        }
    )


def _path_operators(points: Sequence[tuple[float, float]], reach: float) -> str:
    """The stroke as the viewer draws it: straight between its points, each rounded off.

    The same construction as ``strokePath`` in ``frontend/src/pdf/ink.ts`` —
    the line bends past each point from ``reach`` before it to ``reach`` after,
    or from halfway where the points are closer than that — with each
    quadratic curve written as the cubic one PDF has.
    """

    def toward(a: tuple[float, float], b: tuple[float, float]) -> tuple[float, float]:
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        part = 0.0 if length == 0 else min(0.5, reach / length)
        return (a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part)

    first, last = points[0], points[-1]
    parts = [f"{first[0]:.2f} {first[1]:.2f} m"]
    # With fewer than three points there is nothing to bend past. A single
    # point is a line of no length, which round caps make a dot.
    at = first
    for index in range(1, len(points) - 1):
        bend = points[index]
        enter = toward(bend, points[index - 1])
        leave = toward(bend, points[index + 1])
        if (round(enter[0], 2), round(enter[1], 2)) != (round(at[0], 2), round(at[1], 2)):
            parts.append(f"{enter[0]:.2f} {enter[1]:.2f} l")
        one = (enter[0] + (bend[0] - enter[0]) * 2 / 3, enter[1] + (bend[1] - enter[1]) * 2 / 3)
        two = (leave[0] + (bend[0] - leave[0]) * 2 / 3, leave[1] + (bend[1] - leave[1]) * 2 / 3)
        parts.append(
            f"{one[0]:.2f} {one[1]:.2f} {two[0]:.2f} {two[1]:.2f} {leave[0]:.2f} {leave[1]:.2f} c"
        )
        at = leave
    parts.append(f"{last[0]:.2f} {last[1]:.2f} l")
    return "\n".join(parts)
