"""The live backend: the Claude Agent SDK for Python.

The project tools are exposed through an in-process SDK MCP server, so the
agent's tool loop drives them directly — no terminal screen scraping. Built-in
filesystem and shell tools are disabled: every edit must go through the
version-checked project tools.

Reference: https://code.claude.com/docs/en/agent-sdk/python
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

from .. import __version__
from ..events import NOTICE
from .account import CREDENTIAL_VARIABLES, Account, credential_refused
from .base import (
    DONE,
    ERROR,
    FILE_CHANGED,
    TEXT_DELTA,
    TOOL_COMPOSING,
    TOOL_FINISHED,
    TOOL_STARTED,
    AgentBackend,
    AgentEvent,
    Availability,
    RunRequest,
)
from .prompts import system_prompt
from .tools import RUN_TOOLS, TOOL_SCHEMAS, ProjectTools, as_text, dispatch, trim_result

log = logging.getLogger(__name__)

MCP_SERVER_NAME = "research"
DEFAULT_MODEL = "claude-opus-5"
# Names the runtime resolves to the current model of each family, so the list
# does not go stale; any other model can be named by its ID.
MODELS = ("opus", "sonnet", "haiku")
# The SDK's `EffortLevel`. A model that lacks a level falls back to one it has.
EFFORT_LEVELS = ("low", "medium", "high", "xhigh", "max")

# Tool names as the SDK exposes them once the MCP server is registered.
ALLOWED_TOOLS = [f"mcp__{MCP_SERVER_NAME}__{schema['name']}" for schema in TOOL_SCHEMAS]

# The runtime's own search of the web: the one built-in tool there can be, and
# only in a conversation, when the reader lets the agent look at the web. The
# query goes to the provider's search, so nothing is fetched from this machine.
# Pages are read by a project tool instead (`read_web_page`), which goes only
# to the public internet; the runtime's `WebFetch` would go anywhere this
# machine can reach, and stays out.
WEB_SEARCH = "WebSearch"
# A search waits for the reader in `ask` mode; the hook that asks must outlast
# the wait, or the runtime would take its silence for no objection.
HOOK_SECONDS = 900.0

# Host tools that must never be available in research mode. Editing goes
# through the version-checked project tools; a shell would bypass every
# conflict check. (`WebSearch` is taken off this list for a run it is loaded in.)
DISALLOWED_TOOLS = [
    "Bash",
    "BashOutput",
    "KillShell",
    "Write",
    "Edit",
    "MultiEdit",
    "NotebookEdit",
    "Read",
    "Glob",
    "Grep",
    "WebFetch",
    "WebSearch",
    "Task",
    "SlashCommand",
]


# The runtime ends a reply this way when the model's tool call arrives in a form
# it cannot read, after asking twice more by itself. It is the model slipping,
# not anything in the request, and the session is intact: everything read so
# far is still in it. So the reply is asked for again, in that session, rather
# than lost — a summary that had read a whole paper would otherwise fail on its
# last step. The wording is the runtime's; it is the only sign it gives.
UNREAD_TOOL_CALL = "tool call could not be parsed"
UNREAD_TOOL_CALL_RETRIES = 2
ASK_AGAIN = (
    "Your last tool call did not arrive in a form that could be read, so it was not "
    "run and nothing was changed. Carry on from where you were and make the call "
    "again. If it was a long piece of writing, keep the call's arguments plain and "
    "write it in shorter parts."
)

# What the runtime is sent to have it put the session into fewer words: its own
# command for it, taken as it stands and not as something asked.
COMPACT = "/compact"
# How long the runtime is given to say how full its context is, once a reply is over.
CONTEXT_SECONDS = 10.0

# What a reply that failed is told when the provider would not take the
# agent's credential: what it is, and where it is put right.
SIGNED_OUT = (
    "The agent's sign-in was not accepted: it has ended, or was withdrawn. Sign in "
    "again under Settings, then ask again."
)


def _runtime_path() -> str | None:
    """The `claude` runtime the SDK will run: its own bundled copy, else PATH.

    The SDK's wheel ships the runtime, so a container that installs this
    package needs nothing else. An installed one on PATH serves otherwise.
    """
    try:
        import claude_agent_sdk

        bundled = Path(claude_agent_sdk.__file__).parent / "_bundled" / "claude"
        if bundled.is_file():
            return str(bundled)
    except ImportError:
        pass
    return shutil.which("claude")


def sdk_available() -> tuple[bool, str | None]:
    try:
        import claude_agent_sdk  # noqa: F401
    except ImportError as exc:
        return False, str(exc)
    return True, None


class ClaudeAgentBackend(AgentBackend):
    name = "claude"
    models = MODELS
    efforts = EFFORT_LEVELS

    def __init__(
        self,
        tools: ProjectTools,
        *,
        cwd: str,
        model: str | None = None,
        effort: str | None = None,
    ) -> None:
        self._tools = tools
        self._cwd = cwd
        self._model = model or DEFAULT_MODEL
        self._effort = effort
        self._clients: dict[str, Any] = {}
        self._cancelled: set[str] = set()
        # Whether the reader lets the agent look at the web at all, and the
        # asking before a search: `(run_id, action, what)` answers None when it
        # may go ahead, or what to tell the agent instead. Set by the
        # application; without them there is no web.
        self.web_enabled: Callable[[], bool] | None = None
        self.web_gate: Callable[[str | None, str, str], str | None] | None = None
        # The sign-in the runtime answers with, as the runtime itself tells
        # of it. Set by the application; without it a credential is only
        # looked for, as it was before the runtime could be asked.
        self.account: Account | None = None

    def defaults(self) -> tuple[str | None, str | None]:
        return self._model, self._effort

    # --------------------------------------------------------- availability

    def availability(self) -> Availability:
        installed, error = sdk_available()
        if not installed:
            return Availability(
                backend=self.name,
                installed=False,
                authenticated=False,
                message=(
                    "The Claude Agent SDK is not installed. Install the agent extra: "
                    "pip install 'litmark[claude]'"
                ),
                detail=error,
                missing="sdk",
            )

        runtime = _runtime_path()
        if runtime is None:
            return Availability(
                backend=self.name,
                installed=True,
                authenticated=False,
                message=(
                    "The Claude Agent SDK is installed but its `claude` runtime was "
                    "not found on PATH. Install Claude Code, or set cli_path."
                ),
                missing="runtime",
            )

        # What the runtime last said of its own sign-in, where it has been
        # asked. Only its plain "not signed in" is taken as that: when a
        # sign-in is to end is said on the page, and stops nothing here.
        known = self.account.glance() if self.account is not None else None
        if known is not None and known["known"] and not known["signed_in"]:
            return Availability(
                backend=self.name,
                installed=True,
                authenticated=False,
                message=(
                    "The agent is not signed in. Sign in under Settings, or give the "
                    "server a credential in its environment. Provider access and "
                    "billing are separate from this application."
                ),
                missing="credentials",
            )
        if known is not None and known["known"]:
            return Availability(
                backend=self.name,
                installed=True,
                authenticated=True,
                message="Claude Agent SDK is installed and signed in.",
                detail=f"runtime: {runtime}",
            )

        # Not asked, or it could not say: credentials are looked for by
        # presence only; never read or printed.
        has_key = any(os.environ.get(name) for name in CREDENTIAL_VARIABLES)
        has_profile = any(
            os.path.isdir(os.path.expanduser(path))
            for path in ("~/.config/anthropic", "~/.claude", os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude")
        )
        if not (has_key or has_profile):
            return Availability(
                backend=self.name,
                installed=True,
                authenticated=False,
                message=(
                    "No provider credentials were found. Set ANTHROPIC_API_KEY, or "
                    "sign in with the Claude CLI. Provider access and billing are "
                    "separate from this application."
                ),
                missing="credentials",
            )
        return Availability(
            backend=self.name,
            installed=True,
            authenticated=True,
            message="Claude Agent SDK is installed and credentials are configured.",
            detail=f"runtime: {runtime}",
        )

    def supports_resume(self) -> bool:
        return True

    # ------------------------------------------------------------- run loop

    async def start_run(self, request: RunRequest) -> AsyncIterator[AgentEvent]:
        installed, error = sdk_available()
        if not installed:
            yield AgentEvent.error(
                "The Claude Agent SDK is not installed; install the 'claude' extra.",
                kind="agent_unavailable",
            )
            yield AgentEvent(DONE, {"terminal_reason": "error"})
            return

        from claude_agent_sdk import ClaudeSDKClient

        self._cancelled.discard(request.run_id)
        options = self._options(request)

        session_id: str | None = request.backend_session_id
        # What the translator learns along the way: which tool each result
        # answers, and the backend's own account of the run.
        state: dict[str, Any] = {"tools": {}, "usage": None, "unread_call": False}
        retries_left = UNREAD_TOOL_CALL_RETRIES
        client = ClaudeSDKClient(options=options)
        self._clients[request.run_id] = client
        try:
            await client.connect()
            await client.query(
                COMPACT if request.kind == "compact" else self._compose_prompt(request)
            )
            while True:
                ask_again = False
                async for message in client.receive_response():
                    found = _session_id_of(message)
                    if found:
                        session_id = found
                    if (
                        type(message).__name__ == "ResultMessage"
                        and _is_unread_tool_call(message, state)
                        and retries_left > 0
                        and request.run_id not in self._cancelled
                    ):
                        # Not the end of the run: keep the account of what this
                        # attempt took, and say nothing of an error yet.
                        state["usage"] = _usage_of(message, state["usage"])
                        ask_again = True
                    else:
                        for event in self._translate(message, state):
                            yield event
                    for change in self._tools.drain_changes(request.run_id):
                        yield AgentEvent(FILE_CHANGED, change)
                if not ask_again:
                    break
                retries_left -= 1
                state["unread_call"] = False
                log.warning("Run %s: the model's tool call could not be read; asking again", request.run_id)
                yield AgentEvent(
                    NOTICE,
                    {
                        "message": "The agent's last step did not come through, so it was asked again.",
                        "kind": "tool_call_retried",
                    },
                )
                await client.query(ASK_AGAIN)
            # How full the session's context now is: asked while the runtime
            # is still there to say, and told with the reply's other figures.
            context = await _context_of(client)
            if context:
                state["usage"] = {**(state["usage"] or {}), "context": context}
        except asyncio.CancelledError:
            await self._safe_interrupt(request.run_id)
            for change in self._tools.drain_changes(request.run_id):
                yield AgentEvent(FILE_CHANGED, change)
            yield AgentEvent(
                DONE, {"terminal_reason": "cancelled", "backend_session_id": session_id}
            )
            raise
        except Exception as exc:  # noqa: BLE001 - reported verbatim, never simulated
            log.exception("Claude Agent SDK run failed")
            for change in self._tools.drain_changes(request.run_id):
                yield AgentEvent(FILE_CHANGED, change)
            yield AgentEvent.error(self._worded(f"{type(exc).__name__}: {exc}"))
            yield AgentEvent(DONE, {"terminal_reason": "error", "backend_session_id": session_id})
            return
        finally:
            self._clients.pop(request.run_id, None)
            try:
                await client.disconnect()
            except Exception:  # noqa: BLE001 - disconnect is best-effort
                pass

        done: dict[str, Any] = {
            "terminal_reason": "cancelled" if request.run_id in self._cancelled else "endTurn",
            "backend_session_id": session_id,
        }
        if state["usage"]:
            done["usage"] = state["usage"]
        self._cancelled.discard(request.run_id)
        yield AgentEvent(DONE, done)

    def searches_web(self, request: RunRequest) -> bool:
        """Whether this run is given the search of the web: a conversation, and allowed."""
        return bool(
            request.kind == "chat"
            and self.web_gate is not None
            and self.web_enabled is not None
            and self.web_enabled()
        )

    def _options(self, request: RunRequest) -> Any:
        """What one run is started with. Built for every run: any of it can change between turns."""
        from claude_agent_sdk import ClaudeAgentOptions, HookMatcher

        # A session's own choice, or the project's. Options are built for every
        # run and the session resumed by ID, so either can change between turns.
        effort = request.effort or self._effort
        web = self.searches_web(request)
        tools = [*ALLOWED_TOOLS, *([WEB_SEARCH] if web else [])]
        extra: dict[str, Any] = {}
        if web:
            # Every search is put to the reader's setting first, whatever the
            # permission mode: a hook is asked even where nothing else is.
            # `block`: a hook that fails stops the search, never lets it by.
            extra["hooks"] = {
                "PreToolUse": [
                    HookMatcher(
                        matcher=WEB_SEARCH,
                        hooks=[self._search_gate(request.run_id)],
                        timeout=HOOK_SECONDS,
                        on_failure="block",
                    )
                ]
            }
        if effort:
            extra["effort"] = effort
        return ClaudeAgentOptions(
            system_prompt=system_prompt(web=web),
            model=request.model or self._model,
            cwd=self._cwd,
            mcp_servers={MCP_SERVER_NAME: self._build_mcp_server(request)},
            # The research agent is hermetic. Left to its defaults the runtime
            # loads whatever the user has set up for their own coding sessions
            # — personal MCP servers (mail, calendar, a browser), plugins,
            # hooks, skills, memory. None of that belongs here: with permission
            # checks bypassed, text in a PDF could talk the agent into using
            # those tools, and their descriptions alone add tens of thousands
            # of tokens to every new conversation. Credentials are not
            # settings; signing in with the CLI still works.
            strict_mcp_config=True,
            setting_sources=[],
            skills=[],
            # `tools` is an explicit allowlist: the project tools are the only
            # ones loaded — and, in a conversation the reader lets look at the
            # web, the runtime's search. That keeps the built-in file and shell
            # tools out of research mode entirely — edits must be
            # version-checked, and running arbitrary analysis code is a
            # separately scoped capability.
            tools=tools,
            allowed_tools=list(tools),
            # Belt and braces, in case a future runtime loads built-ins anyway.
            disallowed_tools=[name for name in DISALLOWED_TOOLS if name not in tools],
            permission_mode="bypassPermissions",
            include_partial_messages=True,
            resume=request.backend_session_id,
            max_turns=40,
            **extra,
        )

    def _search_gate(self, run_id: str) -> Any:
        """The hook asked before each search of the web in one run."""

        async def gate(hook_input: Any, _tool_use_id: str | None, _context: Any) -> dict[str, Any]:
            refusal: str | None
            try:
                given = hook_input.get("tool_input") if isinstance(hook_input, dict) else None
                query = " ".join(str((given or {}).get("query") or "").split())
                gate_of = self.web_gate
                if gate_of is None:
                    refusal = "The web cannot be searched here."
                else:
                    # It may wait on the reader: off the loop the run is read on.
                    loop = asyncio.get_running_loop()
                    refusal = await loop.run_in_executor(
                        None, lambda: gate_of(run_id, "search", query)
                    )
            except Exception:  # noqa: BLE001 - what could not be checked is not allowed
                log.exception("Run %s: a search of the web could not be checked", run_id)
                refusal = "Whether the web may be searched could not be checked, so it was not."
            if refusal is None:
                return {}  # No objection: the search goes ahead.
            return {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": refusal,
                }
            }

        return gate

    def _worded(self, error: str) -> str:
        """An error as the reader is told it: a refused credential says what to do about it."""
        if not credential_refused(error):
            return error
        if self.account is not None:
            # What was known of the sign-in is no longer so: asked again.
            self.account.forget()
        return f"{SIGNED_OUT} (It said: {error[:300]})"

    async def cancel_run(self, run_id: str) -> None:
        """Interrupt the backend. Hiding output would not be cancellation."""
        self._cancelled.add(run_id)
        await self._safe_interrupt(run_id)

    async def _safe_interrupt(self, run_id: str) -> None:
        client = self._clients.get(run_id)
        if client is None:
            return
        try:
            await client.interrupt()
        except Exception as exc:  # noqa: BLE001 - surfaced as a run error upstream
            log.warning("Interrupting run %s failed: %s", run_id, exc)

    # -------------------------------------------------------------- helpers

    def _compose_prompt(self, request: RunRequest) -> str:
        described = request.context.describe()
        return f"{described}\n\n{request.prompt}" if described else request.prompt

    def _build_mcp_server(self, request: RunRequest) -> Any:
        """Wrap the project tools as an in-process SDK MCP server."""
        from claude_agent_sdk import create_sdk_mcp_server, tool

        handlers = []
        for schema in TOOL_SCHEMAS:
            handlers.append(self._make_tool(tool, schema, request.run_id))
        return create_sdk_mcp_server(
            name=MCP_SERVER_NAME, version=__version__, tools=handlers
        )

    def _make_tool(self, tool_decorator: Any, schema: dict[str, Any], run_id: str) -> Any:
        name = schema["name"]
        project_tools = self._tools

        @tool_decorator(name, schema["description"], schema["input_schema"])
        async def handler(args: dict[str, Any]) -> dict[str, Any]:
            arguments = dict(args or {})
            if name in RUN_TOOLS:
                arguments.setdefault("run_id", run_id)
            loop = asyncio.get_running_loop()
            result = await loop.run_in_executor(
                None, lambda: dispatch(project_tools, name, arguments)
            )
            return {"content": [{"type": "text", "text": as_text(result)}]}

        return handler

    def _translate(
        self, message: Any, state: dict[str, Any] | None = None
    ) -> list[AgentEvent]:
        """Map SDK messages onto the normalized event vocabulary."""
        state = state if state is not None else {"tools": {}, "usage": None}
        state.setdefault("unread_call", False)
        events: list[AgentEvent] = []
        kind = type(message).__name__

        if kind == "StreamEvent":
            # The SDK hands over the provider's raw stream event; the text of a
            # reply arrives as `content_block_delta` fragments.
            raw = getattr(message, "event", None)
            if getattr(message, "parent_tool_use_id", None) or not isinstance(raw, dict):
                return events
            if raw.get("type") == "content_block_delta":
                delta = raw.get("delta") or {}
                text = delta.get("text") if delta.get("type") == "text_delta" else None
                if isinstance(text, str) and text:
                    events.append(AgentEvent(TEXT_DELTA, {"text": text, "partial": True}))
            elif raw.get("type") == "content_block_start":
                # A call to a tool begun: it is made once it is written whole,
                # which for a summary is most of the time the writing takes.
                block = raw.get("content_block")
                block = block if isinstance(block, dict) else {}
                if block.get("type") == "tool_use" and isinstance(block.get("name"), str):
                    events.append(
                        AgentEvent(
                            TOOL_COMPOSING,
                            {
                                "tool": _short_tool_name(block["name"]),
                                "tool_use_id": str(block.get("id") or ""),
                            },
                        )
                    )
            return events

        if kind == "AssistantMessage":
            for block in getattr(message, "content", []) or []:
                block_kind = type(block).__name__
                if block_kind == "TextBlock" and UNREAD_TOOL_CALL in block.text:
                    # The runtime's own notice, not something the agent said.
                    # The result that follows decides what becomes of it.
                    state["unread_call"] = True
                elif block_kind == "TextBlock":
                    # Partial deltas already streamed the text; mark the final
                    # block so the client can reconcile rather than duplicate.
                    events.append(
                        AgentEvent(TEXT_DELTA, {"text": block.text, "final": True})
                    )
                elif block_kind == "ToolUseBlock":
                    name = _short_tool_name(block.name)
                    state["tools"][block.id] = name
                    events.append(
                        AgentEvent(
                            TOOL_STARTED,
                            {
                                "tool": name,
                                "tool_use_id": block.id,
                                "input": _safe_input(block.input),
                            },
                        )
                    )
            return events

        if kind == "UserMessage":
            content = getattr(message, "content", None)
            for block in content if isinstance(content, list) else []:
                if type(block).__name__ == "ToolResultBlock":
                    events.append(
                        AgentEvent(
                            TOOL_FINISHED,
                            {
                                "tool": state["tools"].get(block.tool_use_id, "tool"),
                                "tool_use_id": block.tool_use_id,
                                "is_error": bool(getattr(block, "is_error", False)),
                                "result": _safe_result(getattr(block, "content", None)),
                            },
                        )
                    )
            return events

        if kind == "SystemMessage":
            compacted = _compaction_of(message)
            if compacted is not None:
                events.append(AgentEvent(NOTICE, compacted))
            return events

        if kind == "ResultMessage":
            state["usage"] = _usage_of(message, state.get("usage"))
            subtype = str(getattr(message, "subtype", "") or "")
            if _is_unread_tool_call(message, state):
                state["unread_call"] = False
                events.append(
                    AgentEvent.error(
                        "The agent's tool call could not be read, and asking again did "
                        "not help. Nothing was lost: try once more."
                    )
                )
            elif getattr(message, "is_error", False) or subtype.startswith("error"):
                events.append(AgentEvent.error(self._worded(_result_error(message, subtype))))
        return events


def _short_tool_name(name: str) -> str:
    """`mcp__research__read_pages` reads better as `read_pages` in the UI."""
    return name.rsplit("__", 1)[-1] if name.startswith("mcp__") else name


def _safe_input(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {"value": str(value)[:500]}
    trimmed: dict[str, Any] = {}
    for key, item in value.items():
        if isinstance(item, str) and len(item) > 500:
            trimmed[key] = item[:500] + "…"
        else:
            trimmed[key] = item
    return trimmed


def _safe_result(content: Any) -> dict[str, Any]:
    """A tool result, trimmed: enough to say what came back, not all of it.

    A page read returns the page; the transcript wants its number, not its
    text. The project tools answer in JSON, so the structure survives.
    """
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, dict):
                parts.append(str(block.get("text") or ""))
            else:
                parts.append(str(getattr(block, "text", "") or ""))
        content = "\n".join(part for part in parts if part)
    if not isinstance(content, str):
        return {}
    try:
        parsed = json.loads(content)
    except ValueError:
        return {"text": trim_result(content)}
    return trim_result(parsed) if isinstance(parsed, dict) else {"value": trim_result(parsed)}


async def _context_of(client: Any) -> dict[str, Any] | None:
    """How much of the session's context is in use; ``None`` where the runtime does not say."""
    ask = getattr(client, "get_context_usage", None)
    if ask is None:
        return None
    try:
        said = await asyncio.wait_for(ask(), CONTEXT_SECONDS)
    except Exception as exc:  # noqa: BLE001 - a figure for the page, not worth a reply
        log.info("The runtime did not say how full its context is: %s", exc)
        return None
    if not isinstance(said, dict):
        return None
    tokens, limit = said.get("totalTokens"), said.get("maxTokens")
    if not isinstance(tokens, int) or not isinstance(limit, int) or limit <= 0:
        return None
    context: dict[str, Any] = {"tokens": tokens, "max": limit}
    # Where the runtime compacts by itself, if it does: the ring is nearly
    # full there, not at the window's own end.
    threshold = said.get("autoCompactThreshold")
    if said.get("isAutoCompactEnabled") and isinstance(threshold, int) and 0 < threshold <= limit:
        context["compacts_at"] = threshold
    return context


def _compaction_of(message: Any) -> dict[str, Any] | None:
    """The runtime saying it has put the session into fewer words; ``None`` for anything else."""
    data = getattr(message, "data", None)
    data = data if isinstance(data, dict) else {}
    if (getattr(message, "subtype", None) or data.get("subtype")) != "compact_boundary":
        return None
    told = data.get("compact_metadata")
    told = told if isinstance(told, dict) else {}
    before, after = told.get("pre_tokens"), told.get("post_tokens")
    asked = told.get("trigger") == "manual"
    # What was held, and the summary it is now: not what the context holds in
    # all, which the ring says, and which still has what the agent always
    # carries — its instructions and its tools.
    sizes = (
        f": about {_thousands(before)} tokens of it are now a summary of {_thousands(after)}"
        if isinstance(before, int) and isinstance(after, int)
        else ""
    )
    return {
        "kind": "compacted",
        "message": (
            f"The conversation was compacted{sizes}. What was said here is untouched, "
            "and the papers and notes are read again as they are needed."
            if asked
            else f"The conversation had grown long, so the agent compacted it{sizes}, and carried on."
        ),
        "trigger": "manual" if asked else "auto",
        "before": before if isinstance(before, int) else None,
        "after": after if isinstance(after, int) else None,
    }


def _thousands(tokens: int) -> str:
    return f"{tokens / 1000:.0f}k" if tokens >= 10_000 else f"{tokens / 1000:.1f}k" if tokens >= 1000 else str(tokens)


def _usage_of(message: Any, earlier: dict[str, Any] | None = None) -> dict[str, Any]:
    """The backend's own account of a run: how long, how many steps, what cost.

    A reply that was asked for again is reported in parts. Time and steps add
    up across them; the cost is already the session's total.
    """
    usage = {
        "duration_ms": getattr(message, "duration_ms", None),
        "num_turns": getattr(message, "num_turns", None),
        "cost_usd": getattr(message, "total_cost_usd", None),
    }
    usage = {key: value for key, value in usage.items() if value is not None}
    for key in ("duration_ms", "num_turns"):
        before = (earlier or {}).get(key)
        if isinstance(before, (int, float)):
            usage[key] = usage.get(key, 0) + before
    if "cost_usd" not in usage and (earlier or {}).get("cost_usd") is not None:
        usage["cost_usd"] = earlier["cost_usd"]
    return usage


def _is_unread_tool_call(message: Any, state: dict[str, Any]) -> bool:
    """Whether a reply ended because the model's tool call could not be read."""
    if state.get("unread_call"):
        return True
    said = [getattr(message, "result", None), *(getattr(message, "errors", None) or [])]
    return any(UNREAD_TOOL_CALL in str(text) for text in said if text)


def _result_error(message: Any, subtype: str) -> str:
    if subtype == "error_max_turns":
        return "The agent stopped at its limit of steps for one reply. Ask it to continue."
    errors = getattr(message, "errors", None)
    if errors:
        return "; ".join(str(error) for error in errors)
    result = getattr(message, "result", None)
    if result:
        return str(result)
    return f"The run failed ({subtype or 'error'})."


def _session_id_of(message: Any) -> str | None:
    """Find the backend session ID wherever this SDK version reports it."""
    direct = getattr(message, "session_id", None)
    if isinstance(direct, str) and direct:
        return direct
    data = getattr(message, "data", None)
    if isinstance(data, dict):
        candidate = data.get("session_id")
        if isinstance(candidate, str) and candidate:
            return candidate
    return None
