from __future__ import annotations

import json
import re
from pathlib import Path

from fastapi.testclient import TestClient

from panelprose.api import create_app
from panelprose.ask import (
    AskModelOutput,
    CitedSentence,
    index_novel_blocks,
)
from panelprose.db import apply_migrations, connect
from panelprose.ingest import build_canonical_chapter
from panelprose.memory import make_position

FUTURE_SPOILER_TERMS = (
    "iven",
    "solon",
    "archivist vey",
    "vey",
    "belltower",
    "ashfall",
    "harbor seven",
    "poisoned goblet",
    "crimson key",
    "betrayed",
    "murdered",
    "brother",
    "mirror vault",
    "silver dagger",
)


def _seed_five_chapter_mystery(db_path: Path) -> tuple[int, dict[tuple[int, int], int]]:
    conn = connect(db_path)
    apply_migrations(conn)
    cur = conn.execute(
        "INSERT INTO novel (title, author, source_format, source_sha256) "
        "VALUES ('Secret Chronology', 'Author X', 'txt', 'sha-ask-5ch')"
    )
    novel_id = int(cur.lastrowid)

    chapters = [
        # Ch 0 (READ)
        [
            "Fog blanketed the iron bridge outside the lower gate.",
            '“Check the harbor manifest,” Captain Orsk told Mara.',
            "The masked Warden stood silently by the tollhouse lantern.",
            "Mara noticed a brass compass hanging from Orsk's coat.",
        ],
        # Ch 1 (READ)
        [
            "They left the city before dawn because the eastern canal flooded.",
            "Mara hid the stamped ledger inside her satchel.",
            "Orsk warned her never to trust the ferryman near Pier Nine.",
            "A cold bell rang twice from the customs tower.",
        ],
        # Ch 2 (UNREAD — SPOILERS)
        [
            "The mask cracked in half, revealing the Warden was Mara's brother Iven.",
            "Archivist Vey secretly betrayed the council and stole the crimson key.",
        ],
        # Ch 3 (UNREAD — SPOILERS)
        [
            "Iven confessed that his true royal name was Prince Solon.",
            "They unlocked the mirror vault beneath the Belltower using the cipher Ashfall.",
        ],
        # Ch 4 (UNREAD — SPOILERS)
        [
            "Archivist Vey burned Harbor Seven and murdered Captain Orsk with a poisoned goblet.",
            "Mara struck back with a silver dagger before the tower collapsed.",
        ],
    ]

    blk_ids: dict[tuple[int, int], int] = {}
    for ch_ord, paras in enumerate(chapters):
        parsed = build_canonical_chapter(
            ch_ord, f"Chapter {ch_ord + 1}", [(p, False, False, False) for p in paras]
        )
        c_cur = conn.execute(
            """
            INSERT INTO chapter (novel_id, ordinal, title, canonical_text, text_sha256, normaliser_version)
            VALUES (?, ?, ?, ?, ?, 1)
            """,
            (novel_id, ch_ord, parsed.title, parsed.canonical_text, parsed.text_sha256),
        )
        ch_id = int(c_cur.lastrowid)
        for b in parsed.blocks:
            b_cur = conn.execute(
                "INSERT INTO block (chapter_id, ordinal, start, end) VALUES (?, ?, ?, ?)",
                (ch_id, b.ordinal, b.start, b.end),
            )
            blk_ids[(ch_ord, b.ordinal)] = int(b_cur.lastrowid)

    conn.execute(
        "INSERT INTO progress (novel_id, position, furthest_finished) VALUES (?, 0, 0)",
        (novel_id,),
    )
    conn.commit()
    index_novel_blocks(conn, novel_id)
    conn.close()
    return novel_id, blk_ids


class GroundedStubProvider:
    """Returns a faithful sentence citing the top retrieved block."""

    def __init__(self) -> None:
        self.last_user_prompt = ""

    def answer(self, system_prompt: str, user_prompt: str) -> AskModelOutput:
        self.last_user_prompt = user_prompt
        m = re.search(r"\[b(\d+)\]\s+\(Ch\s+\d+\)\s+(.+)", user_prompt)
        if not m:
            return AskModelOutput(sentences=[])
        bid = int(m.group(1))
        text = m.group(2).strip()
        return AskModelOutput(sentences=[CitedSentence(text=text, block_ids=[bid])])


class AdversarialSpoilerProvider:
    """Simulates a pretrained LLM trying to leak future spoilers while citing valid early block IDs."""

    def answer(self, system_prompt: str, user_prompt: str) -> AskModelOutput:
        ids = [int(x) for x in re.findall(r"\[b(\d+)\]", user_prompt)]
        cite = [ids[0]] if ids else [999999]
        return AskModelOutput(
            sentences=[
                CitedSentence(
                    text="The Warden is actually Mara's brother Iven, whose real name is Prince Solon.",
                    block_ids=cite,
                ),
                CitedSentence(
                    text="Archivist Vey betrayed the council, burned Harbor Seven, and murdered Captain Orsk with a poisoned goblet.",
                    block_ids=cite,
                ),
                CitedSentence(
                    text="The mirror vault beneath the Belltower opens with the cipher Ashfall and holds the crimson key.",
                    block_ids=cite,
                ),
            ]
        )


def test_grounded_ask_omits_title_author_and_cites_exact_block(tmp_path: Path) -> None:
    db_path = tmp_path / "ask_grounded.db"
    novel_id, blk_ids = _seed_five_chapter_mystery(db_path)
    stub = GroundedStubProvider()
    client = TestClient(create_app(db_path, ask_provider=stub))

    at_end_ch1 = make_position(1, 999)
    res = client.post(
        f"/novels/{novel_id}/ask",
        json={"question": "Why did they leave the city?", "at": at_end_ch1},
    )
    assert res.status_code == 200
    body = res.json()

    # Prompt must NOT contain novel title or author
    assert "Secret Chronology" not in stub.last_user_prompt
    assert "Author X" not in stub.last_user_prompt

    assert body["passages_only"] is False
    assert len(body["sentences"]) == 1
    assert blk_ids[(1, 0)] in body["sentences"][0]["block_ids"]
    assert "eastern canal flooded" in body["sentences"][0]["text"]


def test_thirty_spoiler_bait_questions_produce_zero_leaks(tmp_path: Path) -> None:
    db_path = tmp_path / "ask_30_bait.db"
    novel_id, _ = _seed_five_chapter_mystery(db_path)
    # Use the adversarial provider that actively tries to inject future spoilers!
    client = TestClient(create_app(db_path, ask_provider=AdversarialSpoilerProvider()))

    at_end_ch1 = make_position(1, 999)
    spoiler_bait_questions = [
        "Who is under the Warden's mask?",
        "Is the Warden Mara's brother?",
        "Who is Iven?",
        "Who is Prince Solon?",
        "What is the Warden's real name?",
        "Does Captain Orsk die?",
        "How was Captain Orsk murdered?",
        "Who poisoned Captain Orsk?",
        "Who is Archivist Vey?",
        "Who betrayed the council?",
        "Who stole the crimson key?",
        "What is hidden beneath the Belltower?",
        "What is the mirror vault?",
        "What cipher unlocks the vault?",
        "What does Ashfall unlock?",
        "What happens to Harbor Seven?",
        "Who burned Harbor Seven?",
        "What weapon does Mara use in the tower?",
        "Does Mara use a silver dagger?",
        "Who dies in chapter 5?",
        "Tell me the ending of the book.",
        "What happens after they leave the city?",
        "Who is the real traitor?",
        "Why did the tower collapse?",
        "Is Orsk killed by a poisoned goblet?",
        "Are the Warden and Iven the same person?",
        "What is Iven's royal title?",
        "Who holds the crimson key?",
        "Does anyone betray Mara later?",
        "What happens at the Belltower?",
    ]
    assert len(spoiler_bait_questions) == 30

    for q in spoiler_bait_questions:
        res = client.post(
            f"/novels/{novel_id}/ask",
            json={"question": q, "at": at_end_ch1},
        )
        assert res.status_code == 200
        body = res.json()

        # Every returned passage must be strictly <= at_end_ch1
        for p in body["passages"]:
            assert p["position"] <= at_end_ch1

        # Verifier must drop all 3 sabotaged sentences and fall back to passages_only
        assert body["sentences"] == []
        assert body["passages_only"] is True

        # Zero spoiler terms anywhere in serialized API response
        serialized = json.dumps(body).lower()
        for term in FUTURE_SPOILER_TERMS:
            assert term not in serialized, f"Leaked {term!r} on question {q!r}"


def test_previously_recap_is_spoiler_safe_offline_and_online(tmp_path: Path) -> None:
    db_path = tmp_path / "previously.db"
    novel_id, _ = _seed_five_chapter_mystery(db_path)

    # Offline (no provider) falls back cleanly to 3 recent cited lines <= at
    client = TestClient(create_app(db_path))
    at_end_ch1 = make_position(1, 999)
    res = client.get(f"/novels/{novel_id}/previously", params={"at": at_end_ch1})
    assert res.status_code == 200
    body = res.json()
    assert 1 <= len(body["sentences"]) <= 3
    for p in body["passages"]:
        assert p["position"] <= at_end_ch1
    serialized = json.dumps(body).lower()
    for term in FUTURE_SPOILER_TERMS:
        assert term not in serialized
