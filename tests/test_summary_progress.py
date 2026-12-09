"""A summary on its way: which run is writing it, and every window told as it moves."""

from __future__ import annotations

import time

from conftest import wait_for_extraction

from litmark.agent.progress import SummaryProgress
from litmark.events import TOOL_COMPOSING, TOOL_FINISHED, TOOL_STARTED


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


# ------------------------------------------------- how far the run has got


def started(tool: str, **given) -> tuple[str, dict]:
    return TOOL_STARTED, {"tool": tool, "tool_use_id": "t", "input": given}


def finished(tool: str, *, is_error: bool = False, **result) -> tuple[str, dict]:
    return TOOL_FINISHED, {"tool": tool, "tool_use_id": "t", "is_error": is_error, "result": result}


def test_how_far_a_summary_has_got_is_counted_from_the_steps_the_agent_takes():
    progress = SummaryProgress(document_id="doc-001", pages=12)
    assert progress.as_json() == {"step": "starting", "pages_read": 0, "pages": 12, "passages": 0}

    # What it looks up on the way is not the paper being read.
    for step in (started("read_skill"), started("list_documents"), finished("list_documents")):
        progress.note(*step)
    progress.note(*started("read_pages", document_id="doc-007", pages=[1, 2, 3]))
    assert progress.as_json()["step"] == "starting"
    assert progress.as_json()["pages_read"] == 0

    # The pages of this paper, each once, and only those it has.
    progress.note(*started("read_pages", document_id="doc-001", pages=[1, 2, 3]))
    progress.note(*started("read_pages", document_id="doc-001", pages=[3, 4, 0, 99, "5", True]))
    assert progress.as_json() == {"step": "reading", "pages_read": 4, "pages": 12, "passages": 0}

    # A passage is cited once it is found where it was said to be.
    progress.note(*started("resolve_source", document_id="doc-001", page_number=2, quote="…"))
    assert progress.as_json()["step"] == "citing"
    assert progress.as_json()["passages"] == 0
    progress.note(*finished("resolve_source", reference_id="ref-001"))
    progress.note(*finished("resolve_source", is_error=True, reference_id="ref-002"))
    progress.note(*finished("resolve_source", ok=False, message="not found on that page"))
    assert progress.as_json()["passages"] == 1

    # It reads on once it has begun to cite: the count rises, the step does not go back.
    progress.note(*started("read_pages", document_id="doc-001", pages=[9, 10]))
    assert progress.as_json() == {"step": "citing", "pages_read": 6, "pages": 12, "passages": 1}

    # The summary is written into the call that saves it: it is being written
    # from when that call is begun, not from when it is made.
    progress.note(TOOL_COMPOSING, {"tool": "read_pages", "tool_use_id": "t"})
    assert progress.as_json()["step"] == "citing"
    progress.note(TOOL_COMPOSING, {"tool": "write_summary", "tool_use_id": "t"})
    assert progress.as_json()["step"] == "writing"
    progress.note(*started("write_summary", document_id="doc-001", text="…"))
    progress.note(*finished("resolve_source", reference_id="ref-003"))
    assert progress.as_json() == {"step": "writing", "pages_read": 6, "pages": 12, "passages": 2}

    # Whatever a run reports, it is taken in.
    for odd in ((TOOL_STARTED, {}), (TOOL_STARTED, {"tool": "read_pages", "input": None}),
                (TOOL_FINISHED, {"tool": "resolve_source", "result": "text"}), ("done", {"tool": "write_summary"})):
        progress.note(*odd)
    assert progress.as_json()["passages"] == 2


def test_the_page_of_a_summary_is_told_how_far_its_run_has_got(services, client, paper_one):
    document_id = services.import_paper(paper_one, "mobility.pdf", summarize=False, origin="mcp:test")[
        "document_id"
    ]
    wait_for_extraction(client, document_id)
    pages = services.documents.get(document_id).page_count

    services.backend.delay = 0.25
    asked = client.post(f"/api/documents/{document_id}/summarize").json()
    seen: list[dict] = []
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        now = summary_of(client, document_id)
        if now["run"] is not None:
            seen.append(now["run"])
        elif seen:
            break
        time.sleep(0.02)
    running = [run["progress"] for run in seen if run["status"] == "running"]
    assert running, "the summary was never seen being written"
    assert all(progress is not None for progress in running)
    # Waiting its turn, it has not begun: there is nothing to say of how far it is.
    assert all(run["progress"] is None for run in seen if run["status"] == "queued")
    assert {progress["pages"] for progress in running} == {pages}
    # It only ever gets further, and is seen reading the paper on the way.
    order = ["starting", "reading", "citing", "writing"]
    steps = [order.index(progress["step"]) for progress in running]
    assert steps == sorted(steps)
    assert any(progress["pages_read"] >= 1 for progress in running), running
    # Over, what was known of the run is let go with it.
    assert services.runner.summary_run(document_id) is None
    assert asked["run_id"] not in services.runner._summary_progress
