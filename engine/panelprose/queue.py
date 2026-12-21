from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass


@dataclass(frozen=True)
class JobRow:
    id: int
    dedupe_key: str
    kind: str
    payload: dict
    priority: int
    state: str
    lease_until: str | None
    attempts: int


def _row_to_job(row: sqlite3.Row) -> JobRow:
    return JobRow(
        id=int(row["id"]),
        dedupe_key=str(row["dedupe_key"]),
        kind=str(row["kind"]),
        payload=json.loads(str(row["payload"])),
        priority=int(row["priority"]),
        state=str(row["state"]),
        lease_until=str(row["lease_until"]) if row["lease_until"] is not None else None,
        attempts=int(row["attempts"]),
    )


def enqueue_job(
    conn: sqlite3.Connection,
    *,
    dedupe_key: str,
    kind: str,
    payload: dict,
    priority: int = 10,
    requeue_done: bool = False,
) -> int:
    payload_json = json.dumps(payload, separators=(",", ":"), sort_keys=True)
    with conn:
        existing = conn.execute(
            "SELECT id, state, priority FROM job WHERE dedupe_key = ?",
            (dedupe_key,),
        ).fetchone()
        if existing is None:
            cur = conn.execute(
                """
                INSERT INTO job (dedupe_key, kind, payload, priority, state)
                VALUES (?, ?, ?, ?, 'queued')
                """,
                (dedupe_key, kind, payload_json, priority),
            )
            return int(cur.lastrowid)

        state = str(existing["state"])
        job_id = int(existing["id"])
        if state == "queued":
            if priority < int(existing["priority"]):
                conn.execute(
                    "UPDATE job SET priority = ?, payload = ? WHERE id = ?",
                    (priority, payload_json, job_id),
                )
        elif state == "cancelled" or (state in ("done", "failed") and requeue_done):
            conn.execute(
                """
                UPDATE job
                SET state = 'queued', priority = ?, payload = ?,
                    lease_until = NULL, attempts = 0
                WHERE id = ?
                """,
                (priority, payload_json, job_id),
            )
        return job_id


def schedule_lookahead(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    current_ordinal: int,
    total_chapters: int,
) -> list[int]:
    """
    Priority order: current chapter (0), N+1 (1), N+2 (2).
    Cancels queued lookahead jobs for this novel outside {N, N+1, N+2}.
    """
    targets = [
        (current_ordinal + offset, offset)
        for offset in (0, 1, 2)
        if 0 <= current_ordinal + offset < total_chapters
    ]
    keep_keys = {f"enrich:{novel_id}:{ord_}" for ord_, _ in targets}

    with conn:
        queued = conn.execute(
            "SELECT id, dedupe_key FROM job WHERE kind = 'enrich' AND state = 'queued' AND dedupe_key LIKE ?",
            (f"enrich:{novel_id}:%",),
        ).fetchall()
        for r in queued:
            if str(r["dedupe_key"]) not in keep_keys:
                conn.execute(
                    "UPDATE job SET state = 'cancelled' WHERE id = ?",
                    (int(r["id"]),),
                )

    ids: list[int] = []
    for ord_, prio in targets:
        ids.append(
            enqueue_job(
                conn,
                dedupe_key=f"enrich:{novel_id}:{ord_}",
                kind="enrich",
                payload={"novel_id": novel_id, "ordinal": ord_},
                priority=prio,
                requeue_done=False,
            )
        )
    return ids


def recover_expired_leases(
    conn: sqlite3.Connection,
    *,
    max_attempts: int = 3,
) -> int:
    """Re-queue running jobs whose lease expired; mark failed once attempts >= max_attempts."""
    recovered = 0
    rows = conn.execute(
        """
        SELECT id, attempts FROM job
        WHERE state = 'running' AND lease_until IS NOT NULL AND lease_until <= datetime('now')
        """
    ).fetchall()
    for r in rows:
        job_id = int(r["id"])
        attempts = int(r["attempts"])
        if attempts >= max_attempts:
            conn.execute(
                "UPDATE job SET state = 'failed', lease_until = NULL WHERE id = ?",
                (job_id,),
            )
        else:
            conn.execute(
                "UPDATE job SET state = 'queued', lease_until = NULL WHERE id = ?",
                (job_id,),
            )
            recovered += 1
    return recovered


def claim_next_job(
    conn: sqlite3.Connection,
    *,
    lease_seconds: int = 60,
    max_attempts: int = 3,
) -> JobRow | None:
    """
    Atomically claim the next runnable job:
    - Recovers expired leases first.
    - Runs at most one enrich job per novel at a time, strictly in chapter ordinal order.
    - Allows different novels to run in parallel.
    """
    if conn.in_transaction:
        conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    try:
        recover_expired_leases(conn, max_attempts=max_attempts)

        running_rows = conn.execute(
            "SELECT payload FROM job WHERE state = 'running' AND kind = 'enrich'"
        ).fetchall()
        busy_novels = {int(json.loads(str(r["payload"]))["novel_id"]) for r in running_rows}

        candidates = conn.execute(
            """
            SELECT id, dedupe_key, kind, payload, priority, state, lease_until, attempts
            FROM job
            WHERE state = 'queued'
            ORDER BY priority ASC, id ASC
            """
        ).fetchall()

        # Precompute lowest queued ordinal per novel for enrich jobs
        lowest_ordinal_by_novel: dict[int, int] = {}
        for r in candidates:
            if str(r["kind"]) != "enrich":
                continue
            p = json.loads(str(r["payload"]))
            nid = int(p["novel_id"])
            ord_ = int(p["ordinal"])
            if nid not in lowest_ordinal_by_novel or ord_ < lowest_ordinal_by_novel[nid]:
                lowest_ordinal_by_novel[nid] = ord_

        chosen: sqlite3.Row | None = None
        for r in candidates:
            if str(r["kind"]) == "enrich":
                p = json.loads(str(r["payload"]))
                nid = int(p["novel_id"])
                ord_ = int(p["ordinal"])
                if nid in busy_novels:
                    continue
                if ord_ != lowest_ordinal_by_novel.get(nid):
                    continue
            chosen = r
            break

        if chosen is None:
            conn.commit()
            return None

        job_id = int(chosen["id"])
        conn.execute(
            """
            UPDATE job
            SET state = 'running',
                attempts = attempts + 1,
                lease_until = datetime('now', '+' || ? || ' seconds')
            WHERE id = ?
            """,
            (lease_seconds, job_id),
        )
        updated = conn.execute(
            """
            SELECT id, dedupe_key, kind, payload, priority, state, lease_until, attempts
            FROM job WHERE id = ?
            """,
            (job_id,),
        ).fetchone()
        conn.commit()
        return _row_to_job(updated) if updated else None
    except Exception:
        conn.rollback()
        raise


def complete_job(conn: sqlite3.Connection, job_id: int) -> None:
    with conn:
        conn.execute(
            "UPDATE job SET state = 'done', lease_until = NULL WHERE id = ?",
            (job_id,),
        )


def fail_job(conn: sqlite3.Connection, job_id: int, *, max_attempts: int = 3) -> None:
    with conn:
        row = conn.execute("SELECT attempts FROM job WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            return
        new_state = "failed" if int(row["attempts"]) >= max_attempts else "queued"
        conn.execute(
            "UPDATE job SET state = ?, lease_until = NULL WHERE id = ?",
            (new_state, job_id),
        )
