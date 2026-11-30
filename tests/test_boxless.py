"""A page that does not say what size it is, and extraction that stops unexpectedly.

A page must have a ``/MediaBox``, and some do not — a cover sheet put in front
of a working paper by whoever distributes it. One such page used to stop the
whole paper from being read, and because what stopped it was not an error
extraction knew, the paper was left marked as being read for ever.
"""

from __future__ import annotations

import io
import time

import pytest
from conftest import make_pdf, upload, wait_for_extraction
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, NameObject, NumberObject

import litmark.documents
from litmark.extraction import US_LETTER, extract_pdf

COVER = [(72, 720, "A cover page with no box of its own.")]
PAPER = [(72, 720, "The paper proper begins on this page."), (72, 690, "It has two lines.")]


def with_first_box(data: bytes, box: list[int] | None) -> bytes:
    """The same PDF with its first page's ``/MediaBox`` taken away, or made this."""
    writer = PdfWriter()
    for page in PdfReader(io.BytesIO(data)).pages:
        writer.add_page(page)
    first = writer.pages[0]
    assert "/MediaBox" not in first.get("/Parent", {}), "the box must not be inherited either"
    del first[NameObject("/MediaBox")]
    if box is not None:
        first[NameObject("/MediaBox")] = ArrayObject(NumberObject(value) for value in box)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


@pytest.fixture
def boxed() -> bytes:
    return make_pdf([COVER, PAPER])


@pytest.mark.parametrize("box", [None, [0, 0, 612]], ids=["no box", "a box of three numbers"])
def test_a_page_with_no_usable_box_is_read_as_us_letter(tmp_path, boxed, box):
    whole = tmp_path / "boxed.pdf"
    whole.write_bytes(boxed)
    lacking = tmp_path / "boxless.pdf"
    lacking.write_bytes(with_first_box(boxed, box))

    expected = extract_pdf(whole)
    extraction = extract_pdf(lacking)

    cover, paper = extraction.pages
    assert (cover.width, cover.height) == (US_LETTER[2], US_LETTER[3])
    assert cover.text == "A cover page with no box of its own."
    assert cover.warnings == ["This page does not say what size it is; it is read as US Letter."]
    # The pages after it are read as they always were, and say nothing of it.
    assert paper.text == expected.pages[1].text
    assert paper.warnings == []
    assert extraction.quality == "ok"
    # The fixture's pages are US Letter, so the words are where they were: a
    # quotation on the page with no box is marked in the same place.
    for got, wanted in zip(extraction.pages, expected.pages, strict=True):
        assert [line.to_json() for line in got.lines] == [line.to_json() for line in wanted.lines]


def test_a_paper_with_a_boxless_cover_is_read_and_its_file_left_as_it_was(client, boxed):
    data = with_first_box(boxed, None)
    document_id = upload(client, "wp.pdf", data)["imported"][0]["document"]["document_id"]
    document = wait_for_extraction(client, document_id)

    assert document["extraction"]["status"] == "ok", document["extraction"]
    assert document["page_count"] == 2
    assert client.get(f"/api/documents/{document_id}/pdf").content == data
    # A passage on the page with no box can be cited, with somewhere to mark it.
    cited = client.post(
        "/api/references",
        json={"document_id": document_id, "page_number": 1, "quote": "no box of its own"},
    )
    assert cited.status_code == 201, cited.text
    assert cited.json()["status"] == "resolved"
    assert cited.json()["rects"]


def test_extraction_that_stops_on_anything_marks_the_paper_failed(client, monkeypatch, boxed):
    """Not only on what extraction knows how to fail on: here, a fault in a library under it."""
    real = litmark.documents.extract_pdf

    def broken(path):
        raise TypeError("'NoneType' object is not iterable")

    monkeypatch.setattr(litmark.documents, "extract_pdf", broken)
    document_id = upload(client, "wp.pdf", boxed)["imported"][0]["document"]["document_id"]
    document = wait_for_extraction(client, document_id)

    assert document["extraction"]["status"] == "failed"
    assert document["extraction"]["kind"] == "crashed"
    assert "TypeError: 'NoneType' object is not iterable" in document["extraction"]["error"]
    assert document["summary"]["status"] == "unavailable"
    # The paper is still there to be read, and nothing was written for its text.
    assert client.get(f"/api/documents/{document_id}/pdf").content == boxed
    assert client.get(f"/api/documents/{document_id}/pages").status_code != 200

    # Once what stopped it is put right, extracting again reads the same file.
    monkeypatch.setattr(litmark.documents, "extract_pdf", real)
    assert client.post(f"/api/documents/{document_id}/extract").status_code == 200
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        document = client.get(f"/api/documents/{document_id}").json()
        if document["extraction"]["status"] == "ok":
            break
        time.sleep(0.05)
    assert document["extraction"]["status"] == "ok", document["extraction"]
    assert document["extraction"]["error"] is None
    assert client.get(f"/api/documents/{document_id}/pdf").content == boxed

