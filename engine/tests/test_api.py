from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

from panelprose.api import create_app

LIGHT_BG = "#F8F5EE"
SEPIA_BG = "#F3EAD7"  # sepia reuses the light slots
DARK_BG = "#0F1115"

# Must stay in sync with reader/src/lib/theme.ts
LIGHT_SLOTS = [
    "#B42318", "#9A3412", "#854D0E", "#4D6B12", "#166534", "#0F6E6E",
    "#0369A1", "#1D4ED8", "#4338CA", "#6D28D9", "#A21CAF", "#BE185D",
]
DARK_SLOTS = [
    "#F87171", "#FB923C", "#FACC15", "#A3E635", "#34D399", "#2DD4BF",
    "#38BDF8", "#60A5FA", "#818CF8", "#A78BFA", "#E879F9", "#FB7185",
]


def _rel_luminance(hex_color: str) -> float:
    h = hex_color.lstrip("#")
    r, g, b = (int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))

    def lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def _contrast_ratio(fg: str, bg: str) -> float:
    l1, l2 = _rel_luminance(fg), _rel_luminance(bg)
    hi, lo = max(l1, l2), min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)


def test_all_12_hue_slots_pass_wcag_aa_contrast() -> None:
    for idx, color in enumerate(LIGHT_SLOTS):
        ratio = _contrast_ratio(color, LIGHT_BG)
        assert ratio >= 4.5, f"Light slot {idx} ({color}) ratio {ratio:.2f} < 4.5"
        sepia = _contrast_ratio(color, SEPIA_BG)
        assert sepia >= 4.5, f"Sepia slot {idx} ({color}) ratio {sepia:.2f} < 4.5"
    for idx, color in enumerate(DARK_SLOTS):
        ratio = _contrast_ratio(color, DARK_BG)
        assert ratio >= 4.5, f"Dark slot {idx} ({color}) ratio {ratio:.2f} < 4.5"


def test_import_read_etag_and_progress_flow(tmp_path: Path) -> None:
    app = create_app(tmp_path / "test.db")
    client = TestClient(app)

    sample_txt = (
        "Endless gray fog drifted silently.\n\n"
        '“Run,” Mara said. “Now.”\n\n'
        "[Sequence 9: Seer — Potion Digestion: 45%]\n\n"
        "***\n\n"
        "Backlund slept beneath the soot."
    ).encode("utf-8")

    r1 = client.post("/novels", files={"file": ("sample.txt", sample_txt, "text/plain")})
    assert r1.status_code == 201
    novel_id = r1.json()["id"]
    assert r1.json()["deduplicated"] is False

    # Re-importing identical file deduplicates cleanly
    r2 = client.post("/novels", files={"file": ("sample.txt", sample_txt, "text/plain")})
    assert r2.status_code == 201
    assert r2.json()["id"] == novel_id
    assert r2.json()["deduplicated"] is True

    # First open compiles and returns an ETag
    ch_res = client.get(f"/novels/{novel_id}/chapters/0")
    assert ch_res.status_code == 200
    etag = ch_res.headers["etag"]
    doc = ch_res.json()
    assert len(doc["blocks"]) == 5
    assert doc["blocks"][1]["layout"] == "exchange"
    assert doc["blocks"][2]["layout"] == "system_panel"
    assert doc["blocks"][3]["layout"] == "scene_cut"

    # Conditional GET returns 304
    cached_res = client.get(
        f"/novels/{novel_id}/chapters/0",
        headers={"If-None-Match": etag},
    )
    assert cached_res.status_code == 304

    # Progress update
    prog = client.put(
        f"/novels/{novel_id}/progress",
        json={"position": 4, "finished_chapter": 0},
    )
    assert prog.status_code == 200
    assert prog.json()["furthest_finished"] == 99_999


def test_rejects_untrusted_origin(tmp_path: Path) -> None:
    client = TestClient(create_app(tmp_path / "test.db"))
    res = client.get("/novels", headers={"Origin": "https://evil.example"})
    assert res.status_code == 403


def test_first_open_2500_words_under_150ms(tmp_path: Path) -> None:
    client = TestClient(create_app(tmp_path / "bench.db"))
    para = '“Keep moving through the fog,” Mara whispered. ' + ("The iron streetlamps flickered softly in the cold mist. " * 6)
    chapter_txt = "\n\n".join([para] * 40).encode("utf-8")  # ~2,600 words

    imp = client.post("/novels", files={"file": ("bench.txt", chapter_txt, "text/plain")})
    novel_id = imp.json()["id"]

    t0 = time.perf_counter()
    res = client.get(f"/novels/{novel_id}/chapters/0")
    elapsed_ms = (time.perf_counter() - t0) * 1000

    assert res.status_code == 200
    assert elapsed_ms < 150.0, f"First open took {elapsed_ms:.1f}ms (target < 150ms)"
