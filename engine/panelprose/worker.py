from __future__ import annotations

import hashlib
import json
import queue as stdlib_queue
import re
import sqlite3
import threading
from dataclasses import dataclass

from .ask import index_novel_blocks
from .attribution.ladder import (
    DEFAULT_RUNG3_MODEL,
    DEFAULT_RUNG4_MODEL,
    PROMPT_VERSION,
    run_attribution_ladder,
)
from .attribution.providers import FallbackProviderChain
from .corrections import apply_corrections_to_blocks
from .memory import (
    add_fact,
    build_candidates_at,
    cast_at,
    create_character,
    make_position,
    registry_hash_at,
)
from .models import RawBlock
from .offsets import to_utf16_block
from .queue import JobRow, claim_next_job, complete_job, fail_job
from .rules import run_deterministic_rules
from .service import compute_display_breaks, scenes_to_json
from .staging import (
    STAGING_VERSION,
    apply_beats,
    rule_beat_ordinals,
    rule_scenes,
    stage_letters,
)

SCHEMA_VERSION = "v2.1"


class EventBroker:
    """Thread-safe in-process pub/sub for local Server-Sent Events."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[int, list[stdlib_queue.Queue[dict]]] = {}

    def subscribe(self, novel_id: int) -> stdlib_queue.Queue[dict]:
        q: stdlib_queue.Queue[dict] = stdlib_queue.Queue(maxsize=64)
        with self._lock:
            self._subs.setdefault(novel_id, []).append(q)
        return q

    def unsubscribe(self, novel_id: int, q: stdlib_queue.Queue[dict]) -> None:
        with self._lock:
            lst = self._subs.get(novel_id)
            if lst and q in lst:
                lst.remove(q)

    def publish(self, novel_id: int, event: dict) -> None:
        with self._lock:
            targets = list(self._subs.get(novel_id, ()))
        for q in targets:
            try:
                q.put_nowait(event)
            except stdlib_queue.Full:
                pass


@dataclass(frozen=True)
class EnrichResult:
    skipped_cached: bool
    enrichment_tier: str
    patch: dict | None


def _seed_names_from_prior_chapters_rules_only(
    conn: sqlite3.Connection,
    novel_id: int,
    up_to_ordinal: int,
) -> None:
    """On a jump to chapter N, scan earlier chapters with Rung 0–1 rules to seed known names without calling a model."""
    prior_chapters = conn.execute(
        """
        SELECT id, ordinal, canonical_text
        FROM chapter
        WHERE novel_id = ? AND ordinal < ?
        ORDER BY ordinal ASC
        """,
        (novel_id, up_to_ordinal),
    ).fetchall()

    existing_names = {
        str(r["value"]).casefold()
        for r in conn.execute(
            """
            SELECT f.value FROM character_fact f
            JOIN character c ON c.id = f.character_id
            WHERE c.novel_id = ? AND f.kind IN ('name', 'alias')
            """,
            (novel_id,),
        ).fetchall()
    }

    for ch in prior_chapters:
        ch_id = int(ch["id"])
        ch_ord = int(ch["ordinal"])
        canonical = str(ch["canonical_text"])
        blk_rows = conn.execute(
            "SELECT id, ordinal, start, end, is_italic, is_heading, is_hr FROM block WHERE chapter_id = ? ORDER BY ordinal ASC",
            (ch_id,),
        ).fetchall()
        raw_blocks = [
            RawBlock(
                ordinal=int(r["ordinal"]),
                start=int(r["start"]),
                end=int(r["end"]),
                text=canonical[int(r["start"]) : int(r["end"])],
                is_italic=bool(r["is_italic"]),
                is_heading=bool(r["is_heading"]),
                is_hr=bool(r["is_hr"]),
            )
            for r in blk_rows
        ]
        blk_id_by_ord = {int(r["ordinal"]): int(r["id"]) for r in blk_rows}

        for ann in run_deterministic_rules(raw_blocks):
            for sp in ann.spans:
                if sp.type == "speech" and sp.explicit_name:
                    key = sp.explicit_name.casefold()
                    if key in existing_names:
                        continue
                    create_character(
                        conn,
                        novel_id=novel_id,
                        name=sp.explicit_name,
                        known_at=make_position(ch_ord, ann.ordinal),
                        evidence_block=blk_id_by_ord[ann.ordinal],
                        evidence_text=ann.text,
                        source="rule",
                    )
                    existing_names.add(key)


def _persist_new_character_names(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    chapter_ordinal: int,
    block_id_by_ord: dict[int, int],
    block_text_by_ord: dict[int, str],
    discovered: list[tuple[int, str, str]],  # (block_ordinal, verbatim_name, source)
) -> None:
    if not discovered:
        return

    existing_cf = {
        str(r["value"]).casefold()
        for r in conn.execute(
            """
            SELECT f.value FROM character_fact f
            JOIN character c ON c.id = f.character_id
            WHERE c.novel_id = ? AND f.kind IN ('name', 'alias')
            """,
            (novel_id,),
        ).fetchall()
    }
    for blk_ord, name, src in discovered:
        clean = name.strip()
        if not clean or clean.casefold() in existing_cf:
            continue
        blk_id = block_id_by_ord.get(blk_ord)
        blk_text = block_text_by_ord.get(blk_ord, "")
        if blk_id is None or not blk_text:
            continue
        create_character(
            conn,
            novel_id=novel_id,
            name=clean,
            known_at=make_position(chapter_ordinal, blk_ord),
            evidence_block=blk_id,
            evidence_text=blk_text,
            source=src,
        )
        existing_cf.add(clean.casefold())


_REVEAL_RE = re.compile(
    r"\b([A-Z][\w'\-]+(?:\s+[A-Z][\w'\-]+)?)\s+(?:was|is|had been)\s+"
    r"(?:none other than|really|actually|secretly|in truth|in fact)\s+"
    r"([A-Z][\w'\-]+(?:\s+[A-Z][\w'\-]+)?)"
)


def _persist_rule_reveals(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    chapter_ordinal: int,
    block_id_by_ord: dict[int, int],
    block_text_by_ord: dict[int, str],
) -> None:
    """Join two known characters only on explicit reveal phrasing ("X was none other than Y").

    Both names must already be known at the reveal line; anything weaker stays unjoined,
    because a missed join is untidy but a false one spoils the book.
    """
    for blk_ord in sorted(block_text_by_ord):
        text = block_text_by_ord[blk_ord]
        for m in _REVEAL_RE.finditer(text):
            pos = make_position(chapter_ordinal, blk_ord)
            ids = []
            for name in (m.group(1), m.group(2)):
                row = conn.execute(
                    """
                    SELECT f.character_id FROM character_fact f
                    JOIN character c ON c.id = f.character_id
                    WHERE c.novel_id = ? AND f.kind IN ('name', 'alias')
                      AND f.value = ? COLLATE NOCASE AND f.known_at <= ?
                    ORDER BY f.known_at ASC LIMIT 1
                    """,
                    (novel_id, name.strip(), pos),
                ).fetchone()
                ids.append(int(row["character_id"]) if row else None)
            src, dst = ids
            if src is None or dst is None or src == dst:
                continue
            exists = conn.execute(
                """
                SELECT 1 FROM character_fact
                WHERE kind = 'same_as' AND (
                    (character_id = ? AND target_character_id = ?)
                    OR (character_id = ? AND target_character_id = ?)
                )
                """,
                (src, dst, dst, src),
            ).fetchone()
            if exists:
                continue
            add_fact(
                conn,
                character_id=src,
                kind="same_as",
                value=m.group(2).strip(),
                known_at=pos,
                evidence_block=block_id_by_ord[blk_ord],
                evidence_text=m.group(0),
                source="rule",
                target_character_id=dst,
            )


def compile_and_patch_chapter(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    ordinal: int,
    provider_chain: FallbackProviderChain | None = None,
    rung3_model: str = DEFAULT_RUNG3_MODEL,
    rung4_model: str = DEFAULT_RUNG4_MODEL,
    broker: EventBroker | None = None,
    force_recompile: bool = False,
) -> EnrichResult:
    ch_row = conn.execute(
        """
        SELECT id, ordinal, title, canonical_text, text_sha256
        FROM chapter WHERE novel_id = ? AND ordinal = ?
        """,
        (novel_id, ordinal),
    ).fetchone()
    if ch_row is None:
        raise KeyError(f"Chapter {ordinal} not found for novel {novel_id}")

    chapter_id = int(ch_row["id"])
    canonical = str(ch_row["canonical_text"])
    text_sha = str(ch_row["text_sha256"])

    # Determine whether earlier chapters have completed an 'ok' annotation run
    provisional = False
    if ordinal > 0:
        prev_ok = conn.execute(
            """
            SELECT ar.id FROM annotation_run ar
            JOIN chapter c ON c.id = ar.chapter_id
            WHERE c.novel_id = ? AND c.ordinal = ? AND ar.status = 'ok'
            LIMIT 1
            """,
            (novel_id, ordinal - 1),
        ).fetchone()
        if prev_ok is None:
            provisional = True
            with conn:
                _seed_names_from_prior_chapters_rules_only(conn, novel_id, ordinal)

    prior_end_pos = make_position(ordinal - 1, 99_999) if ordinal > 0 else -1
    reg_hash = registry_hash_at(conn, novel_id, max(0, prior_end_pos)) if ordinal > 0 else "empty"
    model_key = rung3_model if provider_chain is not None else "rules-only"
    prompt_key = f"{PROMPT_VERSION}:{SCHEMA_VERSION}"

    # Cache-key check: skip model call if identical text + prompt + model + registry already ran
    if not force_recompile and provider_chain is not None:
        existing_ok = conn.execute(
            """
            SELECT id, status FROM annotation_run
            WHERE chapter_id = ? AND model = ? AND prompt_version = ? AND registry_hash = ?
              AND status IN ('ok', 'provisional')
            ORDER BY id DESC LIMIT 1
            """,
            (chapter_id, model_key, prompt_key, reg_hash),
        ).fetchone()
        if existing_ok is not None:
            return EnrichResult(
                skipped_cached=True,
                enrichment_tier=str(existing_ok["status"]),
                patch=None,
            )

    blk_rows = conn.execute(
        """
        SELECT id, ordinal, start, end, is_italic, is_heading, is_hr
        FROM block WHERE chapter_id = ? ORDER BY ordinal ASC
        """,
        (chapter_id,),
    ).fetchall()
    raw_blocks = [
        RawBlock(
            ordinal=int(r["ordinal"]),
            start=int(r["start"]),
            end=int(r["end"]),
            text=canonical[int(r["start"]) : int(r["end"])],
            is_italic=bool(r["is_italic"]),
            is_heading=bool(r["is_heading"]),
            is_hr=bool(r["is_hr"]),
        )
        for r in blk_rows
    ]
    block_ranges = [(int(r["ordinal"]), int(r["start"]), int(r["end"])) for r in blk_rows]
    block_id_by_ord = {int(r["ordinal"]): int(r["id"]) for r in blk_rows}
    block_text_by_ord = {b.ordinal: b.text for b in raw_blocks}

    candidates = (
        build_candidates_at(conn, novel_id, max(0, prior_end_pos), canonical)
        if ordinal > 0
        else []
    )
    report = run_attribution_ladder(
        raw_blocks,
        candidates=candidates,
        provider_chain=provider_chain,
        rung3_model=rung3_model,
        rung4_model=rung4_model,
    )

    # Persist discovered names (Rung 1 explicit names + verified model 'new' names)
    discovered: list[tuple[int, str, str]] = []
    for blk in report.blocks:
        for sp in blk.spans:
            if sp.type == "speech" and sp.source == "rule" and sp.explicit_name:
                discovered.append((blk.ordinal, sp.explicit_name, "rule"))
    for blk_ord, new_name in report.discovered_names:
        discovered.append((blk_ord, new_name, "model"))

    with conn:
        _persist_new_character_names(
            conn,
            novel_id=novel_id,
            chapter_ordinal=ordinal,
            block_id_by_ord=block_id_by_ord,
            block_text_by_ord=block_text_by_ord,
            discovered=discovered,
        )
        _persist_rule_reveals(
            conn,
            novel_id=novel_id,
            chapter_ordinal=ordinal,
            block_id_by_ord=block_id_by_ord,
            block_text_by_ord=block_text_by_ord,
        )

    # Zero-model staging fallback: letters always; beats and moods only when the model gave none
    staged_blocks = stage_letters(report.blocks)
    if not report.beats:
        staged_blocks = apply_beats(staged_blocks, rule_beat_ordinals(staged_blocks))

    # Overlay attached text-anchored user corrections (never overwritten)
    final_blocks, _ = apply_corrections_to_blocks(
        conn,
        novel_id=novel_id,
        canonical_text=canonical,
        block_ranges=block_ranges,
        blocks=staged_blocks,
    )

    # Resolve speaker display names strictly at each block's position (never from future reveals)
    utf16_blocks: list[dict] = []
    for blk in final_blocks:
        real_id = block_id_by_ord[blk.ordinal]
        breaks = compute_display_breaks(blk)
        enriched = blk.model_copy(update={"block_id": real_id, "display_breaks": breaks})
        utf16_blk = to_utf16_block(enriched)

        pos = make_position(ordinal, blk.ordinal)
        if any(sp.get("speaker") is not None for sp in utf16_blk["spans"]):
            cast_here = cast_at(conn, novel_id, pos)
            name_by_member = {
                mid: m.display_name
                for m in cast_here
                for mid in m.member_ids
            }
            for sp in utf16_blk["spans"]:
                sid = sp.get("speaker")
                if sid is not None and sid in name_by_member:
                    sp["explicit_name"] = name_by_member[sid]
        utf16_blocks.append(utf16_blk)

    in_tok = sum(c.input_tokens for c in report.provider_calls)
    out_tok = sum(c.output_tokens for c in report.provider_calls)
    lat_ms = sum(c.latency_ms for c in report.provider_calls)
    used_model = bool(report.provider_calls)
    run_status = "provisional" if (provisional and used_model) else "ok"
    tier = "model" if (used_model and not provisional) else ("provisional" if used_model else "rules")

    total_chapters = int(
        conn.execute("SELECT COUNT(*) AS c FROM chapter WHERE novel_id = ?", (novel_id,)).fetchone()["c"]
    )
    prev_cached = conn.execute(
        "SELECT version, doc_json FROM compiled_chapter WHERE chapter_id = ?",
        (chapter_id,),
    ).fetchone()
    base_version = int(prev_cached["version"]) if prev_cached else 0
    new_version = base_version + 1
    prev_blocks_by_id: dict[int, dict] = {}
    if prev_cached:
        old_doc = json.loads(str(prev_cached["doc_json"]))
        prev_blocks_by_id = {int(b["block_id"]): b for b in old_doc.get("blocks", [])}

    scenes_json = [
        {
            "first_block": block_id_by_ord.get(sc.first_block, 0),
            "last_block": block_id_by_ord.get(sc.first_block, 0),
            "mood": sc.mood,
            "place_quote": sc.place_quote or "",
        }
        for sc in report.scenes
    ] or scenes_to_json(rule_scenes(staged_blocks), block_id_by_ord)

    doc = {
        "novel_id": novel_id,
        "chapter_id": chapter_id,
        "ordinal": ordinal,
        "total_chapters": total_chapters,
        "title": str(ch_row["title"]),
        "version": new_version,
        "enrichment_tier": tier,
        "staging": STAGING_VERSION,
        "text_sha256": text_sha,
        "scenes": scenes_json,
        "blocks": utf16_blocks,
    }
    doc_json = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    etag = f'"{hashlib.sha256(doc_json.encode("utf-8")).hexdigest()[:16]}"'

    with conn:
        run_cur = conn.execute(
            """
            INSERT INTO annotation_run (
                chapter_id, model, prompt_version, registry_hash,
                input_tokens, output_tokens, latency_ms, status
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (chapter_id, model_key, prompt_key, reg_hash, in_tok, out_tok, lat_ms, run_status),
        )
        run_id = int(run_cur.lastrowid)

        span_rows = []
        for blk in final_blocks:
            real_bid = block_id_by_ord[blk.ordinal]
            for sp in blk.spans:
                span_rows.append(
                    (run_id, real_bid, sp.start, sp.end, sp.type, sp.speaker, sp.score, sp.source)
                )
        conn.executemany(
            """
            INSERT INTO span (run_id, block_id, start, end, type, speaker_id, score, source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            span_rows,
        )
        if scenes_json:
            conn.executemany(
                """
                INSERT INTO scene (run_id, first_block, last_block, mood, place_quote)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    (run_id, s["first_block"], s["last_block"], s["mood"], s["place_quote"])
                    for s in scenes_json
                    if s["first_block"] > 0
                ],
            )
        conn.execute(
            """
            INSERT INTO compiled_chapter (chapter_id, version, doc_json, etag)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(chapter_id) DO UPDATE SET
                version = excluded.version,
                doc_json = excluded.doc_json,
                etag = excluded.etag,
                updated_at = datetime('now')
            """,
            (chapter_id, new_version, doc_json, etag),
        )

    changed_blocks = [
        b for b in utf16_blocks
        if prev_blocks_by_id.get(int(b["block_id"])) != b
    ]
    patch = {
        "type": "chapter_patch",
        "novel_id": novel_id,
        "chapter_id": chapter_id,
        "ordinal": ordinal,
        "base": base_version,
        "version": new_version,
        "enrichment_tier": tier,
        "scenes": scenes_json,
        "changed_blocks": changed_blocks,
    }
    if broker is not None:
        broker.publish(novel_id, patch)

    return EnrichResult(skipped_cached=False, enrichment_tier=tier, patch=patch)


def run_one_job(
    conn: sqlite3.Connection,
    *,
    provider_chain: FallbackProviderChain | None = None,
    broker: EventBroker | None = None,
    lease_seconds: int = 60,
) -> JobRow | None:
    """Claim and execute a single queued job."""
    job = claim_next_job(conn, lease_seconds=lease_seconds)
    if job is None:
        return None

    nid = int(job.payload["novel_id"])
    if broker:
        broker.publish(nid, {"type": "job_status", "job_id": job.id, "state": "running", "payload": job.payload})
    try:
        if job.kind == "index":
            index_novel_blocks(conn, nid)
        elif job.kind == "enrich":
            compile_and_patch_chapter(
                conn,
                novel_id=nid,
                ordinal=int(job.payload["ordinal"]),
                provider_chain=provider_chain,
                broker=broker,
            )
        complete_job(conn, job.id)
        if broker:
            broker.publish(nid, {"type": "job_status", "job_id": job.id, "state": "done", "payload": job.payload})
    except Exception:
        fail_job(conn, job.id)
        if broker:
            broker.publish(nid, {"type": "job_status", "job_id": job.id, "state": "requeued_or_failed", "payload": job.payload})
        raise
    return job
