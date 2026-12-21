from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from panelprose.api import create_app
from panelprose.attribution.calibrator import compute_ece, fit_calibrator
from panelprose.attribution.eval import (
    RungMetrics,
    check_regression_gate,
    format_eval_table,
    run_ladder_benchmark,
)
from panelprose.attribution.ladder import QuoteEvidence
from panelprose.attribution.trap_set import build_starter_trap_set


def _make_ev(
    q_id: int,
    *,
    rung: str = "rung3",
    cue: str = "pronoun",
    agree: bool | None = True,
    dist: int = 1,
    chars: int = 2,
    name: str | None = "Mara",
) -> QuoteEvidence:
    return QuoteEvidence(
        q_id=q_id,
        block_ordinal=q_id,
        span_index=0,
        rung_answered=rung,  # type: ignore[arg-type]
        cue=cue,  # type: ignore[arg-type]
        rungs_2_and_3_agree=agree,
        distance_to_explicit_mention=dist,
        scene_character_count=chars,
        resolved_speaker_id=1 if name else None,
        resolved_speaker_name=name,
        raw_score=0.85,
        source="model",
    )


def test_calibrator_learns_high_precision_threshold_and_roundtrips(tmp_path: Path) -> None:
    samples: list[tuple[QuoteEvidence, bool]] = []
    # High-confidence explicit/agreeing quotes are right
    for i in range(40):
        samples.append((_make_ev(i, rung="rung1", cue="explicit", agree=True, dist=0, chars=2), True))
    # Weak far-away disagreeing group-scene quotes are mostly wrong
    for i in range(40, 60):
        samples.append((_make_ev(i, rung="rung3", cue="none", agree=False, dist=9, chars=6), False))

    cal = fit_calibrator(samples, target_precision=0.97)
    strong = _make_ev(100, rung="rung1", cue="explicit", agree=True, dist=0, chars=2)
    weak = _make_ev(101, rung="rung3", cue="none", agree=False, dist=9, chars=6)

    assert cal.score(strong) > cal.score(weak)
    assert cal.should_display(strong) is True
    assert cal.should_display(weak) is False

    # Save/load roundtrip
    out = tmp_path / "calibrator.json"
    cal.save(out)
    loaded = cal.load(out)
    assert loaded == cal
    assert 0.0 <= compute_ece([(0.9, True), (0.1, False)]) <= 0.15


def test_ci_gate_catches_per_cue_regression_even_when_headline_holds() -> None:
    baseline = RungMetrics(
        rung_name="4. +calibration",
        total_quotes=300,
        shown_quotes=260,
        correct_shown=254,
        precision=0.977,
        coverage=0.867,
        per_cue_precision={"explicit": 0.995, "pronoun": 0.960, "none": 0.940},
        per_cue_coverage={"explicit": 0.99, "pronoun": 0.85, "none": 0.70},
        ece=0.02,
        cost_usd=0.01,
        p95_latency_ms=120.0,
    )
    # Headline precision only drops 0.7 pts (still passes headline gate),
    # but untagged ("none") precision craters by 10 pts -> v2.1 gate MUST catch it.
    regressed = RungMetrics(
        rung_name="4. +calibration",
        total_quotes=300,
        shown_quotes=260,
        correct_shown=252,
        precision=0.970,
        coverage=0.867,
        per_cue_precision={"explicit": 0.995, "pronoun": 0.955, "none": 0.840},
        per_cue_coverage={"explicit": 0.99, "pronoun": 0.85, "none": 0.70},
        ece=0.04,
        cost_usd=0.01,
        p95_latency_ms=120.0,
    )
    violations = check_regression_gate(regressed, baseline, max_drop=0.02)
    assert len(violations) == 1
    assert "(none)" in violations[0]


def test_trap_set_runs_cleanly_in_rules_mode() -> None:
    traps = build_starter_trap_set()
    assert len(traps) == 15
    rows = run_ladder_benchmark(traps, provider_chain=None)
    assert len(rows) == 1
    table = format_eval_table(rows)
    assert "1. rules_only" in table
    # Rung 1 explicit rules should have near-perfect precision on the trap set
    assert rows[0].precision >= 0.95


def test_inspect_and_gold_label_endpoints(tmp_path: Path) -> None:
    client = TestClient(create_app(tmp_path / "xray.db"))
    sample = '“Run,” Mara said. “Now.”\n\n“Who is there?”'.encode("utf-8")
    imp = client.post("/novels", files={"file": ("xray.txt", sample, "text/plain")})
    novel_id = imp.json()["id"]

    ch_list = client.get(f"/novels/{novel_id}/chapters").json()
    chapter_id = ch_list[0]["id"]

    insp = client.get(f"/chapters/{chapter_id}/inspect")
    assert insp.status_code == 200
    items = insp.json()["items"]
    assert len(items) == 3
    assert items[0]["q_id"] == 1
    assert items[0]["explicit_name"] == "Mara"
    assert items[2]["explicit_name"] is None

    saved = client.post(
        f"/chapters/{chapter_id}/gold-labels",
        json={
            "q_id": 3,
            "block_id": items[2]["block_id"],
            "span_index": items[2]["span_index"],
            "quote_text": items[2]["quote_text"],
            "gold_speaker": "Iven",
            "cue": "none",
        },
    )
    assert saved.status_code == 200
    assert saved.json() == {"saved": True, "total_labeled": 1}
