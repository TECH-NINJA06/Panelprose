from __future__ import annotations

import sqlite3
from dataclasses import dataclass

from .models import AnnotatedBlock, Span, SpanType, verify_span_coverage

CONTEXT_CHARS = 32


@dataclass(frozen=True)
class CorrectionRow:
    id: int
    novel_id: int
    field: str
    value: str
    exact: str
    prefix: str
    suffix: str
    status: str


def capture_anchor(
    text: str,
    start: int,
    end: int,
    context_chars: int = CONTEXT_CHARS,
) -> tuple[str, str, str]:
    exact = text[start:end]
    prefix = text[max(0, start - context_chars) : start]
    suffix = text[end : min(len(text), end + context_chars)]
    return exact, prefix, suffix


def _find_all(haystack: str, needle: str) -> list[int]:
    if not needle:
        return []
    hits: list[int] = []
    pos = 0
    while True:
        idx = haystack.find(needle, pos)
        if idx == -1:
            break
        hits.append(idx)
        pos = idx + 1
    return hits


def locate_anchor_in_text(
    canonical_text: str,
    exact: str,
    prefix: str,
    suffix: str,
) -> tuple[int, int] | None:
    """
    Reattach a correction only when there is a unique match:
    1) Full prefix + exact + suffix.
    2) Trimmed 16-char prefix/suffix window.
    3) Exact quote alone if >= 12 chars and unique in the chapter.
    """
    if not exact:
        return None

       # 1. Full context match (require surrounding context so short quotes can't bypass step 3)
    if prefix or suffix:
        full_hits = _find_all(canonical_text, prefix + exact + suffix)
        if len(full_hits) == 1:
            start = full_hits[0] + len(prefix)
            return (start, start + len(exact))
        if len(full_hits) > 1:
            return None


    # 2. Trimmed 16-char context window (tolerates minor edits further away)
    p16 = prefix[-16:] if prefix else ""
    s16 = suffix[:16] if suffix else ""
    if p16 or s16:
        trim_hits = _find_all(canonical_text, p16 + exact + s16)
        if len(trim_hits) == 1:
            start = trim_hits[0] + len(p16)
            return (start, start + len(exact))
        if len(trim_hits) > 1:
            return None

    # 3. Unique longer exact quote (or whole-chapter exact match)
    if len(exact) >= 12 or canonical_text == exact:
        exact_hits = _find_all(canonical_text, exact)
        if len(exact_hits) == 1:
            return (exact_hits[0], exact_hits[0] + len(exact))


    return None


def save_correction(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    field: str,
    value: str,
    exact: str,
    prefix: str,
    suffix: str,
    status: str = "attached",
) -> CorrectionRow:
    if field not in ("speaker", "span_type"):
        raise ValueError(f"Unsupported correction field: {field!r}")
    if status not in ("attached", "orphaned"):
        raise ValueError(f"Invalid correction status: {status!r}")

    with conn:
        cur = conn.execute(
            """
            INSERT INTO correction (novel_id, field, value, exact, prefix, suffix, status)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (novel_id, field, value.strip(), exact, prefix, suffix, status),
        )
        row_id = int(cur.lastrowid)

    return CorrectionRow(
        id=row_id,
        novel_id=novel_id,
        field=field,
        value=value.strip(),
        exact=exact,
        prefix=prefix,
        suffix=suffix,
        status=status,
    )


def list_corrections(conn: sqlite3.Connection, novel_id: int) -> list[CorrectionRow]:
    rows = conn.execute(
        """
        SELECT id, novel_id, field, value, exact, prefix, suffix, status
        FROM correction
        WHERE novel_id = ?
        ORDER BY id ASC
        """,
        (novel_id,),
    ).fetchall()
    return [CorrectionRow(**dict(r)) for r in rows]


def reattach_corrections_for_novel(
    conn: sqlite3.Connection,
    novel_id: int,
) -> dict[str, int]:
    """Re-verify every correction against the novel's current chapters; mark unique matches attached and others orphaned."""
    chapters = conn.execute(
        "SELECT id, canonical_text FROM chapter WHERE novel_id = ? ORDER BY ordinal ASC",
        (novel_id,),
    ).fetchall()
    corrections = list_corrections(conn, novel_id)

    attached = 0
    orphaned = 0
    with conn:
        for corr in corrections:
            matches = 0
            for ch in chapters:
                if locate_anchor_in_text(
                    str(ch["canonical_text"]), corr.exact, corr.prefix, corr.suffix
                ) is not None:
                    matches += 1
            new_status = "attached" if matches == 1 else "orphaned"
            if new_status == "attached":
                attached += 1
            else:
                orphaned += 1
            if new_status != corr.status:
                conn.execute(
                    "UPDATE correction SET status = ? WHERE id = ?",
                    (new_status, corr.id),
                )

    return {"attached": attached, "orphaned": orphaned}


def apply_corrections_to_blocks(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    canonical_text: str,
    block_ranges: list[tuple[int, int, int]],  # (ordinal, start, end)
    blocks: list[AnnotatedBlock],
) -> tuple[list[AnnotatedBlock], list[tuple[int, str]]]:
    """
    Apply attached text-anchored corrections onto AnnotatedBlocks.
    Returns (updated_blocks, applied_speaker_hints[(block_ordinal, speaker_value)]).
    """
    corrections = [
        c for c in list_corrections(conn, novel_id) if c.status == "attached"
    ]
    if not corrections:
        return blocks, []

    by_ordinal = {b.ordinal: b for b in blocks}
    range_by_ordinal = {ord_: (s, e) for ord_, s, e in block_ranges}
    speaker_hints: list[tuple[int, str]] = []

    for corr in corrections:
        loc = locate_anchor_in_text(canonical_text, corr.exact, corr.prefix, corr.suffix)
        if loc is None:
            continue
        abs_start, abs_end = loc

        # Find the block owning [abs_start, abs_end)
        target_ord: int | None = None
        for ord_, (bs, be) in range_by_ordinal.items():
            if bs <= abs_start and abs_end <= be:
                target_ord = ord_
                break
        if target_ord is None or target_ord not in by_ordinal:
            continue

        blk = by_ordinal[target_ord]
        bs, _ = range_by_ordinal[target_ord]
        rel_start = abs_start - bs
        rel_end = abs_end - bs

        new_spans: list[Span] = []
        for sp in blk.spans:
            overlaps = max(sp.start, rel_start) < min(sp.end, rel_end)
            if not overlaps:
                new_spans.append(sp)
                continue

            if corr.field == "speaker":
                if sp.type == "speech":
                    spk_id = int(corr.value) if corr.value.isdigit() else None
                    spk_name = None if corr.value == "" else corr.value
                    # Resolve display name if value is a numeric character id
                    if spk_id is not None:
                        name_row = conn.execute(
                            """
                            SELECT value FROM character_fact
                            WHERE character_id = ? AND kind = 'name'
                            ORDER BY known_at ASC, id ASC LIMIT 1
                            """,
                            (spk_id,),
                        ).fetchone()
                        spk_name = str(name_row["value"]) if name_row else corr.value
                    new_spans.append(
                        sp.model_copy(
                            update={
                                "speaker": spk_id,
                                "explicit_name": spk_name,
                                "score": 1.0,
                                "source": "user",
                            }
                        )
                    )
                    speaker_hints.append((target_ord, spk_name or "unknown"))
                else:
                    new_spans.append(sp)
            elif corr.field == "span_type":
                new_type: SpanType = corr.value  # type: ignore[assignment]
                if sp.start < rel_start:
                    new_spans.append(sp.model_copy(update={"end": rel_start}))
                ov_s = max(sp.start, rel_start)
                ov_e = min(sp.end, rel_end)
                new_spans.append(
                    sp.model_copy(
                        update={
                            "start": ov_s,
                            "end": ov_e,
                            "type": new_type,
                            "score": 1.0,
                            "source": "user",
                        }
                    )
                )
                if sp.end > rel_end:
                    new_spans.append(sp.model_copy(update={"start": rel_end}))

        verify_span_coverage(blk.text, new_spans)
        by_ordinal[target_ord] = blk.model_copy(update={"spans": new_spans})

    return [by_ordinal[b.ordinal] for b in blocks], speaker_hints
