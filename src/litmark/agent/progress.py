"""How far the writing of a summary has got, for the page of the summary to say.

A summary takes minutes: the agent reads the paper, finds the passages it will
cite, and writes. The page said only that it was being written. This keeps,
for the run at a paper's summary, what can be told of it from the steps the
agent takes — the tools it calls, which the run reports as it goes: which
pages it has read, how many passages it has cited, whether it has begun to
write. It is counted, never guessed: there is no telling how long is left.

The summary is written into the call that saves it, and a call is made only
once it is written whole. So the writing is told from when that call is
begun, which the run says as it happens; told from when it is made, the page
would say "citing" all the while the summary was being written.

Held in memory with the run, as which run is at a summary is: a restart ends
the run, and what was known of it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from ..events import TOOL_COMPOSING, TOOL_FINISHED, TOOL_STARTED

# The steps of it, in the order they are come to. The agent goes back and
# forth — it reads more once it has begun to cite — so the step is the furthest
# it has got, and the counts go on rising behind it.
STARTING = "starting"
READING = "reading"
CITING = "citing"
WRITING = "writing"
STEPS = (STARTING, READING, CITING, WRITING)


@dataclass
class SummaryProgress:
    document_id: str
    # How many pages the paper has, where that is known.
    pages: int | None = None
    step: str = STARTING
    read: set[int] = field(default_factory=set)
    passages: int = 0

    def _reach(self, step: str) -> None:
        if STEPS.index(step) > STEPS.index(self.step):
            self.step = step

    def note(self, type: str, payload: dict[str, Any]) -> None:
        """Take in one step of the run: a tool begun, or done."""
        tool = payload.get("tool")
        if type == TOOL_COMPOSING:
            # A call is made once it is written whole, and the summary is
            # written into the call: it is being written from when that begins.
            if tool == "write_summary":
                self._reach(WRITING)
            elif tool == "resolve_source":
                self._reach(CITING)
        elif type == TOOL_STARTED:
            if tool == "read_pages":
                given = payload.get("input")
                given = given if isinstance(given, dict) else {}
                # Pages of this paper: another one looked at on the way is not it.
                if given.get("document_id") == self.document_id:
                    self._reach(READING)
                    pages = given.get("pages")
                    for page in pages if isinstance(pages, list) else []:
                        if (
                            isinstance(page, int)
                            and not isinstance(page, bool)
                            and page >= 1
                            and (self.pages is None or page <= self.pages)
                        ):
                            self.read.add(page)
            elif tool == "resolve_source":
                self._reach(CITING)
            elif tool == "write_summary":
                self._reach(WRITING)
        elif type == TOOL_FINISHED and tool == "resolve_source" and not payload.get("is_error"):
            # A passage found where it was said to be: one that was not is not cited.
            result = payload.get("result")
            if isinstance(result, dict) and result.get("reference_id"):
                self.passages += 1

    def as_json(self) -> dict[str, Any]:
        return {
            "step": self.step,
            "pages_read": len(self.read),
            "pages": self.pages,
            "passages": self.passages,
        }
