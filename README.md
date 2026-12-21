# PanelProse

**PanelProse** turns webnovel chapters into a paced, manhwa-style vertical scroll without changing a single word of the text. It runs locally on your machine, works completely offline with zero AI models, and progressively enhances chapters with speaker attribution, spoiler-safe story memory, multi-voice audio, and grounded Q&A when a model is available.

---

## Core Design Principles

1. **Zero-Breakage Text Integrity:** Raw chapter text is stored once as an immutable canonical string. All visual styling and speaker attribution live in a non-destructive span-offset layer—verified by Hypothesis property tests in CI and re-checked in the browser before rendering.
2. **Timeline-Gated Story Memory:** Character names, aliases, and identity reveals (`same_as`) are stored as append-only facts stamped with the exact `(chapter, block)` position where the story disclosed them. Every read filters `WHERE known_at <= :position` in SQL, preventing spoilers structurally rather than relying on prompts.
3. **Graceful Fallback Everywhere:** Deterministic rules (Rungs 0–1) run in milliseconds with zero tokens. If you are offline, hit a rate limit, or jump ahead to Chapter 50, the chapter opens immediately in clean prose and upgrades via scroll-safe Server-Sent Events (SSE) without shifting the line you are reading.
4. **Measured Attribution First:** A calibrated attribution ladder (Rungs 0–4) with strict JSON Schema validation, verbatim semantic checks, and a per-cue precision regression gate ensures Panel Mode and Cast Mode never amplify bad guesses.

---

## Features

* **Calm Mode & Panel Mode (`p`):** Switch seamlessly between comfortable, speaker-labeled prose and a deterministic vertical-scroll comic layout with alternating dialogue bubbles, pacing gutters, aligned monospace system cards, dramatic impact beats (capped at 3 per chapter), `@property` ambient mood lighting, and an opt-in Focus Beat dimming slider.
* **Spoiler-Free Cast Drawer (`c`):** Tracks every character up to the exact line currently in view (or up to your furthest finished chapter). Handles disguises and transitive identity reveals via Union-Find while keeping earlier chapters spoiler-free.
* **Inline Text-Anchored Corrections:** Click any speaker pill to reassign a speaker. Corrections anchor to the exact quote plus ±32 characters of surrounding context so they survive EPUB/TXT re-imports even when paragraph counts shift.
* **Attribution X-Ray (hold `X`):** Inspect the source (`rule`, `model`, `escalation`, `user`), calibrated score, and reasoning for every quote—and click any badge to save gold labels to `gold_labels.jsonl`.
* **Cast Mode Audio (`Listen`):** Multi-voice audio drama playback with span-level voice stitching (so `"Run," Mara said. "Now."` switches voices cleanly between character and narrator), 2-block lookahead caching, and zero-DOM-mutation word highlighting via the CSS Custom Highlight API.
* **Ask the Story So Far & "Previously" (`a`):** Position-filtered hybrid search (SQLite FTS5 + local embeddings) paired with a title/author-blind prompt and an extractive grounding verifier that drops memorized spoilers and links every claim back to its exact chapter line.

---

## Architecture

PanelProse is **two local processes and one SQLite file**—no cloud account, Redis broker, or Docker container required.

```text
┌────────────────────────────────────────────────────────────────────┐
│  Reader (Next.js App Router · TypeScript · Tailwind CSS)           │
│  Calm Mode · Panel Mode · Cast Audio · Cast Drawer · Ask · X-Ray   │
└───────────────────────────────┬────────────────────────────────────┘
                                │ HTTP (ETag) + SSE (127.0.0.1:8000)
┌───────────────────────────────▼────────────────────────────────────┐
│  Engine (Python 3.13 · FastAPI · Pydantic)                         │
│  Sandboxed Ingest · Rung 0–4 Ladder · cast_at() · Hybrid Ask       │
│  Leased Job Queue & Lookahead Worker                               │
└───────────────┬──────────────────────────────────┬─────────────────┘
                │                                  │ Optional (Keychain / .env)
┌───────────────▼────────────────┐   ┌─────────────▼─────────────────┐
│  SQLite (WAL · FTS5 · Vectors) │   │  Model Adapters               │
│  Canonical text, spans, facts, │   │  Groq · Gemini · Ollama       │
│  corrections, jobs, cache      │   │  (Local-only switch supported)│
└────────────────────────────────┘   └───────────────────────────────┘
```

---

## Quickstart

### Prerequisites

* **Python 3.13+** with [`uv`](https://docs.astral.sh/uv/)
* **Node.js 20+** with `npm`

### 1. Install Dependencies

```powershell
# Python engine
cd engine
uv sync

# Next.js reader
cd ..\reader
npm install
```

### 2. Run Both Processes (One Command)

From the repository root:

```powershell
.\scripts\start.ps1
```

Open **`http://localhost:3000`** and import `demo\the_fog_at_pier_nine.txt` (or any `.epub` / `.txt` file you own).

### 3. Optional: Configure Model API Keys

Store API keys in your OS keychain (Windows Credential Manager / macOS Keychain) or in a git-ignored `engine/.env` file (`GROQ_API_KEY=...`) passed via `uv run --env-file .env`:

```powershell
cd engine
uv run python -c "from panelprose.attribution.providers import set_api_key; set_api_key('groq', input('Groq API key: ').strip())"
```

You can also run completely offline using **Rules Only** or a local **Ollama** instance (`--local-only`).

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `[` / `]` | Previous / Next chapter |
| `p` | Toggle **Calm Mode** / **Panel Mode** |
| `c` | Toggle spoiler-free **Cast Drawer** |
| `a` | Toggle **Ask the Story So Far** |
| Hold `X` | Peek **Attribution X-Ray** overlay |
| `t` | Toggle Dark / Light theme |

---

## Evaluation & Benchmarks

PanelProse evaluates speaker attribution rung-by-rung against a 15-passage adversarial trap set covering disguises, name reveals, nested quotes, multi-paragraph continuations, non-system brackets, untagged group scenes, and prompt injection inside dialogue. CI replays recorded cassettes at zero cost and fails if headline **or per-cue** precision drops by more than 2 percentage points.

### Trap-Set Benchmark (Groq `gpt-oss-20b` + `120b` Offline Replay)

| Rung | Precision | Coverage | Explicit | Pronoun | Untagged (`none`) | ECE | Cost (USD) | Offline p95 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `1. rules_only` | 100.0% | 61.5% | 100.0% | n/a | n/a | 0.010 | $0.00000 | 0.5 ms |
| `2. +20b` | 91.7% | 92.3% | 100.0% | 100.0% | 60.0% | 0.099 | $0.00059 | 0.6 ms |
| `3. +escalation` | 92.0% | 96.2% | 100.0% | 100.0% | 66.7% | 0.064 | $0.00091 | 0.7 ms |
| `4. +calibration` | **100.0%** | **80.8%** | **100.0%** | n/a | **100.0%** | **0.046** | **$0.00091** | **0.7 ms** |

*Rungs 2–3 lift coverage from 61.5% to 96.2% while over-guessing two intentionally unattributable trap lines; Rung 4 calibration suppresses those low-margin guesses to restore **100.0% precision** and cut Expected Calibration Error from **0.099 → 0.046** at **$0.00091** total inference cost.*

### Running the Evaluation Harness

```powershell
cd engine

# Offline replay + per-cue regression gate (zero network calls)
uv run python -m panelprose.attribution.eval --mode replay --cassettes eval_cassettes --baseline eval_baseline.json

# Deterministic rules-only pass
uv run python -m panelprose.attribution.eval --mode rules

# Record fresh cassettes against Groq (.env) or Ollama (--local-only)
uv run --env-file .env python -m panelprose.attribution.eval --mode record --cassettes eval_cassettes --save-baseline eval_baseline.json
```

---

## Testing

### Engine Suite (27 tests — Integrity, Attribution, Leak Safety, 30-Question Spoiler Gate)

```powershell
cd engine
uv run python -m pytest -v
```

### Reader Suite (Typecheck + Playwright Reading Stability, Panel Snapshots, Cast & Ask)

With the reader running (`npm run dev` inside `reader\`):

```powershell
cd reader
npx tsc --noEmit
npx playwright test --reporter=list
```

### Regenerating TypeScript API Types

With `uvicorn` running on `127.0.0.1:8000`:

```powershell
.\scripts\gen-types.ps1
```

---

## Project Structure

```text
panelprose/
├── demo/
│   └── the_fog_at_pier_nine.txt    # Original copyright-free demo chapter
├── engine/
│   ├── eval_cassettes/             # Recorded copyright-free trap-set replay fixtures
│   ├── eval_baseline.json          # Locked per-cue precision regression baseline
│   ├── migrations/                 # SQLite schema + FTS5 search index
│   ├── panelprose/
│   │   ├── api.py                  # FastAPI routes, Host/Origin guard, SSE
│   │   ├── ask.py                  # Position-gated FTS5/vector Ask + verifier
│   │   ├── corrections.py          # Text-anchored corrections & reattachment
│   │   ├── ingest.py               # Sandboxed EPUB/TXT ingest + 1:1 shadow string
│   │   ├── memory.py               # cast_at() timeline memory + Union-Find reveals
│   │   ├── queue.py                # SQLite leased job queue & jump cancellation
│   │   ├── rules.py                # Rung 0–1 deterministic span rules
│   │   ├── worker.py               # Enrichment worker & versioned patch broker
│   │   └── attribution/            # Rung 2–4 ladder, providers, calibrator, eval CLI
│   └── tests/                      # 27 pytest + Hypothesis property tests
├── reader/
│   ├── src/
│   │   ├── app/                    # Next.js App Router page + @property mood CSS
│   │   ├── components/             # Calm/Panel renderers, Cast/Ask drawers, Audio bar
│   │   └── lib/                    # Panel layout engine, SSE hook, Cast audio, types
│   └── tests/                      # Playwright stability, snapshot, and E2E tests
└── scripts/
    ├── gen-types.ps1               # OpenAPI -> TypeScript generator
    └── start.ps1                   # One-command local launcher
```

---

## Security & Privacy

* **Untrusted Book Input:** EPUB archives are rejected if unpacked size exceeds 200 MB, entry count exceeds 5,000, or any entry attempts path traversal. Story text always renders as React text nodes, never raw HTML.
* **Local-Only Binding:** The API binds to `127.0.0.1` and enforces strict `Host` and `Origin` allowlists so other browser tabs cannot read your library.
* **Prompt-Injection Containment:** Attribution models have no tools, answer strictly with offered candidate codes, and any hallucinated name not appearing verbatim in the chapter is discarded.
