"""Zero-model staging: deterministic letters, impact beats and scene moods.

The attribution ladder only produces beats and scene moods when a model answers.
Without one, Panel Mode would have nothing to stage, so these rules provide a
conservative fallback. Model output always takes precedence: callers only use
`rule_beat_ordinals` / `rule_scenes` when the ladder returned none.

Nothing here edits text. Letters only relabel a whole-block narration span as a
`document` span with identical offsets, so span integrity is unchanged.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from .models import AnnotatedBlock, Span

STAGING_VERSION = "staging-1"

MAX_BEATS = 3
MIN_BEAT_GAP = 8

_WORD_RE = re.compile(r"[A-Za-z']+")
_LETTER_OPEN_RE = re.compile(r"^(?:My\s+)?(?:Dear(?:est)?|To)\s+[A-Z][^,\n]{0,48},")
_ENDS_STRONG_RE = re.compile(r"(?:!|\.\.\.|…|—|-{2})[\"'”’]?$")
_ENDS_SENTENCE_RE = re.compile(r"[.!?…—][\"'”’]?$")

def _lex(words: str) -> frozenset[str]:
    return frozenset(words.split())


_MOOD_LEXICON: dict[str, frozenset[str]] = {
    "action": _lex(
        """
        blade blades sword swords gun guns shot shots fired bullet bullets punch punched
        kick kicked slash slashed struck strike stabbed charge charged dodge dodged
        explosion exploded blast clash clashed fight fought fighting attack attacked
        lunged swung parried roar roared crashed smashed
        """
    ),
    "tense": _lex(
        """
        danger dangerous threat fear feared afraid panic panicked terror trembling trembled
        froze frozen hide hid hiding chase chased chasing hunted escape fled flee run ran
        blood bleeding scream screamed shouted footsteps pursuers trap trapped warning
        heartbeat pounding tense nervous sweat cornered silence
        """
    ),
    "mystery": _lex(
        """
        fog mist misty strange stranger secret secrets mysterious mystery unknown hidden
        symbol symbols ritual clue clues riddle eerie shadow shadows whisper whispered
        masked mask veiled cloaked lantern candle candles occult cipher puzzle
        disappeared vanished curious odd peculiar
        """
    ),
    "somber": _lex(
        """
        grave graves funeral coffin mourn mourning grief grieving sorrow tears wept weeping
        died death dead loss lost lonely alone regret buried widow memorial farewell
        """
    ),
    "calm": _lex(
        """
        tea coffee breakfast dinner sunlight sunshine warm warmth smiled smiling laughed
        laughter gentle gently peaceful relaxed comfortable cozy garden bread morning
        cheerful pleasant soft softly
        """
    ),
}

# Per-1,000-word density a scene must reach before it is given a mood at all.
_MOOD_MIN_DENSITY = 7.0
_MOOD_MIN_HITS = 3


@dataclass(frozen=True)
class RuleScene:
    first_block: int  # block ordinal
    last_block: int  # block ordinal
    mood: str
    place_quote: str = ""


def _words(text: str) -> list[str]:
    return _WORD_RE.findall(text)


def _is_plain_narration(blk: AnnotatedBlock) -> bool:
    return (
        blk.layout == "prose"
        and len(blk.spans) == 1
        and blk.spans[0].type == "narration"
        and not blk.is_heading
    )


def stage_letters(blocks: list[AnnotatedBlock]) -> list[AnnotatedBlock]:
    """Relabel plain narration blocks that open like a letter ("Dear Mara,")."""
    out: list[AnnotatedBlock] = []
    for blk in blocks:
        if _is_plain_narration(blk) and _LETTER_OPEN_RE.match(blk.text.lstrip()):
            sp = blk.spans[0]
            doc_span = Span(
                start=sp.start,
                end=sp.end,
                type="document",
                score=sp.score,
                source=sp.source,
            )
            out.append(blk.model_copy(update={"layout": "letter", "spans": [doc_span]}))
        else:
            out.append(blk)
    return out


def _beat_score(blocks: list[AnnotatedBlock], idx: int) -> float:
    blk = blocks[idx]
    if not _is_plain_narration(blk) or idx < 2:
        return 0.0
    text = blk.text.strip()
    words = _words(text)
    n = len(words)
    if n == 0 or n > 9 or not _ENDS_SENTENCE_RE.search(text):
        return 0.0
    if text[0].islower():
        return 0.0

    score = 3.0 if n <= 4 else 2.0 if n <= 7 else 1.0
    if _ENDS_STRONG_RE.search(text):
        score += 1.0

    prev = blocks[idx - 1]
    if prev.layout in ("prose", "exchange") and len(_words(prev.text)) >= 35:
        score += 1.0
    if prev.layout == "beat" or _is_short(prev):
        score -= 1.5  # runs of short lines are rhythm, not a single impact

    nxt = blocks[idx + 1] if idx + 1 < len(blocks) else None
    if nxt is None or nxt.layout == "scene_cut":
        score += 1.5
    return score


def _is_short(blk: AnnotatedBlock) -> bool:
    return _is_plain_narration(blk) and len(_words(blk.text)) <= 9


def rule_beat_ordinals(blocks: list[AnnotatedBlock]) -> set[int]:
    """Pick at most three short, isolated impact lines, at least eight blocks apart."""
    scored = [
        (score, blk.ordinal)
        for idx, blk in enumerate(blocks)
        if (score := _beat_score(blocks, idx)) >= 3.5
    ]
    scored.sort(key=lambda t: (-t[0], t[1]))
    chosen: list[int] = []
    for _, ordinal in scored:
        if len(chosen) >= MAX_BEATS:
            break
        if all(abs(ordinal - c) >= MIN_BEAT_GAP for c in chosen):
            chosen.append(ordinal)
    return set(chosen)


def apply_beats(blocks: list[AnnotatedBlock], beat_ordinals: set[int]) -> list[AnnotatedBlock]:
    return [
        blk.model_copy(update={"layout": "beat"})
        if blk.ordinal in beat_ordinals and _is_plain_narration(blk)
        else blk
        for blk in blocks
    ]


def _scene_mood(blocks: list[AnnotatedBlock]) -> str:
    counts = {mood: 0 for mood in _MOOD_LEXICON}
    total = 0
    for blk in blocks:
        for w in _words(blk.text.lower()):
            total += 1
            for mood, lex in _MOOD_LEXICON.items():
                if w in lex:
                    counts[mood] += 1
    if total == 0:
        return "neutral"
    best_mood, best_hits = max(counts.items(), key=lambda kv: (kv[1], kv[0]))
    density = best_hits * 1000.0 / total
    if best_hits >= _MOOD_MIN_HITS and density >= _MOOD_MIN_DENSITY:
        return best_mood
    return "neutral"


def rule_scenes(blocks: list[AnnotatedBlock]) -> list[RuleScene]:
    """Split at scene cuts and give each scene a lexical mood (or neutral)."""
    if not blocks:
        return []
    scenes: list[RuleScene] = []
    current: list[AnnotatedBlock] = []

    def flush() -> None:
        if current:
            scenes.append(
                RuleScene(
                    first_block=current[0].ordinal,
                    last_block=current[-1].ordinal,
                    mood=_scene_mood(current),
                )
            )

    for blk in blocks:
        if blk.layout == "scene_cut":
            flush()
            current = []
            continue
        current.append(blk)
    flush()
    return scenes or [RuleScene(blocks[0].ordinal, blocks[-1].ordinal, "neutral")]


def stage_rules_only(blocks: list[AnnotatedBlock]) -> list[AnnotatedBlock]:
    """Letters plus rule beats, for chapters with no model answer."""
    lettered = stage_letters(blocks)
    return apply_beats(lettered, rule_beat_ordinals(lettered))
