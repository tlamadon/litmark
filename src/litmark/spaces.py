"""Workspaces: the lines of work in a project, each with its chats and its view.

A project holds every paper and note. A workspace is one piece of work done
with them — a paper being read for one thing, a note being written for
another — and is what the reader opens, as a project is opened in a writing
tool: it remembers what was on screen in it (the note, the paper, the page,
the tags the papers were narrowed by), and it has its own conversations with
the agent. A conversation belongs to one workspace at a time, and can be
brought over from another.

Before there were workspaces a conversation was the whole of this: it carried
the view itself, and was called a session. Each of those becomes a workspace
holding that one conversation, the first time a project is opened by a
version that knows of workspaces. Nothing of the conversation is changed, so
an older version still finds its sessions where it left them.

This module is named ``spaces`` because :class:`~litmark.workspace.Workspace`
is already the project's directory. Everywhere the reader or the API sees one
of these, it is a workspace.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

from .db import Database
from .errors import InvalidInput, NotFound
from .events import CONVERSATION_UPDATED, WORKSPACE_UPDATED, EventBus
from .workspace import utcnow

# The view is small — a few ids, a page, some tags; this is a ceiling against
# a mistake, not a budget.
MAX_VIEW_CHARS = 8000
MIGRATED_KEY = "workspaces_from_sessions"
CHAT = "chat"


def _view_of(encoded: str | None) -> dict[str, Any] | None:
    """A saved view, or nothing where there is none or it cannot be read."""
    if not encoded:
        return None
    try:
        view = json.loads(encoded)
    except ValueError:
        return None
    return view if isinstance(view, dict) else None


class Spaces:
    def __init__(self, db: Database, bus: EventBus) -> None:
        self._db = db
        self._bus = bus

    # ------------------------------------------------------------ migration

    def adopt_sessions(self) -> int:
        """Make a workspace of each session kept from before there were any.

        A session was a chat with a view: the ones that have a view are the
        ones the reader ever had on screen. A chat without one — from before
        there were sessions, or never opened — is left in no workspace, to be
        brought into one when it is wanted. Done once: a conversation taken
        out of its workspace later is not given a new one behind the reader's
        back.
        """
        if self._db.get_meta(MIGRATED_KEY):
            return 0
        made = 0
        with self._db.tx() as conn:
            rows = conn.execute(
                "SELECT * FROM conversations WHERE kind = ? AND workspace_id IS NULL "
                "AND view_json IS NOT NULL ORDER BY created_at, rowid",
                (CHAT,),
            ).fetchall()
            for row in rows:
                workspace_id = f"ws-{uuid.uuid4().hex[:12]}"
                conn.execute(
                    "INSERT INTO workspaces(id, title, view_json, closed_at, created_at, updated_at) "
                    "VALUES(?, ?, ?, ?, ?, ?)",
                    (
                        workspace_id,
                        row["title"] or "",
                        row["view_json"],
                        row["closed_at"],
                        row["created_at"],
                        row["updated_at"],
                    ),
                )
                conn.execute(
                    "UPDATE conversations SET workspace_id = ? WHERE id = ?",
                    (workspace_id, row["id"]),
                )
                made += 1
            conn.execute(
                "INSERT INTO meta(key, value) VALUES(?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (MIGRATED_KEY, utcnow()),
            )
        return made

    # ----------------------------------------------------------------- read

    def list(self) -> list[dict[str, Any]]:
        """Every workspace, the one used latest first."""
        rows = self._db.query("SELECT * FROM workspaces ORDER BY updated_at DESC, rowid DESC")
        return [self._summary_of(row) for row in rows]

    def get(self, workspace_id: str) -> dict[str, Any]:
        return self._summary_of(self._require(workspace_id))

    def _require(self, workspace_id: str) -> Any:
        row = self._db.query_one("SELECT * FROM workspaces WHERE id = ?", (workspace_id,))
        if row is None:
            raise NotFound(f"No workspace {workspace_id!r}.")
        return row

    def _summary_of(self, row: Any) -> dict[str, Any]:
        return {
            "workspace_id": row["id"],
            "title": row["title"],
            # Not yet named: it goes by what is asked or opened in it.
            "untitled": not row["title"],
            # What was on screen in it, as a window last left it.
            "view": _view_of(row["view_json"]),
            "closed": bool(row["closed_at"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    # ---------------------------------------------------------------- write

    def create(self, title: str | None = None) -> str:
        workspace_id = f"ws-{uuid.uuid4().hex[:12]}"
        now = utcnow()
        self._db.execute(
            "INSERT INTO workspaces(id, title, created_at, updated_at) VALUES(?, ?, ?, ?)",
            (workspace_id, " ".join((title or "").split())[:200], now, now),
        )
        self._announce(workspace_id, "created")
        return workspace_id

    def rename(self, workspace_id: str, title: str) -> dict[str, Any]:
        title = " ".join(title.split())
        if not title:
            raise InvalidInput("A workspace needs a name.")
        self._require(workspace_id)
        self._db.execute(
            "UPDATE workspaces SET title = ? WHERE id = ?", (title[:200], workspace_id)
        )
        self._announce(workspace_id, "renamed")
        return self.get(workspace_id)

    def set_closed(self, workspace_id: str, closed: bool) -> dict[str, Any]:
        """Put a workspace away, or bring it back. Nothing of it is deleted."""
        self._require(workspace_id)
        self._db.execute(
            "UPDATE workspaces SET closed_at = ? WHERE id = ?",
            (utcnow() if closed else None, workspace_id),
        )
        self._announce(workspace_id, "closed" if closed else "reopened")
        return self.get(workspace_id)

    def save_view(self, workspace_id: str, view: dict[str, Any]) -> None:
        """Remember what was on screen in a workspace.

        The view is the window's business and is kept as it was given. Nobody
        is told: it changes with every click, and each window knows its own.
        Being worked in is what brings a workspace to the head of the list.
        """
        self._require(workspace_id)
        encoded = json.dumps(view, ensure_ascii=False, separators=(",", ":"))
        if len(encoded) > MAX_VIEW_CHARS:
            raise InvalidInput("That is more than the view of one workspace holds.")
        self._db.execute(
            "UPDATE workspaces SET view_json = ?, updated_at = ? WHERE id = ?",
            (encoded, utcnow(), workspace_id),
        )

    def delete(self, workspace_id: str) -> dict[str, Any]:
        """Forget a workspace. Its conversations are kept, in no workspace.

        A conversation is a record of work, and deleting the place it was had
        in is not asking for that record to go: each can be brought into
        another workspace, or deleted for itself.
        """
        self._require(workspace_id)
        with self._db.tx() as conn:
            left = [
                row["id"]
                for row in conn.execute(
                    "SELECT id FROM conversations WHERE workspace_id = ?", (workspace_id,)
                ).fetchall()
            ]
            conn.execute(
                "UPDATE conversations SET workspace_id = NULL WHERE workspace_id = ?",
                (workspace_id,),
            )
            conn.execute("DELETE FROM workspaces WHERE id = ?", (workspace_id,))
        self._announce(workspace_id, "deleted")
        for conversation_id in left:
            self._bus.publish(
                CONVERSATION_UPDATED, {"change": "moved"}, conversation_id=conversation_id
            )
        return {"workspace_id": workspace_id, "deleted": True, "conversations": left}

    def attach(self, conversation_id: str, workspace_id: str | None) -> None:
        """Put a conversation in a workspace — brought over from another — or in none."""
        row = self._db.query_one(
            "SELECT kind FROM conversations WHERE id = ?", (conversation_id,)
        )
        if row is None:
            raise NotFound(f"No conversation {conversation_id!r}.")
        if row["kind"] != CHAT:
            raise InvalidInput("Background work belongs to no workspace.")
        if workspace_id is not None:
            self._require(workspace_id)
        self._db.execute(
            "UPDATE conversations SET workspace_id = ? WHERE id = ?",
            (workspace_id, conversation_id),
        )
        self._bus.publish(
            CONVERSATION_UPDATED, {"change": "moved"}, conversation_id=conversation_id
        )

    def _announce(self, workspace_id: str, change: str) -> None:
        """Tell every open window the list of workspaces is no longer current."""
        self._bus.publish(WORKSPACE_UPDATED, {"change": change, "workspace_id": workspace_id})
