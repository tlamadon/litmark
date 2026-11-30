"""Workspaces: the lines of work in a project, each with its chats and its view."""

from __future__ import annotations

import sqlite3

from litmark.db import Database
from litmark.events import EventBus
from litmark.services import Services
from litmark.spaces import Spaces

VIEW = {
    "target": {"kind": "note", "noteId": "welcome"},
    "documentId": "doc-002",
    "page": 14,
    "attached": ["doc-002"],
    "library": False,
    "tags": ["field:labor"],
}


def _workspaces(client) -> dict[str, dict]:
    listed = client.get("/api/workspaces").json()["workspaces"]
    return {workspace["workspace_id"]: workspace for workspace in listed}


def _chats_of(client, workspace_id: str | None) -> list[str]:
    listed = client.get("/api/conversations").json()["conversations"]
    return [c["conversation_id"] for c in listed if c["workspace_id"] == workspace_id]


def test_a_workspace_begins_with_a_conversation_and_is_in_the_state(client):
    made = client.post("/api/workspaces", json={})
    assert made.status_code == 201
    workspace = made.json()["workspace"]
    conversation = made.json()["conversation"]
    # Not named yet: it goes by what is asked or opened in it.
    assert (workspace["title"], workspace["untitled"], workspace["closed"]) == ("", True, False)
    assert workspace["view"] is None
    assert conversation["workspace_id"] == workspace["workspace_id"]

    state = client.get("/api/state").json()
    assert [w["workspace_id"] for w in state["workspaces"]] == [workspace["workspace_id"]]
    assert _chats_of(client, workspace["workspace_id"]) == [conversation["conversation_id"]]

    named = client.post("/api/workspaces", json={"title": "  Job  ladders "}).json()["workspace"]
    assert (named["title"], named["untitled"]) == ("Job ladders", False)


def test_a_workspace_remembers_what_was_on_screen_in_it(client, services):
    first = client.post("/api/workspaces", json={}).json()["workspace"]["workspace_id"]
    second = client.post("/api/workspaces", json={}).json()["workspace"]["workspace_id"]

    assert client.put(f"/api/workspaces/{first}/view", json={"view": VIEW}).status_code == 204
    listed = _workspaces(client)
    # Kept as it was given — the tags the papers were narrowed by among it —
    # and each workspace's is its own.
    assert listed[first]["view"] == VIEW
    assert listed[second]["view"] is None
    # Being worked in is what brings a workspace to the head of the list.
    assert listed[first]["updated_at"] >= listed[second]["updated_at"]

    # A view changes with every click: no window is told of it.
    events = services.db.query("SELECT seq FROM events WHERE type = 'workspace_updated'")
    client.put(f"/api/workspaces/{first}/view", json={"view": {**VIEW, "page": 15}})
    assert services.db.query("SELECT seq FROM events WHERE type = 'workspace_updated'") == events

    too_much = {"attached": ["doc-001"] * 2000}
    assert client.put(f"/api/workspaces/{first}/view", json={"view": too_much}).status_code == 422
    assert client.put("/api/workspaces/ws-absent/view", json={"view": VIEW}).status_code == 404


def test_a_workspace_is_renamed_put_away_and_brought_back(client, services):
    workspace_id = client.post("/api/workspaces", json={}).json()["workspace"]["workspace_id"]

    renamed = client.patch(f"/api/workspaces/{workspace_id}", json={"title": "Markups"})
    assert renamed.status_code == 200 and renamed.json()["title"] == "Markups"
    assert client.patch(f"/api/workspaces/{workspace_id}", json={"title": "   "}).status_code == 422
    assert client.patch(f"/api/workspaces/{workspace_id}", json={}).status_code == 422

    away = client.patch(f"/api/workspaces/{workspace_id}", json={"closed": True}).json()
    assert away["closed"] is True and away["title"] == "Markups"
    assert _workspaces(client)[workspace_id]["closed"] is True, "put away is not gone"
    back = client.patch(f"/api/workspaces/{workspace_id}", json={"closed": False}).json()
    assert back["closed"] is False

    # Every window hears of each: the page of workspaces is theirs too.
    changes = [
        event["change"]
        for event in services.db.events_since(0)
        if event["type"] == "workspace_updated"
    ]
    assert changes == ["created", "renamed", "closed", "reopened"]
    assert client.patch("/api/workspaces/ws-absent", json={"title": "x"}).status_code == 404


def test_a_conversation_is_begun_in_a_workspace_and_brought_over_from_another(client, services):
    here = client.post("/api/workspaces", json={}).json()
    there = client.post("/api/workspaces", json={}).json()
    here_id = here["workspace"]["workspace_id"]
    there_id = there["workspace"]["workspace_id"]

    # Another conversation in the same workspace: it is that workspace's.
    second = client.post("/api/conversations", json={"workspace_id": here_id}).json()
    assert second["workspace_id"] == here_id
    assert set(_chats_of(client, here_id)) == {
        here["conversation"]["conversation_id"],
        second["conversation_id"],
    }
    assert client.post("/api/conversations", json={"workspace_id": "ws-absent"}).status_code == 404

    # Brought over: it is here now, and no longer there.
    theirs = there["conversation"]["conversation_id"]
    moved = client.patch(f"/api/conversations/{theirs}", json={"workspace_id": here_id})
    assert moved.status_code == 200 and moved.json()["workspace_id"] == here_id
    assert theirs in _chats_of(client, here_id)
    assert _chats_of(client, there_id) == []
    # Nothing of it changed but where it is.
    assert client.get(f"/api/conversations/{theirs}").json()["turns"] == []

    # Taken out of every workspace, and refused a workspace there is not.
    out = client.patch(f"/api/conversations/{theirs}", json={"workspace_id": ""}).json()
    assert out["workspace_id"] is None
    assert client.patch(f"/api/conversations/{theirs}", json={"workspace_id": "ws-absent"}).status_code == 404
    background = services.runner.system_conversation()
    assert client.patch(f"/api/conversations/{background}", json={"workspace_id": here_id}).status_code == 422

    # One begun the old way is in no workspace until it is brought into one.
    loose = client.post("/api/conversations", json={}).json()
    assert loose["workspace_id"] is None


def test_deleting_a_workspace_keeps_its_conversations(client):
    made = client.post("/api/workspaces", json={"title": "To go"}).json()
    workspace_id = made["workspace"]["workspace_id"]
    conversation_id = made["conversation"]["conversation_id"]

    gone = client.delete(f"/api/workspaces/{workspace_id}")
    assert gone.status_code == 200
    assert gone.json() == {
        "workspace_id": workspace_id,
        "deleted": True,
        "conversations": [conversation_id],
    }
    assert workspace_id not in _workspaces(client)
    # The record of the work is not what was asked to go: it is in no
    # workspace, and can be brought into another.
    assert _chats_of(client, None) == [conversation_id]
    assert client.delete(f"/api/workspaces/{workspace_id}").status_code == 404


def test_sessions_from_before_there_were_workspaces_each_become_one(tmp_path):
    """A session was a chat with a view. Each is a workspace now, holding that chat."""
    path = tmp_path / "state.sqlite"
    db = Database(path)
    try:
        rows = [
            # A session with work in it, one put away, a chat never had on
            # screen, and the background conversation.
            ("conv-a", "Reading Sorkin", "chat", '{"page":3}', None, "2026-01-01T00:00:00Z"),
            ("conv-b", "", "chat", '{"library":true}', "2026-02-01T00:00:00Z", "2026-01-02T00:00:00Z"),
            ("conv-c", "From before sessions", "chat", None, None, "2026-01-03T00:00:00Z"),
            ("conv-s", "Background", "system", None, None, "2026-01-04T00:00:00Z"),
        ]
        for conversation_id, title, kind, view, closed, when in rows:
            db.execute(
                "INSERT INTO conversations(id, title, kind, view_json, closed_at, created_at, updated_at) "
                "VALUES(?, ?, ?, ?, ?, ?, ?)",
                (conversation_id, title, kind, view, closed, when, when),
            )
        spaces = Spaces(db, EventBus(db))
        assert spaces.adopt_sessions() == 2

        of = {
            row["id"]: row["workspace_id"]
            for row in db.query("SELECT id, workspace_id FROM conversations")
        }
        assert of["conv-c"] is None and of["conv-s"] is None
        listed = {workspace["workspace_id"]: workspace for workspace in spaces.list()}
        assert set(listed) == {of["conv-a"], of["conv-b"]}
        first = listed[of["conv-a"]]
        assert (first["title"], first["view"], first["closed"]) == ("Reading Sorkin", {"page": 3}, False)
        assert first["created_at"] == "2026-01-01T00:00:00Z"
        second = listed[of["conv-b"]]
        assert (second["untitled"], second["view"], second["closed"]) == (True, {"library": True}, True)
        # The conversations are as they were: an older version still finds its sessions.
        kept = db.query_one("SELECT * FROM conversations WHERE id = 'conv-a'")
        assert (kept["view_json"], kept["closed_at"]) == ('{"page":3}', None)

        # Done once. A conversation taken out of its workspace since is not
        # given a new one behind the reader's back.
        spaces.attach("conv-a", None)
        assert spaces.adopt_sessions() == 0
        assert db.query_one("SELECT workspace_id FROM conversations WHERE id = 'conv-a'")["workspace_id"] is None
        assert len(spaces.list()) == 2
    finally:
        db.close()


def test_a_project_from_an_older_version_gains_the_table_and_the_column(tmp_path):
    path = tmp_path / "state.sqlite"
    old = sqlite3.connect(path)
    old.executescript(
        """
        CREATE TABLE conversations (
            id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'Conversation',
            backend_session_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        INSERT INTO conversations VALUES ('conv-old', 'Research chat', 'abc', '2026-01-01', '2026-01-01');
        """
    )
    old.commit()
    old.close()

    db = Database(path)
    try:
        assert db.query_one("SELECT * FROM conversations WHERE id = 'conv-old'")["workspace_id"] is None
        assert db.query("SELECT * FROM workspaces") == []
    finally:
        db.close()


def test_opening_a_project_adopts_its_sessions(project):
    """What a project opened by this version does, without being asked."""
    first = Services(project, backend_name="fake")
    conversation_id = first.runner.create_conversation("An old session")
    first.runner.save_view(conversation_id, {"page": 2})
    # As a version before workspaces left it: adopted by nobody yet.
    first.db.execute("DELETE FROM meta WHERE key = 'workspaces_from_sessions'")
    first.db.close()

    again = Services(project, backend_name="fake")
    try:
        (workspace,) = again.spaces.list()
        assert (workspace["title"], workspace["view"]) == ("An old session", {"page": 2})
        assert again.runner.summary(conversation_id)["workspace_id"] == workspace["workspace_id"]
    finally:
        again.db.close()
