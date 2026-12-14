"""Document ingestion, stored extraction, summaries, and keyword search.

Extraction status and summary status are tracked separately: a summary that
never ran, or failed, must not make a perfectly readable PDF look unavailable.
"""

from __future__ import annotations

import json
import logging
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .errors import InvalidInput, NotFound
from .extraction import (
    EXTRACTION_VERSION,
    DocumentExtraction,
    ExtractionError,
    PageExtraction,
    clean_authors,
    clean_title,
    extract_pdf,
    normalize_text,
    pdf_metadata,
)
from .textindex import Found, Section, TextIndex, outline_of_pdf, query_terms
from .workspace import Workspace, atomic_write_bytes, atomic_write_text, revision_of, sha256_bytes, utcnow

log = logging.getLogger(__name__)

SCHEMA_VERSION = 1
MAX_TITLE_CHARS = 400
MAX_URL_CHARS = 2000
PDF_MAGIC = b"%PDF-"

# Extraction status
PENDING = "pending"
RUNNING = "running"
OK = "ok"
FAILED = "failed"

# Tags
MAX_TAG_CHARS = 60
MAX_TAGS_PER_DOCUMENT = 40
UNTAGGED = "untagged"

# Summary status
NONE = "none"
QUEUED = "queued"
READY = "ready"
UNAVAILABLE = "unavailable"


@dataclass
class Document:
    document_id: str
    sha256: str
    original_filename: str
    byte_size: int
    imported_at: str
    title: str | None = None
    authors: str | None = None
    year: int | None = None
    page_count: int | None = None
    # Labels the user puts on a paper to gather it with others: a field, a
    # year's job market, a candidate. Kept in metadata.json, so they travel.
    tags: list[str] = field(default_factory=list)
    # Who said what the title, authors and year are: `user`, `agent`, or
    # `mcp:<client>`. None while they are only what the PDF file says of itself.
    details_by: str | None = None
    # Where the paper is on the web for anyone to read: the page it is given
    # out from. Not where the PDF here was got from, which nothing records.
    url: str | None = None
    extraction: dict[str, Any] = field(default_factory=dict)
    summary: dict[str, Any] = field(default_factory=dict)

    @property
    def display_title(self) -> str:
        return self.title or Path(self.original_filename).stem or self.document_id

    @property
    def author_surnames(self) -> list[str]:
        return [surname for surname in map(surname_of, author_names(self.authors)) if surname]

    @property
    def label(self) -> str | None:
        """How the paper is spoken of: ``Olley & Pakes (1996)``.

        Unknown without authors — a year alone names nothing, and a title is
        already what ``display_title`` gives.
        """
        surnames = self.author_surnames
        if not surnames:
            return None
        if len(surnames) > 2:
            who = f"{surnames[0]} et al."
        else:
            who = " & ".join(surnames)
        return f"{who} ({self.year})" if self.year else who

    @property
    def readable(self) -> bool:
        """The PDF can always be read once stored, whatever extraction did."""
        return True

    @property
    def searchable(self) -> bool:
        return self.extraction.get("status") == OK and self.extraction.get("quality") != "none"

    def to_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "document_id": self.document_id,
            "sha256": self.sha256,
            "original_filename": self.original_filename,
            "byte_size": self.byte_size,
            "imported_at": self.imported_at,
            "title": self.title,
            "authors": self.authors,
            "year": self.year,
            "page_count": self.page_count,
            "tags": self.tags,
            "details_by": self.details_by,
            "url": self.url,
            "extraction": self.extraction,
            "summary": self.summary,
        }

    def api_json(self, *, summary_text: str | None = None) -> dict[str, Any]:
        payload = self.to_json()
        payload.pop("schema_version", None)
        payload["display_title"] = self.display_title
        payload["label"] = self.label
        payload["searchable"] = self.searchable
        if summary_text is not None:
            payload["summary_text"] = summary_text
            payload["summary_revision"] = revision_of(summary_text)
        return payload

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> Document:
        title, authors = data.get("title"), data.get("authors")
        if not data.get("details_by"):
            # Still only what the file says of itself, so cleaned on the way in
            # as well as at import: a project holds papers imported before a
            # kind of junk was recognised. What someone set is left as set.
            title, authors = clean_title(title), clean_authors(authors)
        return cls(
            document_id=data["document_id"],
            sha256=data["sha256"],
            original_filename=data.get("original_filename", "document.pdf"),
            byte_size=int(data.get("byte_size", 0)),
            imported_at=data.get("imported_at", ""),
            title=title,
            authors=authors,
            year=data.get("year"),
            page_count=data.get("page_count"),
            tags=[str(tag) for tag in data.get("tags") or []],
            details_by=data.get("details_by") or None,
            url=data.get("url") or None,
            extraction=data.get("extraction") or {},
            summary=data.get("summary") or {},
        )


@dataclass
class SearchHit:
    document_id: str
    document_title: str
    page_number: int
    page_label: str | None
    snippet: str
    quote: str
    score: float
    # The passage the words were found in, whole: about a paragraph, as it is
    # read. Empty where the library was searched without its index.
    passage: str = ""
    # The section of the paper the passage is in, where its sections are known.
    section: str | None = None

    def to_json(self) -> dict[str, Any]:
        payload = {
            "document_id": self.document_id,
            "document_title": self.document_title,
            "page_number": self.page_number,
            "page_label": self.page_label,
            "snippet": self.snippet,
            "quote": self.quote,
            "score": round(self.score, 4),
        }
        if self.passage:
            payload["passage"] = self.passage
        if self.section:
            payload["section"] = self.section
        return payload


class DocumentStore:
    def __init__(self, workspace: Workspace, *, max_upload_bytes: int = 64 * 1024 * 1024) -> None:
        self._workspace = workspace
        self._lock = threading.RLock()
        self._extraction_cache: dict[str, tuple[float, DocumentExtraction]] = {}
        self.max_upload_bytes = max_upload_bytes
        # Set when the project has storage: fetches a paper's extracted text
        # that this machine does not have yet. Returns whether it is here now.
        self.fetch_pages: Callable[[str], bool] | None = None
        # Papers storage had no text for, so a search does not ask again for
        # each of them on every query. Cleared whenever the project syncs.
        self._no_pages: set[str] = set()
        # What the papers say, in passages, and their sections: derived from
        # the extracted text and made again whenever that changes (`textindex.py`).
        self._index = TextIndex(workspace.state_dir / "index.sqlite")
        self._index_lock = threading.Lock()

    # ---------------------------------------------------------------- paths

    def dir_for(self, document_id: str) -> Path:
        return self._workspace.document_dir(document_id)

    def pdf_path(self, document_id: str) -> Path:
        return self.dir_for(document_id) / "original.pdf"

    def metadata_path(self, document_id: str) -> Path:
        return self.dir_for(document_id) / "metadata.json"

    def pages_path(self, document_id: str) -> Path:
        return self.dir_for(document_id) / "pages.json"

    def summary_path(self, document_id: str) -> Path:
        return self.dir_for(document_id) / "summary.md"

    # ----------------------------------------------------------- read model

    def list(self) -> list[Document]:
        documents: list[Document] = []
        root = self._workspace.documents_dir
        if not root.is_dir():
            return documents
        for entry in sorted(root.iterdir()):
            if not entry.is_dir():
                continue
            metadata = entry / "metadata.json"
            if not metadata.is_file():
                continue
            try:
                documents.append(Document.from_json(json.loads(metadata.read_text("utf-8"))))
            except (json.JSONDecodeError, KeyError) as exc:
                log.warning("Skipping unreadable metadata at %s: %s", metadata, exc)
        return documents

    def get(self, document_id: str) -> Document:
        path = self._workspace.resolve_inside(self.metadata_path(document_id))
        if not path.is_file():
            raise NotFound(f"No document {document_id!r}.", document_id=document_id)
        return Document.from_json(json.loads(path.read_text("utf-8")))

    def find_by_hash(self, sha256: str) -> Document | None:
        for document in self.list():
            if document.sha256 == sha256:
                return document
        return None

    def save(self, document: Document) -> Document:
        atomic_write_text(
            self.metadata_path(document.document_id),
            json.dumps(document.to_json(), indent=2, ensure_ascii=False) + "\n",
        )
        return document

    def update(self, document_id: str, change: Callable[[Document], None]) -> Document:
        """Read a paper's metadata, change it, and write it back, as one step.

        Several things write this file — extraction in a worker thread, the
        summary's status from the agent's loop, the user's tags from a request
        — and each changes its own part. Done as separate reads and writes, a
        slow writer puts back what it read and erases what a quicker one wrote
        meanwhile. Every change to stored metadata goes through here.
        """
        with self._lock:
            document = self.get(document_id)
            change(document)
            return self.save(document)

    # ----------------------------------------------------------------- tags

    def all_tags(self) -> list[dict[str, Any]]:
        """Every tag in use, with how many papers carry it."""
        counts: dict[str, int] = {}
        for document in self.list():
            for tag in document.tags:
                counts[tag] = counts.get(tag, 0) + 1
        return [
            {"tag": tag, "count": counts[tag]} for tag in sorted(counts, key=tag_sort_key)
        ]

    def set_tags(self, document_id: str, tags: list[str]) -> Document:
        """Replace a paper's tags with exactly these."""
        with self._lock:
            known = [entry["tag"] for entry in self.all_tags()]
            document = self.get(document_id)
            document.tags = normalize_tags(tags, known=known)
            return self.save(document)

    def set_details(
        self,
        document_id: str,
        *,
        title: str | None = None,
        authors: list[str] | str | None = None,
        year: int | None = None,
        url: str | None = None,
        by: str,
    ) -> tuple[Document, bool]:
        """Say what a paper is: its title, who wrote it, when, and where it is.

        What the PDF's own metadata gives is often missing or wrong — the date
        the file was made rather than the paper's, a word processor's file
        path for a title. Whatever is passed replaces it; what is left out
        stays. The public link alone can be taken away again, by passing it
        empty. Returns the paper, and whether anything changed.
        """
        with self._lock:
            document = self.get(document_id)
            before = (document.title, document.authors, document.year, document.url)
            if title is not None:
                cleaned = " ".join(str(title).split())
                if not cleaned or len(cleaned) > MAX_TITLE_CHARS:
                    raise InvalidInput(
                        f"A title is between 1 and {MAX_TITLE_CHARS} characters."
                    )
                document.title = cleaned
            if authors is not None:
                names = author_names(authors) if isinstance(authors, str) else [
                    " ".join(str(name).split()) for name in authors
                ]
                names = [name for name in names if name]
                if not names or any(len(name) > 120 for name in names) or len(names) > 60:
                    raise InvalidInput(
                        "Authors are given as full names, one each: "
                        '["G. Steven Olley", "Ariel Pakes"].'
                    )
                document.authors = " and ".join(names)
            if year is not None:
                try:
                    number = int(year)
                except (TypeError, ValueError):
                    raise InvalidInput(f"{year!r} is not a year.") from None
                if not 1400 <= number <= 2200:
                    raise InvalidInput(f"{number} is not a year a paper could be from.")
                document.year = number
            if url is not None:
                document.url = clean_url(url)
            named = (document.title, document.authors, document.year)
            changed = (*named, document.url) != before
            # A link says where the paper is, not what it is: giving one does
            # not vouch for a title and authors nobody has yet read.
            confirms = (title, authors, year) != (None, None, None)
            if not changed and (document.details_by or not confirms):
                return document, False
            if confirms:
                # Said by someone now, even where they only confirmed the file.
                document.details_by = by
            return self.save(document), changed

    def tag(
        self,
        document_ids: list[str],
        *,
        add: list[str] | None = None,
        remove: list[str] | None = None,
    ) -> list[Document]:
        """Add tags to, and remove tags from, several papers at once.

        Returns the papers that actually changed.
        """
        with self._lock:
            known = [entry["tag"] for entry in self.all_tags()]
            adding = normalize_tags(add or [], known=known)
            removing = {tag.casefold() for tag in normalize_tags(remove or [], known=known)}
            documents = [self.get(document_id) for document_id in dict.fromkeys(document_ids)]
            changed: list[Document] = []
            for document in documents:
                kept = [tag for tag in document.tags if tag.casefold() not in removing]
                wanted = normalize_tags([*kept, *adding], known=known)
                if wanted != document.tags:
                    document.tags = wanted
                    changed.append(self.save(document))
            return changed

    def with_tags(self, tags: list[str] | None) -> set[str] | None:
        """IDs of the papers carrying every one of these tags; None for no filter."""
        wanted = [tag.casefold() for tag in normalize_tags(tags or [])]
        if not wanted:
            return None
        return {
            document.document_id
            for document in self.list()
            if all(tag in {own.casefold() for own in document.tags} for tag in wanted)
        }

    def next_id(self) -> str:
        with self._lock:
            # A paper taken out of the library keeps its ID: notes still name
            # it, and passages cited from it still say where they were. Given
            # to the next paper added, those would all point at that one.
            gone = self.removed()
            index = 1
            while (
                self._workspace.documents_dir / f"doc-{index:03d}"
            ).exists() or f"doc-{index:03d}" in gone:
                index += 1
            return f"doc-{index:03d}"

    def removed(self) -> dict[str, dict[str, Any]]:
        """The papers taken out of the library, by ID: what each was, and when it went.

        Kept in the project, and so carried with it to its other machines: an
        ID is not given again anywhere, and a link to a paper that is gone can
        say what it was.
        """
        path = self._workspace.removed_file
        if not path.is_file():
            return {}
        try:
            listed = json.loads(path.read_text("utf-8")).get("documents")
        except (json.JSONDecodeError, AttributeError) as exc:
            log.warning("Could not read %s: %s", path, exc)
            return {}
        return listed if isinstance(listed, dict) else {}

    def _write_removed(self, listed: dict[str, dict[str, Any]]) -> None:
        atomic_write_text(
            self._workspace.removed_file,
            json.dumps({"documents": dict(sorted(listed.items()))}, indent=2, ensure_ascii=False)
            + "\n",
        )

    # ------------------------------------------------------------- ingestion

    def import_pdf(self, data: bytes, filename: str) -> tuple[Document, bool]:
        """Store an uploaded PDF. Returns ``(document, is_duplicate)``.

        Identical bytes resolve to the existing document rather than creating
        an accidental second copy.
        """
        if not data:
            raise InvalidInput("The uploaded file is empty.")
        if len(data) > self.max_upload_bytes:
            raise InvalidInput(
                f"{filename} is {len(data) / 1e6:.1f} MB, over the "
                f"{self.max_upload_bytes / 1e6:.0f} MB limit for this project."
            )
        if not data.lstrip()[:5].startswith(PDF_MAGIC):
            raise InvalidInput(
                f"{filename} does not look like a PDF (no %PDF header). "
                "Only PDF import is supported in this version."
            )

        digest = sha256_bytes(data)
        with self._lock:
            existing = self.find_by_hash(digest)
            if existing is not None:
                return existing, True

            document_id = self.next_id()
            directory = self._workspace.resolve_inside(self.dir_for(document_id))
            directory.mkdir(parents=True, exist_ok=True)
            # The original bytes are stored unchanged and never rewritten.
            atomic_write_bytes(directory / "original.pdf", data)

            info = pdf_metadata(directory / "original.pdf")
            document = Document(
                document_id=document_id,
                sha256=digest,
                original_filename=_safe_filename(filename),
                byte_size=len(data),
                imported_at=utcnow(),
                title=info.get("title"),
                authors=info.get("authors"),
                year=info.get("year"),
                page_count=info.get("page_count"),
                extraction={
                    "status": PENDING,
                    "version": EXTRACTION_VERSION,
                    "quality": None,
                    "warnings": [],
                    "error": None,
                    "encrypted": bool(info.get("encrypted")),
                },
                summary={"status": NONE, "error": None, "generated_at": None},
            )
            return self.save(document), False

    def delete(self, document_id: str) -> str:
        """Take a paper out of the library. Says where what it was is kept.

        Everything of it — the PDF, its text, its summary, what was drawn on
        it — is moved aside, whole, under the project's history, from where
        `restore` puts it back. Its ID is written down as used, and is not
        given to another paper.
        """
        import shutil

        document = self.get(document_id)
        directory = self._workspace.resolve_inside(self.dir_for(document_id))
        with self._lock:
            trash = self._workspace.history_dir / f"deleted-{utcnow().replace(':', '')}-{document_id}"
            trash.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(directory), str(trash))
            listed = self.removed()
            listed[document_id] = {
                "name": document.label or document.display_title,
                "title": document.display_title,
                "sha256": document.sha256,
                "removed_at": utcnow(),
            }
            self._write_removed(listed)
        self._extraction_cache.pop(document_id, None)
        self._unindex(document_id)
        return str(trash.relative_to(self._workspace.root))

    def restore(self, document_id: str, kept_at: str | None = None) -> Document:
        """Put back a paper that was taken out, as it was when it went.

        From where it was moved aside — on this machine: what is kept aside is
        not carried with the project. Refused if there is nothing kept of it
        here, or if something is where it would go back to.
        """
        import shutil

        directory = self._workspace.resolve_inside(self.dir_for(document_id))
        if directory.exists():
            raise InvalidInput(f"There is a paper {document_id} in the library already.")
        history = self._workspace.history_dir
        kept = (
            [self._workspace.resolve_inside(kept_at)]
            if kept_at
            else sorted(history.glob(f"deleted-*-{document_id}"), reverse=True)
        )
        trash = next((path for path in kept if (path / "metadata.json").is_file()), None)
        if trash is None:
            raise NotFound(
                "What was kept of that paper is not on this machine any more, so it "
                "cannot be put back from here. Add its PDF again instead.",
                document_id=document_id,
            )
        with self._lock:
            directory.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(trash), str(directory))
            listed = self.removed()
            if listed.pop(document_id, None) is not None:
                self._write_removed(listed)
        self._extraction_cache.pop(document_id, None)
        return self.get(document_id)

    # ------------------------------------------------------------ extraction

    def run_extraction(self, document_id: str) -> dict[str, Any]:
        """Job handler. Runs in a worker thread; never touches the event loop."""

        def started(document: Document) -> None:
            document.extraction = {**document.extraction, "status": RUNNING, "error": None}

        self.update(document_id, started)

        pdf = self._workspace.resolve_inside(self.pdf_path(document_id))
        try:
            extraction = extract_pdf(pdf)
            # The paper's own table of contents, kept with its text: a machine
            # that has the text and not the PDF still knows its sections.
            extraction.outline = outline_of_pdf(pdf)
            atomic_write_text(
                self.pages_path(document_id),
                json.dumps(extraction.to_json(), ensure_ascii=False) + "\n",
            )
        except Exception as exc:  # noqa: BLE001 - whatever it was, the paper is not left "running"
            # What extraction knows how to fail on says so itself. Anything
            # else is a fault here, in a library under it or in the file, and
            # is the same to the reader: this paper's text was not read. It
            # used to leave the paper marked as being read for ever, with
            # nothing to say why and nothing to try again from.
            if isinstance(exc, ExtractionError):
                kind, error = exc.kind, str(exc)
            else:
                log.exception("Extraction of %s stopped on an error it did not expect", document_id)
                kind = "crashed"
                error = (
                    "Extraction stopped on an error it did not expect: "
                    f"{type(exc).__name__}: {exc}. The original file is stored and can "
                    "still be read; extracting again will fail the same way until that is fixed."
                )

            def failed(document: Document) -> None:
                document.extraction = {
                    **document.extraction,
                    "status": FAILED,
                    "kind": kind,
                    "error": error,
                    "completed_at": utcnow(),
                }
                document.summary = {
                    **document.summary,
                    "status": UNAVAILABLE,
                    "error": "No text could be extracted, so no summary can be written.",
                }

            self.update(document_id, failed)
            return {"status": FAILED, "error": error, "kind": kind}

        self._extraction_cache.pop(document_id, None)

        def finished(document: Document) -> None:
            document.page_count = extraction.page_count or document.page_count
            if not document.title:
                document.title = _guess_title(extraction)
            document.extraction = {
                "status": OK,
                "version": extraction.extraction_version,
                "quality": extraction.quality,
                "warnings": extraction.warnings,
                "empty_pages": extraction.empty_pages(),
                "error": None,
                "completed_at": utcnow(),
                "encrypted": document.extraction.get("encrypted", False),
            }
            if extraction.quality == "none":
                document.summary = {
                    **document.summary,
                    "status": UNAVAILABLE,
                    "error": "No text could be extracted, so no summary can be written.",
                }

        updated = self.update(document_id, finished)
        if self._index.available and updated.searchable:
            self._ensure_indexed([updated])
        return {
            "status": OK,
            "pages": extraction.page_count,
            "quality": extraction.quality,
        }

    def extraction(self, document_id: str) -> DocumentExtraction:
        """Load ``pages.json``, cached by file modification time."""
        path = self._workspace.resolve_inside(self.pages_path(document_id))
        if not path.is_file() and self.fetch_pages and document_id not in self._no_pages:
            try:
                if not self.fetch_pages(document_id):
                    self._no_pages.add(document_id)
            except Exception as exc:  # noqa: BLE001 - reading must not fail on storage
                log.warning("Extracted text of %s could not be fetched: %s", document_id, exc)
                self._no_pages.add(document_id)
        if not path.is_file():
            raise NotFound(
                f"Document {document_id!r} has no extracted text yet.",
                document_id=document_id,
            )
        stamp = path.stat().st_mtime
        cached = self._extraction_cache.get(document_id)
        if cached is not None and cached[0] == stamp:
            return cached[1]
        extraction = DocumentExtraction.from_json(json.loads(path.read_text("utf-8")))
        self._extraction_cache[document_id] = (stamp, extraction)
        return extraction

    def retry_missing_pages(self) -> None:
        """Storage may have caught up: ask again for text it lacked before."""
        self._no_pages.clear()

    def page(self, document_id: str, page_number: int) -> PageExtraction:
        from .references import find_page

        return find_page(self.extraction(document_id), page_number)

    # -------------------------------------------------------------- summary

    def summary_text(self, document_id: str) -> str | None:
        path = self._workspace.resolve_inside(self.summary_path(document_id))
        return path.read_text("utf-8") if path.is_file() else None

    def write_summary(
        self, document_id: str, text: str, *, expected_revision: str | None
    ) -> tuple[str, str | None]:
        self.get(document_id)  # Confirms the document exists.
        return self._workspace.write_versioned(
            self.summary_path(document_id),
            text,
            expected_revision=expected_revision,
            snapshot_reason="summary",
        )

    def set_summary_status(
        self, document_id: str, status: str, *, error: str | None = None
    ) -> Document:
        def change(document: Document) -> None:
            document.summary = {
                **document.summary,
                "status": status,
                "error": error,
                "generated_at": (
                    utcnow() if status == READY else document.summary.get("generated_at")
                ),
            }

        return self.update(document_id, change)

    # --------------------------------------------------------------- search

    # ---------------------------------------------------------------- index

    def _index_stamp(self, document: Document) -> str | None:
        """What a paper's index was made from; ``None`` if it has no text to index.

        Its extracted text, by the file's own account of itself — read without
        opening it, since the file is large and this is asked of every paper
        on every search — and whether its PDF is here, which is where the
        outline of a paper extracted before outlines were kept is read from.
        """
        path = self._workspace.resolve_inside(self.pages_path(document.document_id))
        if not path.is_file():
            try:
                self.extraction(document.document_id)  # Fetches it, where there is storage.
            except NotFound:
                return None
        try:
            stat = path.stat()
        except OSError:
            return None
        has_pdf = self._workspace.resolve_inside(self.pdf_path(document.document_id)).is_file()
        return f"{document.sha256}:{stat.st_mtime_ns}:{stat.st_size}:{int(has_pdf)}"

    def _ensure_indexed(self, documents: list[Document]) -> None:
        """Index the papers that are not, or whose text has changed since they were."""
        with self._index_lock:
            known = self._index.stamps()
            for document in documents:
                stamp = self._index_stamp(document)
                if stamp is None or known.get(document.document_id) == stamp:
                    continue
                try:
                    extraction = self._extraction_for_index(document.document_id)
                    outline = extraction.outline
                    if outline is None:
                        pdf = self._workspace.resolve_inside(self.pdf_path(document.document_id))
                        outline = outline_of_pdf(pdf) if pdf.is_file() else None
                    self._index.put(document.document_id, stamp, extraction, outline)
                except Exception:  # noqa: BLE001 - one paper's fault is not the library's
                    log.exception("Could not index %s", document.document_id)

    def _extraction_for_index(self, document_id: str) -> DocumentExtraction:
        """A paper's extracted text, read to be indexed and then let go of.

        Not kept as `extraction` keeps what it reads: that is for a paper being
        read, and indexing goes through every paper in the library once.
        """
        cached = self._extraction_cache.get(document_id)
        if cached is not None:
            return cached[1]
        path = self._workspace.resolve_inside(self.pages_path(document_id))
        return DocumentExtraction.from_json(json.loads(path.read_text("utf-8")))

    def index_all(self) -> None:
        """Bring the index up to date with every paper: done when a project is opened."""
        if self._index.available:
            self._ensure_indexed([document for document in self.list() if document.searchable])

    def _unindex(self, document_id: str) -> None:
        try:
            self._index.remove(document_id)
        except Exception:  # noqa: BLE001 - what is derived can always be made again
            log.exception("Could not take %s out of the index", document_id)

    def sections(self, document_id: str) -> tuple[str | None, list[Section]]:
        """A paper's sections and the pages they begin on, and where they were got from.

        From the PDF's outline (``"outline"``) or from headings found in the
        text (``"headings"``), which is a guess; ``None`` and no sections for a
        paper that has neither, or no text.
        """
        document = self.get(document_id)
        if not document.searchable or not self._index.available:
            return None, []
        self._ensure_indexed([document])
        return self._index.sections(document_id)

    # --------------------------------------------------------------- search

    def search(
        self,
        query: str,
        *,
        document_ids: list[str] | None = None,
        tags: list[str] | None = None,
        limit: int = 20,
    ) -> list[SearchHit]:
        """The passages of the papers that best answer a few words, best first.

        Through the index of passages: words matched by their stems and ranked,
        the words as a phrase before all of them in one passage, before any of
        them. Keyword search, not meaning: no embedding service or vector
        database is involved. Where SQLite has no full-text index, or the
        index fails, the papers are read through as they used to be.
        """
        if not query_terms(query):
            return []
        tagged = self.with_tags(tags)
        within = [
            document
            for document in self.list()
            if (not document_ids or document.document_id in document_ids)
            and (tagged is None or document.document_id in tagged)
            and document.searchable
        ]
        if not within:
            return []
        if self._index.available:
            try:
                self._ensure_indexed(within)
                found = self._index.search(
                    query, document_ids=[d.document_id for d in within], limit=limit
                )
            except Exception:  # noqa: BLE001 - a search is answered, with or without the index
                log.exception("The index could not answer; reading the papers through instead")
            else:
                titles = {document.document_id: document.display_title for document in within}
                return [_hit(item, titles[item.document_id], query) for item in found]
        return self._scan(query, within, limit)

    def _scan(self, query: str, within: list[Document], limit: int) -> list[SearchHit]:
        """Search by reading every page: what search was, kept for where there is no index."""
        terms = [t for t in re.split(r"\s+", normalize_text(query).text.strip().lower()) if t]
        if not terms:
            return []
        phrase = " ".join(terms)

        hits: list[SearchHit] = []
        for document in within:
            try:
                extraction = self.extraction(document.document_id)
            except NotFound:
                continue
            for page in extraction.pages:
                text = page.text
                if not text:
                    continue
                normalized = normalize_text(text)
                lowered = normalized.lowered
                position = lowered.find(phrase)
                if position >= 0:
                    score = 2.0 + phrase.count(" ")
                    matched = len(phrase)
                else:
                    present = [t for t in terms if t in lowered]
                    if len(present) < max(1, len(terms) // 2):
                        continue
                    position = lowered.find(present[0])
                    matched = len(present[0])
                    score = len(present) / len(terms)
                raw_start = normalized.offsets[position]
                raw_end = normalized.offsets[min(position + matched, len(normalized.offsets)) - 1] + 1
                hits.append(
                    SearchHit(
                        document_id=document.document_id,
                        document_title=document.display_title,
                        page_number=page.page_number,
                        page_label=page.page_label,
                        snippet=_snippet(text, raw_start, raw_end),
                        quote=text[raw_start:raw_end],
                        score=score,
                    )
                )
        hits.sort(key=lambda hit: (-hit.score, hit.document_id, hit.page_number))
        return hits[:limit]


def tag_sort_key(tag: str) -> tuple[str, str]:
    """Grouped tags (`field:labor`) sort by group, then by value; case aside."""
    group, colon, value = tag.partition(":")
    if not colon:
        return ("", tag.casefold())  # Plain tags first, among themselves.
    return (group.casefold(), value.casefold())


def normalize_tags(tags: list[str], *, known: list[str] | None = None) -> list[str]:
    """Tags as they are stored: tidy, unique whatever their case, and in order.

    A tag is a short free label. One with a colon is read as `group:value`
    (`field:labor`, `jmp:2026`, `author:Card`), which is only a convention —
    the interface gathers such tags under their group. A tag typed in a
    different case than one already in the project takes the existing spelling,
    so `Labor` and `labor` do not become two collections.
    """
    spelling = {tag.casefold(): tag for tag in known or []}
    seen: dict[str, str] = {}
    for raw in tags:
        if not isinstance(raw, str):
            raise InvalidInput("A tag is a piece of text.")
        tag = " ".join(raw.replace("\x00", " ").split()).lstrip("#").strip()
        # `field : labor` and `field:labor` are the same tag.
        tag = re.sub(r"\s*:\s*", ":", tag).strip(":").strip()
        if not tag:
            continue
        if "," in tag:
            raise InvalidInput(f"A tag cannot contain a comma: {tag!r}.")
        if len(tag) > MAX_TAG_CHARS:
            raise InvalidInput(f"A tag is at most {MAX_TAG_CHARS} characters: {tag[:30]!r}…")
        if tag.casefold() == UNTAGGED:
            raise InvalidInput(f"{UNTAGGED!r} is how papers without tags are listed.")
        seen.setdefault(tag.casefold(), spelling.get(tag.casefold(), tag))
    if len(seen) > MAX_TAGS_PER_DOCUMENT:
        raise InvalidInput(f"A paper carries at most {MAX_TAGS_PER_DOCUMENT} tags.")
    return sorted(seen.values(), key=tag_sort_key)


_DOI_RE = re.compile(r"(?:doi:\s*)?(10\.\d{4,9}/\S+)", re.IGNORECASE)
_HOST_RE = re.compile(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?", re.IGNORECASE)


def clean_url(raw: str | None) -> str | None:
    """A web address as it is kept: `http` or `https`, to a host; ``None`` for none.

    It is shown as a link to press, so nothing else is taken — not
    `javascript:`, not a path on somebody's disk. What is typed without a
    scheme (`scholar.harvard.edu/pakes`) is read as `https`, and a DOI as the
    address it resolves at.
    """
    text = "".join(str(raw or "").split())
    if not text:
        return None
    if len(text) > MAX_URL_CHARS:
        raise InvalidInput(f"A web address is at most {MAX_URL_CHARS} characters.")
    doi = _DOI_RE.fullmatch(text)
    if doi:
        return f"https://doi.org/{doi.group(1)}"
    if "://" not in text and not text.lower().startswith(("mailto:", "javascript:", "data:", "file:")):
        text = f"https://{text}"
    scheme, _, rest = text.partition("://")
    host = re.split(r"[/?#]", rest, maxsplit=1)[0]
    if "@" in host:
        raise InvalidInput("A web address is given without a user name or password in it.")
    if scheme.lower() not in {"http", "https"} or not _HOST_RE.fullmatch(host):
        raise InvalidInput(
            f"{str(raw).strip()[:80]!r} is not a web address: one begins with "
            "https:// and names a site."
        )
    return f"{scheme.lower()}://{rest}"


_AUTHOR_SPLIT_RE = re.compile(r"\s+and\s+|;|&")
# Lower-case words that belong to the surname that follows: `van der Klaauw`.
_PARTICLES = {"de", "del", "della", "der", "den", "di", "da", "dos", "du", "la", "le", "van", "von", "ter"}


def author_names(raw: str | None) -> list[str]:
    """The names in an author string, which is free text.

    It may use "and", semicolons or commas — and a comma is ambiguous,
    separating a list in "Alice Researcher, Bob Coauthor" but one surname-first
    name in "Researcher, Alice". The parts are split on a comma only when
    every part looks like a whole name.
    """
    parts = [" ".join(part.split()) for part in _AUTHOR_SPLIT_RE.split(raw or "")]
    parts = [part for part in parts if part]
    if len(parts) == 1 and "," in parts[0]:
        chunks = [chunk.strip() for chunk in parts[0].split(",") if chunk.strip()]
        if len(chunks) > 1 and all(len(chunk.split()) > 1 for chunk in chunks):
            parts = chunks
    return parts


def surname_of(name: str) -> str:
    """`Pakes` of "Ariel Pakes" and of "Pakes, Ariel"; `De Loecker` of "Jan De Loecker"."""
    head = name.split(",")[0] if "," in name else name
    tokens = head.replace(".", ". ").split()
    if not tokens:
        return ""
    if "," in name:
        return " ".join(tokens)
    start = len(tokens) - 1
    while start > 0 and tokens[start - 1].lower() in _PARTICLES:
        start -= 1
    return " ".join(tokens[start:])


def _hit(found: Found, title: str, query: str) -> SearchHit:
    """A passage the index found, as a search answers with it.

    With the words that were looked for picked out of it, as they are written
    there: the phrase if it is in the passage, else the first of the words.
    """
    text = found.text
    lowered = text.lower()
    terms = query_terms(query)
    start = lowered.find(" ".join(terms)) if terms else -1
    length = len(" ".join(terms))
    if start < 0:
        # By its stem, near enough: "restriction" is found in "restrictions".
        for term in sorted(terms, key=len, reverse=True):
            match = re.search(rf"\b{re.escape(term[: max(4, len(term) - 3)])}\w*", lowered)
            if match:
                start, length = match.start(), match.end() - match.start()
                break
    if start < 0:
        start, length = 0, min(len(text), 80)
    return SearchHit(
        document_id=found.document_id,
        document_title=title,
        page_number=found.page_number,
        page_label=found.page_label,
        snippet=_snippet(text, start, start + length),
        quote=text[start : start + length],
        score=found.score,
        passage=text,
        section=found.section,
    )


def _snippet(text: str, start: int, end: int, *, window: int = 110) -> str:
    left = max(0, start - window)
    right = min(len(text), end + window)
    prefix = "…" if left > 0 else ""
    suffix = "…" if right < len(text) else ""
    return prefix + " ".join(text[left:right].split()) + suffix


def _guess_title(extraction: DocumentExtraction) -> str | None:
    """Fall back to the largest text near the top of the first page."""
    if not extraction.pages:
        return None
    first = extraction.pages[0]
    for line in first.lines[:6]:
        candidate = line.text.strip()
        if 8 <= len(candidate) <= 200 and not candidate.lower().startswith(("http", "doi")):
            return candidate
    return None


def _safe_filename(filename: str) -> str:
    name = Path(filename or "document.pdf").name
    return name[:200] or "document.pdf"
