from __future__ import annotations

import hashlib
import json
import sqlite3
from dataclasses import dataclass

from .attribution.ladder import CandidateEntry

POSITION_STRIDE = 100_000
HUE_SLOT_COUNT = 12


def make_position(chapter_ordinal: int, block_ordinal: int = 0) -> int:
    return chapter_ordinal * POSITION_STRIDE + block_ordinal


def make_initials(name: str) -> str:
    parts = name.strip().split()
    if not parts:
        return "??"
    if len(parts) >= 2:
        return (parts[0][0] + parts[1][0]).upper()
    return parts[0][:2].upper()


@dataclass(frozen=True)
class RevealEvidence:
    from_character_id: int
    to_character_id: int
    evidence_block: int
    evidence_text: str
    known_at: int
    source: str


@dataclass(frozen=True)
class CastMember:
    canonical_id: int
    member_ids: tuple[int, ...]
    display_name: str
    initials: str
    hue_slot: int
    aliases: tuple[str, ...]
    traits: tuple[str, ...]
    relations: tuple[str, ...]
    reveals: tuple[RevealEvidence, ...]
    first_seen_at: int
    last_seen_at: int


def pick_hue_slot(
    conn: sqlite3.Connection,
    novel_id: int,
    co_appearing_ids: set[int] | None = None,
) -> int:
    """Pick the hue slot least used by co-appearing characters, breaking ties by novel usage then slot index."""
    rows = conn.execute(
        "SELECT id, hue_slot FROM character WHERE novel_id = ?",
        (novel_id,),
    ).fetchall()
    local_counts = [0] * HUE_SLOT_COUNT
    global_counts = [0] * HUE_SLOT_COUNT
    for r in rows:
        slot = int(r["hue_slot"])
        global_counts[slot] += 1
        if co_appearing_ids and int(r["id"]) in co_appearing_ids:
            local_counts[slot] += 1
    return min(
        range(HUE_SLOT_COUNT),
        key=lambda s: (local_counts[s], global_counts[s], s),
    )


def create_character(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    name: str,
    known_at: int,
    evidence_block: int,
    evidence_text: str,
    source: str = "model",
    co_appearing_ids: set[int] | None = None,
) -> int:
    slot = pick_hue_slot(conn, novel_id, co_appearing_ids)
    initials = make_initials(name)
    cur = conn.execute(
        "INSERT INTO character (novel_id, hue_slot, initials) VALUES (?, ?, ?)",
        (novel_id, slot, initials),
    )
    char_id = int(cur.lastrowid)
    add_fact(
        conn,
        character_id=char_id,
        kind="name",
        value=name,
        known_at=known_at,
        evidence_block=evidence_block,
        evidence_text=evidence_text,
        source=source,
    )
    return char_id


def add_fact(
    conn: sqlite3.Connection,
    *,
    character_id: int,
    kind: str,
    value: str,
    known_at: int,
    evidence_block: int,
    evidence_text: str,
    source: str = "model",
    target_character_id: int | None = None,
) -> int:
    if kind == "same_as" and target_character_id is None:
        raise ValueError("same_as fact requires target_character_id")
    if kind != "same_as" and target_character_id is not None:
        raise ValueError("target_character_id is only allowed for same_as facts")
    if not evidence_text.strip():
        raise ValueError("character_fact requires non-empty evidence_text")

    cur = conn.execute(
        """
        INSERT INTO character_fact (
            character_id, kind, value, target_character_id,
            known_at, evidence_block, evidence_text, source
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            character_id,
            kind,
            value.strip(),
            target_character_id,
            known_at,
            evidence_block,
            evidence_text,
            source,
        ),
    )
    return int(cur.lastrowid)


def cast_at(
    conn: sqlite3.Connection,
    novel_id: int,
    position: int,
) -> list[CastMember]:
    """
    Single spoiler-safe read gate for character memory.
    Every fact is strictly filtered in SQL by `known_at <= :position`.
    Characters with zero facts at or before :position are omitted completely.
    """
    rows = conn.execute(
        """
        SELECT
            f.id,
            f.character_id,
            f.kind,
            f.value,
            f.target_character_id,
            f.known_at,
            f.evidence_block,
            f.evidence_text,
            f.source,
            c.hue_slot,
            c.initials
        FROM character_fact f
        JOIN character c ON c.id = f.character_id
        WHERE c.novel_id = ? AND f.known_at <= ?
        ORDER BY f.known_at ASC, f.id ASC
        """,
        (novel_id, position),
    ).fetchall()

    if not rows:
        return []

    # Collect per-character state strictly from rows <= position
    char_hue: dict[int, int] = {}
    char_initials: dict[int, str] = {}
    first_seen: dict[int, int] = {}
    last_seen: dict[int, int] = {}
    names_by_char: dict[int, list[str]] = {}
    aliases_by_char: dict[int, list[str]] = {}
    traits_by_char: dict[int, list[str]] = {}
    relations_by_char: dict[int, list[str]] = {}
    same_as_target: dict[int, int] = {}
    same_as_edges: list[RevealEvidence] = []

    known_char_ids: set[int] = set()
    for r in rows:
        cid = int(r["character_id"])
        k_at = int(r["known_at"])
        kind = str(r["kind"])
        val = str(r["value"])

        known_char_ids.add(cid)
        char_hue[cid] = int(r["hue_slot"])
        char_initials[cid] = str(r["initials"])
        first_seen[cid] = min(first_seen.get(cid, k_at), k_at)
        last_seen[cid] = max(last_seen.get(cid, k_at), k_at)

        if kind == "name":
            names_by_char.setdefault(cid, []).append(val)
        elif kind == "alias":
            aliases_by_char.setdefault(cid, []).append(val)
        elif kind == "trait":
            traits_by_char.setdefault(cid, []).append(val)
        elif kind == "relation":
            relations_by_char.setdefault(cid, []).append(val)
        elif kind == "same_as" and r["target_character_id"] is not None:
            tid = int(r["target_character_id"])
            same_as_target[cid] = tid
            same_as_edges.append(
                RevealEvidence(
                    from_character_id=cid,
                    to_character_id=tid,
                    evidence_block=int(r["evidence_block"]),
                    evidence_text=str(r["evidence_text"]),
                    known_at=k_at,
                    source=str(r["source"]),
                )
            )

    # Fetch hue/initials for any target_character_id referenced by same_as
    # only if that target itself has already appeared in rows <= position
    valid_edges = [
        e for e in same_as_edges if e.to_character_id in known_char_ids
    ]

    # Union-Find over known characters; root is earliest first_seen (tie-break lowest id)
    parent: dict[int, int] = {cid: cid for cid in known_char_ids}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra == rb:
            return
        key_a = (first_seen[ra], ra)
        key_b = (first_seen[rb], rb)
        if key_a <= key_b:
            parent[rb] = ra
        else:
            parent[ra] = rb

    for edge in valid_edges:
        union(edge.from_character_id, edge.to_character_id)

    groups: dict[int, list[int]] = {}
    for cid in known_char_ids:
        groups.setdefault(find(cid), []).append(cid)

    # Resolve canonical display owner by following directed same_as links (cycle-safe)
    def resolve_display_owner(members: list[int], root_id: int) -> int:
        member_set = set(members)
        # Prefer any member that is a terminal target of a same_as edge in this component
        sinks = [
            m for m in members
            if (m not in same_as_target or same_as_target[m] not in member_set)
            and any(e.to_character_id == m for e in valid_edges)
        ]
        if sinks:
            return max(sinks, key=lambda m: (last_seen[m], m))
        # Walk from root safely if chained
        curr = root_id
        visited: set[int] = set()
        while curr in same_as_target and same_as_target[curr] in member_set and curr not in visited:
            visited.add(curr)
            curr = same_as_target[curr]
        return curr

    members_out: list[CastMember] = []
    for root_id, mems in groups.items():
        mems_sorted = sorted(mems, key=lambda m: (first_seen[m], m))
        display_owner = resolve_display_owner(mems_sorted, root_id)

        owner_names = names_by_char.get(display_owner, [])
        if owner_names:
            display_name = owner_names[-1]
        else:
            fallback_names = [n for m in mems_sorted for n in names_by_char.get(m, [])]
            display_name = fallback_names[0] if fallback_names else f"Character {root_id}"

        alias_set: list[str] = []
        seen_cf = {display_name.casefold()}
        for m in mems_sorted:
            for item in (*names_by_char.get(m, []), *aliases_by_char.get(m, [])):
                if item.casefold() not in seen_cf:
                    seen_cf.add(item.casefold())
                    alias_set.append(item)

        traits = list(dict.fromkeys(t for m in mems_sorted for t in traits_by_char.get(m, [])))
        relations = list(dict.fromkeys(rel for m in mems_sorted for rel in relations_by_char.get(m, [])))
        reveals = tuple(e for e in valid_edges if find(e.from_character_id) == root_id)

        members_out.append(
            CastMember(
                canonical_id=root_id,
                member_ids=tuple(sorted(mems_sorted)),
                display_name=display_name,
                initials=make_initials(display_name),
                hue_slot=char_hue[root_id],  # earliest member anchors stable hue slot
                aliases=tuple(alias_set),
                traits=tuple(traits),
                relations=tuple(relations),
                reveals=reveals,
                first_seen_at=min(first_seen[m] for m in mems_sorted),
                last_seen_at=max(last_seen[m] for m in mems_sorted),
            )
        )

    members_out.sort(key=lambda m: (-m.last_seen_at, m.first_seen_at, m.canonical_id))
    return members_out


def build_candidates_at(
    conn: sqlite3.Connection,
    novel_id: int,
    position: int,
    chapter_text: str = "",
    *,
    recent_limit: int = 25,
) -> list[CandidateEntry]:
    """
    Build the rolling candidate list strictly from cast_at(novel_id, position):
    top N most recently seen characters + any whose name/alias appears in chapter_text.
    """
    cast = cast_at(conn, novel_id, position)
    text_cf = chapter_text.casefold()

    selected: list[CastMember] = []
    selected_ids: set[int] = set()
    for member in cast[:recent_limit]:
        selected.append(member)
        selected_ids.add(member.canonical_id)

    if text_cf:
        for member in cast[recent_limit:]:
            if member.canonical_id in selected_ids:
                continue
            names = (member.display_name, *member.aliases)
            if any(len(n) >= 2 and n.casefold() in text_cf for n in names):
                selected.append(member)
                selected_ids.add(member.canonical_id)

    return [
        CandidateEntry(
            code=f"c{idx}",
            character_id=m.canonical_id,
            canonical_name=m.display_name,
            aliases=m.aliases,
        )
        for idx, m in enumerate(selected, start=1)
    ]


def registry_hash_at(conn: sqlite3.Connection, novel_id: int, position: int) -> str:
    cast = cast_at(conn, novel_id, position)
    payload = [
        {
            "id": m.canonical_id,
            "members": list(m.member_ids),
            "name": m.display_name,
            "aliases": list(m.aliases),
        }
        for m in sorted(cast, key=lambda c: c.canonical_id)
    ]
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
