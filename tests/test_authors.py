"""Who wrote the papers, what is kept of each of them, and where a paper is public.

An author is whoever a paper names: nothing is entered for one to be there.
What is kept of an author — their page, where they work, a note — is a file
of its own in the project, and whose papers are whose is read from the papers.
"""

from __future__ import annotations

import json

import pytest

from conftest import upload
from litmark.agent.tools import TOOL_SCHEMAS, dispatch
from litmark.authors import author_id_of, name_key, written_name
from litmark.documents import clean_url
from litmark.errors import InvalidInput
from litmark.gitsync import describe_changes
from litmark.mcpserver import ATTRIBUTED, INSTRUCTIONS, MCP_TOOL_SCHEMAS, READ_ONLY


def add(services, client, data: bytes, name: str, authors: list[str], year: int = 1996) -> str:
    document_id = upload(client, name, data)["imported"][0]["document"]["document_id"]
    services.documents.set_details(document_id, authors=authors, year=year, by="user")
    return document_id


# ------------------------------------------------------------------ names


def test_one_name_is_one_author_however_it_is_written():
    assert written_name("Pakes,  Ariel") == "Ariel Pakes"
    same = {name_key(name) for name in ("Ariel Pakes", "ARIEL PAKES", "Pakes, Ariel", "Ariel  Pakes.")}
    assert same == {"ariel pakes"}
    assert name_key("Max Müller") == name_key("max muller")
    assert name_key("J.Levinsohn") == name_key("J. Levinsohn") == "j levinsohn"
    assert author_id_of("Morten Håvarstein") == "morten-havarstein"
    assert author_id_of("Søren Leth-Petersen") == "soren-leth-petersen"
    assert author_id_of("Clara von Bismarck-Osten") == "clara-von-bismarck-osten"
    # A name in letters that make no such word still has an ID, and always the same one.
    assert author_id_of("王文轩").startswith("author-") and author_id_of("王文轩") == author_id_of("王文轩")
    assert author_id_of(" . ") == ""


# ------------------------------------------------------- the paper's own link


@pytest.mark.parametrize(
    ("typed", "kept"),
    [
        ("https://www.nber.org/papers/w34987", "https://www.nber.org/papers/w34987"),
        ("  scholar.harvard.edu/pakes ", "https://scholar.harvard.edu/pakes"),
        ("HTTP://example.org/a?b=1&c=2#d", "http://example.org/a?b=1&c=2#d"),
        ("10.2307/2171831", "https://doi.org/10.2307/2171831"),
        ("doi:10.3982/ECTA7617", "https://doi.org/10.3982/ECTA7617"),
        ("", None),
        (None, None),
    ],
)
def test_an_address_is_kept_as_one_that_can_be_followed(typed, kept):
    assert clean_url(typed) == kept


@pytest.mark.parametrize(
    "typed",
    [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "ftp://example.org/paper.pdf",
        "data:text/html,<script>",
        "https://someone:secret@example.org/",
        "not an address",
        "https://",
        "https://example.org/" + "a" * 2100,
    ],
)
def test_what_is_not_an_address_of_the_web_is_refused(typed):
    with pytest.raises(InvalidInput):
        clean_url(typed)


def test_a_paper_is_told_where_it_is_public(services, client, paper_one):
    document_id = upload(client, "mobility.pdf", paper_one)["imported"][0]["document"]["document_id"]
    assert client.get(f"/api/documents/{document_id}").json()["url"] is None

    saved = client.put(f"/api/documents/{document_id}/details", json={"url": "10.2307/2171831"})
    assert saved.status_code == 200, saved.text
    assert saved.json()["url"] == "https://doi.org/10.2307/2171831"
    # A link says where the paper is, not what it is: its title and authors
    # are no more vouched for than they were.
    assert services.documents.get(document_id).details_by is None
    stored = json.loads(services.documents.metadata_path(document_id).read_text("utf-8"))
    assert stored["url"] == "https://doi.org/10.2307/2171831"

    assert client.put(f"/api/documents/{document_id}/details", json={"url": "javascript:x"}).status_code == 422
    # Saying what the paper is leaves the link; emptied, the link goes.
    client.put(f"/api/documents/{document_id}/details", json={"year": 2019})
    assert services.documents.get(document_id).url == "https://doi.org/10.2307/2171831"
    assert client.put(f"/api/documents/{document_id}/details", json={"url": ""}).json()["url"] is None

    told = dispatch(
        services.tools,
        "set_document_details",
        {"document_id": document_id, "url": "https://example.org/mobility", "origin": "mcp:test"},
    )
    assert told["ok"] is True and told["url"] == "https://example.org/mobility"
    listed = dispatch(services.tools, "list_documents", {})["documents"][0]
    assert listed["url"] == "https://example.org/mobility"
    record = client.get("/api/changes").json()["changes"][0]
    assert (record["origin"], record["summary"]) == ("mcp:test", "Set its public link")
    assert dispatch(services.tools, "set_document_details", {"document_id": document_id})["ok"] is False


# ------------------------------------------------------------ who the authors are


def test_the_authors_are_whoever_the_papers_name(services, client, paper_one, paper_two):
    first = add(services, client, paper_one, "op.pdf", ["G. Steven Olley", "Ariel Pakes"])
    second = add(services, client, paper_two, "pakes.pdf", ["Pakes, Ariel"], year=1991)

    authors = client.get("/api/authors").json()["authors"]
    # By surname; nothing was entered, and nothing is kept of either yet.
    assert [(a["author_id"], a["name"], a["document_ids"], a["recorded"]) for a in authors] == [
        ("g-steven-olley", "G. Steven Olley", [first], False),
        ("ariel-pakes", "Ariel Pakes", [first, second], False),
    ]
    assert not services.workspace.authors_dir.exists()

    # A paper is told of with who wrote it, in its own order.
    paper = client.get(f"/api/documents/{first}").json()
    assert paper["author_list"] == [
        {"author_id": "g-steven-olley", "name": "G. Steven Olley"},
        {"author_id": "ariel-pakes", "name": "Ariel Pakes"},
    ]
    state = client.get("/api/state").json()
    assert [a["author_id"] for a in state["authors"]] == ["g-steven-olley", "ariel-pakes"]
    assert [d["author_list"][-1]["author_id"] for d in state["documents"]] == ["ariel-pakes"] * 2
    assert client.get("/api/authors/ariel-pakes").json()["document_ids"] == [first, second]
    assert client.get("/api/authors/nobody-at-all").status_code == 404

    # The authors of a paper are corrected, and whose papers are whose follows.
    services.documents.set_details(second, authors=["Someone Else"], by="user")
    assert client.get("/api/authors/ariel-pakes").json()["document_ids"] == [first]
    assert client.get("/api/authors/someone-else").json()["document_ids"] == [second]


def test_what_is_kept_of_an_author_is_a_file_in_the_project(services, client, paper_one):
    first = add(services, client, paper_one, "op.pdf", ["G. Steven Olley", "Ariel Pakes"])
    saved = client.put(
        "/api/authors/ariel-pakes",
        json={"homepage": "scholar.harvard.edu/pakes", "affiliation": "  Harvard   University ", "note": "IO.\n"},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json() == {
        "author_id": "ariel-pakes",
        "name": "Ariel Pakes",
        "aliases": [],
        "homepage": "https://scholar.harvard.edu/pakes",
        "affiliation": "Harvard University",
        "note": "IO.",
        "details_by": "user",
        "recorded": True,
        "document_ids": [first],
    }
    path = services.workspace.authors_dir / "ariel-pakes.json"
    assert json.loads(path.read_text("utf-8")) == {
        "schema_version": 1,
        "author_id": "ariel-pakes",
        "name": "Ariel Pakes",
        "aliases": [],
        "homepage": "https://scholar.harvard.edu/pakes",
        "affiliation": "Harvard University",
        "note": "IO.",
        "details_by": "user",
    }
    # It travels with the project's text, and is spoken of as what it is.
    assert describe_changes([("added", "authors/ariel-pakes.json")]).startswith("Add author ariel-pakes")

    # What is left out stays; what is given empty is taken away.
    again = client.put("/api/authors/ariel-pakes", json={"note": ""}).json()
    assert (again["note"], again["homepage"]) == (None, "https://scholar.harvard.edu/pakes")
    # Saying what is already so writes nothing.
    before = path.stat().st_mtime_ns
    client.put("/api/authors/ariel-pakes", json={"affiliation": "Harvard University"})
    assert path.stat().st_mtime_ns == before
    # Nor is an entry made of an author only to say what their papers say.
    client.put("/api/authors/g-steven-olley", json={"name": "G. Steven Olley"})
    assert not (services.workspace.authors_dir / "g-steven-olley.json").exists()

    for wrong in (
        {"homepage": "javascript:alert(1)"},
        {"affiliation": "x" * 201},
        {"name": " . "},
        {"note": "x" * 4001},
    ):
        assert client.put("/api/authors/ariel-pakes", json=wrong).status_code == 422, wrong
    # Nobody is made up by asking after them.
    assert client.put("/api/authors/nobody-at-all", json={"homepage": "https://a.org"}).status_code == 404
    # An ID is a plain word: nothing that could be a path elsewhere names a file here.
    for wrong in ("../project", "Ariel Pakes", ".hidden", "a/b", ""):
        with pytest.raises(InvalidInput):
            services.authors.path_for(wrong)
    assert client.delete("/api/authors/..project").status_code == 422

    # Forgotten, the entry is gone and the author is still whoever the paper names.
    assert client.delete("/api/authors/ariel-pakes").json() == {"author_id": "ariel-pakes", "forgotten": True}
    assert not path.exists()
    assert client.delete("/api/authors/ariel-pakes").status_code == 404
    left = client.get("/api/authors/ariel-pakes").json()
    assert (left["recorded"], left["homepage"], left["document_ids"]) == (False, None, [first])
    # What was kept is put by, as what a note held is.
    assert any("forget" in item.name for item in services.workspace.history_dir.iterdir())


def test_one_person_written_two_ways_is_brought_together(services, client, paper_one, paper_two):
    first = add(services, client, paper_one, "op.pdf", ["G. Steven Olley", "Ariel Pakes"])
    second = add(services, client, paper_two, "olley.pdf", ["Steven Olley"], year=1992)
    assert {a["author_id"] for a in client.get("/api/authors").json()["authors"]} == {
        "g-steven-olley", "steven-olley", "ariel-pakes",
    }

    merged = client.put("/api/authors/steven-olley", json={"aliases": ["G. Steven Olley", "olley, g. steven"]})
    assert merged.status_code == 200, merged.text
    # The same spelling twice is kept once.
    assert merged.json()["aliases"] == ["G. Steven Olley"]
    assert merged.json()["document_ids"] == [first, second]
    assert {a["author_id"] for a in client.get("/api/authors").json()["authors"]} == {
        "steven-olley", "ariel-pakes",
    }
    assert client.get(f"/api/documents/{first}").json()["author_list"][0] == {
        "author_id": "steven-olley", "name": "Steven Olley",
    }

    # The name they go by is changed; papers that write the old one are still theirs.
    renamed = client.put("/api/authors/steven-olley", json={"name": "G. S. Olley"}).json()
    assert renamed["name"] == "G. S. Olley" and "Steven Olley" in renamed["aliases"]
    assert renamed["document_ids"] == [first, second]

    # A spelling that is somebody else, with an entry of their own, is not taken from them.
    client.put("/api/authors/ariel-pakes", json={"affiliation": "Harvard University"})
    taken = client.put("/api/authors/steven-olley", json={"aliases": ["Ariel Pakes"]})
    assert taken.status_code == 422 and "ariel-pakes" in taken.json()["error"]["message"]
    assert client.put("/api/authors/steven-olley", json={"name": "Pakes, Ariel"}).status_code == 422


# ------------------------------------------------------------- for the agents


def test_an_agent_lists_the_authors_and_keeps_what_it_learns(services, client, paper_one, paper_two):
    first = add(services, client, paper_one, "op.pdf", ["G. Steven Olley", "Ariel Pakes"])
    add(services, client, paper_two, "search.pdf", ["Carol Author"], year=2020)
    seen: list[list[str]] = []
    services.tools.on_authors_changed = seen.append

    listed = dispatch(services.tools, "list_authors", {})
    assert listed["count"] == 3
    olley = next(a for a in listed["authors"] if a["author_id"] == "g-steven-olley")
    assert [(paper["document_id"], paper["cite_as"]) for paper in olley["papers"]] == [
        (first, "Olley & Pakes (1996)")
    ]

    # Named as the paper writes them — either way round — or by their ID.
    kept = dispatch(
        services.tools,
        "set_author_details",
        {"author": "Pakes, Ariel", "homepage": "https://scholar.harvard.edu/pakes", "origin": "mcp:claude-code"},
    )
    assert kept["ok"] is True and kept["changed"] is True
    assert (kept["author_id"], kept["papers"]) == ("ariel-pakes", [first])
    assert "warning" not in kept
    more = dispatch(
        services.tools, "set_author_details", {"author": "ariel-pakes", "affiliation": "Harvard University"}
    )
    assert more["homepage"] == "https://scholar.harvard.edu/pakes" and more["affiliation"] == "Harvard University"
    assert seen == [["ariel-pakes"], ["ariel-pakes"]]
    assert services.authors.get("ariel-pakes")["details_by"] == "agent"

    # A session elsewhere is recorded by name; this application's own agent is not listed there.
    records = [
        (record["target_kind"], record["target_id"], record["origin"], record["undoable"])
        for record in client.get("/api/changes").json()["changes"]
        if record["target_kind"] == "author"
    ]
    assert records == [("author", "ariel-pakes", "mcp:claude-code", False)]

    found = dispatch(services.tools, "list_authors", {"query": "harvard"})
    assert [a["name"] for a in found["authors"]] == ["Ariel Pakes"]

    # Someone no paper names yet can be kept ahead of their paper, and is said to be so.
    ahead = dispatch(services.tools, "set_author_details", {"author": "Dean Li", "affiliation": "MIT"})
    assert (ahead["author_id"], ahead["papers"]) == ("dean-li", [])
    assert "No paper" in ahead["warning"]
    # An ID got wrong is not taken for a name, and nothing given is nothing to do.
    assert dispatch(services.tools, "set_author_details", {"author": "ariel-pakse", "note": "x"})["error"] == "not_found"
    assert dispatch(services.tools, "set_author_details", {"author": "ariel-pakes"})["error"] == "invalid_arguments"
    refused = dispatch(services.tools, "set_author_details", {"author": "ariel-pakes", "homepage": "pakes"})
    assert refused["ok"] is False and refused["error"] == "invalid_input"

    # Two spellings brought together by naming one that nobody has yet.
    joined = dispatch(
        services.tools,
        "set_author_details",
        {"author": "Steven Olley", "other_spellings": ["G. Steven Olley"]},
    )
    assert (joined["author_id"], joined["papers"]) == ("steven-olley", [first])


def test_the_tools_are_served_and_say_who_used_them():
    names = {schema["name"] for schema in TOOL_SCHEMAS}
    assert {"list_authors", "set_author_details"} <= names
    served = {schema["name"] for schema in MCP_TOOL_SCHEMAS}
    assert {"list_authors", "set_author_details"} <= served
    assert "list_authors" in READ_ONLY and "set_author_details" in ATTRIBUTED
    details = next(schema for schema in TOOL_SCHEMAS if schema["name"] == "set_document_details")
    assert "url" in details["input_schema"]["properties"]
    # A session elsewhere is told what these are for, and not to guess an address.
    assert "set_author_details" in INSTRUCTIONS and "never one guessed" in INSTRUCTIONS


def test_an_entry_that_cannot_be_read_does_not_take_the_others_with_it(services, client, paper_one):
    first = add(services, client, paper_one, "op.pdf", ["Ariel Pakes"])
    root = services.workspace.authors_dir
    root.mkdir()
    (root / "ariel-pakes.json").write_text("{ not json", "utf-8")
    (root / "Not An ID.json").write_text("{}", "utf-8")
    (root / "dean-li.json").write_text(json.dumps({"name": "Dean Li", "homepage": "https://a.org"}), "utf-8")
    authors = {a["author_id"]: a for a in client.get("/api/authors").json()["authors"]}
    assert set(authors) == {"ariel-pakes", "dean-li"}
    assert authors["ariel-pakes"]["recorded"] is False and authors["ariel-pakes"]["document_ids"] == [first]
    assert authors["dean-li"]["homepage"] == "https://a.org"
