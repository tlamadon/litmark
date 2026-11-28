"""`litmark serve` makes a project of a missing or empty directory, and of
nothing else — so `uvx litmark serve ~/research` is the whole of starting."""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from litmark.cli import _create_if_new, main
from litmark.workspace import Workspace


def test_a_missing_directory_becomes_a_project(tmp_path: Path) -> None:
    root = tmp_path / "research"
    assert _create_if_new(root)
    assert Workspace(root).exists()
    if shutil.which("git"):
        assert (root / ".git").is_dir()


def test_an_empty_directory_becomes_a_project(tmp_path: Path) -> None:
    assert _create_if_new(tmp_path)
    assert Workspace(tmp_path).exists()


def test_a_directory_with_files_is_left_alone(tmp_path: Path) -> None:
    (tmp_path / "thesis.pdf").write_bytes(b"%PDF-")
    assert not _create_if_new(tmp_path)
    assert sorted(p.name for p in tmp_path.iterdir()) == ["thesis.pdf"]


def test_an_existing_project_is_opened_not_recreated(tmp_path: Path) -> None:
    Workspace.initialize(tmp_path)
    before = (tmp_path / "project.toml").read_text()
    assert not _create_if_new(tmp_path)
    assert (tmp_path / "project.toml").read_text() == before


def test_a_bucket_in_the_environment_is_written_into_the_project(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LITMARK_S3_BUCKET", "papers")
    root = tmp_path / "research"
    assert _create_if_new(root)
    assert 'bucket = "papers"' in (root / "project.toml").read_text()


def test_serving_a_directory_with_other_files_still_refuses(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (tmp_path / "notes.txt").write_text("mine")
    assert main(["serve", str(tmp_path)]) == 1
    assert "not a Litmark project" in capsys.readouterr().err
