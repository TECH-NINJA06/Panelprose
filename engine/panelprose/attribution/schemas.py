from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

CueKind = Literal["explicit", "pronoun", "none"]
MoodKind = Literal["neutral", "calm", "mystery", "tense", "action", "somber"]


class QuoteAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    q: int = Field(ge=1)
    speaker: str  # "c1".."cN", "unknown", or "new"
    cue: CueKind
    new_name: str | None


class SceneAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    first_block: int = Field(ge=0)
    mood: MoodKind
    place_quote: str | None


class BeatAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block: int = Field(ge=0)
    strength: int = Field(ge=1, le=3)


class ModelPassOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    quotes: list[QuoteAnswer]
    scenes: list[SceneAnswer]
    beats: list[BeatAnswer]


# Hand-verified strict JSON Schema (compatible with Groq json_schema strict:true & Ollama format)
ATTRIBUTION_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["quotes", "scenes", "beats"],
    "properties": {
        "quotes": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["q", "speaker", "cue", "new_name"],
                "properties": {
                    "q": {"type": "integer"},
                    "speaker": {"type": "string"},
                    "cue": {"type": "string", "enum": ["explicit", "pronoun", "none"]},
                    "new_name": {"type": ["string", "null"]},
                },
            },
        },
        "scenes": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["first_block", "mood", "place_quote"],
                "properties": {
                    "first_block": {"type": "integer"},
                    "mood": {
                        "type": "string",
                        "enum": ["neutral", "calm", "mystery", "tense", "action", "somber"],
                    },
                    "place_quote": {"type": ["string", "null"]},
                },
            },
        },
        "beats": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["block", "strength"],
                "properties": {
                    "block": {"type": "integer"},
                    "strength": {"type": "integer", "enum": [1, 2, 3]},
                },
            },
        },
    },
}


@dataclass(frozen=True)
class VerifiedModelOutput:
    quotes: dict[int, QuoteAnswer]
    scenes: list[SceneAnswer]
    beats: list[BeatAnswer]
    dropped_quotes: list[tuple[int, str]]
    dropped_scenes: int
    dropped_beats: int


def verify_model_output(
    raw_output: ModelPassOutput,
    *,
    asked_quote_ids: set[int],
    offered_codes: set[str],
    valid_block_ids: set[int],
    chapter_text: str,
    shadow_text: str,
) -> VerifiedModelOutput:
    """
    A valid schema is not a valid answer:
    - Each quote number must have been asked (no duplicates).
    - Each speaker code must be in offered_codes, "unknown", or "new".
    - Every new_name and place_quote must appear verbatim in the chapter text.
    Bad items are dropped individually; valid items are preserved.
    """
    valid_quotes: dict[int, QuoteAnswer] = {}
    dropped_quotes: list[tuple[int, str]] = []

    for qa in raw_output.quotes:
        if qa.q not in asked_quote_ids:
            dropped_quotes.append((qa.q, "unasked_quote_id"))
            continue
        if qa.q in valid_quotes:
            dropped_quotes.append((qa.q, "duplicate_quote_id"))
            continue

        if qa.speaker == "new":
            name = (qa.new_name or "").strip()
            if not name or (name not in chapter_text and name not in shadow_text):
                dropped_quotes.append((qa.q, "new_name_not_in_chapter"))
                continue
            valid_quotes[qa.q] = qa.model_copy(update={"new_name": name})
        elif qa.speaker == "unknown":
            valid_quotes[qa.q] = qa.model_copy(update={"new_name": None})
        elif qa.speaker in offered_codes:
            valid_quotes[qa.q] = qa.model_copy(update={"new_name": None})
        else:
            dropped_quotes.append((qa.q, f"unoffered_code:{qa.speaker}"))

    valid_scenes: list[SceneAnswer] = []
    dropped_scenes = 0
    for sc in raw_output.scenes:
        if sc.first_block not in valid_block_ids:
            dropped_scenes += 1
            continue
        place = (sc.place_quote or "").strip() if sc.place_quote else None
        if place and (place not in chapter_text and place not in shadow_text):
            # Drop hallucinated place quote but keep the scene mood anchor
            place = None
        valid_scenes.append(sc.model_copy(update={"place_quote": place}))

    valid_beats: list[BeatAnswer] = []
    dropped_beats = 0
    seen_beats: set[int] = set()
    for bt in raw_output.beats:
        if bt.block not in valid_block_ids or bt.block in seen_beats:
            dropped_beats += 1
            continue
        seen_beats.add(bt.block)
        valid_beats.append(bt)

    return VerifiedModelOutput(
        quotes=valid_quotes,
        scenes=valid_scenes,
        beats=valid_beats,
        dropped_quotes=dropped_quotes,
        dropped_scenes=dropped_scenes,
        dropped_beats=dropped_beats,
    )
