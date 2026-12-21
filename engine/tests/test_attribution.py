from __future__ import annotations

from pathlib import Path

from panelprose.attribution.ladder import (
    CandidateEntry,
    DEFAULT_RUNG3_MODEL,
    DEFAULT_RUNG4_MODEL,
    run_attribution_ladder,
)
from panelprose.attribution.providers import (
    FallbackProviderChain,
    ProviderError,
    ProviderRequest,
    ProviderResult,
    ReplayProvider,
)
from panelprose.attribution.rung2 import extract_quote_refs, run_rung2_turn_taking
from panelprose.attribution.schemas import (
    ATTRIBUTION_JSON_SCHEMA,
    BeatAnswer,
    ModelPassOutput,
    QuoteAnswer,
    SceneAnswer,
    verify_model_output,
)
from panelprose.ingest import build_canonical_chapter
from panelprose.rules import run_deterministic_rules


class StubProvider:
    name = "stub"
    locality = "local"

    def __init__(self, responses_by_model: dict[str, ModelPassOutput], fail_times: int = 0) -> None:
        self.responses = responses_by_model
        self.fail_times = fail_times
        self.calls: list[ProviderRequest] = []

    def complete(self, req: ProviderRequest) -> ProviderResult:
        self.calls.append(req)
        if self.fail_times > 0:
            self.fail_times -= 1
            raise ProviderError("transient failure")
        return ProviderResult(
            output=self.responses[req.model],
            provider_name=self.name,
            model=req.model,
            locality="local",
            input_tokens=500,
            output_tokens=120,
            latency_ms=12,
        )


def test_strict_json_schema_contract() -> None:
    def check_obj(node: dict) -> None:
        if node.get("type") == "object":
            assert node.get("additionalProperties") is False
            props = set(node.get("properties", {}).keys())
            assert set(node.get("required", [])) == props
            for v in node["properties"].values():
                check_obj(v)
        elif node.get("type") == "array":
            check_obj(node["items"])

    check_obj(ATTRIBUTION_JSON_SCHEMA)


def test_semantic_verifier_drops_bad_quotes_and_keeps_valid_ones() -> None:
    chapter_text = 'Captain Orsk stepped into the lower gate.\n"Hold the line."'
    raw = ModelPassOutput(
        quotes=[
            QuoteAnswer(q=1, speaker="c1", cue="pronoun", new_name=None),
            QuoteAnswer(q=2, speaker="c99", cue="none", new_name=None),  # unoffered code
            QuoteAnswer(q=3, speaker="new", cue="explicit", new_name="Captain Orsk"),  # verbatim
            QuoteAnswer(q=4, speaker="new", cue="explicit", new_name="Invented Guy"),  # hallucinated
            QuoteAnswer(q=99, speaker="c1", cue="none", new_name=None),  # unasked q
        ],
        scenes=[
            SceneAnswer(first_block=0, mood="tense", place_quote="the lower gate"),
            SceneAnswer(first_block=1, mood="calm", place_quote="hallucinated palace"),
        ],
        beats=[
            BeatAnswer(block=1, strength=3),
            BeatAnswer(block=500, strength=2),  # invalid block
        ],
    )

    verified = verify_model_output(
        raw,
        asked_quote_ids={1, 2, 3, 4},
        offered_codes={"c1"},
        valid_block_ids={0, 1},
        chapter_text=chapter_text,
        shadow_text=chapter_text,
    )
    assert set(verified.quotes.keys()) == {1, 3}
    assert len(verified.dropped_quotes) == 3
    assert verified.scenes[0].place_quote == "the lower gate"
    assert verified.scenes[1].place_quote is None
    assert len(verified.beats) == 1


def test_rung2_alternation_on_two_person_exchange() -> None:
    ch = build_canonical_chapter(
        0,
        "Exchange",
        [
            ('"Open the gate," Mara said.', False, False, False),
            ('"Not a chance," Iven replied.', False, False, False),
            ('"You owe me."', False, False, False),
            ('"I owe you nothing."', False, False, False),
        ],
    )
    blocks = run_deterministic_rules(ch.blocks, known_aliases={"mara": {1}, "iven": {2}})
    refs = extract_quote_refs(blocks)
    r2 = run_rung2_turn_taking(blocks, refs)

    # q1 (Mara) and q2 (Iven) are Rung 1; q3 alternates to Mara (1), q4 to Iven (2)
    assert r2[3].candidate_speaker == "1"
    assert r2[4].candidate_speaker == "2"


def test_rung4_escalates_only_on_rung2_rung3_disagreement() -> None:
    ch = build_canonical_chapter(
        0,
        "Disagree",
        [
            ('"Open the gate," Mara said.', False, False, False),
            ('"Not a chance," Iven replied.', False, False, False),
            ('"You owe me."', False, False, False),  # R2 says Mara (c1); R3 wrongly says Iven (c2)
            ('"I owe you nothing."', False, False, False),  # R2 says Iven (c2); R3 agrees (c2)
        ],
    )
    candidates = [
        CandidateEntry(code="c1", character_id=1, canonical_name="Mara"),
        CandidateEntry(code="c2", character_id=2, canonical_name="Iven"),
    ]
    stub = StubProvider(
        responses_by_model={
            DEFAULT_RUNG3_MODEL: ModelPassOutput(
                quotes=[
                    QuoteAnswer(q=3, speaker="c2", cue="none", new_name=None),
                    QuoteAnswer(q=4, speaker="c2", cue="none", new_name=None),
                ],
                scenes=[],
                beats=[],
            ),
            DEFAULT_RUNG4_MODEL: ModelPassOutput(
                quotes=[
                    QuoteAnswer(q=3, speaker="c1", cue="none", new_name=None),
                ],
                scenes=[],
                beats=[],
            ),
        }
    )
    chain = FallbackProviderChain([stub], base_backoff_s=0.0)
    report = run_attribution_ladder(ch.blocks, candidates=candidates, provider_chain=chain)

    # Two calls total: Rung 3 for [3, 4], Rung 4 ONLY for disagreed [3]
    assert len(stub.calls) == 2
    assert "ASKED QUOTE IDS: [3, 4]" in stub.calls[0].user_prompt
    assert "ASKED QUOTE IDS: [3]" in stub.calls[1].user_prompt

    ev_by_q = {e.q_id: e for e in report.evidence}
    assert ev_by_q[3].rung_answered == "rung4"
    assert ev_by_q[3].resolved_speaker_id == 1
    assert ev_by_q[4].rung_answered == "rung3"
    assert ev_by_q[4].rungs_2_and_3_agree is True


def test_retry_failover_and_replay_cassette_roundtrip(tmp_path: Path) -> None:
    expected = ModelPassOutput(
        quotes=[QuoteAnswer(q=1, speaker="c1", cue="pronoun", new_name=None)],
        scenes=[],
        beats=[],
    )
    flaky = StubProvider({DEFAULT_RUNG3_MODEL: expected}, fail_times=1)
    recorder = ReplayProvider(tmp_path / "cassettes", inner=flaky, mode="record")
    req = ProviderRequest(
        system_prompt="sys",
        user_prompt="user",
        model=DEFAULT_RUNG3_MODEL,
    )

    # FallbackChain retries once and succeeds on attempt 2, recording the cassette
    chain = FallbackProviderChain([recorder], base_backoff_s=0.0)
    res1 = chain.complete(req)
    assert res1 is not None
    assert len(flaky.calls) == 2

    # Replay mode serves identically with zero inner calls
    replayer = ReplayProvider(tmp_path / "cassettes", inner=None, mode="replay")
    res2 = replayer.complete(req)
    assert res2.output == expected
    assert res2.locality == "replay"
