"""How full a conversation's context is, and putting it into fewer words when asked."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from litmark.agent import claude_sdk
from litmark.agent.base import RunContext, RunRequest
from litmark.agent.claude_sdk import (
    COMPACT,
    ClaudeAgentBackend,
    _compaction_of,
    _context_of,
    _thousands,
)
from litmark.agent.fake import FAKE_COMPACTED, FAKE_CONTEXT, FAKE_REPLY
from litmark.errors import InvalidInput, NotFound
from test_conversations import events_of, settle


def ask(services, conversation: str, prompt: str = "A question") -> None:
    services.runner.submit(conversation_id=conversation, prompt=prompt, context=RunContext())
    settle(services)


def context_of(services, conversation: str) -> dict[str, Any] | None:
    """What the conversation's latest run said of its context, as the page reads it."""
    turns = services.runner.conversation(conversation)["turns"]
    said = [turn["usage"]["context"] for turn in turns if (turn["usage"] or {}).get("context")]
    return said[-1] if said else None


# ---------------------------------------------------------------- how full


def test_each_reply_says_how_full_the_context_now_is(services):
    conversation = services.runner.create_conversation(None)
    assert context_of(services, conversation) is None
    ask(services, conversation)
    assert context_of(services, conversation) == {"tokens": FAKE_COMPACTED + FAKE_REPLY, "max": FAKE_CONTEXT}
    ask(services, conversation)
    assert context_of(services, conversation)["tokens"] == FAKE_COMPACTED + 2 * FAKE_REPLY
    # Told to every window with the reply's other figures, as it ends.
    assert events_of(services, "done")[-1]["usage"]["context"]["tokens"] == FAKE_COMPACTED + 2 * FAKE_REPLY
    # Each conversation has a context of its own.
    other = services.runner.create_conversation(None)
    ask(services, other)
    assert context_of(services, other)["tokens"] == FAKE_COMPACTED + FAKE_REPLY


# ------------------------------------------------------------- compacting


def test_a_conversation_is_compacted_when_the_reader_asks(services):
    conversation = services.runner.create_conversation(None)
    ask(services, conversation)
    ask(services, conversation)
    full = context_of(services, conversation)["tokens"]

    asked = services.runner.compact(conversation)
    assert asked["status"] == "queued"
    settle(services)

    # A run like any other, on the record: what it was, and what came of it.
    turn = services.runner.conversation(conversation)["turns"][-1]
    assert (turn["kind"], turn["label"], turn["status"]) == ("compact", "Compacting the conversation", "succeeded")
    assert turn["message"] is None, "compacting is nothing the reader said"
    (notice,) = [event for event in turn["events"] if event["type"] == "notice"]
    assert (notice["kind"], notice["trigger"]) == ("compacted", "manual")
    assert (notice["before"], notice["after"]) == (full, FAKE_COMPACTED)
    assert context_of(services, conversation)["tokens"] == FAKE_COMPACTED
    # It was the session that was asked, in the conversation's own turn.
    request = services.backend.requests[-1]
    assert (request.kind, request.backend_session_id) == ("compact", f"fake-{conversation}")
    # And the conversation goes on from there: what was said in it is untouched.
    assert len(services.runner.conversation(conversation)["turns"]) == 3
    ask(services, conversation)
    assert context_of(services, conversation)["tokens"] == FAKE_COMPACTED + FAKE_REPLY
    assert services.runner.conversation(conversation)["title"] == "A question"


def test_compacting_is_asked_for_over_the_api(services, client):
    import time

    def idle(conversation: str) -> dict[str, Any]:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            found = client.get(f"/api/conversations/{conversation}").json()
            if found["turns"] and all(turn["status"] not in ("queued", "running") for turn in found["turns"]):
                return found
            time.sleep(0.03)
        raise AssertionError("the conversation did not come to rest")

    conversation = client.post("/api/conversations", json={}).json()["conversation_id"]
    sent = client.post(f"/api/conversations/{conversation}/messages", json={"prompt": "A question"})
    assert sent.status_code == 202, sent.text
    assert idle(conversation)["turns"][-1]["usage"]["context"]["tokens"] == FAKE_COMPACTED + FAKE_REPLY

    asked = client.post(f"/api/conversations/{conversation}/compact")
    assert asked.status_code == 202, asked.text
    assert asked.json()["status"] == "queued"
    after = idle(conversation)["turns"][-1]
    assert (after["kind"], after["status"]) == ("compact", "succeeded")
    assert after["usage"]["context"]["tokens"] == FAKE_COMPACTED


def test_there_has_to_be_something_to_compact(services, client):
    fresh = services.runner.create_conversation(None)
    nothing = client.post(f"/api/conversations/{fresh}/compact")
    assert nothing.status_code == 422 and "nothing to compact" in nothing.json()["error"]["message"]
    background = client.post(f"/api/conversations/{services.runner.system_conversation()}/compact")
    assert background.status_code == 422
    assert client.post("/api/conversations/conv-absent/compact").status_code == 404
    with pytest.raises(InvalidInput):
        services.runner.compact(fresh)
    with pytest.raises(NotFound):
        services.runner.compact("conv-absent")
    assert events_of(services, "run_queued") == []


def test_compacting_is_the_readers_asking_and_goes_ahead_of_background_work(services):
    services.runner._enqueue("run-summary", "summary")
    services.runner._enqueue("run-compact", "compact")
    services.runner._enqueue("run-chat", "chat")
    assert list(services.runner._user_queue) == ["run-compact", "run-chat"]
    assert list(services.runner._summary_queue) == ["run-summary"]
    services.runner._user_queue.clear()
    services.runner._summary_queue.clear()


# ----------------------------------------------------- the live runtime's


class SystemMessage:
    def __init__(self, subtype: str, **data: Any) -> None:
        self.subtype = subtype
        self.data = {"subtype": subtype, **data}


class ResultMessage:
    subtype = "success"
    is_error = False
    duration_ms = 4560
    num_turns = 1
    total_cost_usd = 0.002
    result = ""
    errors = None
    session_id = "sess-1"


BOUNDARY = SystemMessage(
    "compact_boundary",
    compact_metadata={"trigger": "manual", "pre_tokens": 48_200, "post_tokens": 6_139, "duration_ms": 4560},
)


def test_what_the_runtime_says_of_a_compaction_is_said_in_the_conversation():
    asked = _compaction_of(BOUNDARY)
    assert (asked["kind"], asked["trigger"], asked["before"], asked["after"]) == ("compacted", "manual", 48_200, 6_139)
    assert "about 48k tokens of it are now a summary of 6.1k" in asked["message"]
    # One the runtime did by itself, the conversation having grown long, is said as that.
    itself = _compaction_of(SystemMessage("compact_boundary", compact_metadata={"trigger": "auto", "pre_tokens": 967_000}))
    assert itself["trigger"] == "auto" and "had grown long" in itself["message"]
    assert "tokens" not in itself["message"], "sizes it did not give are not made up"
    # Anything else the runtime says of itself is not a compaction.
    assert _compaction_of(SystemMessage("init")) is None
    assert _compaction_of(SystemMessage("status", status="compacting")) is None
    assert _compaction_of(object()) is None
    assert [_thousands(n) for n in (640, 1_987, 48_200, 967_000)] == ["640", "2.0k", "48k", "967k"]


def test_the_runtime_is_asked_how_full_its_context_is():
    class Client:
        def __init__(self, answer: Any) -> None:
            self.answer = answer

        async def get_context_usage(self) -> Any:
            if isinstance(self.answer, Exception):
                raise self.answer
            return self.answer

    def asked(answer: Any) -> Any:
        return asyncio.run(_context_of(Client(answer)))

    said = {"totalTokens": 48_200, "maxTokens": 1_000_000, "percentage": 5, "isAutoCompactEnabled": True, "autoCompactThreshold": 967_000}
    assert asked(said) == {"tokens": 48_200, "max": 1_000_000, "compacts_at": 967_000}
    # Where it does not compact by itself, nothing is said of where it would.
    assert asked({**said, "isAutoCompactEnabled": False}) == {"tokens": 48_200, "max": 1_000_000}
    # A runtime that cannot say, or says something else, costs the reply nothing.
    for nothing in (RuntimeError("not connected"), {"totalTokens": "many"}, {"totalTokens": 5, "maxTokens": 0}, None):
        assert asked(nothing) is None
    assert asyncio.run(_context_of(object())) is None


requires_sdk = pytest.mark.skipif(
    not claude_sdk.sdk_available()[0], reason="claude-agent-sdk is not installed"
)


@requires_sdk
def test_compacting_sends_the_runtime_its_own_command_and_nothing_else(services, monkeypatch):
    sent: list[str] = []

    class Client:
        def __init__(self, options: Any) -> None:
            self.options = options

        async def connect(self) -> None: ...
        async def disconnect(self) -> None: ...
        async def interrupt(self) -> None: ...

        async def query(self, prompt: str) -> None:
            sent.append(prompt)

        async def receive_response(self):  # type: ignore[no-untyped-def]
            yield SystemMessage("status", status="compacting")
            yield BOUNDARY
            yield ResultMessage()

        async def get_context_usage(self) -> dict[str, Any]:
            return {"totalTokens": 6_139, "maxTokens": 1_000_000, "isAutoCompactEnabled": False}

    import claude_agent_sdk

    monkeypatch.setattr(claude_agent_sdk, "ClaudeSDKClient", Client)
    backend = ClaudeAgentBackend(services.tools, cwd=str(services.workspace.root))

    def run(kind: str, prompt: str) -> list[Any]:
        request = RunRequest(
            run_id="run-1", conversation_id="conv-1", prompt=prompt,
            context=RunContext(note_id="welcome", note_revision="r"), backend_session_id="sess-1", kind=kind,
        )

        async def collect() -> list[Any]:
            return [event async for event in backend.start_run(request)]

        return asyncio.run(collect())

    events = run("compact", "/compact")
    # The command as it stands: with what is open put before it, it would be a question.
    assert sent == [COMPACT]
    assert [event.type for event in events] == ["notice", "done"]
    assert events[0].data["kind"] == "compacted"
    done = events[-1].data
    assert done["backend_session_id"] == "sess-1"
    assert done["usage"]["context"] == {"tokens": 6_139, "max": 1_000_000}
    assert done["usage"]["num_turns"] == 1, "the reply's other figures are still there"

    # A question is sent with what is open, as it was.
    run("chat", "What does it assume?")
    assert sent[-1].endswith("What does it assume?") and "welcome" in sent[-1]
