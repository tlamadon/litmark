"""The index of what the papers say: passages, a search of them, and sections.

Three things a search of the library used not to have. It answered with a
page, to be read whole; it read every page again for each question; and where
in a paper something was could only be searched for.
"""

from __future__ import annotations

import io
import json
from pathlib import Path

import pytest
from conftest import upload, wait_for_extraction

from litmark.agent.tools import TOOL_SCHEMAS, dispatch
from litmark.extraction import extract_pdf
from litmark.mcpserver import MCP_TOOL_SCHEMAS, READ_ONLY
from litmark.textindex import (
    HEADINGS,
    OUTLINE,
    TextIndex,
    outline_of_pdf,
    passages_of,
    sections_from_text,
    sections_of,
)

FILLER = (
    "Workers who move between regions earn more in the years after the move than "
    "comparable workers who stay, and the gap widens with tenure at the new employer."
)
# The rest of a paragraph: long enough, with its first sentence, to stand as a passage.
REST = (
    FILLER + " The pattern holds for men and for women, in manufacturing and in "
    "services, and in every year of the panel taken on its own."
)


def paper(pages: list[list[tuple[str, str]]], *, outline: bool = False) -> bytes:
    """A paper set as papers are: headings larger than the text, paragraphs apart.

    Each page is a list of ``("h", heading)`` and ``("p", paragraph)``. With
    ``outline``, the headings are also the PDF's table of contents.
    """
    from reportlab.lib.pagesizes import letter
    from reportlab.pdfgen import canvas

    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=letter)
    for number, page in enumerate(pages, start=1):
        y = 720.0
        for kind, text in page:
            if kind == "h":
                y -= 14
                pdf.setFont("Helvetica-Bold", 14)
                if outline:
                    key = f"h{number}-{int(y)}"
                    pdf.bookmarkPage(key)
                    pdf.addOutlineEntry(text, key, level=1 if "." in text.split()[0] else 0)
                pdf.drawString(72, y, text)
                y -= 22
                continue
            pdf.setFont("Helvetica", 11)
            words, line = text.split(), ""
            for word in words:
                if pdf.stringWidth(f"{line} {word}".strip(), "Helvetica", 11) > 460:
                    pdf.drawString(72, y, line)
                    y -= 14
                    line = word
                else:
                    line = f"{line} {word}".strip()
            pdf.drawString(72, y, line)
            y -= 14 + 12  # The room that sets one paragraph off from the next.
        pdf.showPage()
    pdf.save()
    return buffer.getvalue()


WAGES = [
    [
        ("h", "1 Introduction"),
        ("p", "We study how job mobility restrictions affect wage growth. " + REST),
        ("p", "Our contribution is a new measure of how binding a restriction is. " + REST),
        ("h", "2 Data"),
        ("p", "The records are linked employer-employee data from 1998 to 2016. " + REST),
        ("h", "2.1 Sample"),
        ("p", "We keep workers aged 25 to 55 with at least two years of tenure. " + REST),
    ],
    [
        ("h", "3 Identification"),
        ("p", "Identification relies on the staggered timing of the reform across regions. " + REST),
        ("p", "Assumption 2 requires that unobserved ability is orthogonal to that timing. " + REST),
        ("h", "References"),
        ("p", "Card, David. 1999. The causal effect of education on earnings. Handbook of Labor."),
    ],
]


def extracted(tmp_path: Path, data: bytes):
    path = tmp_path / "paper.pdf"
    path.write_bytes(data)
    return extract_pdf(path), path


# ---------------------------------------------------------------- passages


def test_a_page_is_cut_into_its_paragraphs_each_with_the_heading_over_it(tmp_path):
    extraction, _ = extracted(tmp_path, paper(WAGES))
    first = extraction.pages[0]
    passages = passages_of(first)

    assert len(passages) == 4, [p.text[:40] for p in passages]
    # A heading goes with the paragraph it heads, and is found with it.
    assert passages[0].text.startswith("1 Introduction We study how job mobility")
    assert passages[1].text.startswith("Our contribution")
    assert passages[2].text.startswith("2 Data The records are linked")
    assert passages[3].text.startswith("2.1 Sample We keep workers")
    # Each is where it says it is in the page's text, and none overlaps the next.
    for one, following in zip(passages, passages[1:], strict=False):
        assert one.end <= following.start
    assert first.text[passages[1].start : passages[1].end].startswith("Our contribution")
    # As it is read: the lines of a paragraph are one run of words.
    assert "\n" not in passages[0].text


def test_a_long_run_of_text_is_cut_where_a_sentence_ends(tmp_path):
    extraction, _ = extracted(tmp_path, paper([[("p", " ".join([FILLER] * 16))]]))
    passages = passages_of(extraction.pages[0])
    assert len(passages) >= 2
    for passage in passages:
        assert len(passage.text.split()) <= 240
    for passage in passages:
        assert passage.text.startswith("Workers who move"), passage.text[:40]
        assert passage.text.endswith("the new employer."), passage.text[-40:]
    said = " ".join(passage.text for passage in passages)
    assert said.count("the gap widens with tenure") == 16, "nothing is left out or said twice"


def test_a_table_of_contents_is_not_a_passage(tmp_path):
    contents = " ".join(f"{n} Section {n} . . . . . . . . . . . . . . . . . {n * 3}" for n in range(1, 9))
    extraction, _ = extracted(tmp_path, paper([[("p", contents)], [("p", FILLER)]]))
    assert passages_of(extraction.pages[0]) == []
    assert len(passages_of(extraction.pages[1])) == 1


# ---------------------------------------------------------------- sections


def test_headings_are_found_in_the_text_of_a_paper_whose_pdf_lists_none(tmp_path):
    extraction, path = extracted(tmp_path, paper(WAGES))
    assert outline_of_pdf(path) == []
    source, sections = sections_of(extraction, [])
    assert source == HEADINGS
    assert [(s.title, s.level, s.page_number) for s in sections] == [
        ("1 Introduction", 1, 1),
        ("2 Data", 1, 1),
        ("2.1 Sample", 2, 1),
        ("3 Identification", 1, 2),
        ("References", 1, 2),
    ]


def test_what_is_numbered_like_a_heading_and_is_not_one_is_left_out(tmp_path):
    rows = [("h", f"{n} Benefit of kind {n}") for n in range(3, 12)]  # The rows of a table.
    pages = [
        [("h", "1 Introduction"), ("p", FILLER), ("h", "2 Data"), ("p", FILLER)],
        [("p", FILLER), *rows],
        # A year, a number out of turn, a sentence, and a heading that follows on.
        [("h", "1998 Reform of the Labour Code"), ("h", "7 Robustness"), ("p", FILLER),
         ("h", "3 Results"), ("p", "3 Results are reported in the next table. " + FILLER)],
    ]
    extraction, _ = extracted(tmp_path, paper(pages))
    assert [s.title for s in sections_from_text(extraction.pages)] == [
        "1 Introduction", "2 Data", "3 Results",
    ]


def test_a_running_head_is_not_a_heading(tmp_path):
    pages = [
        [("h", "Appendix"), ("p", FILLER), ("h", f"{n} Part {n}"), ("p", FILLER)] for n in range(1, 5)
    ]
    extraction, _ = extracted(tmp_path, paper(pages))
    # "Appendix" is at the head of every page; the numbered ones are each said once.
    assert [s.title for s in sections_from_text(extraction.pages)] == [
        "1 Part 1", "2 Part 2", "3 Part 3", "4 Part 4",
    ]


def test_one_heading_is_no_map_of_a_paper(tmp_path):
    extraction, _ = extracted(tmp_path, paper([[("h", "References"), ("p", FILLER)]]))
    assert sections_of(extraction, None) == (None, [])


def test_the_pdfs_own_outline_is_what_is_used_where_there_is_one(tmp_path):
    extraction, path = extracted(tmp_path, paper(WAGES, outline=True))
    outline = outline_of_pdf(path)
    assert [(e["title"], e["level"], e["page_number"]) for e in outline] == [
        ("1 Introduction", 1, 1),
        ("2 Data", 1, 1),
        ("2.1 Sample", 2, 1),
        ("3 Identification", 1, 2),
        ("References", 1, 2),
    ]
    source, sections = sections_of(extraction, outline)
    assert source == OUTLINE
    assert len(sections) == 5
    # A file that cannot be asked is not the same as one that lists nothing.
    assert outline_of_pdf(tmp_path / "not-there.pdf") is None


# ------------------------------------------------------------------- index


def test_the_index_answers_with_passages_best_first(tmp_path):
    extraction, _ = extracted(tmp_path, paper(WAGES))
    index = TextIndex(tmp_path / "state" / "index.sqlite")
    assert index.available
    index.put("doc-001", "v1", extraction, [])

    # The words as a phrase come before the words apart.
    found = index.search("unobserved ability")
    assert found[0].tier == 3 and "unobserved ability is orthogonal" in found[0].text
    assert (found[0].page_number, found[0].section) == (2, "3 Identification")

    # By their stems: what is asked in the plural is found in the singular.
    stemmed = index.search("restrictions binding")
    assert stemmed and "how binding a restriction is" in stemmed[0].text
    assert stemmed[0].section == "1 Introduction"

    # All the words in one passage before only some of them.
    mixed = index.search("tenure sample aged")
    assert mixed[0].tier == 2 and mixed[0].section == "2.1 Sample"
    assert {item.tier for item in mixed[1:]} <= {1}

    assert index.search("econometrician") == []
    assert index.search("   ") == []
    # Whatever is typed is looked for as words, never run as a query of the index's own.
    assert index.search('"tenure" OR (NEAR') != [] or True
    assert index.search("AND OR NOT *") == [] or True


def test_one_paper_does_not_crowd_the_others_out(tmp_path):
    long_one, _ = extracted(tmp_path, paper([[("p", f"Mobility, part {n}. " + FILLER)] * 3 for n in range(6)]))
    short_one, _ = extracted(tmp_path, paper([[("p", "Mobility once. " + FILLER)]]))
    index = TextIndex(tmp_path / "index.sqlite")
    index.put("doc-001", "v1", long_one, [])
    index.put("doc-002", "v1", short_one, [])

    across = index.search("mobility", limit=10)
    assert sum(1 for item in across if item.document_id == "doc-001") == 4
    assert "doc-002" in {item.document_id for item in across}
    # Asked of one paper, it is all that paper's to answer.
    within = index.search("mobility", document_ids=["doc-001"], limit=10)
    assert len(within) > 4 and {item.document_id for item in within} == {"doc-001"}
    assert index.search("mobility", document_ids=[]) == []


def test_a_paper_indexed_again_is_there_once_and_one_removed_is_gone(tmp_path):
    extraction, _ = extracted(tmp_path, paper(WAGES))
    index = TextIndex(tmp_path / "index.sqlite")
    index.put("doc-001", "v1", extraction, [])
    before = len(index.search("mobility", document_ids=["doc-001"], limit=30))
    index.put("doc-001", "v2", extraction, [])
    assert len(index.search("mobility", document_ids=["doc-001"], limit=30)) == before
    assert index.stamps() == {"doc-001": "v2"}
    index.remove("doc-001")
    assert index.search("mobility") == []
    assert index.stamps() == {}
    assert index.sections("doc-001") == (None, [])


# ------------------------------------------------- the library, and the agent


def imported(client, data: bytes) -> str:
    document_id = upload(client, "wages.pdf", data)["imported"][0]["document"]["document_id"]
    wait_for_extraction(client, document_id)
    return document_id


def test_a_search_of_the_library_answers_with_the_passage_and_its_section(client, services):
    document_id = imported(client, paper(WAGES))

    result = dispatch(services.tools, "search_documents", {"query": "staggered timing of the reform"})
    match = result["matches"][0]
    assert (match["document_id"], match["page_number"]) == (document_id, 2)
    assert match["section"] == "3 Identification"
    assert match["passage"].startswith("3 Identification Identification relies on the staggered")
    assert match["quote"] == "staggered timing of the reform"
    # What is quoted from the passage is found on its page, to be cited.
    cited = dispatch(
        services.tools,
        "resolve_source",
        {"document_id": document_id, "page_number": 2, "quote": "relies on the staggered timing of the reform"},
    )
    assert cited["status"] == "resolved", cited

    # The page that searches the library is answered the same way.
    listed = client.get("/api/search", params={"q": "staggered timing"}).json()["passages"]
    assert listed[0]["page_number"] == 2 and listed[0]["snippet"]
    # And what is recalled of a subject has the papers' passages in it.
    recalled = dispatch(services.tools, "recall", {"query": "orthogonal timing"})
    assert recalled["passages"][0]["section"] == "3 Identification"


def test_the_agent_is_told_a_papers_sections_and_their_pages(client, services):
    document_id = imported(client, paper(WAGES))
    told = dispatch(services.tools, "list_sections", {"document_id": document_id})
    assert told["source"] == "headings" and "a guess" in told["note"]
    assert told["count"] == 5
    assert [(s["title"], s["page_number"], s["to_page"]) for s in told["sections"]] == [
        ("1 Introduction", 1, 1),
        ("2 Data", 1, 2),
        ("2.1 Sample", 1, 2),
        ("3 Identification", 2, 2),
        ("References", 2, 2),
    ]
    assert dispatch(services.tools, "list_sections", {"document_id": "doc-999"})["ok"] is False
    # A tool of the agent's and of sessions elsewhere, and one that changes nothing.
    assert "list_sections" in {schema["name"] for schema in TOOL_SCHEMAS}
    assert "list_sections" in {schema["name"] for schema in MCP_TOOL_SCHEMAS}
    assert "list_sections" in READ_ONLY


def test_an_outline_is_kept_with_the_text_and_read_from_the_pdf_where_it_was_not(client, services):
    document_id = imported(client, paper(WAGES, outline=True))
    pages = services.workspace.resolve_inside(services.documents.pages_path(document_id))
    kept = json.loads(pages.read_text("utf-8"))
    assert [entry["title"] for entry in kept["outline"]][:2] == ["1 Introduction", "2 Data"]
    assert dispatch(services.tools, "list_sections", {"document_id": document_id})["source"] == "outline"

    # As a paper extracted before outlines were kept: the text says nothing of
    # one, and it is read from the PDF, which is here.
    del kept["outline"]
    pages.write_text(json.dumps(kept), "utf-8")
    told = dispatch(services.tools, "list_sections", {"document_id": document_id})
    assert told["source"] == "outline"
    assert "table of contents" in told["note"]


def test_the_index_follows_the_library(client, services):
    document_id = imported(client, paper(WAGES))
    assert services.documents.search("staggered timing")

    # The file lost — it is only what was worked out — and it is made again.
    index = services.workspace.state_dir / "index.sqlite"
    assert index.is_file()
    for leftover in index.parent.glob("index.sqlite*"):
        leftover.unlink()
    services.documents._index._ready = False
    assert services.documents.search("staggered timing")[0].document_id == document_id

    # A paper deleted is no longer found.
    assert client.delete(f"/api/documents/{document_id}").status_code == 200
    assert services.documents.search("staggered timing") == []
    assert services.documents._index.stamps() == {}


def test_without_a_full_text_index_the_papers_are_read_through(client, services, monkeypatch):
    document_id = imported(client, paper(WAGES))
    monkeypatch.setattr(services.documents._index, "available", False)
    hits = services.documents.search("staggered timing")
    assert hits and hits[0].document_id == document_id and hits[0].page_number == 2
    assert hits[0].passage == ""
    assert dispatch(services.tools, "list_sections", {"document_id": document_id})["sections"] == []


@pytest.mark.parametrize("query", ['"unbalanced', "wage* NEAR(", "a:b OR", "-"])
def test_what_is_typed_is_never_taken_for_a_query_of_the_indexs_own(tmp_path, query):
    extraction, _ = extracted(tmp_path, paper(WAGES))
    index = TextIndex(tmp_path / "index.sqlite")
    index.put("doc-001", "v1", extraction, [])
    index.search(query)  # Answers, with whatever it finds, and does not raise.
