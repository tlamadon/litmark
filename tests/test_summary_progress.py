"""A summary on its way: which run is writing it, and every window told as it moves."""

from __future__ import annotations

import time

from conftest import wait_for_extraction


def summary_of(client, document_id: str) -> dict:
    response = client.get(f"/api/documents/{document_id}/summary")
    assert response.status_code == 200, response.text
    return response.json()


def test_the_page_of_a_summary_is_told_which_run_is_writing_it(services, client, paper_one):
    document_id = services.import_paper(paper_one, "mobility.pdf", summarize=False, origin="mcp:test")[
        "document_id"
    ]
    wait_for_extraction(client, document_id)
    before = summary_of(client, document_id)
    assert (before["status"], before["run"], before["text"]) == ("none", None, None)
    assert before["extraction_status"] == "ok"

    # Held open long enough to be seen at work.
    services.backend.delay = 0.25
    asked = client.post(f"/api/documents/{document_id}/summarize").json()
    assert asked["queued"] is True

    seen: list[dict] = []
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        now = summary_of(client, document_id)
        if now["run"] is not None:
            seen.append(now)
        elif seen:
            break
        time.sleep(0.03)
    assert seen, "the summary was never seen being written"
    # The run that was queued for it, in the conversation background work is had in.
    assert {item["run"]["run_id"] for item in seen} == {asked["run_id"]}
    assert {item["run"]["conversation_id"] for item in seen} == {services.runner.system_conversation()}
    assert {item["run"]["status"] for item in seen} <= {"queued", "running"}
    assert "running" in {item["run"]["status"] for item in seen}
    # Queued until it is written — which is a moment before the run has said its last word.
    assert seen[0]["status"] == "queued" and seen[0]["text"] is None
    assert {item["status"] for item in seen} <= {"queued", "ready"}

    # Written: no run is at it any more, and the summary is there.
    after = summary_of(client, document_id)
    assert (after["status"], after["run"]) == ("ready", None)
    assert after["text"]
    assert services.runner.summary_run(document_id) is None
    assert services.runner.summary_run("doc-404") is None

    # Every window was told as it moved: when it was queued, and when it was settled.
    told = [
        event
        for event in services.db.events_since(0)
        if event["type"] == "document_updated" and event.get("document_ids") == [document_id]
    ]
    assert len(told) >= 3, told


def test_a_summary_that_cannot_be_written_says_so_to_every_window(services, client, blank_paper):
    """It was recorded and not told: the page showed it as it had stood."""
    document_id = services.import_paper(blank_paper, "scan.pdf", summarize=False, origin="mcp:test")[
        "document_id"
    ]
    wait_for_extraction(client, document_id)
    before = len(services.db.events_since(0))
    refused = client.post(f"/api/documents/{document_id}/summarize").json()
    assert refused["queued"] is False
    now = summary_of(client, document_id)
    assert (now["status"], now["run"]) == ("unavailable", None)
    assert "No text could be extracted" in now["error"]
    later = services.db.events_since(0)[before:]
    assert any(
        event["type"] == "document_updated" and event.get("document_ids") == [document_id]
        for event in later
    )
