from __future__ import annotations

import hashlib
import math
import re
import sqlite3
import struct
from dataclasses import dataclass
from typing import Any, Callable, Protocol

import httpx
from pydantic import BaseModel, ConfigDict, Field

from .attribution.providers import ProviderError, get_api_key
from .memory import make_position

EMBED_DIM = 256
RRF_K = 60

_WORD_RE = re.compile(r"[A-Za-z0-9']+")
_PROPER_RE = re.compile(r"\b[A-Z][a-zA-Z'\-]{1,}\b")

_STOPWORDS = {
    "a", "an", "the", "and", "or", "but", "if", "in", "on", "at", "to", "for",
    "of", "with", "by", "from", "up", "about", "into", "over", "after", "before",
    "is", "am", "are", "was", "were", "be", "been", "being", "have", "has", "had",
    "do", "does", "did", "will", "would", "shall", "should", "can", "could",
    "may", "might", "must", "that", "this", "these", "those", "it", "its", "he",
    "him", "his", "she", "her", "hers", "they", "them", "their", "we", "us",
    "our", "you", "your", "i", "me", "my", "who", "what", "where", "when", "why",
    "how", "which", "whom", "whose", "as", "so", "than", "then", "there", "here",
    "not", "no", "yes", "all", "any", "both", "each", "few", "more", "most",
    "other", "some", "such", "only", "own", "same", "too", "very", "just",
    "also", "still", "yet", "now", "out", "off", "down", "through", "during",
    "while", "because", "although", "though", "until", "since", "between",
    "under", "again", "once", "chapter", "line", "story", "previously",
}

_COMMON_SENTENCE_STARTERS = _STOPWORDS | {
    "however", "meanwhile", "later", "earlier", "soon", "suddenly", "finally",
    "according", "based", "despite", "within", "without", "inside", "outside",
    "nothing", "someone", "anyone", "everyone", "nobody", "another", "several",
}


class Embedder(Protocol):
    dim: int

    def embed(self, text: str) -> list[float]: ...


class HashNGramEmbedder:
    """
    Deterministic, zero-dependency local embedder combining word tokens and
    character 3-grams into an L2-normalized 256-dim vector.
    Swap with a local sentence-transformer implementing Embedder at any time.
    """

    dim: int = EMBED_DIM

    def embed(self, text: str) -> list[float]:
        vec = [0.0] * self.dim
        tokens = [t.lower() for t in _WORD_RE.findall(text)]
        if not tokens:
            return vec

        for tok in tokens:
            if tok in _STOPWORDS:
                continue
            self._add_feature(vec, f"w:{tok}", 2.0)
            padded = f"<{tok}>"
            for i in range(max(0, len(padded) - 2)):
                self._add_feature(vec, f"g:{padded[i : i + 3]}", 0.5)

        norm = math.sqrt(sum(v * v for v in vec))
        if norm > 0.0:
            vec = [v / norm for v in vec]
        return vec

    def _add_feature(self, vec: list[float], feat: str, weight: float) -> None:
        digest = hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest()
        h = int.from_bytes(digest[:4], "little")
        idx = h % self.dim
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[idx] += sign * weight


def pack_embedding(vec: list[float]) -> bytes:
    return struct.pack(f"<{len(vec)}f", *vec)


def unpack_embedding(blob: bytes) -> tuple[float, ...]:
    count = len(blob) // 4
    return struct.unpack(f"<{count}f", blob)


def _cosine_dot(a: list[float], b: tuple[float, ...]) -> float:
    if len(a) != len(b):
        return 0.0
    return sum(x * y for x, y in zip(a, b, strict=True))


def index_novel_blocks(
    conn: sqlite3.Connection,
    novel_id: int,
    *,
    embedder: Embedder | None = None,
) -> int:
    """Populate/refresh block_search (and FTS5 triggers) for all blocks of a novel.

    Works one chapter at a time so memory stays flat: a 270-chapter novel used to peak
    above 500 MiB by loading every chapter's text once per paragraph.
    """
    emb = embedder or HashNGramEmbedder()
    chapters = conn.execute(
        "SELECT id, ordinal FROM chapter WHERE novel_id = ? ORDER BY ordinal ASC",
        (novel_id,),
    ).fetchall()

    with conn:
        conn.execute("DELETE FROM block_search WHERE novel_id = ?", (novel_id,))

    total = 0
    for ch in chapters:
        chapter_id = int(ch["id"])
        chapter_ordinal = int(ch["ordinal"])
        canonical = str(
            conn.execute(
                "SELECT canonical_text FROM chapter WHERE id = ?", (chapter_id,)
            ).fetchone()["canonical_text"]
        )
        payload = []
        for r in conn.execute(
            "SELECT id, ordinal, start, end FROM block WHERE chapter_id = ? ORDER BY ordinal ASC",
            (chapter_id,),
        ).fetchall():
            text = canonical[int(r["start"]) : int(r["end"])]
            payload.append(
                (
                    int(r["id"]),
                    novel_id,
                    chapter_id,
                    chapter_ordinal,
                    int(r["ordinal"]),
                    make_position(chapter_ordinal, int(r["ordinal"])),
                    text,
                    pack_embedding(emb.embed(text)),
                )
            )
        with conn:
            conn.executemany(
                """
                INSERT INTO block_search (
                    block_id, novel_id, chapter_id, chapter_ordinal,
                    block_ordinal, position, text, embedding
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                payload,
            )
        total += len(payload)
    return total


def ensure_novel_indexed(
    conn: sqlite3.Connection,
    novel_id: int,
    *,
    embedder: Embedder | None = None,
) -> None:
    block_count = int(
        conn.execute(
            """
            SELECT COUNT(*) AS c FROM block b
            JOIN chapter c ON c.id = b.chapter_id
            WHERE c.novel_id = ?
            """,
            (novel_id,),
        ).fetchone()["c"]
    )
    indexed_count = int(
        conn.execute(
            "SELECT COUNT(*) AS c FROM block_search WHERE novel_id = ?",
            (novel_id,),
        ).fetchone()["c"]
    )
    if block_count > 0 and indexed_count != block_count:
        index_novel_blocks(conn, novel_id, embedder=embedder)


@dataclass(frozen=True)
class RetrievedPassage:
    block_id: int
    chapter_ordinal: int
    block_ordinal: int
    position: int
    text: str
    score: float


def _build_fts_query(question: str) -> str | None:
    raw_tokens = [t.lower() for t in _WORD_RE.findall(question)]
    filtered = [t for t in raw_tokens if len(t) >= 2 and t not in _STOPWORDS]
    terms = filtered or [t for t in raw_tokens if len(t) >= 2]
    if not terms:
        return None
    # Deduplicate preserving order; quote each token so FTS5 operators cannot fail syntax
    unique = list(dict.fromkeys(terms))[:12]
    return " OR ".join(f'"{t}"' for t in unique)


def retrieve_passages(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    question: str,
    at_position: int,
    top_k: int = 6,
    embedder: Embedder | None = None,
) -> list[RetrievedPassage]:
    """
    1. Filter strictly to position <= at_position in SQL before any search runs.
    2. Rank with SQLite FTS5 BM25 + local dense vector similarity.
    3. Merge rankings via Reciprocal Rank Fusion (RRF).
    """
    ensure_novel_indexed(conn, novel_id, embedder=embedder)
    emb = embedder or HashNGramEmbedder()

    # 1. FTS5 search strictly gated by bs.position <= at_position
    fts_ranks: dict[int, int] = {}
    meta_by_id: dict[int, tuple[int, int, int, str]] = {}
    fts_query = _build_fts_query(question)
    if fts_query:
        fts_rows = conn.execute(
            """
            SELECT
                bs.block_id, bs.chapter_ordinal, bs.block_ordinal,
                bs.position, bs.text, bm25(block_fts) AS rank_score
            FROM block_fts
            JOIN block_search bs ON bs.block_id = block_fts.rowid
            WHERE block_fts MATCH ?
              AND bs.novel_id = ?
              AND bs.position <= ?
            ORDER BY rank_score ASC
            LIMIT ?
            """,
            (fts_query, novel_id, at_position, top_k * 4),
        ).fetchall()
        for rank_idx, r in enumerate(fts_rows, start=1):
            bid = int(r["block_id"])
            fts_ranks[bid] = rank_idx
            meta_by_id[bid] = (
                int(r["chapter_ordinal"]),
                int(r["block_ordinal"]),
                int(r["position"]),
                str(r["text"]),
            )

    # 2. Vector similarity strictly gated by position <= at_position in SQL
    q_vec = emb.embed(question)
    vec_scored: list[tuple[float, int, tuple[int, int, int, str]]] = []
    if any(v != 0.0 for v in q_vec):
        cand_rows = conn.execute(
            """
            SELECT block_id, chapter_ordinal, block_ordinal, position, text, embedding
            FROM block_search
            WHERE novel_id = ? AND position <= ? AND embedding IS NOT NULL
            """,
            (novel_id, at_position),
        ).fetchall()
        for r in cand_rows:
            sim = _cosine_dot(q_vec, unpack_embedding(bytes(r["embedding"])))
            if sim > 0.05:
                bid = int(r["block_id"])
                vec_scored.append(
                    (
                        sim,
                        bid,
                        (
                            int(r["chapter_ordinal"]),
                            int(r["block_ordinal"]),
                            int(r["position"]),
                            str(r["text"]),
                        ),
                    )
                )
        vec_scored.sort(key=lambda item: -item[0])

    vec_ranks: dict[int, int] = {}
    for rank_idx, (_, bid, meta) in enumerate(vec_scored[: top_k * 4], start=1):
        vec_ranks[bid] = rank_idx
        meta_by_id.setdefault(bid, meta)

    # 3. Merge rankings via Reciprocal Rank Fusion
    all_ids = set(fts_ranks.keys()) | set(vec_ranks.keys())
    fused: list[RetrievedPassage] = []
    for bid in all_ids:
        score = 0.0
        if bid in fts_ranks:
            score += 1.0 / (RRF_K + fts_ranks[bid])
        if bid in vec_ranks:
            score += 1.0 / (RRF_K + vec_ranks[bid])
        ch_ord, blk_ord, pos, text = meta_by_id[bid]
        fused.append(
            RetrievedPassage(
                block_id=bid,
                chapter_ordinal=ch_ord,
                block_ordinal=blk_ord,
                position=pos,
                text=text,
                score=score,
            )
        )

    fused.sort(key=lambda p: (-p.score, p.position))
    return fused[:top_k]


# --- Strict JSON output contract for Ask & Previously ---

class CitedSentence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1)
    block_ids: list[int] = Field(min_length=1)


class AskModelOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sentences: list[CitedSentence]


ASK_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["sentences"],
    "properties": {
        "sentences": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["text", "block_ids"],
                "properties": {
                    "text": {"type": "string"},
                    "block_ids": {
                        "type": "array",
                        "items": {"type": "integer"},
                    },
                },
            },
        }
    },
}

ASK_SYSTEM_PROMPT = (
    "You answer questions about a story using ONLY the numbered passages provided below. "
    "You are not given the book's title or author—do not use outside knowledge or memory of any book. "
    "Every sentence must cite at least one passage block_id that directly states the claim. "
    "If the provided passages do not answer the question, return an empty sentences list."
)

PREVIOUSLY_SYSTEM_PROMPT = (
    "Summarize the most recent story developments in at most 3 short sentences using ONLY the numbered passages provided. "
    "Do not use outside knowledge. Every sentence must cite at least one passage block_id that directly supports it."
)


class AskAnswerProvider(Protocol):
    def answer(self, system_prompt: str, user_prompt: str) -> AskModelOutput: ...


class GroqAskProvider:
    def __init__(
        self,
        api_key: str | None = None,
        model: str = "openai/gpt-oss-20b",
        base_url: str = "https://api.groq.com/openai/v1",
    ) -> None:
        self._api_key = api_key or get_api_key("groq")
        self._model = model
        self._base_url = base_url.rstrip("/")

    def answer(self, system_prompt: str, user_prompt: str) -> AskModelOutput:
        if not self._api_key:
            raise ProviderError("Groq API key not configured")
        payload = {
            "model": self._model,
            "temperature": 0.0,
            "max_completion_tokens": 800,
            "reasoning_effort": "low",
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "panelprose_ask",
                    "strict": True,
                    "schema": ASK_JSON_SCHEMA,
                },
            },
        }
        try:
            with httpx.Client(timeout=20.0) as client:
                resp = client.post(
                    f"{self._base_url}/chat/completions",
                    headers={"Authorization": f"Bearer {self._api_key}"},
                    json=payload,
                )
                resp.raise_for_status()
                content = resp.json()["choices"][0]["message"]["content"]
                return AskModelOutput.model_validate_json(content)
        except Exception as exc:
            raise ProviderError(f"Groq Ask call failed: {exc}") from exc


# --- Step 4: Anti-parametric-spoiler extractive verifier ---

def _stem(word: str) -> str:
    w = word.lower().strip("'")
    for suffix in ("ings", "ing", "ied", "ies", "ed", "es", "ly", "s"):
        if len(w) > len(suffix) + 2 and w.endswith(suffix):
            return w[: -len(suffix)]
    return w


def _content_stems(text: str) -> set[str]:
    out: set[str] = set()
    for tok in _WORD_RE.findall(text):
        low = tok.lower().strip("'")
        if len(low) <= 2 or low in _STOPWORDS:
            continue
        out.add(_stem(low))
    return out


def sentence_supported_by_passages(
    sentence: str,
    cited_texts: list[str],
    *,
    min_support_ratio: float = 0.45,
    nli_verifier: Callable[[str, str], bool] | None = None,
) -> bool:
    """
    Strictly verify that a generated sentence is grounded in its cited passages ONLY:
    1. Every capitalized proper noun in the sentence (not a common English starter)
       must appear verbatim (case-insensitive) inside the cited passages.
       This blocks parametric memory leaks even when the model cites a valid early block.
    2. Sufficient non-stopword content stems must overlap with the cited passages.
    3. Optional local NLI cross-encoder hook may further veto unsupported claims.
    """
    combined = " ".join(cited_texts)
    combined_cf = combined.casefold()
    combined_tokens_cf = {t.casefold() for t in _WORD_RE.findall(combined)}

    # 1. Strict proper-noun grounding check
    for match in _PROPER_RE.finditer(sentence):
        token = match.group(0)
        low = token.casefold()
        if low in _COMMON_SENTENCE_STARTERS:
            continue
        if low not in combined_tokens_cf and low not in combined_cf:
            return False

    # 2. Content-stem extractive support check
    sent_stems = _content_stems(sentence)
    if not sent_stems:
        return False
    cited_stems = _content_stems(combined)
    overlap = sent_stems & cited_stems
    ratio = len(overlap) / len(sent_stems)
    if ratio < min_support_ratio:
        return False
    if len(sent_stems) >= 3 and len(overlap) < 2:
        return False

    # 3. Optional local NLI cross-encoder hook
    if nli_verifier is not None and not nli_verifier(combined, sentence):
        return False

    return True


def verify_cited_sentences(
    raw: AskModelOutput,
    passages_by_id: dict[int, RetrievedPassage],
    *,
    nli_verifier: Callable[[str, str], bool] | None = None,
) -> tuple[list[CitedSentence], int]:
    """Keep only sentences whose cited blocks exist in passages_by_id and support the text."""
    kept: list[CitedSentence] = []
    dropped = 0
    for sent in raw.sentences:
        valid_ids = [bid for bid in dict.fromkeys(sent.block_ids) if bid in passages_by_id]
        if not valid_ids:
            dropped += 1
            continue
        cited_texts = [passages_by_id[bid].text for bid in valid_ids]
        if sentence_supported_by_passages(
            sent.text, cited_texts, nli_verifier=nli_verifier
        ):
            kept.append(CitedSentence(text=sent.text.strip(), block_ids=valid_ids))
        else:
            dropped += 1
    return kept, dropped


@dataclass(frozen=True)
class AskResult:
    at: int
    sentences: list[CitedSentence]
    passages: list[RetrievedPassage]
    passages_only: bool
    dropped_sentences: int


def _format_blind_passages_prompt(
    passages: list[RetrievedPassage],
    question: str | None = None,
) -> str:
    # Deliberately omits novel title and author to reduce parametric spoiler leaks
    lines = ["PASSAGES:"]
    for p in passages:
        lines.append(f"[b{p.block_id}] (Ch {p.chapter_ordinal + 1}) {p.text}")
    if question is not None:
        lines.append(f"\nQUESTION: {question}")
    return "\n".join(lines)


def ask_story(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    question: str,
    at_position: int,
    top_k: int = 6,
    provider: AskAnswerProvider | None = None,
    embedder: Embedder | None = None,
    nli_verifier: Callable[[str, str], bool] | None = None,
) -> AskResult:
    passages = retrieve_passages(
        conn,
        novel_id=novel_id,
        question=question,
        at_position=at_position,
        top_k=top_k,
        embedder=embedder,
    )
    if not passages or provider is None:
        return AskResult(
            at=at_position,
            sentences=[],
            passages=passages,
            passages_only=True,
            dropped_sentences=0,
        )

    user_prompt = _format_blind_passages_prompt(passages, question=question)
    try:
        raw = provider.answer(ASK_SYSTEM_PROMPT, user_prompt)
    except ProviderError:
        return AskResult(
            at=at_position,
            sentences=[],
            passages=passages,
            passages_only=True,
            dropped_sentences=0,
        )

    passages_by_id = {p.block_id: p for p in passages}
    kept, dropped = verify_cited_sentences(
        raw, passages_by_id, nli_verifier=nli_verifier
    )
    return AskResult(
        at=at_position,
        sentences=kept,
        passages=passages,
        passages_only=(len(kept) == 0),
        dropped_sentences=dropped,
    )


def build_previously(
    conn: sqlite3.Connection,
    *,
    novel_id: int,
    at_position: int,
    window_blocks: int = 12,
    provider: AskAnswerProvider | None = None,
    embedder: Embedder | None = None,
    nli_verifier: Callable[[str, str], bool] | None = None,
) -> AskResult:
    """
    Generate a 3-line 'Previously' recap from the most recent blocks <= at_position
    using the exact same spoiler-filtered + verified pipeline.
    """
    ensure_novel_indexed(conn, novel_id, embedder=embedder)
    rows = conn.execute(
        """
        SELECT block_id, chapter_ordinal, block_ordinal, position, text
        FROM block_search
        WHERE novel_id = ? AND position <= ?
        ORDER BY position DESC
        LIMIT ?
        """,
        (novel_id, at_position, window_blocks),
    ).fetchall()

    passages = [
        RetrievedPassage(
            block_id=int(r["block_id"]),
            chapter_ordinal=int(r["chapter_ordinal"]),
            block_ordinal=int(r["block_ordinal"]),
            position=int(r["position"]),
            text=str(r["text"]),
            score=1.0,
        )
        for r in reversed(rows)
        if str(r["text"]).strip() and str(r["text"]).strip() != "***"
    ]

    if not passages:
        return AskResult(
            at=at_position,
            sentences=[],
            passages=[],
            passages_only=True,
            dropped_sentences=0,
        )

    if provider is not None:
        user_prompt = _format_blind_passages_prompt(passages)
        try:
            raw = provider.answer(PREVIOUSLY_SYSTEM_PROMPT, user_prompt)
            passages_by_id = {p.block_id: p for p in passages}
            kept, dropped = verify_cited_sentences(
                raw, passages_by_id, nli_verifier=nli_verifier
            )
            if kept:
                return AskResult(
                    at=at_position,
                    sentences=kept[:3],
                    passages=passages,
                    passages_only=False,
                    dropped_sentences=dropped,
                )
        except ProviderError:
            pass

    # Deterministic offline fallback: 3 most recent key lines with exact citations
    recent_three = [
        CitedSentence(text=p.text, block_ids=[p.block_id])
        for p in passages[-3:]
    ]
    return AskResult(
        at=at_position,
        sentences=recent_three,
        passages=passages,
        passages_only=False,
        dropped_sentences=0,
    )
