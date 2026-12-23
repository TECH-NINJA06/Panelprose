from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

SpanType = Literal["speech", "thought", "narration", "system", "document"]
LayoutType = Literal["prose", "exchange", "system_panel", "letter", "beat", "scene_cut"]
SourceKind = Literal["rule", "model", "escalation", "user"]


class RawBlock(BaseModel):
    model_config = ConfigDict(frozen=True)

    ordinal: int = Field(ge=0)
    start: int = Field(ge=0)
    end: int = Field(ge=0)
    text: str
    is_italic: bool = False
    is_heading: bool = False
    is_hr: bool = False


class Span(BaseModel):
    model_config = ConfigDict(frozen=True)

    start: int = Field(ge=0)
    end: int = Field(gt=0)
    type: SpanType
    speaker: int | None = None
    explicit_name: str | None = None
    continues_previous: bool = False
    score: float = Field(default=1.0, ge=0.0, le=1.0)
    source: SourceKind = "rule"


class AnnotatedBlock(BaseModel):
    model_config = ConfigDict(frozen=True)

    block_id: int
    ordinal: int
    text: str
    layout: LayoutType
    spans: list[Span]
    display_breaks: list[int] = Field(default_factory=list)
    is_heading: bool = False

    @model_validator(mode="after")
    def validate_span_integrity(self) -> AnnotatedBlock:
        verify_span_coverage(self.text, self.spans)
        return self


def verify_span_coverage(text: str, spans: list[Span]) -> None:
    """Enforce the invariant: sorted, non-overlapping, complete coverage of text."""
    if not text:
        if spans:
            raise ValueError("Empty block must have zero spans")
        return

    if not spans:
        raise ValueError("Non-empty block must have at least one span")

    cursor = 0
    pieces: list[str] = []
    for sp in spans:
        if sp.start != cursor:
            raise ValueError(
                f"Span gap/overlap: expected start {cursor}, got {sp.start}"
            )
        if sp.end <= sp.start or sp.end > len(text):
            raise ValueError(f"Invalid span bounds [{sp.start}, {sp.end}) for len {len(text)}")
        pieces.append(text[sp.start : sp.end])
        cursor = sp.end

    if cursor != len(text):
        raise ValueError(f"Spans ended at {cursor}, expected {len(text)}")
    if "".join(pieces) != text:
        raise ValueError("Joined spans do not reproduce canonical block text")
