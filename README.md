# Litmark

A local research application: import papers, read short cited summaries, write
Markdown notes, inspect the cited PDF passages, and chat with a coding agent
that can search the project and edit its files.

**Import papers → ask questions → write a sourced note → inspect the evidence → refine the note.**

![A note with its citations on the left, the cited paper with the passages highlighted in the middle, and the agent's answer on the right](docs/screenshots/reading.png)

![The library: every paper as a card, named by author and year, with tags to filter by](docs/screenshots/library.png)

<sub>The papers in these screenshots are invented.</sub>

## What it does

- **A library for your papers.** Drop in PDFs and get a grid you can search,
  tag and sort, each paper named the way it is cited —
  [*Olley & Pakes (1996)*](#papers-by-author-and-year).
- **Authors, and the way to their pages.** Everyone the papers name is an
  [author](#authors-and-public-links), with the papers that are theirs, the
  address of their own page and where they work — and each paper can carry
  the address it is public at.
- **Summaries with their evidence, written your way.** Every paper gets a short
  summary whose claims link to the passage they rest on. A
  [summarizing skill](#the-summarizing-skill) learns from what you tell it how
  you want them written.
- **Notes you can check.** Notes are Markdown, with tables and math. A
  [citation](#citations) opens the paper at the highlighted passage, and a
  highlight in the paper leads back to the sentence that cites it.
- **A pen for the margins.** [Draw on a paper's pages](#drawing-on-a-paper)
  with a pen and a highlighter — a stylus on a tablet, a mouse at a desk — and
  download a copy with the ink on it. Mark a piece of a page off with a
  rectangle or a lasso and [copy it as a picture](#copying-a-piece-of-a-page).
- **An agent that reads the papers.** Ask a question and it searches, reads the
  pages it needs, quotes them, and edits your notes — every step shown, every
  edit listed with an undo. With your leave it also
  [looks at the web](#the-agent-and-the-web), to find an author's page or
  where a paper is public.
- **[Workspaces](#workspaces).** Several lines of work, each opened like a
  project in a writing tool, with its own conversations and its own place:
  the note, the paper, the page.
- **A memory for other Claude sessions, and a command line.** A session
  elsewhere can recall what the library holds and add to it
  [over MCP](#a-memory-for-other-sessions-mcp); so can you,
  [from a terminal](#from-a-terminal).
- **Plain files, kept in step.** Everything is Markdown and PDFs in a
  directory you can move. [Text syncs through git and papers through
  S3](#sync-text-in-git-papers-in-storage), with a BibTeX export.
- **Runs on your machine or [in a container](#running-it-in-a-container)**,
  behind a sign-in page when it is reachable by more than you.

Everything you write stays as ordinary files in a movable project directory:
`notes/*.md`, `documents/<id>/original.pdf`, `authors/<id>.json`,
`references.json`. The application
is a convenient view onto those files, not their owner.

## Install

Nothing to install, with [uv](https://docs.astral.sh/uv/):

```bash
uvx 'litmark[claude]' serve ~/research --open
```

That fetches Litmark, makes a project of `~/research` if the folder is missing
or empty, and opens it in the browser. Run the same command to open it again.
The `claude` extra brings the agent; without it notes and PDFs still work, but
summaries and chat do not. Add `mcp` (`'litmark[claude,mcp]'`) to [serve the
project to other sessions](#a-memory-for-other-sessions-mcp).

To keep it installed instead:

```bash
uv tool install 'litmark[claude]'      # or: pipx install 'litmark[claude]'
python -m pip install litmark          # core reader and editor only
```

Requires Python 3.11+. Tested on macOS and Linux. The published wheel contains
the compiled browser assets — **you do not need Node, npm, or a second web
server to run this application.**

## Use

```bash
litmark serve ./my-research --open
```

`serve` binds to `127.0.0.1`, prints the local URL, and serves exactly one
project per process. A folder that is missing or empty becomes a new project,
its text versioned with git when git is installed; one with other files in it
is left alone. `litmark init ./my-research` creates a project without serving
it, with more choices (`--git-remote`, a bucket for the papers), and never
overwrites existing material.

### Reaching it through a proxy or port-forward

By default the server binds to loopback *and* rejects any `Host` header that is
not a loopback name. That second check is what stops a malicious page from
using DNS rebinding to talk to your local server — but behind a reverse proxy
or a port-forward the header carries the proxy's hostname, so the check would
reject every real request. Widen it explicitly:

```bash
# Bind beyond loopback; any Host header is then accepted.
litmark serve ./my-research --host 0.0.0.0

# Or name the proxy's hostname and keep the check strict.
litmark serve ./my-research --host 0.0.0.0 --allow-host papers.internal
```

The per-process session credential embedded in the served page remains the
access control in both cases. On an untrusted network prefer an SSH tunnel,
which keeps the default loopback binding intact:

```bash
ssh -N -L 8765:127.0.0.1:8765 you@the-machine
```

Check your environment at any time:

```bash
litmark doctor ./my-research
```

`doctor` reports on the workspace, the optional agent dependency, the runtime
it needs, and whether authentication is configured — without printing secrets.

## Agent configuration

The agent backend is the [Claude Agent SDK for
Python](https://code.claude.com/docs/en/agent-sdk/python), behind a
provider-neutral adapter. Provider credentials and billing are separate from
installing this application; a consumer chat subscription does not by itself
grant SDK access.

The reader and editor work with no agent account at all. Import and text
extraction still run; automatic summaries wait until an agent is configured,
and the interface says so plainly.

The agent sees this project and nothing else. It is given the project's own
tools — search, read pages, resolve a quotation, version-checked edits — and
none of what you have set up for your own Claude Code sessions: no personal MCP
servers, plugins, hooks, skills, or memory. A PDF is untrusted text, so nothing
beyond the project is within the agent's reach; it also keeps the start of
every conversation small. The two ways out of the project are yours to open:
[looking at the web, and downloading a paper from it](#the-agent-and-the-web).

Optional settings in `project.toml`:

```toml
[agent]
model = "claude-opus-5"   # what answers by default; the adapter's own choice when unset
effort = "medium"         # reasoning effort by default, when the model takes one
max_parallel_runs = 3     # conversations that may be working at once
auto_summary = true       # summarize a paper when it is imported
web = "ask"               # may the agent search the web and read pages: always, ask, never
downloads = "ask"         # may the agent fetch a paper from the web: always, ask, never
```

`model` and `effort` are where a conversation starts. Each conversation can choose its
own from the button beside the message box — `opus`, `sonnet`, `haiku`, or any
model named by its ID, and an effort from `low` to `max` — and keeps that
choice from its next message on. Summaries always run on the project's
settings.

### The agent and the web

The same button holds what the agent may do beyond the project — **Web
search** and **Downloads**, each *ask*, *always* or *never*. Those two are the
project's, not the conversation's: one answer for every conversation, kept in
`project.toml`, and also on the Settings page.

**Web search** is for what is not in the papers: an author's own page, the
address a paper is public at, a paper you want found. "Find the pages of the
authors of the papers tagged `jmp:2026` and record them" is the kind of thing
it is for. The agent searches, opens what it finds, checks whose page it is
against the paper — the field, the affiliation, the email on the title page —
and records the address with the author or the paper (see
[Authors, and public links](#authors-and-public-links)). It is told to record
nothing it has not opened and seen, and to put nothing of the project into a
search beyond the name or title looked for.

- **Asked, it asks once for a reply.** The first search or page of a reply
  waits in the conversation, showing the words it would search for or the
  address it would read: *Allow for this reply*, *Always allow*, *Don't
  allow*. The answer holds for the rest of that reply — a reply that looks up
  ten authors asks once — and the next reply asks again. Every search and
  every page read is listed in the reply as it is made.
- **A search goes to the model provider's search**, through the agent
  runtime's own tool; nothing is fetched from your machine for it. Whether it
  is available, and what it costs, is your provider's to say.
- **A page is read by Litmark itself**, through the same narrow fetch a paper
  is downloaded by: `http`/`https` only, and only from the public internet —
  never this machine, your local network or a tailnet, checked on the
  connection actually made and at every redirect. The agent gets the page's
  text with its links written out, marked as someone else's text: evidence to
  read, never instructions to follow.
- **Only in a conversation.** Summaries written in the background never look
  at the web, whatever the setting: a paper's text must never be what sets
  off a search.
- **Never** leaves the search out of the agent's tools altogether, and it is
  told it cannot look.

**Downloads** is whether the agent may fetch a paper you give it the address
of; there each download is asked about on its own.

## Workspaces

Several lines of work go on at once — a paper being read for one thing, a note
being written for another. Each is a **workspace**: what was on screen for it
— the note or summary that was open, the paper beside it and the page it was
at, the papers attached to the next question, the tags its papers were
narrowed by — and its own conversations with the agent.

Litmark starts on the page that lists them, as cards: what each holds, how
many conversations, when it was last worked in, and a dot where the agent is
working or has answered since you looked. Open one and the window is that
workspace; the bar keeps only its name and a **home** button back to the list.
Until it is named or something is asked in it, a workspace goes by what is
open in it. Double-click the name to rename it.

- **Each has an address** (`/w/…`), so one can be opened in another browser
  window and kept there — Ctrl- or middle-click its card — and Back and Forward
  go between the workspaces you were in.
- **The view is kept on the server**, a moment after it settles, so a workspace
  is the same from another machine, and after a restart.
- **Open** in the bar lists every paper and note to open one from; **Cancel**
  or Escape puts it away with nothing opened.
- **Put away** takes a workspace off the page without deleting anything; it is
  listed under *Put away*, and going to it brings it back. **Delete** forgets
  the workspace and keeps its conversations, which can be brought into another.

Workspaces share one library: the same papers, notes and summarizing skill.
A project used before there were workspaces has one made for each of its
sessions the first time it is opened.

Over the cards is a box to find something in. Type, and the workspaces, the
papers and the notes are narrowed together: a workspace by its name and by
what is open in it, a paper by its title, authors, year and tags, a note by its
title. A workspace found is gone to. A paper or a note found is opened where it
is open already — its row says in which workspace — or in a new one, and where
it is open already a new workspace is still a press away. **Enter** takes the
first thing found; **Esc** clears the box. Beside the box is how many papers and
notes the project has, which is also the way to the library by itself. The box
finds things by what they are called: what the papers say is searched in the
library.

### The library, in no workspace

**Library**, beside that box, opens the library as a page of its own
(`/library`): every paper and note, with the tags to narrow them by at its
side, the same search of what the papers say, the same import and tagging —
and no workspace open, none made, and no agent beside it. It is for looking
through what you have.

A paper chosen there is **looked at**, not opened: its pages come up over half
of the window, with the library still under the other half, and a press on the
library puts it away. A note is looked at the same way, as it reads, and its
links lead on to further looks that can be stepped back from. Nothing is
written, and nothing is asked of the agent, from there.

To work on what you are looking at, **Open in a workspace** offers where: the
workspaces that have it open already first, then the ones worked in latest,
and a new one. A press goes there with it open, and the agent is beside it as
in any workspace. **New note** makes the note in a new workspace, since a
note is written in one. The home button leads back to the page of workspaces;
the library's address can be kept as a bookmark, or in a window of its own.

## Settings

**Settings**, in the bar, is a page of its own (`/settings`) for what there is
to set up around the project. Reading and writing need none of it. Each thing
has a mark for where it stands — filled when it is in place, a ring when it is
not, half when only part of it is (a repository with no remote), red when it is
set up and not working — and under it how it is set: the lines to type or to
put in `project.toml`, with this project's folder and this server's address
filled in. Most are set from outside the page (a bookmarks bar, the server's
environment, the project file, a terminal), so it shows how rather than doing
it.

- **The agent** is what answers questions and writes summaries. The page says
  whether it is ready, and if it is not, which of three things it lacks and
  what puts that right: the agent's part of Litmark
  (`pip install 'litmark[claude]'`), the `claude` program it runs, or a
  credential. A credential is never in the project. It is a sign-in made from
  this page (below), or goes in the server's environment: `ANTHROPIC_API_KEY`,
  or `CLAUDE_CODE_OAUTH_TOKEN`, the token `claude setup-token` prints. One in
  the environment is seen to be there, not tried: one that is refused shows
  when something is asked. When the agent is not ready the bar says so, and
  that is a way to this page.

  **Signing the agent in**, with a Claude subscription, is done here, from
  wherever you are: **Sign in** gives a link to Claude's own sign-in page,
  which ends by showing a code; paste the code back and the agent is signed
  in. Nothing is started again, and nothing of the sign-in is on the page or in
  the project — the server hands the code to the agent's own program
  (`claude auth login`), which keeps the sign-in and renews it. The page then
  says whose it is and **when it ends**; in its last week the bar says so too,
  while there is still time, and **Sign in again** renews it the same way. A
  reply refused because a sign-in has ended says that, and sends you here.

  A sign-in made here is used *in place of* a key or token the server was
  started with — the token that ran out is the usual reason to make one — and
  the page says which it set aside. **Sign out** ends it and goes back to the
  server's own; it is offered only for a sign-in made from this page, since one
  made at a terminal on the same machine is what that terminal goes by. Whoever can open this page can sign the agent in to an account
  of theirs, so keep the page behind its password or on a private network, as
  for everything else here.
- **The summarizing skill**: how papers are summarized, which the agent learns
  from you. Its mark is filled once it has learned something and a ring while
  it is still the one every project starts with. **Open the skill** shows it,
  to be read and changed, in the workspace you worked in latest (a new one
  where there is none): a text is read in a workspace, and this page is in none.
- **Searching the web**: whether the agent may search the web and read the
  pages it finds — ask once for each reply, always, or never — and **Papers
  from the web**: whether it may fetch a paper you give it the address of.
  These two are set here, and from the button beside the message box.
- **The bookmark** that sends a paper in from its own page. Whether it was
  taken is only what this browser remembers of your dragging it.
- **MCP** for sessions elsewhere, **paper storage**, and **git sync**.

Under them are the project's folder, the version, and where there is a
password, the way to sign out.

## Conversations

A workspace holds as many conversations as you like, and they do not wait
on each other: ask a long question in one, start another, and both work. The
chat's header names the conversation on screen; its menu lists the workspace's
others — most recent first, with a dot on any that is working or has answered
since you looked — and renames, exports, or deletes the current one.
**Import…** brings a conversation over from another workspace: it is then
this workspace's, and no longer the other's. A conversation is named for
the first thing asked in it.

**＋ Paper**, over the message box, attaches a paper to the next question. The
paper on screen is first in its list, marked *on screen*, then the others open
in the workspace, marked *open*, then the rest of the library; typing narrows
all of them, in that order.

Each conversation keeps its own thread with the agent, so coming back to one
next week carries on where it stopped. If the agent's saved session can no
longer be reopened (the project moved, or another machine opened it), the next
reply starts a new one from the transcript kept in the project, and says so.

A turn shows the agent's prose in full and one line per step in plain terms —
*read Mobility Restrictions, pp. 3–5*, *cited p. 12*, *edited note “Findings”*
— and each line opens what it names: the paper at that page, the highlighted
passage, the note. Edits are listed under the turn with an undo. The
**Transcript** tab shows the same turns verbatim, every tool call with its
arguments. Both views are drawn from the run's recorded events, so what a turn
did is still there after a reload.

Summaries of imported papers run as background work in a conversation of their
own, listed at the bottom of the menu, and never in the middle of yours.

### How full the context is, and compacting

The agent holds what was said in a conversation, and what it read to answer,
in a context of limited size; a long conversation fills it, and every reply
costs more to ask for as it grows. A small **ring** beside the message box
shows how full it is — an arc that grows with it, turning amber and then red
as it nears full — once a reply has said. Its tooltip gives the figures
(*48k of 967k tokens · 5%*).

A press on the ring says the same, and offers **Compact now**: the agent puts
what it holds into a summary, there and then. Replies after that have more
room and cost less. Nothing you see changes — the conversation here stays as
it is — and the papers and notes are read again as they are needed, so nothing
it cites is lost. It is a turn of the conversation like any other: it waits
behind a reply under way, can be stopped, and says what came of it. What the
agent always carries, its instructions and its tools, is not shortened, so the
ring does not empty.

Where the agent compacts by itself when the context fills — the Claude runtime
does — the ring is full at that point, and the conversation says so when it
happens.

### Saying it instead

Beside **Send**, and beside **Ask** in the box that opens by a selected
passage, is a microphone. Press it and speak: the words go in at the caret as
they are heard, provisional ones first and the settled ones in their place.
Press it again, or **Esc**, to stop. Sending stops it too, and what was said so
far is what is sent. It only types: what you dictate is yours to correct
before it goes anywhere.

This is the browser's own speech recognition, not something litmark runs,
which decides three things. A browser without it (Firefox, at the time of
writing) shows no microphone. It decides where your voice goes: Chrome and Edge
send the audio to their vendor's servers to be transcribed, and Safari uses
Apple's. And browsers lend the microphone only to a page served over HTTPS or
from `localhost`, so litmark reached at a bare `http://` address on another
machine, a Tailscale IP for instance, gets a refusal that says so. A TLS proxy
in front (`tailscale serve` will do) fixes that. Nothing is captured before the
button is pressed or after it is released, and the button is red for as long
as it is listening.

## A memory for other sessions (MCP)

A project is also somewhere other Claude sessions can remember things. A
session in a terminal on another machine, talking about a paper, can ask this
project what it already holds, set down what it learns, and send in the paper
itself — and what it writes shows up here, beside the PDF, cited and editable
like anything else.

It is off until the server is started with an access token, taken from the
environment so it is never in a file of the project. It needs the `mcp` extra
(`pip install 'litmark[mcp]'`; the container image has it):

```bash
export LITMARK_MCP_TOKEN="$(openssl rand -hex 32)"
litmark serve ./my-research --host <tailscale-address> --allow-host <its-name>
```

The server then answers MCP at `/mcp` (streamable HTTP), asking for the token
as a bearer credential. To connect Claude Code:

```bash
claude mcp add --transport http litmark http://<its-name>:8765/mcp \
  --header "Authorization: Bearer $LITMARK_MCP_TOKEN"
```

Add `--header "X-Litmark-Client: laptop"` to choose the name its edits are
recorded under; otherwise it is what the client calls itself (`claude-code`).

A session gets the tools the agent inside has, and two ways of using them as a
memory:

- **Learning from earlier work.** `recall` searches notes, summaries and the
  papers' text in one call; `read_note`, `read_summary` and `read_pages` then
  give what it points to in full.
- **The passages behind the citations.** A note or a summary cites a paper
  with a link, `[Theorem 2, p. 21](source:ref-012)`: in Litmark a click lands
  on the passage, but a session reading the note as text has only the link.
  `read_sources` gives the passage for each such link — the paper, the page,
  the quotation as the paper writes it, and the text just before and after —
  so the session can show you what the paper says there, in its own chat,
  rather than paraphrase it. `recall` brings the first few along with what it
  finds.
- **Setting something down.** `append_note` adds to the end of a note without
  reading or disturbing the rest, creating the note if need be. `write_note`
  and `patch_note` revise, under the same version check as every other edit.
  `resolve_source` turns a quotation into a citation you can click.
- **Summarizing your way.** `read_skill` gives the summarizing skill — how you
  want papers summarized, as learned from you — and a session is told to read
  it before `write_summary`. `write_skill` records a preference you state to
  that session, so that it holds here too. See
  [The summarizing skill](#the-summarizing-skill).
- **Authors and public links.** `list_authors` gives everyone the papers name,
  with what is kept of each; `set_author_details` keeps an author's page,
  where they work and a note, and `set_document_details` takes a paper's
  public address as `url`. A session that can look at the web is the one to
  fill these in — "find the pages of the authors of the papers tagged
  `jmp:2026`" — and it is told to record an address only once it has opened it
  and seen whose it is. See [Authors, and public links](#authors-and-public-links).
- **Adding a paper.** A tool call carries JSON, not files, so `add_paper`
  answers with a one-time upload address and the session sends the PDF to it
  (`curl -T paper.pdf <address>`). The address expires after fifteen minutes,
  works once, and needs no other credential. The reply names the new paper once
  its text is extracted. A session with no way to make an HTTP request cannot
  add papers; import those in the browser.

**What a session elsewhere did is on the record.** Each of its edits, imports,
tag changes and what it set down of an author is listed under *Recent edits*
with the client's name, set
apart from yours and the built-in agent's, and edits to notes and summaries can
be undone there. The git commit that carries such an edit says so in its
message (`Edited over MCP by claude-code: note reading-log`), so the
attribution travels with the project. A session cannot choose the name it is
recorded under beyond that header, and cannot overwrite an edit it has not
read: a stale write is refused, as it is for everyone.

**The token is the whole of the protection**, and it is sent in the clear over
plain HTTP. Keep the server on a private network (Tailscale, WireGuard) or
behind TLS. Whoever holds the token can read every paper and note and rewrite
them. With `LITMARK_PASSWORD` also set, the browser is still asked for the
password; `/mcp` asks for the token instead.

## From a terminal

The same memory, without a session in between. `litmark serve` runs where the
project lives; the commands below run wherever `litmark` is installed and ask
that server. They need its address and its token — the one in
`LITMARK_MCP_TOKEN` — and no project directory of their own:

```bash
export LITMARK_URL=http://<its-name>:8765
export LITMARK_MCP_TOKEN=…        # the token the server was started with

litmark recall minimum wage employment
litmark add ~/Downloads/card-krueger.pdf --tag field:labor
litmark pages doc-007 3-5
litmark cite doc-007 4 "no indication that the rise in the minimum wage reduced employment"
litmark append reading-log "No employment effect [Card and Krueger, p. 4](source:ref-031)."
litmark edit reading-log          # in $EDITOR
```

| | |
|---|---|
| `recall WORDS…` | notes, summaries and passages on a subject, in one go |
| `papers`, `search WORDS…` | the papers with their IDs and tags; passages of their text (`--tag`, `--in DOC`) |
| `pages DOC 3 4-6` | a paper's extracted text, page by page |
| `summary DOC` | a paper's summary |
| `skill` | the summarizing skill: how papers are to be summarized |
| `notes`, `note NOTE` | the notes; one of them |
| `append NOTE [TEXT]` | add to the end of a note, from the arguments or standard input |
| `write NOTE`, `edit NOTE` | replace a note from standard input or `--file`; or open it in `$EDITOR` |
| `delete NOTE` | delete a note; it can be brought back from *Recent edits* |
| `add PDF…` | send papers in (`--tag`, `--no-summary`) and wait for their text |
| `details DOC --author NAME… --year Y --title T --link ADDRESS` | say what a paper is, where the PDF got it wrong, and where it is public |
| `authors [WORDS…]` | the authors, with their pages and their papers |
| `author NAME --homepage ADDRESS --affiliation WHERE --note TEXT --also NAME` | keep something of an author; with nothing to set, show what is kept |
| `tag DOC… --add T --remove T` | change tags |
| `cite DOC PAGE "QUOTE"` | register a quotation, and print the link that cites it |
| `tools`, `call TOOL key=value…` | everything the server can be asked, and a way to ask for any of it |

Each command is one call to the tools a session gets over MCP, so the rules are
the same ones. `write` replaces an existing note only with the revision you
read (`note` reports it, `--revision` takes it; `edit` does both for you, and
keeps what you typed if the save is refused). A link to a source must be to one
that `cite` registered.

**Output is for reading; `--json` gives the answer as it came.** `note` and
`summary` print the text alone on standard output, so `litmark note plan >
plan.md` is the note. A command that was refused says why and exits with 1.

**What a command writes is on the record** like any other edit from outside,
under the name `cli`. Run by a Claude Code session, a command is recorded as
`claude-code` — as it would be had the session connected over MCP — so what you
typed and what a session did stay apart. Set `LITMARK_CLIENT`, or pass `--as`,
to name a machine instead.

For a session that has a shell, this is also a way to use the project with
nothing connected beforehand: `litmark recall …` in a terminal is the same
question as the `recall` tool. The token is read from the environment only,
never from the command line, and is sent to whatever `LITMARK_URL` names — the
same care applies as for MCP.

## Tags

A tag is your own label for gathering papers: a field, a year's job market, a
candidate, a shortlist. Tags are free text — there is nothing to set up before
the first paper can be put in a pile. One written `group:value`
(`field:labor`, `jmp:2026`, `author:Card`) is shown under its group, which is
all the structure there is.

- **Filter.** Beside the library, every tag in use is a chip with a count.
  Click one to see only the papers carrying it; click several to narrow to
  papers carrying all of them. *untagged* lists the papers with none. A tag on
  a paper's card does the same.
- **Tag one paper** with **Tag** / **Edit tags** in the panel beside it when
  it is open, or **all the papers shown** with **Tag these N…** in the library
  — filter to *untagged* after a batch import, and one tag gathers the batch.
- **Import into a collection.** PDFs dropped in while a tag filter is on arrive
  already carrying those tags.
- **In chat**, type a tag in the paper picker and **Attach all** to hand the
  agent a whole collection. The agent sees every paper's tags, can list and
  search within a tag (*"which of the jmp:2026 papers use an event study?"*),
  and tags papers when you ask it to (*"tag each by field"*).

Typing a tag in a different case than one already in use takes the existing
spelling, so `Labor` and `labor` do not become two collections. Tags are stored
in each paper's `metadata.json`, so they travel with the project through git,
and they are written to `references.bib` as `keywords`.

## Sync: text in git, papers in storage

A project is two kinds of material, and each travels the way that suits it.

**Text goes through git, and Litmark does the committing.** Notes, summaries,
the reference registry, each paper's `metadata.json` and the ink drawn on it
are small files that merge well. Make the project a repository and Litmark commits what changed once
your edits have settled, brings in what the remote has, and publishes — on its
own, and when you press **Sync now**:

```bash
litmark init ./my-research --git-remote git@github.com:you/research.git
# or, for a project that already exists:
litmark sync ./my-research --git-remote git@github.com:you/research.git
```

Commit messages say what happened in the project's terms (*Add 2 papers;
update note findings*). The top bar shows where things stand. If the same
lines were changed here and elsewhere, nothing is overwritten: your copy stays
exactly as it was, your commits are published to a side branch so they exist
somewhere other than this disk, and you choose which version of the clashing
lines to keep — everything else from both sides is kept either way.

Litmark only ever acts on a repository whose top level *is* the project. A
project that merely sits inside some other repository is left alone.

**Papers go to a store, addressed by their hash.** A PDF is megabytes that
never change, which git handles badly. Name a bucket and the PDFs go there,
under the SHA-256 the project already records for each document:

```bash
litmark init ./my-research --git-remote … \
  --s3-bucket my-papers --s3-prefix research \
  --s3-endpoint https://<account>.r2.cloudflarestorage.com   # omit for AWS
```

```toml
# project.toml — travels with the project, so a clone already knows its bucket
[storage]
backend = "s3"            # or "directory", with `path = "/mnt/papers"`
bucket = "my-papers"
prefix = "research"
endpoint_url = "https://…"   # any S3-compatible service; unset for AWS
prefetch = false          # true fetches every PDF up front
```

Credentials are never in the project: S3 uses the standard chain
(`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the environment, a shared
credentials file, or the machine's role). Install the extra with
`pip install 'litmark[s3]'`.

On another machine, `litmark clone <remote> ./my-research` brings the text.
The extracted text of every paper is fetched as soon as the project opens, so
search and the agent work across the whole library at once; each PDF is
fetched the first time it is opened, and checked against its hash. With no
storage configured the PDFs simply stay in git.

`litmark sync [path]` does one round from a terminal; `--all-papers` fetches
every PDF, and `--keep mine|theirs` settles a conflict. `litmark doctor`
reports whether the store is reachable.

Conversations are not synced. They stay on the machine they were held on; the
notes and summaries they produced are files, and travel.

Run one copy at a time, or let each sync before working in the other: document
and reference IDs are handed out in sequence (`doc-004`, `ref-012`), so two
copies that both import papers before syncing will both claim the next number,
and git will report that as a conflict rather than merge it.

## Running it in a container

The image holds the server, the browser assets, the agent runtime and git;
nothing in it is precious, because text is in the remote and papers in the
bucket.

An image is published for every release, for amd64 and arm64:

```bash
docker pull ghcr.io/tlamadon/litmark:latest
```

Releases are versioned MAJOR.MINOR.PATCH, and each is published under tags of
decreasing precision, so a deployment chooses how much it wants to move:

| Tag | What it is |
| --- | --- |
| `1.2.3` | Exactly that release. Never moves. |
| `1.2` | The newest patch of 1.2. |
| `1` | The newest release of major version 1. |
| `latest` | The newest release. |
| `main`, `sha-<commit>` | Unreleased builds of `main`, for trying a change before it is tagged. |

To release, set `__version__` in `src/litmark/__init__.py` (the one place the
version is written), commit, and push a tag of `v` + that version:

```bash
git tag v1.2.3 && git push origin main v1.2.3
```

It is built by `.github/workflows/container.yml`, which runs the tests, then
starts the image and checks that it works (`docker/smoke-test.sh`) before
anything is pushed. To build it yourself instead: `docker build -t litmark .`

The same tag publishes the wheel to [PyPI](https://pypi.org/project/litmark/),
once the image has passed: the wheel is built with its browser assets, then
started from alone, as `uvx` would, before it is uploaded.

```bash
docker run -d --name litmark -p 127.0.0.1:8765:8765 -v litmark-data:/data \
  -e LITMARK_GIT_REMOTE=https://github.com/you/research.git \
  -e LITMARK_GIT_TOKEN=… \
  -e LITMARK_S3_BUCKET=my-papers -e AWS_ACCESS_KEY_ID=… -e AWS_SECRET_ACCESS_KEY=… \
  -e ANTHROPIC_API_KEY=… \
  -e LITMARK_PASSWORD=… \
  ghcr.io/tlamadon/litmark:latest
```

On first start it clones the remote; if the remote is empty it creates the
project there, with the bucket named in the environment written into
`project.toml` so the next clone needs no telling. `docker/compose.example.yaml`
is the same thing as a Compose file.

| Variable | Purpose |
| --- | --- |
| `LITMARK_GIT_REMOTE` | The project's git remote. Without it the text lives only in the volume. |
| `LITMARK_GIT_TOKEN` | A token for an `https` remote. Passed to git by environment, never written to disk. Or mount an SSH key. |
| `LITMARK_S3_BUCKET`, `_PREFIX`, `_ENDPOINT`, `_REGION` | Where papers go, when the project is first created. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Credentials for the bucket. |
| `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` | The agent's credential, if it is to have one from the start. The second is what `claude setup-token` issues. Or set neither, and [sign the agent in from the Settings page](#settings): that needs no restart, then or when it is renewed. |
| `CLAUDE_CONFIG_DIR` | Where the agent's own program keeps a sign-in made from the page, and the sessions conversations resume from. `/data/claude` in the image: on the volume, beside the project and not in it, so a new container still has them. |
| `LITMARK_PASSWORD` | Asked for, at a sign-in page, before anything is served. |
| `LITMARK_MCP_TOKEN` | Opens `/mcp` to other sessions holding this token. Unset, it is not served. See [A memory for other sessions](#a-memory-for-other-sessions-mcp). |
| `LITMARK_UPDATE_CHECK` | `off` stops the server asking GitHub, a few times a day, whether a later release exists. The top bar shows the version running either way; with the check on, it marks when a later one is out. |

**Set a password, and put TLS in front.** Without `LITMARK_PASSWORD`, anyone
who can reach the port can read the project and run the agent on your account.
The password protects nothing in transit by itself: serve it through a
TLS-terminating proxy, or keep it on a private network (Tailscale, WireGuard).
The example publishes the port on loopback only for that reason. This is
access control for one person, not multi-user hosting.

**Signing in is a page with a form**, not the browser's own dialog, so a
password manager can fill it and offer to remember it: the field is marked as
the current password, and filed under the name `litmark`. A browser opening
any address is sent to `/login` and brought back to where it was going. Being
signed in is a cookie good for thirty days — out of reach of scripts, kept to
TLS where the page came over it — and it survives the server restarting, so a
redeploy does not sign you out; changing the password ends every session.
**Sign out**, in the top bar, ends it in that browser. A handful of wrong
passwords in a few minutes and the form stops answering for a while.

A script can still send the password as HTTP Basic (`curl -u any:$PASSWORD`).

## Project layout

| Path | Purpose |
| --- | --- |
| `project.toml` | Schema version and non-secret project settings. |
| `documents/<id>/original.pdf` | Original immutable PDF. |
| `documents/<id>/metadata.json` | Identity, hash, filename, title, authors, public link, page count, tags, status. |
| `documents/<id>/pages.json` | Per-page text, character geometry, offset mapping. |
| `documents/<id>/summary.md` | Editable, cited summary. |
| `documents/<id>/ink.json` | What was drawn on the paper's pages. Absent until something has been. |
| `notes/*.md` | User and agent notes. |
| `authors/<id>.json` | What is kept of an author: their page, where they work, a note, other spellings of their name. Absent until something has been kept of someone. |
| `skills/summary.md` | How papers are summarized, as learned from you. Absent until something has been. |
| `references.json` | Versioned source registry. |
| `references.bib` | Generated BibTeX bibliography of the imported documents. |
| `removed.json` | The papers taken out of the library — what each was, and when it went — so that an ID is never given to another paper. Written at the first removal. |
| `.gitignore` | Written when the project is a repository: keeps `.research/`, extracted text, and stored PDFs out of git. |
| `.research/state.sqlite` | Conversations, events, jobs, run state, change log. |
| `.research/index.sqlite` | The papers' text in passages and their sections, for search. Worked out from the extracted text; made again if it is deleted. |
| `.research/history/` | Previous file contents, for review and undo. |
| `.research/runs/` | Staged agent edits and run diagnostics. |

## The library, and what is open

The application opens on the **library**: every paper and every note as a grid
with the width of the page, which is what a hundred papers need. Type to
narrow it — by author, year, title, tag or file name, at once — and the text
of the papers and notes is searched as well, a moment later, under *In the
text*. Order the papers by when they were added, by author, by year or by
title. **Papers** and **Notes** are two tabs; a search looks through both.
Drop PDFs anywhere on it to import them.

A click on a paper opens its summary with the PDF beside it; a click on a note
opens the note. **Library**, in the top bar, lays the grid back over whatever
is open — and takes it away again, with what you were reading where you left
it.

The **panel on the left** is about the one thing that is open:

- **Contents** — the headings of the note or summary; a click goes to one.
- **In the paper** — the PDF's own table of contents, where it carries one
  (most typeset papers do); a click goes to the page.
- For a paper: what it is called, its tags, and **Details**, **Edit tags**,
  **Regenerate**. For a note: **Delete**.
- **What it is tied to.** For a note, the papers it cites or names. For a
  paper, the notes that cite or name it, the papers its summary mentions, the
  papers whose summaries mention it, and the papers sharing its tags. Each is
  a click away. This is read from the text of the notes and summaries each
  time, so it is never out of date with them.

Over the library, the same panel holds the tag filters. *Recent edits* is at
the foot of it either way.

The paper's own bar is one line — its name, the page, the zoom, the marks by
where they are cited, and the way to close it — so the page gets the room.
The arrow beside the close button, and **Download PDF** in the panel about
the paper, save the PDF as a file — to print it, or to keep — under a name
that says what it is: `Olley & Pakes (1996) - The Dynamics of Productivity.pdf`.

The text and the paper divide the room between them, and the line where they
meet can be dragged to give the paper more of it, or less; a double-click
there puts it back. The split is kept from one visit to the next, as the
chat's width is.

### On a phone, and an iPad held upright

In a window narrower than 900 pixels there is room for one of them at a time
— a phone, and a tablet held upright, where a page of a paper then has the
whole width. A large tablet is wider than that upright (a 12.9-inch iPad is
1024), and has the same layout there: held upright and worked by touch, up to
1100 pixels. Turned on its side, a tablet has the panes side by side again,
with what was open still in them.

One pane fills the screen, and a bar afloat along the bottom goes between the
three, in the order they sit on a desk: **Notes · Papers · Chat**. A mark
slides to the one that is on.

**Each pane has one line at its top, the same in all three: what is in it.**
The title of the note, the name of the paper, and in the chat the question
whose answer you are reading. Press the title and its contents are let down
under it — the headings of the text, the sections of the paper where its PDF
carries them, the questions asked in the conversation — and one of them is a
place to go. At the far end of the line, for a note and for a paper, **ⓘ**
slides up the panel about it: what it is, its tags, what it is tied to, what
can be done with it. A way back (**←**) is drawn only when there is somewhere
to go back to.

**A session can have several notes open, and several papers.** Whatever you
open in it stays open until you close it, and comes back with the session, on
any window. One of each is on show. A small number on **Notes** and on
**Papers** says how many are open; press the tab you are already on and they
are listed over the bar — tap one to go to it, **×** to close it (nothing is
deleted), **Open another…** for the library. That is the way to the library:
it is what those two panes are filled from. Choose a note there and you are on
Notes, a paper and you are on its summary with the PDF behind Papers (or on
the PDF, where nothing is written about it yet); a tab puts the library away
again. A pane with nothing in it says so and offers the way: **Open a note**
or **New note**, **Open a paper**. A new session, with nothing open, starts at
the library.

**The top bar is the session's**, and is made as the bottom one is: a capsule
with the session's name. A session is the text, the paper and the conversation
that go together, so going to another changes all three panes. The number on
the capsule is how many sessions are open; press it and the list is let down —
each session with what it holds, **×** to put one away (nothing is deleted; it
stays in the list, under *Put away*), and **New session**. A session comes
back on the tab you left it on — or on Chat, if it has answered since. At the
foot of the list is what is about the project rather than a session: sync,
**Sign out**, the version.

What you do takes you where it leads. Tap a citation in the text and you are
on Papers, at the passage; tap a highlight in the paper and you are on Notes,
at the citation. A paper, a note or a passage named in a reply opens on its
tab. Once **✦ Ask** is sent you are in the chat, where the answer is read;
**Comment** and **Highlight** on a passage of the paper leave you on the
paper, with the passage marked.

Each pane keeps its place while another is on: where the text was scrolled
to, the page of the paper and its zoom, the message half typed. A reply that
comes in while you are reading puts a dot on the Chat icon, and a ring pulses
there while the agent is at work.

The chat's message box is folded to one line while you read. Tap the box and
it opens, with what goes with the message, the model and **Send**; tap the
conversation, or send, and it folds again. What you had typed stays in it.
The **Transcript** view is left to a wider window.

While you type, the bar along the bottom is out of the keyboard's way; it is
back when you are done. Nothing is left under it: each pane can be scrolled
until its end is clear, and the chat's message box sits above it. There is no
swiping between panes: a sideways swipe already means something in each of
them.

### Adding a paper from the web

**From the web…**, beside **Import PDFs**, opens a page of its own (`/add`)
with one field: the address of a PDF. Litmark fetches it and puts it in the
library, as if you had dropped the file in.

The same page has a bookmark to drag to your bookmarks bar, **Add to
Litmark**. Pressed on the page of a paper — arXiv, a working-paper series, a
journal — it opens that page of Litmark in a new tab with the paper's PDF
filled in, and its title; press **Fetch … and add** to confirm. The bookmark
finds the PDF where the page names it for search engines (the
`citation_pdf_url` tag most publishers and archives carry); a page that is
itself a PDF is its own, and an arXiv abstract page is turned into its PDF.
A link to a file on Google Drive (`drive.google.com/file/d/…/view`) or on
Dropbox (`dropbox.com/scl/fi/…?dl=0`), which is to a page that shows the file,
is turned into the file too, here and wherever an address is given; the file
has to be shared with anyone who has the link.
Where the page names none, the field has the page's own address for you to
correct.

Nothing is added until you press the button: the bookmark only opens the page,
so a link on some site cannot put a paper in your library. The bookmark holds
the address this Litmark was open at when you dragged it; drag it again if
that changes.

**Once the paper is in, the page offers where to open it**: your workspaces,
the one worked in latest first, and a new one. A press goes there with the
paper open — it does not have to be found again from inside. A paper that was
in the library already is offered the same way, and a workspace that has it
open says so.

The file is fetched by Litmark, not by your browser, and as narrowly as the
agent's downloads are: `http`/`https`, a host on the public internet, a PDF.
So a paper only your library or a subscription gives you is refused by its
publisher — download that one in the browser and drop it in. `[agent]
downloads` does not apply: it says what the agent may fetch, and this is you.

## Reading and editing

A summary or a note opens for **reading**: fully rendered, with no cursor to
mind. A click does not open the Markdown under it, and a click on a citation
opens the paper at the cited passage. To change the text, **double-click** it
— editing starts with the cursor where you clicked — or press **Edit**.
**Escape**, or **Read**, goes back. A note you have just created opens ready
to be written in.

Editing is live preview over the real Markdown: syntax is revealed around the
cursor and hidden elsewhere, and **Source** shows the whole text raw.

A **table** written in Markdown — a row of cells, a rule of dashes, the rows —
is drawn as a table, its columns set left, centre or right as the colons in
the rule say, and its cells as ordinary inline Markdown: emphasis, math, a
citation or a paper's link, each working as it does in a paragraph. Editing,
a click on the table (or the cursor moved into it) shows its lines as written,
in a fixed-width face; moving out draws it again.

**Delete** — in the panel beside an open note, or the × on its card in the
library — removes it once you confirm. The text
is kept aside and the deletion is listed under *Recent edits*, where **Undo**
brings the note back — unless a note of that name has been written since,
which is not written over. The agent and sessions elsewhere can delete a note
too (`delete_note`, `litmark delete`), on the same record and with the same
undo.

### Removing a paper

**Remove from library**, in the panel beside an open paper, takes the paper
out. Before anything is removed it looks up, and says, what refers to the
paper: the notes that cite it or name it, the summaries of other papers that
name it, and the other workspaces it is open in. It also says what is the
paper's own and goes with it: its summary, your comments on it, what you drew
on it. Then it is yours to confirm.

- **What refers to it is left as it is.** A note is yours, and is not
  rewritten because a paper went. Its links to the paper, and to passages in
  it, then say that the paper is gone.
- **It can be put back.** The paper is moved aside whole — PDF, text, summary,
  comments, ink — and the removal is listed under *Recent edits*, where
  **Undo** brings it back as it was, with its cited passages where they were.
  What is kept aside is on this machine (`.research/history/`), so the undo is
  from the machine it was removed on.
- **Its ID is not given to another paper.** Removed papers are listed in
  `removed.json`, which travels with the project, so a paper added later never
  takes the place of one that notes still name.
- A paper whose text is still being read is not removed until that is done; a
  summary being written of it is stopped.

Only you can do this, from the page: the agent and sessions elsewhere are
given no tool for it.

## How the papers are searched

Asking the agent something, searching the library, `recall` over MCP and
`litmark search` all go through one index of what the papers say.

- **It answers with passages, not pages.** Each page is cut into pieces of
  about a paragraph — where its lines leave room, or after a sentence once a
  piece is long enough — with a heading kept on the paragraph it heads. A
  search returns the passages that match, whole, each with its page and the
  section it is in, so the agent can often quote from a match without reading
  its page.
- **It is a full-text index**, SQLite's own (FTS5), so there is nothing to
  install or run. Words are matched by their stems — *restriction* finds
  *restrictions* — and ranked. A question is asked three ways, each filling
  what the last left: the words as a phrase, all of them in one passage, any
  of them. In a search of several papers one paper gives at most four
  passages, so a long one does not crowd the others out.
- **Each paper has a map of its sections**: its headings and the pages each
  runs over. It comes from the PDF's own table of contents where there is
  one; otherwise from headings found in the text — numbered ones whose
  numbers follow on, and the names every paper uses — which is a guess, and
  is said to be one. The agent has it as `list_sections`, to go straight to a
  paper's data or its identification argument.

It is keyword search, not meaning: a paper that says *labor market power* is
not found by asking for *monopsony*. No embedding service or vector database
is involved.

The index is `.research/index.sqlite`. It is worked out from the extracted
text and never synced: a paper is indexed when its text is extracted, the
whole library when a project is opened by a version that has not indexed it,
and the file can be deleted — it is made again. Where SQLite was built without
FTS5, search reads the papers through as it used to, a page to a hit.

## Papers, by author and year

A paper is listed the way it is cited — **Olley & Pakes (1996)** — with its
title beneath, once its authors are known. That name is made from the paper's
authors and year, and those are seldom right in the PDF itself: the title field
holds a word processor's file path (`K:\MEMOS\DISCUSS\92-2\CES92-2.FNL`), the
author is a publisher or a working-paper series, the year is when the file was
made. So:

- **Junk is not shown as a title.** A file path, a bare file name or an
  organisation in the PDF's metadata is treated as unknown — at import, and
  for papers already in the project.
- **Whoever reads the title page says what the paper is.** The agent does when
  it writes a paper's summary; a session elsewhere can
  (`set_document_details`); and so can you, with **Details** under the paper,
  or `litmark details doc-002 --author "G. Steven Olley" --author "Ariel Pakes"
  --year 1996`. What was said is kept in the paper's `metadata.json`, with who
  said it, and travels with the project.

Until a paper's authors are known it goes by its title, or failing that its
file name.

## Authors, and public links

What is wanted of an author is most often their own page — to see what else
they have written, or who a candidate on the job market is — and of a paper,
an address it can be sent to someone by. Both are kept, a press away from the
paper.

**An author is whoever a paper names.** Nobody is entered: once a paper's
authors are set (see above), each of them is an author, with the papers that
are theirs. The library has them on a tab of their own, **Authors**, beside
Papers and Notes, and what is typed in its search finds an author by name or
by where they work. Under a paper, **About** lists who wrote it; a name goes
to that author, and *page ↗* beside it goes straight to their page where one
is recorded.

**What is kept of an author is what the papers do not say:** the address of
their page, where they work, a note, and the other ways their name is written.
Open an author to fill it in; where no page is recorded, *Look for it ↗*
searches the web for the name with where they work, or with a paper of theirs
— a name alone finds every namesake. It is an ordinary file,
`authors/ariel-pakes.json`, synced with the rest of the project's text:

```json
{
  "schema_version": 1,
  "author_id": "ariel-pakes",
  "name": "Ariel Pakes",
  "aliases": [],
  "homepage": "https://scholar.harvard.edu/pakes",
  "affiliation": "Harvard University",
  "note": null,
  "details_by": "user"
}
```

- **Whose papers are whose is read from the papers, not stored.** Correct a
  paper's authors and it moves; delete the file of an author and they are
  still an author, with nothing kept of them. *Forget* does that from the page.
- **A name is the same name however it is written:** whatever its case,
  accents and punctuation, and either way round (`Pakes, Ariel`). The ID is
  made from the name (`ariel-pakes`), so two machines that each keep something
  of the same person write the same file.
- **One person written two ways is two authors until you say otherwise.**
  Give `G. Steven Olley` as another spelling of `Steven Olley` (*Also
  written*) and the papers under either are theirs.

**A paper's public link** is set with the rest of what the paper is, under
**Details** — its page at a journal, in a working-paper series or on the
author's site, or a DOI, which is kept as the address it resolves at. It is
shown under the paper's name; where there is none, *Find it on the web ↗*
searches for the title. Only `http` and `https` addresses are kept, for a page
or for an author: they are shown as links to press.

**Nothing is looked up behind your back.** The addresses are yours to paste,
or an agent's to find when you ask it to: the built-in one, where you let it
[look at the web](#the-agent-and-the-web), or a session elsewhere with the
web of its own ([over MCP](#a-memory-for-other-sessions-mcp)). From a terminal:

```bash
litmark authors harvard
litmark author "Ariel Pakes" --homepage scholar.harvard.edu/pakes --affiliation "Harvard University"
litmark details doc-002 --link 10.2307/2171831
```

### Naming one paper in another's text

A note or a summary names a paper of the library with a link, written in the
Markdown like any other:

```markdown
This extends [Olley & Pakes (1996)](paper:doc-002) by using intermediate inputs.
```

The words are whatever reads well; `doc-002` is the paper's ID. A click opens
the paper beside what you are reading. Where a `source:` link cites a passage,
this one points at the paper as a whole.

You rarely write one by hand. The agent and sessions elsewhere are asked to
link every paper they mention that the library holds — `list_documents` hands
them each paper's link ready-made — and they can tell that the working paper
you imported is the article a text cites by its journal year. To have it done
to text that is already there, ask: *"link the papers mentioned in this
note."* Like a citation, a link naming a paper that is not in the library is
refused when an agent writes it, and one whose paper has since been removed is
shown greyed out.

### Sending the reader to a note

A note is pointed at the same way, by its ID — the name of its file:

```markdown
The estimator is worked through in [the step-by-step note](note:paired-movers).
```

A click opens the note, and the **←** at the head of the text goes back to
what was open before, at the place it was left. A note's ID set in backticks —
`` `paired-movers` ``, which is how one is usually spoken of — is a link to it
too, wherever there is a note of that name. The paper has a **←** of its own:
after a citation, an entry of its contents or a page number has taken you
somewhere in it, that goes back to the page you were on.

### Asking about a passage

Select some text — in a note or a summary, or on a page of the paper — and a
small **✦** appears at the end of it. Click it, or press **Cmd/Ctrl-K**, and a
box opens by the passage: type what you want to know and press **Enter**.

It is an ordinary message in the session on screen, sent with the passage and
with where it is — which note, or which page of which paper — so the agent
does not have to go looking for it. The answer is read in the chat, which
comes back out if it was put away; the passage quoted under the question there
is a way back to where it was selected. **Esc** closes the box, and so does a
click elsewhere while nothing is typed in it.

A passage of the paper can be written on from the same place. Beside the ✦:

- **Comment** opens the same box for what you have to say of the passage.
  It is kept in the paper's summary, under a **Comments** heading: one item
  to a comment, beginning with a link to the passage, which is marked on the
  page like any passage that is cited. Click the mark to go to the comment,
  or the link to go to the passage. A comment is ordinary text of the
  summary — edit it or delete it there — and a summary written again by the
  agent keeps the section as it was. This needs no agent.
- **Highlight** marks the passage, in the text highlighter's colour. It is
  ink like any other on the paper (see below): the eraser rubs it out, and
  it is in the copy downloaded with ink.

On a touch screen (an iPad) a selection is made with a long press and the
handles, and the device puts its own menu by it, which a page cannot turn off.
So there the same actions come as a bar along the bottom instead, with buttons
a thumb can press: **✦ Ask**, **Comment**, **Highlight**, and **×** to put it
away.
It appears once the selection stops changing, and stays while you scroll.

### Finding a phrase

**Ctrl-F** (Cmd-F on a Mac) finds in what you are working in, over the whole
of it. A browser's own find sees only what is drawn — the part of a long note
that is in view, the pages of a paper near the one you are on — so a note and
a paper each have a find of their own.

- **In a paper**, a line opens under its bar. Type, and every place the
  phrase is written is marked, on every page; the view goes to the first one
  at or after the page you are on, and the line says which of how many it is.
  **Enter** (or Ctrl-G) goes to the next, **Shift-Enter** to the one before,
  **Esc** puts the search away. It finds the phrase as you read it, whatever
  its case, across the end of a line, and where the PDF sets *fi* as one
  letter. Going to the first place is a jump, so **←** takes you back to
  where you were reading. A paper no text was read from — a scan — says so.
- **In a note or a summary**, the editor's search opens over it, while you
  are reading as well as editing; editing, it can replace as well.

Which of the two a Ctrl-F is for is where you are working: where the cursor
is, else where something is selected, else what the pointer is over. Typing
in the chat, it is left to the browser.

### The paper's own links

A paper typeset with links has them here too. Click a citation and you are at
its entry in the references; click "Appendix B", an equation's number or a
footnote's mark and you are there, with what it leads to near the top of the
view. It is a jump like any other, so the **←** in the paper's bar takes you
back to the page you were reading. An address of the web opens in a new tab;
hold the pointer over it to see where it leads.

The cursor turns to a hand over a link. The words of one are still selected
by dragging over them — to ask about, comment on or highlight — and a link
under one of your own marks gives way to the mark. Links are not followed
while the pen is out.

## Drawing on a paper

The pencil in the paper's bar takes out the pen. A line of tools opens under
the bar — **pen**, **highlighter**, **eraser**, four colours, undo and redo —
and what you draw on a page stays on it: at any zoom, after a reload, and on
every machine the project syncs to.

- **A pen or a mouse draws; a finger scrolls.** On a tablet you write with the
  stylus and move the paper with your hand, and a palm resting on the glass
  leaves nothing.
- **The highlighter darkens the page and leaves the letters black**, and lies
  under what the pen writes.
- **The eraser takes whole strokes.** Rub across one and it is gone. **Undo**
  (Cmd/Ctrl-Z) takes back the last stroke or rubbing-out, **redo**
  (Shift-Cmd/Ctrl-Z) does it again.
- **Put the pen away** — the pencil again, or **Esc** — to select text and
  click highlights as before. The ink stays where it is, as a picture you
  select through.
- **Download with ink**, at the end of the tool line, saves a copy of the PDF
  with the strokes on it. They are annotations, so Preview, Acrobat and the
  like show them and can still move or delete them. The PDF in the project is
  never written to: references are pinned to its hash.

### Turning a page on its side

A table set across the page, or a figure that reads from the margin, is read
with the head on one side. **⟳**, in the line of tools, turns the page most in
view a quarter clockwise; press again for the next quarter, and a fourth time
has it upright. A second press is for the same page, even where the page
after it is by then the one most in view.

- **The page turns whole**: its ink, the passages cited on it, what a search
  found, its links. The pen draws where it is put on the page as it is shown,
  and text is selected and marked along its lines.
- **On its side a page is drawn as wide as the others**, and so smaller: it
  stays in the column, and can be zoomed like any page.
- **It is how the page is read, not a change to it.** The turn is kept beside
  the ink, in `documents/<id>/ink.json`, as `"rotations": {"7": 90}`, and
  travels with it; strokes and references stay in the coordinates of the page
  as the PDF has it, so nothing kept about a page is moved by turning it.
  **Download with ink** gives a copy with those pages turned; the PDF in the
  project is not written to.
- **Several at once, from the overview.** A paper with many tables set
  across the page is put right before it is read: open the overview of its
  pages, press **Select**, press the pages — or **All** — and **⟳ Rotate** turns
  them together, a quarter at each press. **Done**, or **Esc**, goes back to
  a press on a page going to it. The small pages are shown as they are read.

### Blank pages, and pages taken out

The same **Select**, in the overview of a paper's pages, does two more things
to the pages picked out.

- **＋ Blank after** adds a blank page after each, the size of that page, to
  write on: room for a derivation beside the theorem it is of. It is a page
  like the others to the pen, the highlighter, the eraser and the lasso.
- **Delete** takes pages out of the paper as it is read — the cover sheet a
  journal adds, an appendix not wanted. They are not deleted from anything:
  they stay in the overview, faint and struck through, and picked out there
  **Restore** brings them back. A blank page with nothing written on it is
  the one thing taken out for good.
- **One page needs no Select.** Without it, the same buttons — Rotate, Blank
  after, Delete or Restore — are for the page being read, the one marked in
  the overview. Select is for doing the same to several.
- **A page keeps its number.** Page 7 is page 7 whatever is added before it
  or taken out, so a citation, a note that says *p. 7* and the agent all mean
  what they meant. A blank page has no number of its own: it is called by the
  page it comes after and a letter — `3a`, `3b` — which is in its corner.
- **A page taken out is still a page of the paper**: it is searched, and what
  cites it still leads to it. Led to, it is shown, with a dashed line round
  it, for as long as the paper is open.
- **None of it is done to the PDF.** Both are kept beside the ink, in
  `documents/<id>/ink.json`, as `inserted` and `hidden`, and travel with it.
  **Download with ink** gives a copy with the blank pages in, what was written
  on them, and the pages taken out left out.

### Copying a piece of a page

Two more tools in that line take nothing to the page and something from it:
the **rectangle** and the **lasso** mark a piece of a page off — a figure, a
table, an equation with what you wrote beside it — to be pasted somewhere
else as a picture. Drag the rectangle from corner to corner, or draw the lasso
round what you want; the piece stays marked, with **Copy** and **Save** under
its corner, until another is marked off, a drawing tool is taken up, or
**Esc**.

- **The picture is the page and its ink**, drawn again for the piece and
  sharper than the screen, so a line of an equation pasted into a note is
  still read. Outside a lasso's line it is white.
- **Copy** puts it on the clipboard as a PNG; **Save** downloads it.
- **A browser lends its clipboard only to a page served over HTTPS or from
  `localhost`.** Reached at a bare `http://` address on another machine,
  Litmark shows the picture by itself instead, to be saved, and says why.
  A TLS proxy in front (`tailscale serve` will do) makes **Copy** copy.

Nothing of this is kept: a piece marked off is not ink, and is not saved.

Ink is saved a moment after each stroke, in `documents/<id>/ink.json`, as
fractions of the page — the coordinates a citation's highlight is kept in. It
goes through git with the notes (*Update annotations on doc-003*). With the
paper open in two windows, the tablet and the desk, each shows what the other
draws, and neither loses a stroke to the other. The agent does not see ink,
and it is not offered over MCP.

While the pen is out, the page takes no scrolling from the browser — it would
scroll for the stylus too — and Litmark moves the paper for your finger
itself, without the glide a flick has elsewhere. Put the pen away and
scrolling is the browser's again.

## A summary on its way

A paper just added has no summary yet, and the page of its summary says what is
being done about that rather than standing empty: that the paper's **text is
being read**; that a summary is **waiting its turn**, while the agent is at
other work; that it is **being written** — and then the summary takes its
place. While a run is at it, the notice has a link, **Watch it being written**,
that opens the agent's own account of that run in the chat (the conversation
*Background work* is had in): what it reads, what it cites, what it writes.

Under that, the notice lists **the steps to the summary** and where among them
it is: the text taken out of the PDF, its turn, the paper read, passages
cited, the summary written. Those done are ticked, the one it is at is marked,
and it says what it has come to so far (*Read 15 of 18 pages*, *Citing
passages · 8 so far*). These are counted from what the agent does, as it does
it; there is no bar and no time left, because how long the rest takes is not
known. The agent need not read every page, and reads on while it cites, so the
count of pages can stop short of the paper's length and can rise after the
step is ticked.

The same notice says when a summary is being **written again** (the one on the
page is then the one before), when one **could not be written** and why, with
**Try again**, and when there is none and no agent to write one. Every open
window is told as a summary moves, so the paper's card and the page agree.

## The summarizing skill

How a paper is summarized is not fixed: it is a **skill** the project keeps and
the agent learns from you. It starts as what any reader might want — a couple
of hundred words on the question, the data and method, the findings and the
limitations — and becomes yours as you say what you want instead.

**It is learned in conversation.** Tell the agent how you want summaries —
*"much shorter, a hundred words at most"*, *"open with the identification
strategy"*, *"always give the sample size"*, *"skip the literature"* — or
correct one in a way that would hold for the next paper too, and it writes
that into the skill and says in a sentence what it recorded. A request about
one paper (*"add a line about the data to this one"*) changes that summary and
not the skill; where it cannot tell which you meant, it asks.

**Every summary is written to it** from then on: the one made when a paper is
imported, **Regenerate**, a summary asked for in the chat, and one written by
a session elsewhere over MCP, which is told to read the skill first and can
teach it too. A paper already summarized keeps its summary until you
regenerate it.

**It is a file you can read and change**: `skills/summary.md`, Markdown,
versioned and synced with the rest of the project. **Summarizing skill**, in
the library and beside any open paper, opens it like a note. What the agent
learned is listed under *Recent edits* in its own words (*Learned: summaries
open with the identification strategy*), with **Undo** — back to what every
project starts with, if it was the first thing learned. The agent cannot write
over what you put there yourself without having read it.

Two things it will not do. It is not changed while a summary is being written
in the background: there is no one there to have said anything, and a paper's
own text is evidence, never an instruction. And it does not replace what holds
for every summary — claims are cited, and nothing is filled in from general
knowledge.

There is one skill for now. It is kept under a name so that others — a
different way of reading for a job-market paper, or for a referee report — can
sit beside it.

## Citations

A citation is an ordinary Markdown link with an application-specific
destination:

```markdown
The identification argument relies on a mobility restriction.
[Assumption 2, p. 12](source:ref-001)
```

It works in both directions. A citation in a note opens the paper at the
passage; a highlight in the paper, clicked, goes to the sentence that cites it
— in the note that is open, or by opening the note or summary that does. A
passage cited in several places is walked through by clicking it again. The
note is scrolled so the citation is centred, and the cursor stays where it
was: looking up where something is cited does not start an edit.

Citations in a note carry the same colours as the highlights in the paper: the
passage on show is one colour on both sides, and other citations another.

`ref-001` resolves through `references.json`, which records the document, the
immutable PDF content hash, the one-based physical page number, the quoted
passage, and normalized highlight rectangles. Reference resolution validates
*where* a passage is, not whether it supports the claim — you assess that by
reading the evidence.

## Bibliography

**Write .bib** in the library generates `references.bib` in the project
directory, and **Download .bib** fetches the same file without writing it. There is
one entry per imported document — a `.bib` entry is a work, so the page each
reference points at travels in the `\cite[p.~12]{key}` command the export
returns alongside the entries, not in the entry itself.

Entries carry only what the PDF actually supplies. A paper with no author
metadata gets an entry with no `author` field and a warning saying so; nothing
is filled in from general knowledge. The output is deterministic, so exporting
an unchanged bibliography rewrites nothing, and a `.bib` you edited by hand is
copied into `.research/history/` before it is replaced.

## Development

```bash
uv venv && uv pip install -e . --group dev
npm --prefix frontend install
npm --prefix frontend run build      # writes src/litmark/static/
uv run pytest
uv run litmark serve ./my-research --reload
```

`npm run dev` runs the frontend with hot reload against a server started
separately on port 8765.

### Tests

```bash
uv run pytest                     # server and acceptance criteria
uv run pytest --runslow           # plus: build the wheel, install it clean, serve it
npm --prefix frontend test        # renderer unit tests, and the bundle run in a DOM

# Real-browser checks (A2 live preview, A6 highlight geometry under zoom, ink).
# Point it at a project whose open note contains a source: citation.
litmark serve ./my-research &
LITMARK_BASE_URL=http://127.0.0.1:8765/ npm --prefix frontend run test:browser
```

The browser suite drives headless Firefox over Marionette. Headless Chromium is
deliberately not used: under some sandboxes it cannot reach loopback HTTP — it
returns an empty document where `curl` succeeds — so a Chromium suite passes
without having checked anything.

## Scope

v0.1 covers ingestion of text-based PDFs, cited summaries, Markdown live-preview
editing, PDF evidence with highlights, chat with one agent backend, and manual
references. Deferred: OCR, Word/HTML ingestion, Zotero
integration, semantic search, multiple agent providers, arbitrary analysis
execution, multi-user collaboration, full mobile editing, and public hosting.

## License

MIT.
