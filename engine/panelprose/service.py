from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from pathlib import Path

from .ask import index_novel_blocks
from .ingest import NORMALISER_VERSION, ParsedNovel, ingest_epub, ingest_txt
from .models import AnnotatedBlock, RawBlock
from .offsets import to_utf16_block
from .rules import run_deterministic_rules
from .staging import STAGING_VERSION, rule_scenes, stage_rules_only

_SENTENCE_BREAK_RE = re.compile(r"[.!?][\"'\u201d\u2019]?\s+")


def compute_display_breaks(block: AnnotatedBlock, word_threshold: int = 120) -> list[int]:
    """Return display-only codepoint offsets for long narration-only blocks."""
    if block.layout != "prose":
        return []
    if len(block.spans) != 1 or block.spans[0].type != "narration":
        return []
    if len(block.text.split()) <= word_threshold:
        return []

    breaks: list[int] = []
    words_since_break = 0
    cursor = 0
    for match in _SENTENCE_BREAK_RE.finditer(block.text):
        end_idx = match.end()
        words_since_break += len(block.text[cursor:end_idx].split())
        if words_since_break >= 65 and len(block.text[end_idx:].split()) >= 35:
            breaks.append(end_idx)
            words_since_break = 0
        cursor = end_idx
    return breaks


def scenes_to_json(scenes, block_id_by_ordinal: dict[int, int]) -> list[dict]:
    """Serialize RuleScene-like objects (ordinal-based) into the block-id based DTO shape."""
    return [
        {
            "first_block": block_id_by_ordinal.get(sc.first_block, 0),
            "last_block": block_id_by_ordinal.get(sc.last_block, 0),
            "mood": sc.mood,
            "place_quote": sc.place_quote or "",
        }
        for sc in scenes
    ]


def import_novel_file(
    conn: sqlite3.Connection,
    file_path: Path,
    original_filename: str,
    *,
    index_now: bool = True,
) -> dict:
    """Import an EPUB/TXT. With index_now=False the caller schedules search indexing
    (the API hands it to the background worker so uploads return quickly)."""
    suffix = Path(original_filename).suffix.lower()
    if suffix == ".epub":
        parsed: ParsedNovel = ingest_epub(file_path)
    elif suffix == ".txt":
        parsed = ingest_txt(file_path, title=Path(original_filename).stem)
    else:
        raise ValueError(f"Unsupported file format: {suffix!r} (expected .epub or .txt)")

    existing = conn.execute(
        "SELECT id, title, author, source_format FROM novel WHERE source_sha256 = ?",
        (parsed.source_sha256,),
    ).fetchone()
    if existing is not None:
        ch_count = conn.execute(
            "SELECT COUNT(*) AS c FROM chapter WHERE novel_id = ?",
            (existing["id"],),
        ).fetchone()["c"]
        return {
            "id": existing["id"],
            "title": existing["title"],
            "author": existing["author"],
            "source_format": existing["source_format"],
            "chapter_count": ch_count,
            "deduplicated": True,
        }

    with conn:
        cur = conn.execute(
            """
            INSERT INTO novel (title, author, source_format, source_sha256)
            VALUES (?, ?, ?, ?)
            """,
            (parsed.title, parsed.author, parsed.source_format, parsed.source_sha256),
        )
        novel_id = int(cur.lastrowid)

        for ch in parsed.chapters:
            ch_cur = conn.execute(
                """
                INSERT INTO chapter (
                    novel_id, ordinal, title, canonical_text, text_sha256, normaliser_version
                )
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    novel_id,
                    ch.ordinal,
                    ch.title,
                    ch.canonical_text,
                    ch.text_sha256,
                    NORMALISER_VERSION,
                ),
            )
            chapter_id = int(ch_cur.lastrowid)
            conn.executemany(
                """
                INSERT INTO block (
                    chapter_id, ordinal, start, end, is_italic, is_heading, is_hr
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        chapter_id,
                        b.ordinal,
                        b.start,
                        b.end,
                        int(b.is_italic),
                        int(b.is_heading),
                        int(b.is_hr),
                    )
                    for b in ch.blocks
                ],
            )

        conn.execute(
            "INSERT INTO progress (novel_id, position, furthest_finished) VALUES (?, 0, 0)",
            (novel_id,),
        )

    if index_now:
        index_novel_blocks(conn, novel_id)

    return {
        "id": novel_id,
        "title": parsed.title,
        "author": parsed.author,
        "source_format": parsed.source_format,
        "chapter_count": len(parsed.chapters),
        "deduplicated": False,
    }


def get_or_compile_chapter(
    conn: sqlite3.Connection,
    novel_id: int,
    ordinal: int,
) -> tuple[dict, str]:
    """Return (compiled_doc_dict, etag) using cached compiled_chapter or fast Rung 0-1 compile."""
    ch_row = conn.execute(
        """
        SELECT id, ordinal, title, canonical_text, text_sha256
        FROM chapter
        WHERE novel_id = ? AND ordinal = ?
        """,
        (novel_id, ordinal),
    ).fetchone()
    if ch_row is None:
        raise KeyError(f"Chapter {ordinal} not found for novel {novel_id}")

    chapter_id = int(ch_row["id"])
    cached = conn.execute(
        "SELECT doc_json, etag, version FROM compiled_chapter WHERE chapter_id = ?",
        (chapter_id,),
    ).fetchone()
    prior_version = 0
    if cached is not None:
        cached_doc = json.loads(cached["doc_json"])
        # Rules-tier docs compiled before the current staging rules are rebuilt once;
        # model-tier docs are never touched here.
        if cached_doc.get("enrichment_tier") != "rules" or cached_doc.get("staging") == STAGING_VERSION:
            return cached_doc, str(cached["etag"])
        prior_version = int(cached["version"])

    block_rows = conn.execute(
        """
        SELECT id, ordinal, start, end, is_italic, is_heading, is_hr
        FROM block
        WHERE chapter_id = ?
        ORDER BY ordinal ASC
        """,
        (chapter_id,),
    ).fetchall()

    canonical = str(ch_row["canonical_text"])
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
        for r in block_rows
    ]
    block_id_by_ordinal = {int(r["ordinal"]): int(r["id"]) for r in block_rows}

    annotated = stage_rules_only(run_deterministic_rules(raw_blocks))
    utf16_blocks: list[dict] = []
    for blk in annotated:
        real_id = block_id_by_ordinal[blk.ordinal]
        breaks = compute_display_breaks(blk)
        enriched = blk.model_copy(update={"block_id": real_id, "display_breaks": breaks})
        utf16_blocks.append(to_utf16_block(enriched))

    total_chapters = conn.execute(
        "SELECT COUNT(*) AS c FROM chapter WHERE novel_id = ?",
        (novel_id,),
    ).fetchone()["c"]

    doc = {
        "novel_id": novel_id,
        "chapter_id": chapter_id,
        "ordinal": int(ch_row["ordinal"]),
        "total_chapters": int(total_chapters),
        "title": str(ch_row["title"]),
        "version": prior_version + 1,
        "enrichment_tier": "rules",
        "staging": STAGING_VERSION,
        "text_sha256": str(ch_row["text_sha256"]),
        "scenes": scenes_to_json(rule_scenes(annotated), block_id_by_ordinal),
        "blocks": utf16_blocks,
    }
    doc_json = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    etag = f'"{hashlib.sha256(doc_json.encode("utf-8")).hexdigest()[:16]}"'

    with conn:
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
            (chapter_id, prior_version + 1, doc_json, etag),
        )

    return doc, etag
