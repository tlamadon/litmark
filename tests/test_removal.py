"""A paper taken out of the library: what refers to it is said first, and it can be put back."""

from __future__ import annotations

import json

from conftest import wait_for_extraction


def added(services, client, name: str, data: bytes) -> str:
    """A paper in the library with its text read, and no summary asked for."""
    document_id = services.import_paper(data, name, summarize=False, origin="mcp:test")["document_id"]
    wait_for_extraction(client, document_id)
    return document_id


def tool(services, name: str, **arguments):
    from litmark.agent.tools import dispatch

    return dispatch(services.tools, name, arguments)


def library(client) -> list[str]:
    return [item["document_id"] for item in client.get("/api/documents").json()["documents"]]


def cited(services, client, paper_one: bytes, paper_two: bytes) -> tuple[str, str, str]:
    """Two papers, with a note and the other paper's summary referring to the first."""
    mobility = added(services, client, "mobility.pdf", paper_one)
    search = added(services, client, "search.pdf", paper_two)
    reference = tool(
        services,
        "resolve_source",
        document_id=mobility,
        page_number=2,
        quote="orthogonal to the timing of the reform",
    )["reference_id"]
    tool(
        services,
        "write_note",
        note_id="identification",
        text=f"The timing is exogenous: [Assumption 2, p. 2](source:{reference}). See [the paper](paper:{mobility}).\n",
    )
    tool(services, "write_note", note_id="todo", text="Buy coffee.\n")
    tool(services, "write_summary", document_id=mobility, text="## Summary\n\nWages and mobility.\n")
    tool(
        services,
        "write_summary",
        document_id=search,
        text=f"## Summary\n\nA search model, unlike [the reform paper](paper:{mobility}).\n",
    )
    return mobility, search, reference


def test_what_refers_to_a_paper_is_said_before_it_is_removed(services, client, paper_one, paper_two):
    mobility, search, _ = cited(services, client, paper_one, paper_two)
    said = client.post(
        f"/api/documents/{mobility}/comments",
        json={"page_number": 1, "quote": "The effect is economically meaningful.", "text": "Is it?"},
    )
    assert said.status_code in (200, 201), said.text

    uses = client.get(f"/api/documents/{mobility}/uses").json()
    # The note that cites it and names it; not the one that does neither.
    assert [(note["note_id"], note["count"]) for note in uses["notes"]] == [("identification", 2)]
    # The other paper's summary names it.
    assert [(item["document_id"], item["count"]) for item in uses["summaries"]] == [(search, 1)]
    # And what is its own, and goes with it.
    assert uses["has_summary"] is True
    assert uses["comments"] == 1
    assert uses["passages"] == 2  # The one cited in the note, and the one commented on.
    assert uses["busy"] is None

    # A paper nothing refers to says so.
    alone = client.get(f"/api/documents/{search}/uses").json()
    assert (alone["notes"], alone["summaries"], alone["comments"], alone["strokes"]) == ([], [], 0, 0)
    assert client.get("/api/documents/doc-404/uses").status_code == 404


def test_a_paper_is_removed_on_the_record_and_put_back_from_there(services, client, paper_one, paper_two):
    mobility, search, reference = cited(services, client, paper_one, paper_two)
    note_before = client.get("/api/notes/identification").json()

    removed = client.delete(f"/api/documents/{mobility}")
    assert removed.status_code == 200, removed.text
    gone = removed.json()
    assert gone["deleted"] == mobility
    assert gone["references_marked_missing"] == [reference]
    assert [note["note_id"] for note in gone["uses"]["notes"]] == ["identification"]

    # Out of the library, and not found by a search of it.
    assert library(client) == [search]
    assert client.get(f"/api/documents/{mobility}").status_code == 404
    assert all(hit.document_id != mobility for hit in services.documents.search("mobility restrictions"))
    # What referred to it is left as it was: a note is the reader's.
    assert client.get("/api/notes/identification").json()["text"] == note_before["text"]
    # The passage cited from it is kept, and says its paper is gone.
    kept = client.get(f"/api/references/{reference}").json()
    assert kept["missing_source"] is True and kept["status"] == "missing_source"
    # Every open window is told.
    assert any(
        event["type"] == "document_updated" and event.get("document_ids") == [mobility]
        for event in services.db.events_since(0)
    )

    # It is on the record, as the reader's doing, and can be undone from there.
    change = client.get("/api/changes").json()["changes"][0]
    assert (change["change_id"], change["target_kind"], change["target_id"]) == (
        gone["change_id"],
        "document",
        mobility,
    )
    assert change["summary"].startswith("Removed ") and change["summary"].endswith(" from the library")
    assert (change["origin"], change["undoable"]) == ("user", True)

    undone = client.post(f"/api/changes/{change['change_id']}/undo", json={})
    assert undone.status_code == 200, undone.text
    # Back as it was: the paper, its summary, its text to search, and its passage where it was.
    assert library(client) == [mobility, search]
    assert "Wages and mobility." in client.get(f"/api/documents/{mobility}/summary").json()["text"]
    assert any(hit.document_id == mobility for hit in services.documents.search("mobility restrictions"))
    back = client.get(f"/api/references/{reference}").json()
    assert back["status"] == "resolved" and not back.get("missing_source")
    assert tool(services, "read_sources", reference_ids=[reference])["sources"][0]["quote"] == (
        "orthogonal to the timing of the reform"
    )
    # Once: there is nothing left to put back.
    again = client.post(f"/api/changes/{change['change_id']}/undo", json={})
    assert again.status_code == 422
    assert client.get("/api/changes").json()["changes"][0]["undoable"] is False


def test_the_id_of_a_removed_paper_is_not_given_to_the_next_one(services, client, paper_one, paper_two):
    """Notes still name it and passages still cite it: they must not come to mean another paper."""
    mobility = added(services, client, "mobility.pdf", paper_one)
    assert mobility == "doc-001"
    assert client.delete(f"/api/documents/{mobility}").status_code == 200

    # Written down in the project, so that it holds on its other machines too.
    listed = json.loads(services.workspace.removed_file.read_text("utf-8"))["documents"]
    assert list(listed) == [mobility]
    assert listed[mobility]["title"] == "Mobility Restrictions and Wage Growth"

    search = added(services, client, "search.pdf", paper_two)
    assert search == "doc-002"
    # The same paper added again is a new one: the old ID stays the old paper's.
    assert added(services, client, "mobility.pdf", paper_one) == "doc-003"

    # Put back, it is in the library again and no longer listed as gone.
    change = next(
        item for item in client.get("/api/changes").json()["changes"] if item["target_id"] == mobility and item["undoable"]
    )
    assert client.post(f"/api/changes/{change['change_id']}/undo", json={}).status_code == 200
    assert library(client) == ["doc-001", "doc-002", "doc-003"]
    assert json.loads(services.workspace.removed_file.read_text("utf-8"))["documents"] == {}


def test_a_paper_is_not_removed_from_under_the_reading_of_its_text(services, client, paper_one):
    document_id = added(services, client, "mobility.pdf", paper_one)
    services.documents.update(
        document_id, lambda document: document.extraction.update({"status": "running"})
    )
    assert "still being read" in client.get(f"/api/documents/{document_id}/uses").json()["busy"]
    refused = client.delete(f"/api/documents/{document_id}")
    assert refused.status_code == 422
    assert "still being read" in refused.json()["error"]["message"]
    assert library(client) == [document_id]


def test_a_summary_under_way_is_stopped_when_its_paper_is_removed(services, client, paper_one):
    import time

    document_id = added(services, client, "mobility.pdf", paper_one)
    services.backend.delay = 0.4
    asked = client.post(f"/api/documents/{document_id}/summarize").json()
    assert asked["queued"] is True
    assert client.delete(f"/api/documents/{document_id}").status_code == 200
    deadline = time.monotonic() + 10
    status = None
    while time.monotonic() < deadline:
        status = services.db.query_one("SELECT status FROM runs WHERE id = ?", (asked["run_id"],))["status"]
        if status not in ("queued", "running"):
            break
        time.sleep(0.05)
    assert status == "cancelled"
    assert library(client) == []


def test_removing_a_paper_is_not_offered_to_agents_or_sessions_elsewhere():
    from litmark.agent.tools import TOOL_SCHEMAS
    from litmark.mcpserver import MCP_TOOL_SCHEMAS

    for schemas in (TOOL_SCHEMAS, MCP_TOOL_SCHEMAS):
        names = {schema["name"] for schema in schemas}
        assert not {name for name in names if "remove" in name or name in ("delete_document", "delete_paper")}
