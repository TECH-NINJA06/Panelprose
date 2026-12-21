from __future__ import annotations

import zipfile
from pathlib import Path

import pytest
from hypothesis import given, strategies as st

from panelprose.db import apply_migrations, connect
from panelprose.ingest import (
    ArchiveSecurityError,
    build_canonical_chapter,
    build_shadow_string,
    validate_epub_archive,
)
from panelprose.models import verify_span_coverage
from panelprose.offsets import to_utf16_block
from panelprose.rules import run_deterministic_rules

SAFE_UNICODE = st.text(
    alphabet=st.characters(blacklist_categories=("Cs",)),
    min_size=0,
    max_size=300,
)


@given(SAFE_UNICODE)
def test_shadow_string_preserves_exact_codepoint_length(text: str) -> None:
    shadow = build_shadow_string(text)
    assert len(shadow) == len(text)


@given(st.lists(SAFE_UNICODE, min_size=1, max_size=12))
def test_rules_always_preserve_canonical_text_integrity(paragraphs: list[str]) -> None:
    chapter = build_canonical_chapter(
        ordinal=0,
        title="Property Chapter",
        raw_items=[(p, False, False, False) for p in paragraphs],
    )
    annotated = run_deterministic_rules(chapter.blocks)

    assert len(annotated) == len(chapter.blocks)
    for raw_blk, ann_blk in zip(chapter.blocks, annotated, strict=True):
        verify_span_coverage(ann_blk.text, ann_blk.spans)
        reconstructed = "".join(ann_blk.text[s.start : s.end] for s in ann_blk.spans)
        assert reconstructed == raw_blk.text
        assert chapter.canonical_text[raw_blk.start : raw_blk.end] == raw_blk.text


def test_mixed_speech_narration_and_rung1_attribution() -> None:
    chapter = build_canonical_chapter(
        ordinal=0,
        title="Test",
        raw_items=[('“Run,” Mara said. “Now.”', False, False, False)],
    )
    annotated = run_deterministic_rules(chapter.blocks, known_aliases={"mara": {7}})
    blk = annotated[0]

    assert blk.layout == "exchange"
    assert [(s.type, blk.text[s.start : s.end], s.speaker) for s in blk.spans] == [
        ("speech", "“Run,”", 7),
        ("narration", " Mara said. ", None),
        ("speech", "“Now.”", 7),
    ]


def test_multi_paragraph_quote_continuation_and_typo_containment() -> None:
    chapter = build_canonical_chapter(
        ordinal=0,
        title="Multi-Para",
        raw_items=[
            ('“First paragraph never closes.', False, False, False),
            ('“Second paragraph closes.” Mara sighed.', False, False, False),
            ('“Typo missing end quote.', False, False, False),
            ('Normal narration does not get swallowed.', False, False, False),
        ],
    )
    annotated = run_deterministic_rules(chapter.blocks, known_aliases={"mara": {7}})

    assert annotated[0].spans[0].type == "speech"
    assert annotated[1].spans[0].type == "speech"
    assert annotated[1].spans[0].continues_previous is True
    assert annotated[1].spans[0].speaker == 7
    assert annotated[3].spans[0].type == "narration"
    assert annotated[3].layout == "prose"


def test_utf16_offset_conversion_with_emoji_and_rare_cjk() -> None:
    # '🔥' (U+1F525) and '𠀀' (U+20000) each occupy 2 UTF-16 code units
    line = '“🔥𠀀 Go!” Mara said.'
    chapter = build_canonical_chapter(0, "Unicode", [(line, False, False, False)])
    ann = run_deterministic_rules(chapter.blocks)[0]
    payload = to_utf16_block(ann)

    raw_u16 = line.encode("utf-16-le")
    rebuilt = ""
    for sp in payload["spans"]:
        chunk = raw_u16[sp["start"] * 2 : sp["end"] * 2].decode("utf-16-le")
        rebuilt += chunk
    assert rebuilt == line
    # Speech span "“🔥𠀀 Go!”" has 8 Python code points, 10 UTF-16 code units
    assert payload["spans"][0]["start"] == 0
    assert payload["spans"][0]["end"] == 10


def test_epub_rejects_path_traversal(tmp_path: Path) -> None:
    bad_epub = tmp_path / "evil.epub"
    with zipfile.ZipFile(bad_epub, "w") as zf:
        zf.writestr("../escape.txt", "nope")

    with zipfile.ZipFile(bad_epub, "r") as zf:
        with pytest.raises(ArchiveSecurityError):
            validate_epub_archive(zf)


def test_same_as_foreign_key_constraint(tmp_path: Path) -> None:
    conn = connect(tmp_path / "test.db")
    apply_migrations(conn)
    conn.execute(
        "INSERT INTO novel (id, title, source_format, source_sha256) VALUES (1, 'N', 'txt', 'abc')"
    )
    conn.execute(
        "INSERT INTO chapter (id, novel_id, ordinal, canonical_text, text_sha256, normaliser_version) "
        "VALUES (1, 1, 0, 'Hi', 'def', 1)"
    )
    conn.execute(
        "INSERT INTO block (id, chapter_id, ordinal, start, end) VALUES (1, 1, 0, 0, 2)"
    )
    conn.execute("INSERT INTO character (id, novel_id, hue_slot, initials) VALUES (1, 1, 0, 'WD')")

    # same_as pointing to itself must fail CHECK
    with pytest.raises(Exception):
        conn.execute(
            "INSERT INTO character_fact (character_id, kind, value, target_character_id, known_at, evidence_block, evidence_text, source) "
            "VALUES (1, 'same_as', 'self', 1, 0, 1, 'Hi', 'rule')"
        )
