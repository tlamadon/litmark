"""Who wrote the papers, and what is kept of each of them.

The library knew an author only as words in a paper's `authors`. That is
enough to cite by, and not enough to go by: what is wanted of an author is
most often their page — to see what else they have written, or who a
candidate on the job market is — and that had to be looked for again each time.

An author is whoever a paper names. Nothing has to be made for one to be
there: the papers are read, and the people they name are the authors. What is
*kept* of an author is an entry — an ordinary file, `authors/<id>.json`, synced
with the rest of the project's text — and it holds only what the papers do not
say: where their page is, where they work, a note, and the other ways their
name is written.

Which papers are an author's is worked out by reading the papers, not stored,
as which notes cite a reference is: a list kept in the entry would be wrong
the moment a paper's authors were corrected. A name is matched whatever its
case, accents and punctuation, and either way round (`Pakes, Ariel`). Two
spellings that are the same person (`G. Steven Olley`, `Steven Olley`) are
brought together by recording one as another spelling of the other.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .documents import Document, DocumentStore, author_names, clean_url, surname_of
from .errors import InvalidInput, NotFound
from .workspace import Workspace, atomic_write_text

log = logging.getLogger(__name__)

SCHEMA_VERSION = 1
MAX_NAME_CHARS = 120
MAX_AFFILIATION_CHARS = 200
MAX_NOTE_CHARS = 4000
MAX_SPELLINGS = 20
MAX_ID_CHARS = 80

# Letters that are their own, not a letter with a mark on it, so that taking
# the marks off leaves them as they are: `Søren` is found by `soren`.
_PLAIN = str.maketrans(
    {
        "ø": "o", "Ø": "O", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ß": "ss",
        "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE", "ı": "i", "þ": "th", "Þ": "Th",
    }
)
_ID_RE = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")


def written_name(name: str) -> str:
    """A name as it is said: `Ariel Pakes` of "Pakes,  Ariel"."""
    name = " ".join(str(name or "").split())
    if "," in name:
        last, _, first = name.partition(",")
        if first.strip() and last.strip():
            name = f"{first.strip()} {last.strip()}"
    return name


def name_key(name: str) -> str:
    """What two spellings of one name have in common: `max muller` of "Max Müller".

    Case, accents and punctuation aside, and whichever way round it was written.
    """
    text = unicodedata.normalize("NFKD", written_name(name).translate(_PLAIN))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[\W_]+", " ", text).split())


def author_id_of(name: str) -> str:
    """The ID a name makes: `ariel-pakes`. The same on every machine, for the same name.

    A name in letters that make no such word is known by a hash of itself.
    """
    key = name_key(name)
    slug = re.sub(r"[^a-z0-9]+", "-", key).strip("-")[:MAX_ID_CHARS].strip("-")
    if slug:
        return slug
    return f"author-{hashlib.sha256(key.encode('utf-8')).hexdigest()[:10]}" if key else ""


@dataclass
class Author:
    """What is kept of an author: the entry in `authors/<id>.json`."""

    author_id: str
    name: str
    # Other ways the name is written on papers, which are this same person.
    aliases: list[str] = field(default_factory=list)
    homepage: str | None = None
    affiliation: str | None = None
    note: str | None = None
    # Who last said any of this: `user`, `agent`, or `mcp:<client>`.
    details_by: str | None = None

    def to_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "author_id": self.author_id,
            "name": self.name,
            "aliases": self.aliases,
            "homepage": self.homepage,
            "affiliation": self.affiliation,
            "note": self.note,
            "details_by": self.details_by,
        }

    @classmethod
    def from_json(cls, author_id: str, data: dict[str, Any]) -> Author:
        return cls(
            author_id=author_id,
            name=" ".join(str(data.get("name") or "").split()) or author_id,
            aliases=[str(alias) for alias in data.get("aliases") or [] if str(alias).strip()],
            homepage=data.get("homepage") or None,
            affiliation=data.get("affiliation") or None,
            note=data.get("note") or None,
            details_by=data.get("details_by") or None,
        )

    @property
    def said(self) -> tuple[Any, ...]:
        """Everything of the entry that someone said, to tell whether it changed."""
        return (self.name, tuple(self.aliases), self.homepage, self.affiliation, self.note)


@dataclass
class Directory:
    """The authors as they stand at one moment: the entries, and the papers read.

    Made once for whatever needs it — a page of authors, a list of papers each
    with theirs — since making it reads every paper and every entry.
    """

    entries: dict[str, Author]
    # Every name and other spelling an entry answers to, by its key.
    names: dict[str, str]
    # Authors no entry is kept of, by the name the first paper writes.
    written: dict[str, str]
    # Whose papers are whose, in the library's order.
    papers: dict[str, list[str]]

    def id_of(self, name: str) -> str:
        """Whose name this is: the entry that answers to it, or the ID the name makes."""
        return self.names.get(name_key(name)) or author_id_of(name)

    def find(self, who: str) -> str | None:
        """The author meant by an ID or by a name; ``None`` if there is no such author."""
        who = " ".join(str(who or "").split())
        if who in self.entries or who in self.written:
            return who
        candidate = self.id_of(who)
        if candidate in self.entries or candidate in self.written:
            return candidate
        return None

    def of(self, document: Document) -> list[dict[str, str]]:
        """A paper's authors in the paper's order, each with who they are."""
        found: list[dict[str, str]] = []
        for name in author_names(document.authors):
            author_id = self.id_of(name)
            if author_id and all(author_id != other["author_id"] for other in found):
                found.append({"author_id": author_id, "name": self.name_of(author_id)})
        return found

    def name_of(self, author_id: str) -> str:
        entry = self.entries.get(author_id)
        return entry.name if entry else self.written.get(author_id, author_id)

    def describe(self, author_id: str) -> dict[str, Any]:
        entry = self.entries.get(author_id)
        return {
            "author_id": author_id,
            "name": self.name_of(author_id),
            "aliases": list(entry.aliases) if entry else [],
            "homepage": entry.homepage if entry else None,
            "affiliation": entry.affiliation if entry else None,
            "note": entry.note if entry else None,
            "details_by": entry.details_by if entry else None,
            # Whether anything is kept of them, beyond what the papers say.
            "recorded": entry is not None,
            "document_ids": list(self.papers.get(author_id, [])),
        }

    def list(self) -> list[dict[str, Any]]:
        """Every author: named by a paper, or kept an entry of. By surname."""
        ids = {*self.entries, *self.written}
        described = [self.describe(author_id) for author_id in ids]
        described.sort(
            key=lambda item: (name_key(surname_of(item["name"])), name_key(item["name"]))
        )
        return described


class AuthorStore:
    def __init__(self, workspace: Workspace, documents: DocumentStore) -> None:
        self._workspace = workspace
        self._documents = documents
        self._lock = threading.RLock()

    def path_for(self, author_id: str) -> Path:
        if not _ID_RE.fullmatch(author_id or "") or len(author_id) > MAX_ID_CHARS:
            raise InvalidInput(f"Invalid author ID: {author_id!r}")
        return self._workspace.authors_dir / f"{author_id}.json"

    # ----------------------------------------------------------- read model

    def entries(self) -> dict[str, Author]:
        """What is kept, by author. A file that cannot be read is passed over."""
        found: dict[str, Author] = {}
        root = self._workspace.authors_dir
        if not root.is_dir():
            return found
        for path in sorted(root.glob("*.json")):
            if not _ID_RE.fullmatch(path.stem):
                continue
            try:
                data = json.loads(path.read_text("utf-8"))
                if not isinstance(data, dict):
                    raise ValueError("not an entry")
                found[path.stem] = Author.from_json(path.stem, data)
            except (OSError, ValueError) as exc:
                log.warning("Skipping unreadable author entry at %s: %s", path, exc)
        return found

    def directory(self, documents: list[Document] | None = None) -> Directory:
        """The authors as they stand: pass the papers where they are already read."""
        entries = self.entries()
        names: dict[str, str] = {}
        for author_id, entry in entries.items():
            # Its own name first: a spelling claimed by two entries is the
            # name of one before it is another spelling of the other.
            names.setdefault(name_key(entry.name), author_id)
        for author_id, entry in entries.items():
            for alias in entry.aliases:
                names.setdefault(name_key(alias), author_id)
        directory = Directory(entries=entries, names=names, written={}, papers={})
        for document in documents if documents is not None else self._documents.list():
            for name in author_names(document.authors):
                author_id = directory.id_of(name)
                if not author_id:
                    continue
                if author_id not in entries:
                    directory.written.setdefault(author_id, written_name(name))
                held = directory.papers.setdefault(author_id, [])
                if document.document_id not in held:
                    held.append(document.document_id)
        return directory

    def list(self) -> list[dict[str, Any]]:
        return self.directory().list()

    def get(self, author_id: str) -> dict[str, Any]:
        directory = self.directory()
        if author_id not in directory.entries and author_id not in directory.written:
            raise NotFound(f"No author {author_id!r}.", author_id=author_id)
        return directory.describe(author_id)

    # --------------------------------------------------------------- writes

    def set_details(
        self,
        who: str,
        *,
        name: str | None = None,
        homepage: str | None = None,
        affiliation: str | None = None,
        note: str | None = None,
        aliases: list[str] | None = None,
        by: str,
        create: bool = False,
    ) -> tuple[str, bool]:
        """Keep something of an author: their page, where they work, a note.

        ``who`` is an author's ID, or their name as any paper or entry writes
        it. Whatever is passed replaces what is kept, and an empty text takes
        it away; what is left out stays. With ``create``, a name nobody has
        yet is a new author, kept ahead of their papers. Returns the author's
        ID, and whether anything changed.
        """
        with self._lock:
            directory = self.directory()
            author_id = directory.find(who)
            if author_id is None:
                asked = " ".join(str(who or "").split())
                # Something written as an ID is one that was got wrong, not a name.
                if not create or not name_key(asked) or ("-" in asked and _ID_RE.fullmatch(asked)):
                    raise NotFound(
                        f"No author {asked!r}. An author is named by a paper, or by an "
                        "entry kept of them: list them to see who there is.",
                        author_id=asked,
                    )
                author = Author(author_id=author_id_of(asked), name=_clean_name(written_name(asked)))
                author_id, existed = author.author_id, False
            else:
                kept = directory.entries.get(author_id)
                existed = kept is not None
                author = kept or Author(author_id=author_id, name=directory.name_of(author_id))
            before = author.said

            def taken(spelling: str) -> str | None:
                """Another entry this spelling already belongs to, if one does."""
                owner = directory.names.get(name_key(spelling))
                if owner is None:
                    made = author_id_of(spelling)
                    owner = made if made in directory.entries else None
                return owner if owner is not None and owner != author_id else None

            if name is not None:
                cleaned = _clean_name(name)
                owner = taken(cleaned)
                if owner:
                    raise InvalidInput(
                        f"{cleaned!r} is the author {owner!r} already. Forget one of the "
                        "two entries, then record this name as another spelling of the other."
                    )
                if name_key(cleaned) != name_key(author.name):
                    # Papers still write the old name: it goes on being theirs.
                    author.aliases = [*author.aliases, author.name]
                author.name = cleaned
            if aliases is not None:
                author.aliases = [_clean_name(alias) for alias in aliases if str(alias).strip()]
            spellings: dict[str, str] = {}
            for alias in author.aliases:
                key = name_key(alias)
                if not key or key == name_key(author.name):
                    continue
                owner = taken(alias)
                if owner:
                    raise InvalidInput(
                        f"{alias!r} is the author {owner!r} already, who has an entry of "
                        "their own. Forget that entry first, if they are the same person."
                    )
                spellings.setdefault(key, alias)
            if len(spellings) > MAX_SPELLINGS:
                raise InvalidInput(f"An author has at most {MAX_SPELLINGS} other spellings.")
            author.aliases = list(spellings.values())
            if homepage is not None:
                author.homepage = clean_url(homepage)
            if affiliation is not None:
                author.affiliation = _clean_text(
                    " ".join(str(affiliation).split()), MAX_AFFILIATION_CHARS, "An affiliation"
                )
            if note is not None:
                author.note = _clean_text(str(note).strip(), MAX_NOTE_CHARS, "A note on an author")

            if author.said == before and (existed or author_id in directory.written):
                # Nothing said that was not already so: no entry is made of
                # an author only to say what their papers say.
                return author_id, False
            author.details_by = by
            atomic_write_text(
                self._workspace.resolve_inside(self.path_for(author_id)),
                json.dumps(author.to_json(), indent=2, ensure_ascii=False) + "\n",
            )
            return author_id, True

    def forget(self, author_id: str) -> None:
        """Take away what is kept of an author. Their papers still name them."""
        with self._lock:
            path = self._workspace.resolve_inside(self.path_for(author_id))
            if not path.is_file():
                raise NotFound(f"Nothing is kept of an author {author_id!r}.", author_id=author_id)
            self._workspace.snapshot(path, reason="forget")
            path.unlink()


def _clean_name(name: str) -> str:
    cleaned = " ".join(str(name or "").replace("\x00", " ").split())
    if not name_key(cleaned) or len(cleaned) > MAX_NAME_CHARS:
        raise InvalidInput(f"An author's name is between 1 and {MAX_NAME_CHARS} characters.")
    return cleaned


def _clean_text(text: str, limit: int, what: str) -> str | None:
    if len(text) > limit:
        raise InvalidInput(f"{what} is at most {limit} characters.")
    return text or None
