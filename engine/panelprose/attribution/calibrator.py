from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

from .ladder import QuoteEvidence

FEATURE_NAMES = (
    "bias",
    "is_rung1",
    "is_rung4",
    "cue_explicit",
    "cue_pronoun",
    "rungs_2_3_agree",
    "rungs_2_3_disagree",
    "norm_mention_dist",
    "norm_scene_chars",
)


def extract_features(ev: QuoteEvidence) -> list[float]:
    return [
        1.0,
        1.0 if ev.rung_answered == "rung1" else 0.0,
        1.0 if ev.rung_answered == "rung4" else 0.0,
        1.0 if ev.cue == "explicit" else 0.0,
        1.0 if ev.cue == "pronoun" else 0.0,
        1.0 if ev.rungs_2_and_3_agree is True else 0.0,
        1.0 if ev.rungs_2_and_3_agree is False else 0.0,
        min(ev.distance_to_explicit_mention, 10) / 10.0,
        min(ev.scene_character_count, 8) / 8.0,
    ]


def _sigmoid(z: float) -> float:
    if z >= 0:
        return 1.0 / (1.0 + math.exp(-z))
    ez = math.exp(z)
    return ez / (1.0 + ez)


@dataclass(frozen=True)
class LogisticCalibrator:
    weights: tuple[float, ...]
    display_threshold: float
    target_precision: float = 0.97

    def score(self, ev: QuoteEvidence) -> float:
        if ev.resolved_speaker_name is None:
            return 0.0
        if ev.source == "user":
            return 1.0
        feats = extract_features(ev)
        z = sum(w * x for w, x in zip(self.weights, feats, strict=True))
        return _sigmoid(z)

    def should_display(self, ev: QuoteEvidence) -> bool:
        return self.score(ev) >= self.display_threshold

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(
                {
                    "feature_names": list(FEATURE_NAMES),
                    "weights": list(self.weights),
                    "display_threshold": self.display_threshold,
                    "target_precision": self.target_precision,
                },
                indent=2,
            ),
            encoding="utf-8",
        )

    @classmethod
    def load(cls, path: Path) -> LogisticCalibrator:
        data = json.loads(path.read_text(encoding="utf-8"))
        return cls(
            weights=tuple(float(w) for w in data["weights"]),
            display_threshold=float(data["display_threshold"]),
            target_precision=float(data.get("target_precision", 0.97)),
        )


def fit_calibrator(
    samples: list[tuple[QuoteEvidence, bool]],
    *,
    target_precision: float = 0.97,
    l2: float = 0.5,
    epochs: int = 500,
    lr: float = 0.25,
) -> LogisticCalibrator:
    """
    Fit L2-regularized logistic regression on calibration-novel quotes where a speaker
    was proposed, then pick the lowest threshold that achieves >= target_precision.
    """
    usable = [(extract_features(ev), 1.0 if ok else 0.0) for ev, ok in samples if ev.resolved_speaker_name]
    n_features = len(FEATURE_NAMES)
    if not usable:
        return LogisticCalibrator(
            weights=tuple(0.0 for _ in range(n_features)),
            display_threshold=0.95,
            target_precision=target_precision,
        )

    weights = [0.0] * n_features
    n = float(len(usable))

    for _ in range(epochs):
        grads = [0.0] * n_features
        for feats, y in usable:
            p = _sigmoid(sum(w * x for w, x in zip(weights, feats, strict=True)))
            err = p - y
            for j in range(n_features):
                grads[j] += err * feats[j]
        for j in range(n_features):
            # Do not L2-penalize the bias term (index 0)
            reg = (l2 * weights[j]) if j > 0 else 0.0
            weights[j] -= lr * ((grads[j] + reg) / n)

    scored = sorted(
        [
            (_sigmoid(sum(w * x for w, x in zip(weights, feats, strict=True))), y == 1.0)
            for feats, y in usable
        ],
        key=lambda item: item[0],
    )

    # Sweep unique thresholds ascending to maximize coverage while meeting target_precision
    chosen_threshold = 0.99
    unique_scores = sorted({round(p, 6) for p, _ in scored})
    for thr in unique_scores:
        shown = [ok for p, ok in scored if p >= thr]
        if not shown:
            continue
        prec = sum(1 for ok in shown if ok) / len(shown)
        if prec >= target_precision:
            chosen_threshold = thr
            break

    return LogisticCalibrator(
        weights=tuple(weights),
        display_threshold=chosen_threshold,
        target_precision=target_precision,
    )


def compute_ece(probs_and_labels: list[tuple[float, bool]], n_bins: int = 10) -> float:
    """Expected Calibration Error across equal-width probability bins."""
    if not probs_and_labels:
        return 0.0
    total = len(probs_and_labels)
    ece = 0.0
    for b in range(n_bins):
        lo = b / n_bins
        hi = (b + 1) / n_bins
        bucket = [
            (p, ok)
            for p, ok in probs_and_labels
            if (lo <= p < hi) or (b == n_bins - 1 and p == 1.0)
        ]
        if not bucket:
            continue
        avg_conf = sum(p for p, _ in bucket) / len(bucket)
        avg_acc = sum(1.0 for _, ok in bucket if ok) / len(bucket)
        ece += (len(bucket) / total) * abs(avg_acc - avg_conf)
    return ece
