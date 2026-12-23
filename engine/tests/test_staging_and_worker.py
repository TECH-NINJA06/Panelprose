from __future__ import annotations

import time
from itertools import pairwise
from pathlib import Path

from fastapi.testclient import TestClient

from panelprose.api import create_app
from panelprose.db import apply_migrations, connect
from panelprose.ingest import ingest_txt
from panelprose.memory import cast_at, make_position
from panelprose.models import RawBlock, verify_span_coverage
from panelprose.rules import run_deterministic_rules
from panelprose.service import import_novel_file
from panelprose.staging import (
    MAX_BEATS,
    MIN_BEAT_GAP,
    rule_beat_ordinals,
    rule_scenes,
    stage_rules_only,
)
from panelprose.worker import compile_and_patch_chapter

LONG = (
    "The harbour lay quiet under a low sky while the ferrymen counted their coins and argued "
    "about the price of rope, the tide tables, the weather, and whether the new lamps on the "
    "pier were worth the oil they burned every single night of the long cold season."
)


def _raw(texts: list[str]) -> list[RawBlock]:
    blocks, cursor = [], 0
    for i, t in enumerate(texts):
        blocks.append(RawBlock(ordinal=i, start=cursor, end=cursor + len(t), text=t))
        cursor += len(t) + 1
    return blocks


def test_letters_are_relabelled_without_touching_text() -> None:
    texts = [LONG, "Dear Mara, burn this before dawn and tell no one where I went.", LONG]
    staged = stage_rules_only(run_deterministic_rules(_raw(texts)))
    letter = staged[1]
    assert letter.layout == "letter"
    assert [s.type for s in letter.spans] == ["document"]
    verify_span_coverage(letter.text, letter.spans)
    assert letter.text == texts[1]


def test_rule_beats_are_short_isolated_capped_and_spaced() -> None:
    texts = []
    for i in range(40):
        texts.append("He was gone." if i % 5 == 4 else LONG)
    blocks = run_deterministic_rules(_raw(texts))
    beats = sorted(rule_beat_ordinals(blocks))
    assert 1 <= len(beats) <= MAX_BEATS
    assert all(b - a >= MIN_BEAT_GAP for a, b in pairwise(beats))
    assert all(texts[b] == "He was gone." for b in beats)

    # Headings and dialogue never become beats
    heading = RawBlock(ordinal=0, start=0, end=9, text="Chapter 1", is_heading=True)
    assert rule_beat_ordinals(run_deterministic_rules([heading])) == set()


def test_rule_scene_moods_split_at_scene_cuts() -> None:
    mystery = "Fog and mist hid the strange symbol; a masked stranger whispered a secret in the shadows."
    action = "Blades clashed. He dodged, lunged, and struck; another shot fired as the blast smashed the crates."
    texts = [mystery, mystery, "***", action, action]
    scenes = rule_scenes(run_deterministic_rules(_raw(texts)))
    assert [(s.first_block, s.last_block, s.mood) for s in scenes] == [
        (0, 1, "mystery"),
        (3, 4, "action"),
    ]
    plain = rule_scenes(run_deterministic_rules(_raw([LONG])))
    assert plain[0].mood == "neutral"


def test_txt_import_splits_chapters_and_reads_front_matter(tmp_path: Path) -> None:
    src = tmp_path / "book.txt"
    src.write_text(
        "The Fog at Pier Nine\n\nby A. Writer\n\n"
        "Chapter 1: Lamps\n\nThe lamps were lit.\n\n“Late again,” Mara said.\n\n"
        "Chapter 2: Rope\n\nThe rope was cut.\n",
        encoding="utf-8",
    )
    novel = ingest_txt(src)
    assert novel.title == "The Fog at Pier Nine"
    assert novel.author == "A. Writer"
    assert [c.title for c in novel.chapters] == ["Chapter 1: Lamps", "Chapter 2: Rope"]
    first = novel.chapters[0]
    assert first.blocks[0].is_heading and first.blocks[0].text == "Chapter 1: Lamps"
    assert not first.blocks[1].is_heading
    for ch in novel.chapters:
        assert "\n".join(b.text for b in ch.blocks) == ch.canonical_text


def test_explicit_reveal_joins_characters_only_from_the_reveal_line(tmp_path: Path) -> None:
    conn = connect(tmp_path / "reveal.db")
    apply_migrations(conn)
    src = tmp_path / "reveal.txt"
    src.write_text(
        "Chapter 1\n\n“Stay back,” Grayhook said.\n\n“Make me,” Iven said.\n\n"
        "Chapter 2\n\nThe mask fell away.\n\nGrayhook was none other than Iven.\n",
        encoding="utf-8",
    )
    novel_id = import_novel_file(conn, src, "reveal.txt")["id"]
    compile_and_patch_chapter(conn, novel_id=novel_id, ordinal=0)
    compile_and_patch_chapter(conn, novel_id=novel_id, ordinal=1)

    before = cast_at(conn, novel_id, make_position(1, 1))
    after = cast_at(conn, novel_id, make_position(1, 2))
    assert len(before) == 2 and all(not m.reveals for m in before)
    assert len(after) == 1
    assert after[0].reveals[0].evidence_text == "Grayhook was none other than Iven"
    conn.close()


def test_background_worker_enriches_and_status_reports_it(tmp_path: Path) -> None:
    app = create_app(tmp_path / "worker.db", start_worker=True, local_only=True)
    with TestClient(app) as client:
        status = client.get("/status").json()
        assert status["worker_running"] is True
        assert status["local_only"] is True
        assert all(p["locality"] != "cloud" for p in status["providers"])

        body = "Chapter 1\n\n“Hold the line,” Mara said.\n\nThe fog thickened.\n"
        nid = client.post(
            "/novels", files={"file": ("w.txt", body.encode("utf-8"), "text/plain")}
        ).json()["id"]
        client.get(f"/novels/{nid}/chapters/0")

        deadline = time.time() + 10
        members: list = []
        while time.time() < deadline:
            members = client.get(f"/novels/{nid}/cast", params={"at": 99_999}).json()["members"]
            if members and client.get("/status").json()["queued_jobs"] == 0:
                break
            time.sleep(0.1)
        assert [m["display_name"] for m in members] == ["Mara"]

        assert client.put("/settings", json={"local_only": False}).json()["local_only"] is False
