from __future__ import annotations

import re
from dataclasses import dataclass

from .ingest import build_shadow_string
from .models import AnnotatedBlock, LayoutType, RawBlock, Span

_SCENE_CUT_RE = re.compile(r"^\s*(\*{3,}|-{3,}|#{3,}|~{3,}|={3,})\s*$")
_SYSTEM_PANEL_RE = re.compile(r"^\[[^\[\]]{3,}\]$")

_SPEECH_VERBS = (
    r"said|asked|replied|whispered|shouted|muttered|snapped|murmured|"
    r"exclaimed|answered|called|yelled|growled|sighed|laughed|added|"
    r"continued|interrupted|hissed|cried|retorted|demanded|breathed"
)

# Matches: `Mara said`, `Captain Orsk replied`, or inverted `said Mara`
_POST_TAG_SUBJ_VERB_RE = re.compile(
    rf"^\s*([A-Z][a-zA-Z'\-]{{1,24}}(?:\s+[A-Z][a-zA-Z'\-]{{1,24}})?)\s+(?:{_SPEECH_VERBS})\b"
)
_POST_TAG_VERB_SUBJ_RE = re.compile(
    rf"^\s*(?:{_SPEECH_VERBS})\s+([A-Z][a-zA-Z'\-]{{1,24}}(?:\s+[A-Z][a-zA-Z'\-]{{1,24}})?)\b"
)
_PRE_TAG_RE = re.compile(
    rf"([A-Z][a-zA-Z'\-]{{1,24}}(?:\s+[A-Z][a-zA-Z'\-]{{1,24}})?)\s+(?:{_SPEECH_VERBS})[:,]?\s*$"
)

_NON_NAME_WORDS = {
    "He", "She", "They", "It", "We", "You", "I", "The", "A", "An",
    "This", "That", "These", "Those", "There", "Here", "Then", "When",
    "While", "Before", "After", "Suddenly", "Finally", "Quietly",
    "Softly", "Loudly", "Slowly", "Quickly", "Someone", "Nobody",
    "Everyone", "Anyone", "Voice", "Another",
}


@dataclass
class QuoteState:
    prev_ended_unclosed: bool = False
    prev_speaker_id: int | None = None
    prev_explicit_name: str | None = None


def _extract_explicit_name(narration: str, position: str) -> str | None:
    patterns = (
        (_POST_TAG_SUBJ_VERB_RE, _POST_TAG_VERB_SUBJ_RE)
        if position == "after"
        else (_PRE_TAG_RE,)
    )
    for pattern in patterns:
        m = pattern.search(narration)
        if not m:
            continue
        candidate = m.group(1).strip()
        first_word = candidate.split()[0]
        if first_word in _NON_NAME_WORDS:
            continue
        return candidate
    return None


def _resolve_unique_speaker(
    name: str | None,
    known_aliases: dict[str, set[int]] | None,
) -> int | None:
    if not name or not known_aliases:
        return None
    matches = known_aliases.get(name.casefold())
    if matches and len(matches) == 1:
        return next(iter(matches))
    return None


def _scan_quote_spans(shadow: str, continued_from_prev: bool) -> tuple[list[tuple[int, int, str]], bool]:
    """
    Partition shadow[0:len(shadow)] into contiguous ('speech' | 'narration') ranges.
    Returns (ranges, ended_unclosed).
    """
    n = len(shadow)
    if n == 0:
        return [], False

    ranges: list[tuple[int, int, str]] = []
    pos = 0
    in_quote = False

    # Multi-paragraph continuation: previous block opened '"' without closing,
    # and this block also opens with '"' at index 0.
    if continued_from_prev and shadow[0] == '"':
        in_quote = True
        seg_start = 0
        pos = 1
    else:
        seg_start = 0

    while pos < n:
        ch = shadow[pos]
        if ch == '"':
            if not in_quote:
                if pos > seg_start:
                    ranges.append((seg_start, pos, "narration"))
                seg_start = pos
                in_quote = True
            else:
                # Include closing quote inside the speech span
                ranges.append((seg_start, pos + 1, "speech"))
                seg_start = pos + 1
                in_quote = False
        pos += 1

    if seg_start < n:
        ranges.append((seg_start, n, "speech" if in_quote else "narration"))

    return ranges, in_quote


def run_deterministic_rules(
    blocks: list[RawBlock],
    known_aliases: dict[str, set[int]] | None = None,
) -> list[AnnotatedBlock]:
    """Run Rung 0 (structure) and Rung 1 (explicit tags) across a chapter's blocks."""
    results: list[AnnotatedBlock] = []
    state = QuoteState()

    for blk in blocks:
        text = blk.text
        shadow = build_shadow_string(text)

        # 1. Scene cut resets cross-block quote state
        if blk.is_hr or _SCENE_CUT_RE.match(shadow):
            state = QuoteState()
            spans = [Span(start=0, end=len(text), type="narration", source="rule")] if text else []
            results.append(
                AnnotatedBlock(
                    block_id=blk.ordinal,
                    ordinal=blk.ordinal,
                    text=text,
                    layout="scene_cut",
                    spans=spans,
                )
            )
            continue

        # 2. Bracketed LitRPG / system notice
        if _SYSTEM_PANEL_RE.match(shadow):
            state = QuoteState()
            results.append(
                AnnotatedBlock(
                    block_id=blk.ordinal,
                    ordinal=blk.ordinal,
                    text=text,
                    layout="system_panel",
                    spans=[Span(start=0, end=len(text), type="system", source="rule")],
                )
            )
            continue

        # 3. Whole-paragraph italic thought (no speech quotes)
        if blk.is_italic and '"' not in shadow:
            state = QuoteState()
            results.append(
                AnnotatedBlock(
                    block_id=blk.ordinal,
                    ordinal=blk.ordinal,
                    text=text,
                    layout="prose",
                    spans=[Span(start=0, end=len(text), type="thought", source="rule")],
                )
            )
            continue

        # 4. Quote scanning with multi-paragraph continuation support
        is_continuation = state.prev_ended_unclosed and shadow.startswith('"')
        raw_ranges, ended_unclosed = _scan_quote_spans(shadow, is_continuation)

        # Rung 1: Extract explicit speaker tag from narration spans inside the block
        explicit_name: str | None = None
        for idx, (s, e, kind) in enumerate(raw_ranges):
            if kind != "narration":
                continue
            seg = shadow[s:e]
            has_speech_before = idx > 0 and raw_ranges[idx - 1][2] == "speech"
            has_speech_after = idx + 1 < len(raw_ranges) and raw_ranges[idx + 1][2] == "speech"

            if has_speech_before:
                explicit_name = _extract_explicit_name(seg, position="after")
            if not explicit_name and has_speech_after:
                explicit_name = _extract_explicit_name(seg, position="before")
            if explicit_name:
                break

        speaker_id = _resolve_unique_speaker(explicit_name, known_aliases)
        if is_continuation and speaker_id is None and explicit_name is None:
            speaker_id = state.prev_speaker_id
            explicit_name = state.prev_explicit_name

        spans: list[Span] = []
        has_speech = False
        for idx, (s, e, kind) in enumerate(raw_ranges):
            if kind == "speech":
                has_speech = True
                spans.append(
                    Span(
                        start=s,
                        end=e,
                        type="speech",
                        speaker=speaker_id,
                        explicit_name=explicit_name,
                        continues_previous=(idx == 0 and is_continuation),
                        source="rule",
                    )
                )
            else:
                spans.append(Span(start=s, end=e, type="narration", source="rule"))

        layout: LayoutType = "exchange" if has_speech else "prose"
        results.append(
            AnnotatedBlock(
                block_id=blk.ordinal,
                ordinal=blk.ordinal,
                text=text,
                layout=layout,
                spans=spans,
            )
        )

        # Carry unclosed quote state to the next block; reset if closed or non-speech
        if ended_unclosed:
            state = QuoteState(
                prev_ended_unclosed=True,
                prev_speaker_id=speaker_id,
                prev_explicit_name=explicit_name,
            )
        else:
            state = QuoteState()

    # Carry the source heading hint through so staging never treats a title as a beat.
    return [
        ann.model_copy(update={"is_heading": True}) if raw.is_heading else ann
        for ann, raw in zip(results, blocks)
    ]
