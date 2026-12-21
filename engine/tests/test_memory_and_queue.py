from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from panelprose.api import create_app
from panelprose.attribution.providers import (
    FallbackProviderChain,
    ProviderRequest,
    ProviderResult,
)
from panelprose.attribution.schemas import ModelPassOutput, QuoteAnswer
from panelprose.corrections import reattach_corrections_for_novel, save_correction
from panelprose.db import apply_migrations, connect
from panelprose.ingest import build_canonical_chapter
from panelprose.memory import add_fact, cast_at, create_character, make_position
from panelprose.queue import claim_next_job, complete_job, schedule_lookahead
from panelprose.worker import EventBroker, compile_and_patch_chapter


def _seed_novel_with_chapters(conn, chapters_texts: list[list[str]]) -> tuple[int, list[int], dict[tuple[int, int], int]]:
    cur = conn.execute(
        "INSERT INTO novel (title, author, source_format, source_sha256) VALUES ('Test', 'A', 'txt', ?)",
        (f"sha-{len(chapters_texts)}-{hash(tuple(chapters_texts[0]))}",),
    )
    novel_id = int(cur.lastrowid)
    ch_ids: list[int] = []
    blk_ids: dict[tuple[int, int], int] = {}

    for ch_ord, paras in enumerate(chapters_texts):
        parsed = build_canonical_chapter(
            ch_ord,
            f"Ch {ch_ord}",
            [(p, False, False, False) for p in paras],
        )
        c_cur = conn.execute(
            """
            INSERT INTO chapter (novel_id, ordinal, title, canonical_text, text_sha256, normaliser_version)
            VALUES (?, ?, ?, ?, ?, 1)
            """,
            (novel_id, ch_ord, parsed.title, parsed.canonical_text, parsed.text_sha256),
        )
        ch_id = int(c_cur.lastrowid)
        ch_ids.append(ch_id)
        for b in parsed.blocks:
            b_cur = conn.execute(
                "INSERT INTO block (chapter_id, ordinal, start, end) VALUES (?, ?, ?, ?)",
                (ch_id, b.ordinal, b.start, b.end),
            )
            blk_ids[(ch_ord, b.ordinal)] = int(b_cur.lastrowid)

    conn.execute("INSERT INTO progress (novel_id, position, furthest_finished) VALUES (?, 0, 0)", (novel_id,))
    conn.commit()
    return novel_id, ch_ids, blk_ids


def test_cast_endpoint_zero_spoiler_leaks_and_transitive_reveals(tmp_path: Path) -> None:
    db_path = tmp_path / "leak.db"
    conn = connect(db_path)
    apply_migrations(conn)
    novel_id, _, blk_ids = _seed_novel_with_chapters(
        conn,
        [
            ['"Stand back," the Warden said.'],       # Ch 0
            ['"My brother left," Mara sighed.'],       # Ch 1
            ["Iven stepped out of the carriage."],     # Ch 2
            ["The mask fell. The Warden was Iven."],   # Ch 3 (reveal A -> B)
            ["Iven was actually Prince Solon."],       # Ch 4 (reveal B -> C)
        ],
    )
    warden = create_character(
        conn, novel_id=novel_id, name="Warden",
        known_at=make_position(0, 0), evidence_block=blk_ids[(0, 0)],
        evidence_text='"Stand back," the Warden said.', source="rule",
    )
    iven = create_character(
        conn, novel_id=novel_id, name="Iven",
        known_at=make_position(2, 0), evidence_block=blk_ids[(2, 0)],
        evidence_text="Iven stepped out of the carriage.", source="rule",
    )
    solon = create_character(
        conn, novel_id=novel_id, name="Prince Solon",
        known_at=make_position(4, 0), evidence_block=blk_ids[(4, 0)],
        evidence_text="Iven was actually Prince Solon.", source="model",
    )
    # Reveals stored in DB before reader reaches Ch 3 / Ch 4
    add_fact(
        conn, character_id=warden, kind="same_as", value="Warden is Iven",
        target_character_id=iven, known_at=make_position(3, 0),
        evidence_block=blk_ids[(3, 0)], evidence_text="The mask fell. The Warden was Iven.",
        source="model",
    )
    add_fact(
        conn, character_id=iven, kind="same_as", value="Iven is Prince Solon",
        target_character_id=solon, known_at=make_position(4, 0),
        evidence_block=blk_ids[(4, 0)], evidence_text="Iven was actually Prince Solon.",
        source="model",
    )
    warden_hue = cast_at(conn, novel_id, make_position(0, 0))[0].hue_slot
    conn.commit()
    conn.close()

    client = TestClient(create_app(db_path))

    # At Ch 0: ONLY Warden; zero mention of Iven or Solon anywhere in raw JSON
    r0 = client.get(f"/novels/{novel_id}/cast", params={"at": make_position(0, 0)})
    assert r0.status_code == 200
    raw0 = json.dumps(r0.json())
    assert "Warden" in raw0
    assert "Iven" not in raw0
    assert "Solon" not in raw0
    assert len(r0.json()["members"]) == 1

    # At Ch 2: Warden and Iven separate; Solon invisible; zero reveals
    r2 = client.get(f"/novels/{novel_id}/cast", params={"at": make_position(2, 0)})
    assert len(r2.json()["members"]) == 2
    assert "Solon" not in json.dumps(r2.json())
    assert all(len(m["reveals"]) == 0 for m in r2.json()["members"])

    # At Ch 3: Warden + Iven merged with Warden's stable hue slot; Solon still hidden
    r3 = client.get(f"/novels/{novel_id}/cast", params={"at": make_position(3, 0)})
    assert len(r3.json()["members"]) == 1
    m3 = r3.json()["members"][0]
    assert m3["display_name"] == "Iven"
    assert "Warden" in m3["aliases"]
    assert m3["hue_slot"] == warden_hue
    assert len(m3["reveals"]) == 1
    assert "Solon" not in json.dumps(r3.json())

    # At Ch 4: Transitive chain merges Warden + Iven + Prince Solon
    r4 = client.get(f"/novels/{novel_id}/cast", params={"at": make_position(4, 0)})
    assert len(r4.json()["members"]) == 1
    m4 = r4.json()["members"][0]
    assert m4["display_name"] == "Prince Solon"
    assert set(m4["aliases"]) == {"Warden", "Iven"}
    assert m4["hue_slot"] == warden_hue
    assert len(m4["reveals"]) == 2


def test_correction_endpoint_and_reimport_survival(tmp_path: Path) -> None:
    db_path = tmp_path / "corr.db"
    client = TestClient(create_app(db_path))

    original = (
        "The lantern swung gently.\n\n"
        '"Who knocked?"\n\n'
        "Rain hammered the shutters."
    ).encode("utf-8")
    novel_id = client.post("/novels", files={"file": ("c.txt", original, "text/plain")}).json()["id"]
    ch = client.get(f"/novels/{novel_id}/chapters/0").json()
    q_blk = ch["blocks"][1]

    # Put a user speaker correction on '"Who knocked?"'
    put_res = client.put(
        f"/novels/{novel_id}/corrections",
        json={
            "chapter_id": ch["chapter_id"],
            "block_id": q_blk["block_id"],
            "utf16_start": 0,
            "utf16_end": len(q_blk["text"]),
            "field": "speaker",
            "value": "Mara",
        },
    )
    assert put_res.status_code == 200
    body = put_res.json()
    assert body["correction"]["status"] == "attached"
    assert body["patch"]["base"] == 1
    assert body["patch"]["version"] == 2
    assert body["patch"]["changed_blocks"][0]["spans"][0]["explicit_name"] == "Mara"
    assert body["patch"]["changed_blocks"][0]["spans"][0]["source"] == "user"

    # Simulate a re-import where 2 extra paragraphs were prepended (shifts block ordinals!)
    conn = connect(db_path)
    shifted = build_canonical_chapter(
        0, "c",
        [
            ("New prologue line one.", False, False, False),
            ("New prologue line two.", False, False, False),
            ("The lantern swung gently.", False, False, False),
            ('"Who knocked?"', False, False, False),
            ("Rain hammered the shutters.", False, False, False),
        ],
    )
    with conn:
        conn.execute(
            "UPDATE chapter SET canonical_text = ?, text_sha256 = ? WHERE id = ?",
            (shifted.canonical_text, shifted.text_sha256, ch["chapter_id"]),
        )
        conn.execute("DELETE FROM block WHERE chapter_id = ?", (ch["chapter_id"],))
        for b in shifted.blocks:
            conn.execute(
                "INSERT INTO block (chapter_id, ordinal, start, end) VALUES (?, ?, ?, ?)",
                (ch["chapter_id"], b.ordinal, b.start, b.end),
            )

    stats = reattach_corrections_for_novel(conn, novel_id)
    assert stats == {"attached": 1, "orphaned": 0}

    # Add an ambiguous correction with repeated text -> must become orphaned
    save_correction(
        conn, novel_id=novel_id, field="speaker", value="Orsk",
        exact="line", prefix="", suffix="", status="attached",
    )
    stats2 = reattach_corrections_for_novel(conn, novel_id)
    assert stats2["orphaned"] == 1

    # Recompile shifted chapter: Mara correction lands on block ordinal 3
    res = compile_and_patch_chapter(conn, novel_id=novel_id, ordinal=0, force_recompile=True)
    assert res.patch is not None
    shifted_doc = json.loads(
        conn.execute("SELECT doc_json FROM compiled_chapter WHERE chapter_id = ?", (ch["chapter_id"],)).fetchone()["doc_json"]
    )
    assert shifted_doc["blocks"][3]["spans"][0]["explicit_name"] == "Mara"
    assert shifted_doc["blocks"][3]["spans"][0]["source"] == "user"
    conn.close()


def test_job_queue_ordering_jump_cancellation_and_lease_recovery(tmp_path: Path) -> None:
    conn = connect(tmp_path / "queue.db")
    apply_migrations(conn)

    # Schedule lookahead starting at Ch 0 (enqueues 0, 1, 2)
    schedule_lookahead(conn, novel_id=1, current_ordinal=0, total_chapters=60)
    j0 = claim_next_job(conn, lease_seconds=30)
    assert j0 is not None and j0.payload["ordinal"] == 0
    # Strict per-novel ordering: Ch 1 cannot start while Ch 0 is running
    assert claim_next_job(conn, lease_seconds=30) is None
    complete_job(conn, j0.id)

    # Jump to Ch 50 while 1 and 2 are queued -> cancels 1 and 2, queues 50, 51, 52
    schedule_lookahead(conn, novel_id=1, current_ordinal=50, total_chapters=60)
    cancelled = conn.execute(
        "SELECT dedupe_key FROM job WHERE state = 'cancelled' ORDER BY dedupe_key"
    ).fetchall()
    assert [r["dedupe_key"] for r in cancelled] == ["enrich:1:1", "enrich:1:2"]

    j50 = claim_next_job(conn, lease_seconds=30)
    assert j50 is not None and j50.payload["ordinal"] == 50
    assert j50.attempts == 1

    # Simulate worker crash: expire lease into the past
    with conn:
        conn.execute("UPDATE job SET lease_until = datetime('now', '-5 minutes') WHERE id = ?", (j50.id,))

    # Next claim recovers j50 cleanly with attempts == 2
    j50_retry = claim_next_job(conn, lease_seconds=30)
    assert j50_retry is not None and j50_retry.id == j50.id
    assert j50_retry.attempts == 2
    complete_job(conn, j50_retry.id)
    conn.close()


def test_cache_key_skips_redundant_model_calls_and_emits_patch(tmp_path: Path) -> None:
    class CountingStub:
        name = "stub"
        locality = "local"

        def __init__(self) -> None:
            self.calls = 0

        def complete(self, req: ProviderRequest) -> ProviderResult:
            self.calls += 1
            return ProviderResult(
                output=ModelPassOutput(
                    quotes=[QuoteAnswer(q=1, speaker="new", cue="explicit", new_name="Mara")],
                    scenes=[],
                    beats=[],
                ),
                provider_name="stub",
                model=req.model,
                locality="local",
                input_tokens=100,
                output_tokens=40,
                latency_ms=5,
            )

    conn = connect(tmp_path / "cache.db")
    apply_migrations(conn)
    novel_id, _, _ = _seed_novel_with_chapters(conn, [['Mara glanced up. "Run."']])
    stub = CountingStub()
    chain = FallbackProviderChain([stub], base_backoff_s=0.0)
    broker = EventBroker()
    sub = broker.subscribe(novel_id)

    res1 = compile_and_patch_chapter(conn, novel_id=novel_id, ordinal=0, provider_chain=chain, broker=broker)
    assert res1.skipped_cached is False
    assert stub.calls == 1
    assert res1.patch is not None and res1.patch["version"] == 1
    evt = sub.get_nowait()
    assert evt["type"] == "chapter_patch"

    # Second run with identical text, prompt, model, and registry skips model call
    res2 = compile_and_patch_chapter(conn, novel_id=novel_id, ordinal=0, provider_chain=chain, broker=broker)
    assert res2.skipped_cached is True
    assert stub.calls == 1
    conn.close()
