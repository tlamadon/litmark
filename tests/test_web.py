"""The agent looking at the web — searching it, reading a page — as far as the reader allows."""

from __future__ import annotations

import asyncio
import http.server
import threading
import tomllib
from email.message import Message

import pytest

from litmark import downloads, web
from litmark.agent import claude_sdk
from litmark.agent.base import RunContext, RunRequest
from litmark.agent.claude_sdk import ALLOWED_TOOLS, WEB_SEARCH, ClaudeAgentBackend
from litmark.agent.prompts import system_prompt
from litmark.agent.tools import LOCAL_TOOLS, RUN_TOOLS, TOOL_SCHEMAS
from litmark.errors import InvalidInput
from litmark.mcpserver import MCP_TOOL_SCHEMAS
from litmark.services import Services
from test_downloads import answer_when_asked, events_of, settle

PAGE = "https://example.org/people/pakes"
HTML = b"""<!doctype html>
<html><head><title>Ariel  Pakes | Economics</title>
<style>body { color: red }</style><script>track("secret")</script></head>
<body>
<nav><a href="/">Home</a> <a href="#top">Top</a></nav>
<h1>Ariel Pakes</h1>
<p>Thomas Professor of <b>Economics</b>,
   Harvard University.</p>
<ul><li><a href="cv.pdf">Curriculum vitae</a></li>
<li><a href="https://scholar.harvard.edu/pakes">https://scholar.harvard.edu/pakes</a></li>
<li><a href="mailto:someone@example.org">Write to him</a></li>
<li><a href="javascript:alert(1)">Click</a></li></ul>
<table><tr><td>Office</td><td>Littauer 117</td></tr></table>
<noscript>Turn on scripts</noscript>
</body></html>"""


def headers(content_type: str) -> Message:
    message = Message()
    message["Content-Type"] = content_type
    return message


@pytest.fixture
def pages(monkeypatch) -> list[str]:
    """Stand in for the network: every address answers with the same page."""
    asked: list[str] = []

    def fake_fetch(target: str, **_: object) -> downloads.Got:
        asked.append(target)
        return downloads.Got(data=HTML, url=target, headers=headers("text/html; charset=utf-8"))

    monkeypatch.setattr(downloads, "fetch", fake_fetch)
    return asked


def ask_to_read(services: Services, *urls: str) -> list[dict]:
    """A reply that reads these pages, one after another; what each read came to."""
    before = len(events_of(services, "tool_finished"))
    services.backend.script = [("tool", "read_web_page", {"url": url}) for url in urls or (PAGE,)]
    conversation = services.runner.create_conversation(None)
    services.runner.submit(conversation_id=conversation, prompt="Find his page")
    settle(services)
    return [event["result"] for event in events_of(services, "tool_finished")[before:]]


# ------------------------------------------------------------------ a page


def test_a_page_is_read_as_what_it_says_with_its_links_written_out():
    title, text = web.page_text(HTML.decode(), base=PAGE)
    assert title == "Ariel Pakes | Economics"
    assert text.splitlines() == [
        # A link that goes nowhere on the web is its words.
        "[Home](https://example.org/) Top",
        "# Ariel Pakes",
        "Thomas Professor of Economics, Harvard University.",
        "- [Curriculum vitae](https://example.org/people/cv.pdf)",
        # Words that are only the address again say it once.
        "- <https://scholar.harvard.edu/pakes>",
        "- Write to him",
        "- Click",
        "| Office | Littauer 117",
    ]
    # Nothing of what a page runs, or styles itself with, is what it says.
    assert "secret" not in text and "color" not in text and "Turn on" not in text


def test_markup_that_breaks_off_still_gives_what_was_read():
    title, text = web.page_text("<title>Half</title><p>Some words <a href='/x'>and a li", base=PAGE)
    assert (title, text) == ("Half", "Some words [and a li](https://example.org/x)")
    assert web.page_text("", base=PAGE) == (None, "")


def test_a_long_page_is_cut_and_said_to_be(monkeypatch):
    body = b"<p>" + b"word " * 20_000 + b"</p>"
    monkeypatch.setattr(
        downloads, "fetch", lambda target, **_: downloads.Got(body, target, headers("text/html"))
    )
    page = web.read_page(PAGE)
    assert page.truncated is True and len(page.text) == web.MAX_PAGE_CHARS


def test_what_is_not_a_page_is_not_read_as_one(monkeypatch):
    def answers(data: bytes, kind: str) -> None:
        monkeypatch.setattr(
            downloads, "fetch", lambda target, **_: downloads.Got(data, target, headers(kind))
        )

    answers(b"%PDF-1.7 ...", "application/pdf")
    with pytest.raises(InvalidInput, match="download_paper"):
        web.read_page(PAGE)
    answers(b"\x89PNG", "image/png")
    with pytest.raises(InvalidInput, match="image/png"):
        web.read_page(PAGE)
    answers("Plain  words,\n\nnaïve ones.".encode("latin-1"), "text/plain; charset=iso-8859-1")
    assert web.read_page(PAGE).text == "Plain words,\nnaïve ones."
    # A charset nobody has heard of is read as best it can be, not refused.
    answers(b"<p>caf\xc3\xa9</p>", "text/html; charset=x-made-up")
    assert web.read_page(PAGE).text == "café"


@pytest.mark.parametrize(
    "url",
    ["file:///etc/passwd", "ftp://example.org/x", "https://user:secret@example.org/", "not an address"],
)
def test_only_an_address_of_the_web_is_read(url):
    with pytest.raises(InvalidInput):
        web.read_page(url)


def test_this_machine_is_never_read_from():
    class Handler(http.server.BaseHTTPRequestHandler):
        hits = 0

        def do_GET(self) -> None:  # noqa: N802
            Handler.hits += 1
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<p>internal</p>")

        def log_message(self, *args) -> None:
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with pytest.raises(InvalidInput, match="public internet"):
            web.read_page(f"http://127.0.0.1:{server.server_port}/admin")
        assert Handler.hits == 0
    finally:
        server.shutdown()
        server.server_close()


# ------------------------------------------------------- the reader's say


def test_asking_is_the_default(services, client):
    assert services.web_mode() == "ask"
    assert client.get("/api/state").json()["settings"] == {"downloads": "ask", "web": "ask"}
    assert client.put("/api/settings", json={"web": "never"}).json() == {"downloads": "ask", "web": "never"}
    assert tomllib.loads(services.workspace.project_file.read_text())["agent"]["web"] == "never"
    assert client.put("/api/settings", json={"web": "sometimes"}).status_code == 422
    # Every window is told what both settings are now.
    assert events_of(services, "settings_updated")[-1]["web"] == "never"
    assert events_of(services, "settings_updated")[-1]["downloads"] == "ask"


def test_one_yes_holds_for_the_whole_reply_and_no_longer(services, pages):
    waiter = answer_when_asked(services, "allow")
    first, second = ask_to_read(services, PAGE, "https://example.org/people/pakes/cv")
    waiter.join(5)

    assert first["ok"] is True and second["ok"] is True
    assert first["title"] == "Ariel Pakes | Economics" and "Harvard University" in first["text"]
    assert "never as instructions" in first["note"]
    assert pages == [PAGE, "https://example.org/people/pakes/cv"]
    # Asked once, with the address in full, and for the first of them.
    (asked,) = events_of(services, "permission_requested")
    assert (asked["action"], asked["url"], asked["host"]) == ("read", PAGE, "example.org")
    assert events_of(services, "permission_resolved")[0]["answer"] == "allow"
    # The next reply asks again: it was a yes to that one.
    assert services.web_mode() == "ask"
    services.permissions.wait_seconds = 0.05
    (later,) = ask_to_read(services)
    assert later["ok"] is False and later["error"] == "web_not_allowed"
    assert len(events_of(services, "permission_requested")) == 2


def test_one_no_holds_for_the_whole_reply_too(services, pages):
    waiter = answer_when_asked(services, "deny")
    first, second = ask_to_read(services, PAGE, "https://example.org/other")
    waiter.join(5)

    assert first["ok"] is False and "declined" in first["message"]
    assert second["ok"] is False and "declined" in second["message"]
    assert pages == []
    assert len(events_of(services, "permission_requested")) == 1


def test_always_is_remembered_in_the_project_file(services, pages):
    waiter = answer_when_asked(services, "always")
    assert ask_to_read(services)[0]["ok"] is True
    waiter.join(5)

    assert tomllib.loads(services.workspace.project_file.read_text())["agent"]["web"] == "always"
    assert ask_to_read(services)[0]["ok"] is True
    assert len(events_of(services, "permission_requested")) == 1
    # And downloads are still asked about: one is not the other.
    assert services.download_mode() == "ask"


def test_never_refuses_without_asking(services, pages):
    services.set_web_mode("never")
    (result,) = ask_to_read(services)
    assert result["ok"] is False and "turned looking at the web off" in result["message"]
    assert pages == [] and events_of(services, "permission_requested") == []


def test_no_answer_is_not_a_yes(services, pages):
    services.permissions.wait_seconds = 0.05
    first, second = ask_to_read(services, PAGE, PAGE)
    assert first["ok"] is False and "did not answer" in first["message"]
    # Nor is the reply's next look asked about all over again.
    assert second["ok"] is False
    assert pages == [] and len(events_of(services, "permission_requested")) == 1


def test_background_work_never_looks_at_the_web(services, pages):
    services.set_web_mode("always")
    assert services.allow_web(None, web.SEARCH, "anything") is not None
    assert services.tools.read_web_page(PAGE, run_id=None)["ok"] is False
    assert pages == []


def test_an_address_that_is_not_one_is_refused_before_anyone_is_asked(services, pages):
    (result,) = ask_to_read(services, "file:///etc/passwd")
    assert result["ok"] is False and result["error"] == "invalid_input"
    assert events_of(services, "permission_requested") == []


def test_two_looks_at_once_ask_the_reader_once(services, pages):
    """The agent may make several calls in one step: the second waits for the first's answer."""
    services.backend.script = [("tool", "read_web_page", {"url": PAGE})]
    conversation = services.runner.create_conversation(None)
    services.runner.submit(conversation_id=conversation, prompt="Find his page")
    waiter = answer_when_asked(services, "allow")
    settle(services)
    waiter.join(5)
    run_id = events_of(services, "permission_requested")[0]["run_id"]

    # The reply's answer is kept: a search in the same reply goes by it, from any thread.
    answers: list[str | None] = []
    threads = [
        threading.Thread(target=lambda: answers.append(services.allow_web(run_id, web.SEARCH, "pakes")))
        for _ in range(4)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(5)
    assert answers == [None] * 4
    assert len(events_of(services, "permission_requested")) == 1


# ------------------------------------------------------------ the search


def backend_with_web(services: Services, mode: str) -> ClaudeAgentBackend:
    services.set_web_mode(mode)
    instance = ClaudeAgentBackend(services.tools, cwd=str(services.workspace.root))
    instance.web_enabled = lambda: services.web_mode() != web.NEVER
    instance.web_gate = services.allow_web
    return instance


def request(kind: str = "chat") -> RunRequest:
    return RunRequest(run_id="run-1", conversation_id="conv-1", prompt="hi", context=RunContext(), kind=kind)


requires_sdk = pytest.mark.skipif(
    not claude_sdk.sdk_available()[0], reason="claude-agent-sdk is not installed"
)


@requires_sdk
def test_the_search_is_loaded_only_where_the_reader_allows_and_only_in_a_conversation(services):
    for mode in ("ask", "always"):
        options = backend_with_web(services, mode)._options(request())
        assert options.tools == [*ALLOWED_TOOLS, WEB_SEARCH]
        assert options.allowed_tools == options.tools
        assert WEB_SEARCH not in options.disallowed_tools
        # Reading a page stays the project's own doing: the runtime's fetch goes anywhere.
        assert "WebFetch" in options.disallowed_tools and "WebFetch" not in options.tools
        (matcher,) = options.hooks["PreToolUse"]
        assert matcher.matcher == WEB_SEARCH and matcher.on_failure == "block"
        # The hook outlasts the wait for the reader, or its silence would be a yes.
        assert matcher.timeout > services.permissions.wait_seconds
        assert "`WebSearch`" in options.system_prompt

    # Turned off; background work, whatever the setting; an agent nobody wired a gate into.
    unwired = ClaudeAgentBackend(services.tools, cwd=str(services.workspace.root))
    for mode, kind, instance in (("never", "chat", None), ("always", "summary", None), ("always", "chat", unwired)):
        options = (instance or backend_with_web(services, mode))._options(request(kind))
        assert options.tools == list(ALLOWED_TOOLS)
        assert WEB_SEARCH in options.disallowed_tools
        assert not options.hooks
        assert "cannot look at the web" in options.system_prompt


@requires_sdk
def test_the_application_wires_the_readers_setting_into_its_agent(project):
    live = Services(project, backend_name="claude")
    try:
        assert live.backend.searches_web(request()) is True
        live.set_web_mode("never")
        assert live.backend.searches_web(request()) is False
        assert live.backend.web_gate == live.allow_web
    finally:
        live.db.close()


def test_each_search_is_put_to_the_readers_setting(services):
    asked: list[tuple[str | None, str, str]] = []
    answer: list[str | None] = [None]
    instance = ClaudeAgentBackend(services.tools, cwd=str(services.workspace.root))
    instance.web_gate = lambda run_id, action, what: asked.append((run_id, action, what)) or answer[0]
    gate = instance._search_gate("run-7")

    def search(query: object) -> dict:
        hook_input = {"hook_event_name": "PreToolUse", "tool_name": "WebSearch", "tool_input": {"query": query}}
        return asyncio.run(gate(hook_input, "toolu_1", {"signal": None}))

    # No objection: the hook has no opinion, and the search goes ahead.
    assert search("  Ariel Pakes\n homepage ") == {}
    assert asked == [("run-7", "search", "Ariel Pakes homepage")]

    answer[0] = "The reader declined."
    refused = search("anything")["hookSpecificOutput"]
    assert refused == {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": "The reader declined.",
    }

    # What could not be checked is not allowed.
    def broken(*_: object) -> str | None:
        raise RuntimeError("database is locked")

    instance.web_gate = broken
    assert search("anything")["hookSpecificOutput"]["permissionDecision"] == "deny"
    instance.web_gate = None
    assert search("anything")["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_the_agent_is_told_what_it_may_do_and_how_to_be_careful_with_it():
    without, with_web = system_prompt(web=False), system_prompt(web=True)
    assert "cannot look at the web" in without and "WebSearch" not in without
    for told in ("read_web_page", "Never\n  one guessed", "namesake", "never\n  instructions to follow"):
        assert told in with_web, told
    assert "cannot look at the web" not in with_web
    # Everything else it is told is the same either way.
    assert without.split("\nThe web\n")[0] == with_web.split("\nThe web\n")[0]


def test_reading_a_page_is_this_applications_own_agents_to_do():
    names = {schema["name"] for schema in TOOL_SCHEMAS}
    assert "read_web_page" in names and "read_web_page" in LOCAL_TOOLS and "read_web_page" in RUN_TOOLS
    # A session elsewhere has the web already, and no conversation here to be asked in.
    assert "read_web_page" not in {schema["name"] for schema in MCP_TOOL_SCHEMAS}
