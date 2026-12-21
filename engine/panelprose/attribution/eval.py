from __future__ import annotations

import argparse
import json
import math
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from ..ingest import build_canonical_chapter
from .calibrator import LogisticCalibrator, compute_ece, fit_calibrator
from .ladder import (
    DEFAULT_RUNG3_MODEL,
    DEFAULT_RUNG4_MODEL,
    QuoteEvidence,
    run_attribution_ladder,
)
from .providers import (
    FallbackProviderChain,
    GeminiProvider,
    GroqProvider,
    OllamaProvider,
    ProviderResult,
    ReplayProvider,
)
from .schemas import CueKind
from .trap_set import GoldPassage, build_starter_trap_set

# Groq Dec 2026 pricing (USD per 1M tokens)
MODEL_PRICING_PER_1M: dict[str, tuple[float, float]] = {
    "20b": (0.17, 0.36),
    "120b": (0.33, 0.71),
}


@dataclass(frozen=True)
class RungMetrics:
    rung_name: str
    total_quotes: int
    shown_quotes: int
    correct_shown: int
    precision: float
    coverage: float
    per_cue_precision: dict[CueKind, float | None]
    per_cue_coverage: dict[CueKind, float | None]
    ece: float
    cost_usd: float
    p95_latency_ms: float


def estimate_call_cost_usd(call: ProviderResult) -> float:
    model_lc = call.model.lower()
    in_rate, out_rate = (0.0, 0.0)
    for key, rates in MODEL_PRICING_PER_1M.items():
        if key in model_lc:
            in_rate, out_rate = rates
            break
    return (call.input_tokens * in_rate + call.output_tokens * out_rate) / 1_000_000.0


def _p95(values: list[float]) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = max(0, min(len(ordered) - 1, math.ceil(0.95 * len(ordered)) - 1))
    return ordered[idx]


def _names_match(predicted: str | None, gold: str | None) -> bool:
    if predicted is None or gold is None:
        return False
    return predicted.strip().casefold() == gold.strip().casefold()


def evaluate_passages(
    passages: list[GoldPassage],
    *,
    rung_name: str,
    provider_chain: FallbackProviderChain | None,
    enable_escalation: bool,
    calibrator: LogisticCalibrator | None = None,
    display_threshold: float = 0.70,
) -> tuple[RungMetrics, list[tuple[QuoteEvidence, bool]]]:
    total_quotes = 0
    shown_quotes = 0
    correct_shown = 0
    cue_totals: dict[CueKind, int] = {"explicit": 0, "pronoun": 0, "none": 0}
    cue_shown: dict[CueKind, int] = {"explicit": 0, "pronoun": 0, "none": 0}
    cue_correct: dict[CueKind, int] = {"explicit": 0, "pronoun": 0, "none": 0}

    probs_and_labels: list[tuple[float, bool]] = []
    calibration_samples: list[tuple[QuoteEvidence, bool]] = []
    latencies_ms: list[float] = []
    total_cost = 0.0

    for passage in passages:
        chapter = build_canonical_chapter(0, passage.passage_id, list(passage.paragraphs))
        t0 = time.perf_counter()
        report = run_attribution_ladder(
            chapter.blocks,
            candidates=list(passage.candidates),
            provider_chain=provider_chain,
            rung3_model=DEFAULT_RUNG3_MODEL,
            rung4_model=DEFAULT_RUNG4_MODEL,
            enable_escalation=enable_escalation,
            display_threshold=0.0 if calibrator is not None else display_threshold,
        )
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)
        total_cost += sum(estimate_call_cost_usd(c) for c in report.provider_calls)

        ev_by_q = {ev.q_id: ev for ev in report.evidence}
        for gq in passage.quotes:
            total_quotes += 1
            cue_totals[gq.cue] += 1
            ev = ev_by_q.get(gq.q_id)
            if ev is None:
                continue

            is_correct = _names_match(ev.resolved_speaker_name, gq.gold_speaker)
            calibration_samples.append((ev, is_correct))

            if calibrator is not None:
                score = calibrator.score(ev)
                show = calibrator.should_display(ev)
            else:
                score = ev.raw_score
                show = (ev.resolved_speaker_name is not None) and (score >= display_threshold)

            if ev.resolved_speaker_name is not None:
                probs_and_labels.append((score, is_correct))

            if show:
                shown_quotes += 1
                cue_shown[gq.cue] += 1
                if is_correct:
                    correct_shown += 1
                    cue_correct[gq.cue] += 1

    precision = (correct_shown / shown_quotes) if shown_quotes else 1.0
    coverage = (shown_quotes / total_quotes) if total_quotes else 0.0

    per_cue_precision: dict[CueKind, float | None] = {}
    per_cue_coverage: dict[CueKind, float | None] = {}
    for cue in ("explicit", "pronoun", "none"):
        per_cue_precision[cue] = (
            (cue_correct[cue] / cue_shown[cue]) if cue_shown[cue] > 0 else None
        )
        per_cue_coverage[cue] = (
            (cue_shown[cue] / cue_totals[cue]) if cue_totals[cue] > 0 else None
        )

    metrics = RungMetrics(
        rung_name=rung_name,
        total_quotes=total_quotes,
        shown_quotes=shown_quotes,
        correct_shown=correct_shown,
        precision=precision,
        coverage=coverage,
        per_cue_precision=per_cue_precision,
        per_cue_coverage=per_cue_coverage,
        ece=compute_ece(probs_and_labels),
        cost_usd=total_cost,
        p95_latency_ms=_p95(latencies_ms),
    )
    return metrics, calibration_samples


def run_ladder_benchmark(
    test_passages: list[GoldPassage],
    *,
    calibration_passages: list[GoldPassage] | None = None,
    provider_chain: FallbackProviderChain | None = None,
    target_precision: float = 0.97,
) -> list[RungMetrics]:
    """Run all 4 rungs sequentially: rules_only -> +20b -> +escalation -> +calibration."""
    results: list[RungMetrics] = []

    m_rules, _ = evaluate_passages(
        test_passages,
        rung_name="1. rules_only",
        provider_chain=None,
        enable_escalation=False,
    )
    results.append(m_rules)

    if provider_chain is None:
        return results

    m_20b, _ = evaluate_passages(
        test_passages,
        rung_name="2. +20b",
        provider_chain=provider_chain,
        enable_escalation=False,
    )
    results.append(m_20b)

    m_esc, test_samples = evaluate_passages(
        test_passages,
        rung_name="3. +escalation",
        provider_chain=provider_chain,
        enable_escalation=True,
    )
    results.append(m_esc)

    # Fit calibrator strictly on novel-disjoint calibration split when supplied
    if calibration_passages:
        _, cal_samples = evaluate_passages(
            calibration_passages,
            rung_name="_cal_fit",
            provider_chain=provider_chain,
            enable_escalation=True,
        )
    else:
        cal_samples = test_samples

    calibrator = fit_calibrator(cal_samples, target_precision=target_precision)
    m_cal, _ = evaluate_passages(
        test_passages,
        rung_name="4. +calibration",
        provider_chain=provider_chain,
        enable_escalation=True,
        calibrator=calibrator,
    )
    results.append(m_cal)
    return results


def check_regression_gate(
    current: RungMetrics,
    baseline: RungMetrics,
    *,
    max_drop: float = 0.02,
) -> list[str]:
    """
    CI regression gate: fail if headline precision OR any per-cue precision
    (explicit, pronoun, none) drops by more than max_drop (default 2 percentage points).
    """
    violations: list[str] = []
    if current.precision < baseline.precision - max_drop:
        violations.append(
            f"Headline precision dropped {baseline.precision:.1%} -> {current.precision:.1%} "
            f"(limit -{max_drop:.1%})"
        )
    for cue in ("explicit", "pronoun", "none"):
        base_p = baseline.per_cue_precision.get(cue)
        curr_p = current.per_cue_precision.get(cue)
        if base_p is not None and curr_p is not None and curr_p < base_p - max_drop:
            violations.append(
                f"Per-cue precision ({cue}) dropped {base_p:.1%} -> {curr_p:.1%} "
                f"(limit -{max_drop:.1%})"
            )
    return violations


def format_eval_table(rows: list[RungMetrics]) -> str:
    def pct(v: float | None) -> str:
        return f"{v * 100:5.1f}%" if v is not None else "   n/a"

    header = (
        f"{'Rung':<18} | {'Prec':>6} | {'Cov':>6} | "
        f"{'Exp':>6} | {'Pron':>6} | {'None':>6} | "
        f"{'ECE':>5} | {'Cost($)':>8} | {'p95(ms)':>7}"
    )
    sep = "-" * len(header)
    lines = [header, sep]
    for r in rows:
        lines.append(
            f"{r.rung_name:<18} | {pct(r.precision):>6} | {pct(r.coverage):>6} | "
            f"{pct(r.per_cue_precision['explicit']):>6} | "
            f"{pct(r.per_cue_precision['pronoun']):>6} | "
            f"{pct(r.per_cue_precision['none']):>6} | "
            f"{r.ece:5.3f} | {r.cost_usd:8.5f} | {r.p95_latency_ms:7.1f}"
        )
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PanelProse attribution evaluation harness")
    parser.add_argument("--mode", choices=("rules", "replay", "record"), default="rules")
    parser.add_argument("--cassettes", type=Path, default=Path("eval_cassettes"))
    parser.add_argument("--baseline", type=Path, default=None)
    parser.add_argument("--save-baseline", type=Path, default=None)
    parser.add_argument("--local-only", action="store_true")
    args = parser.parse_args(argv)

    passages = build_starter_trap_set()
    chain: FallbackProviderChain | None = None

    if args.mode == "replay":
        chain = FallbackProviderChain([ReplayProvider(args.cassettes, mode="replay")], base_backoff_s=0.0)
    elif args.mode == "record":
        inner = FallbackProviderChain(
            [GroqProvider(), GeminiProvider(), OllamaProvider()],
            local_only=args.local_only,
        )
        chain = FallbackProviderChain([ReplayProvider(args.cassettes, inner=inner, mode="record")])

    rows = run_ladder_benchmark(passages, provider_chain=chain)
    print(format_eval_table(rows))

    final_row = rows[-1]
    if args.save_baseline:
        args.save_baseline.write_text(json.dumps(asdict(final_row), indent=2), encoding="utf-8")

    if args.baseline and args.baseline.exists():
        saved = json.loads(args.baseline.read_text(encoding="utf-8"))
        base_metrics = RungMetrics(**saved)
        violations = check_regression_gate(final_row, base_metrics)
        if violations:
            print("\nCI REGRESSION GATE FAILED:", file=sys.stderr)
            for v in violations:
                print(f"  - {v}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
