"""Comments on a paper: a reference to the passage, cited from its summary.

Nothing is recorded that the project did not already keep, so what is checked
here is that the two pieces land where they should, that the section holds up
as comments accumulate around a summary's other sections, and that a summary
written again does not lose what the reader said of the paper.
"""

from __future__ import annotations

from conftest import upload, wait_for_extraction
from test_acceptance import run_until_idle

from litmark.comments import add_comment, comment_item, keep_comments, without_comments

LINK = "[p. 2](source:ref-001)"


def test_the_first_comment_makes_the_section():
    assert add_comment(None, LINK, "Why?") == f"## Comments\n\n- {LINK} Why?\n"
    assert add_comment("", LINK, "Why?") == f"## Comments\n\n- {LINK} Why?\n"
    assert (
        add_comment("## Summary\n\nShort.\n", LINK, "Why?")
        == f"## Summary\n\nShort.\n\n## Comments\n\n- {LINK} Why?\n"
    )


def test_later_comments_join_the_list_in_the_order_made():
    text = add_comment("## Summary\n\nShort.\n", LINK, "First.")
    text = add_comment(text, "[p. 3](source:ref-002)", "Second.")
    assert text == (
        "## Summary\n\nShort.\n\n## Comments\n\n"
        f"- {LINK} First.\n- [p. 3](source:ref-002) Second.\n"
    )


def test_a_comment_goes_into_the_section_wherever_the_section_is():
    text = f"## Comments\n\n- {LINK} First.\n\n## Summary\n\nShort.\n"
    assert add_comment(text, "[p. 3](source:ref-002)", "Second.") == (
        f"## Comments\n\n- {LINK} First.\n- [p. 3](source:ref-002) Second.\n\n"
        "## Summary\n\nShort.\n"
    )
    # A heading under the section is part of it; one at its level ends it.
    nested = f"## Comments\n\n### On the method\n\n- {LINK} First.\n\n# Appendix\n"
    assert add_comment(nested, "[p. 3](source:ref-002)", "Second.") == (
        f"## Comments\n\n### On the method\n\n- {LINK} First.\n"
        "- [p. 3](source:ref-002) Second.\n\n# Appendix\n"
    )
    # An empty section, and a heading written in another case.
    assert add_comment("## comments\n", LINK, "Why?") == f"## comments\n\n- {LINK} Why?\n"


def test_a_comment_of_several_lines_is_one_item():
    item = comment_item(LINK, "  First line.\r\nSecond line.\n\n\n\nAnother paragraph.  \n")
    assert item == f"- {LINK} First line.\n  Second line.\n\n  Another paragraph."


def test_the_summary_proper_is_what_is_not_comments():
    text = f"## Summary\n\nShort.\n\n## Comments\n\n- {LINK} Why?\n\n## Data\n\nLinked records.\n"
    assert without_comments(text) == "## Summary\n\nShort.\n\n## Data\n\nLinked records.\n"
    assert without_comments(f"## Comments\n\n- {LINK} Why?\n").strip() == ""
    assert without_comments(None) == ""


def test_a_rewritten_summary_keeps_the_comments_it_left_out():
    before = f"## Summary\n\nOld.\n\n## Comments\n\n- {LINK} Why?\n"
    kept, carried = keep_comments(before, "## Summary\n\nNew.\n")
    assert carried
    assert kept == f"## Summary\n\nNew.\n\n## Comments\n\n- {LINK} Why?\n"
    # One with a section of its own is taken at its word.
    own = f"## Summary\n\nNew.\n\n## Comments\n\n- {LINK} Why? (answered)\n"
    assert keep_comments(before, own) == (own, False)
    # Nothing to keep: no summary before, none with comments, or an empty section.
    assert keep_comments(None, "New.") == ("New.", False)
    assert keep_comments("## Summary\n\nOld.\n", "New.") == ("New.", False)
    assert keep_comments("## Summary\n\nOld.\n\n## Comments\n\n", "New.") == ("New.", False)


def paper(client, services, data: bytes) -> str:
    document_id = upload(client, "p.pdf", data)["imported"][0]["document"]["document_id"]
    wait_for_extraction(client, document_id)
    run_until_idle(services)  # The summary written on import is there, or is not coming.
    return document_id


def test_a_comment_is_a_reference_cited_from_the_summary(client, services, paper_one):
    document_id = paper(client, services, paper_one)
    summary = client.get(f"/api/documents/{document_id}/summary").json()["text"]

    made = client.post(
        f"/api/documents/{document_id}/comments",
        json={
            "page_number": 1,
            "quote": "Identification relies on a mobility restriction",
            "text": "Is the restriction itself\na choice of the regions?",
        },
    )
    assert made.status_code == 201, made.text
    comment = made.json()
    reference = comment["reference"]
    assert reference["status"] == "resolved"
    assert len(reference["rects"]) == 2, "the passage runs over two lines"
    assert comment["message"] is None

    after = client.get(f"/api/documents/{document_id}/summary").json()
    assert after["revision"] == comment["revision"]
    assert after["text"] == (
        f"{summary.rstrip()}\n\n## Comments\n\n"
        f"- [p. 1](source:{reference['reference_id']}) Is the restriction itself\n"
        "  a choice of the regions?\n"
    )
    # The passage is marked on the page as cited from the summary, like any other.
    listed = client.get(f"/api/references?document_id={document_id}").json()["references"]
    mine = next(item for item in listed if item["reference_id"] == reference["reference_id"])
    assert [(c["kind"], c["id"]) for c in mine["cited_by"]] == [("summary", document_id)]

    # A second comment joins the first.
    again = client.post(
        f"/api/documents/{document_id}/comments",
        json={
            "page_number": 2,
            "quote": "Table 1 reports the baseline estimates.",
            "text": "Check.",
        },
    )
    assert again.status_code == 201, again.text
    text = client.get(f"/api/documents/{document_id}/summary").json()["text"]
    assert text.endswith(
        "  a choice of the regions?\n"
        f"- [p. 2](source:{again.json()['reference']['reference_id']}) Check.\n"
    )


def test_two_comments_on_one_passage_share_its_reference(client, services, paper_one):
    document_id = paper(client, services, paper_one)
    said = {"page_number": 2, "quote": "Table 1 reports the baseline estimates."}
    first = client.post(f"/api/documents/{document_id}/comments", json={**said, "text": "One."})
    second = client.post(f"/api/documents/{document_id}/comments", json={**said, "text": "Two."})
    assert first.status_code == second.status_code == 201
    reference_id = first.json()["reference"]["reference_id"]
    assert second.json()["reference"]["reference_id"] == reference_id
    text = client.get(f"/api/documents/{document_id}/summary").json()["text"]
    assert text.endswith(
        f"- [p. 2](source:{reference_id}) One.\n- [p. 2](source:{reference_id}) Two.\n"
    )
    # Another passage of the same page is another reference.
    other = client.post(
        f"/api/documents/{document_id}/comments",
        json={"page_number": 2, "quote": "Assumption 2 requires", "text": "Three."},
    )
    assert other.json()["reference"]["reference_id"] != reference_id


def test_a_passage_that_cannot_be_located_still_takes_the_comment(client, services, paper_one):
    document_id = paper(client, services, paper_one)
    # Twice on page 2, and nothing said of which: the page is cited, and it is said.
    made = client.post(
        f"/api/documents/{document_id}/comments",
        json={
            "page_number": 2,
            "quote": "The effect is economically meaningful.",
            "text": "How large?",
        },
    )
    assert made.status_code == 201, made.text
    comment = made.json()
    assert comment["reference"]["status"] == "page_only"
    assert "rects" not in comment["reference"]
    assert "page only" in comment["message"]
    text = client.get(f"/api/documents/{document_id}/summary").json()["text"]
    assert f"- [p. 2](source:{comment['reference']['reference_id']}) How large?\n" in text


def test_a_comment_that_says_nothing_is_refused_and_leaves_nothing(client, services, paper_one):
    document_id = paper(client, services, paper_one)
    before = client.get("/api/references").json()["references"]
    refused = client.post(
        f"/api/documents/{document_id}/comments",
        json={"page_number": 1, "quote": "Identification relies", "text": "   "},
    )
    assert refused.status_code == 422, refused.text
    assert client.get("/api/references").json()["references"] == before


def test_comments_come_before_any_summary_and_are_not_one(client, services, paper_one):
    document_id = paper(client, services, paper_one)
    # As on a paper commented on before its summary was written.
    services.documents.summary_path(document_id).unlink()
    made = client.post(
        f"/api/documents/{document_id}/comments",
        json={"page_number": 1, "quote": "Identification relies", "text": "Why?"},
    )
    assert made.status_code == 201, made.text
    link = f"[p. 1](source:{made.json()['reference']['reference_id']})"
    assert services.documents.summary_text(document_id) == f"## Comments\n\n- {link} Why?\n"
    assert not services.runner._summarized(document_id)

    # The summary written afterwards, by an agent that read no comments, keeps them.
    current = client.get(f"/api/documents/{document_id}/summary").json()
    written = services.tools.write_summary(
        document_id, "## Summary\n\nWage growth falls.\n", expected_revision=current["revision"]
    )
    assert written["ok"], written
    assert "comments" in written["message"]
    text = services.documents.summary_text(document_id)
    assert text == f"## Summary\n\nWage growth falls.\n\n## Comments\n\n- {link} Why?\n"
    after = client.get(f"/api/documents/{document_id}/summary").json()
    assert written["revision"] == after["revision"]
    assert services.runner._summarized(document_id)
