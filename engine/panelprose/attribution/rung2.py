from __future__ import annotations

from dataclasses import dataclass

from ..models import AnnotatedBlock


@dataclass(frozen=True)
class QuoteRef:
    q_id: int
    block_ordinal: int
    span_index: int
    text: str
    rung1_speaker: str | None  # explicit_name or str(speaker_id) if resolved
    continues_previous: bool


@dataclass(frozen=True)
class Rung2Candidate:
    q_id: int
    candidate_speaker: str
    exchange_participants: tuple[str, str]
    distance_from_anchor: int


def extract_quote_refs(blocks: list[AnnotatedBlock]) -> list[QuoteRef]:
    """Assign 1-based sequential quote IDs across all speech spans in a chapter."""
    refs: list[QuoteRef] = []
    q_id = 1
    for blk in blocks:
        for s_idx, sp in enumerate(blk.spans):
            if sp.type != "speech":
                continue
            r1 = str(sp.speaker) if sp.speaker is not None else sp.explicit_name
            refs.append(
                QuoteRef(
                    q_id=q_id,
                    block_ordinal=blk.ordinal,
                    span_index=s_idx,
                    text=blk.text[sp.start : sp.end],
                    rung1_speaker=r1,
                    continues_previous=sp.continues_previous,
                )
            )
            q_id += 1
    return refs


def run_rung2_turn_taking(
    blocks: list[AnnotatedBlock],
    quotes: list[QuoteRef],
    *,
    max_gap_blocks: int = 2,
    max_untagged_run: int = 8,
) -> dict[int, Rung2Candidate]:
    """
    Propose alternating speakers inside contiguous two-person exchanges.
    Resets at scene_cuts, gaps > max_gap_blocks, or when a third explicit speaker enters.
    Never emitted directly as a shown speaker name.
    """
    scene_cut_ordinals = {b.ordinal for b in blocks if b.layout == "scene_cut"}
    candidates: dict[int, Rung2Candidate] = {}

    # Split quotes into contiguous exchange runs separated by scene cuts or long prose gaps
    runs: list[list[QuoteRef]] = []
    current_run: list[QuoteRef] = []
    for q in quotes:
        if not current_run:
            current_run.append(q)
            continue
        prev = current_run[-1]
        crossed_cut = any(
            prev.block_ordinal < cut < q.block_ordinal for cut in scene_cut_ordinals
        )
        if crossed_cut or (q.block_ordinal - prev.block_ordinal) > max_gap_blocks:
            runs.append(current_run)
            current_run = [q]
        else:
            current_run.append(q)
    if current_run:
        runs.append(current_run)

    for run in runs:
        # Collect unique explicit speakers in this exchange run (preserving order)
        seen_speakers: list[str] = []
        for q in run:
            if q.rung1_speaker and q.rung1_speaker not in seen_speakers:
                seen_speakers.append(q.rung1_speaker)

        # Rung 2 only fires on clean two-person exchanges
        if len(seen_speakers) != 2:
            continue

        speaker_a, speaker_b = seen_speakers[0], seen_speakers[1]
        pair = (speaker_a, speaker_b)

        def other(spk: str) -> str:
            return speaker_b if spk == speaker_a else speaker_a

        # Forward pass from anchored turns
        last_speaker: str | None = None
        last_block_ord: int | None = None
        dist = 0
        for q in run:
            if q.rung1_speaker is not None:
                last_speaker = q.rung1_speaker
                last_block_ord = q.block_ordinal
                dist = 0
                continue

            if last_speaker is None:
                continue

            # Same block or explicit multi-paragraph continuation keeps the same speaker
            if q.continues_previous or q.block_ordinal == last_block_ord:
                predicted = last_speaker
            else:
                predicted = other(last_speaker)
                dist += 1

            if dist <= max_untagged_run:
                candidates[q.q_id] = Rung2Candidate(
                    q_id=q.q_id,
                    candidate_speaker=predicted,
                    exchange_participants=pair,
                    distance_from_anchor=dist,
                )
                last_speaker = predicted
                last_block_ord = q.block_ordinal
            else:
                last_speaker = None

        # Backward pass for untagged lines right before the first anchor
        first_anchor_idx = next(
            (i for i, q in enumerate(run) if q.rung1_speaker is not None), None
        )
        if first_anchor_idx is not None and first_anchor_idx > 0:
            next_speaker = run[first_anchor_idx].rung1_speaker
            next_block = run[first_anchor_idx].block_ordinal
            dist = 0
            for idx in range(first_anchor_idx - 1, -1, -1):
                q = run[idx]
                if q.q_id in candidates or next_speaker is None:
                    break
                if run[idx + 1].continues_previous or q.block_ordinal == next_block:
                    predicted = next_speaker
                else:
                    predicted = other(next_speaker)
                    dist += 1
                if dist <= max_untagged_run:
                    candidates[q.q_id] = Rung2Candidate(
                        q_id=q.q_id,
                        candidate_speaker=predicted,
                        exchange_participants=pair,
                        distance_from_anchor=dist,
                    )
                    next_speaker = predicted
                    next_block = q.block_ordinal

    return candidates
