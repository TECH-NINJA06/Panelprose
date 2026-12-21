"use client";

import { useState } from "react";
import type { components } from "../lib/api-types";

type AskResponse = components["schemas"]["AskResponseDTO"];

interface Props {
  open: boolean;
  onClose: () => void;
  apiBase: string;
  novelId: number;
  atPosition: number;
  positionLabel: string;
  onJumpToBlock: (chapterOrdinal: number, blockId: number) => void;
}

export function AskDrawer({
  open,
  onClose,
  apiBase,
  novelId,
  atPosition,
  positionLabel,
  onJumpToBlock,
}: Props) {
  const [question, setQuestion] = useState("");
  const [localOnly, setLocalOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<"ask" | "previously">("ask");
  const [result, setResult] = useState<AskResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (!open) return null;

  const passageById = new Map(
    (result?.passages ?? []).map((p) => [p.block_id, p])
  );

  const submitAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q) return;
    setLoading(true);
    setErr(null);
    setMode("ask");
    try {
      const res = await fetch(`${apiBase}/novels/${novelId}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          at: atPosition,
          local_only: localOnly,
        }),
      });
      if (!res.ok) {
        setErr("Could not query the story right now.");
        return;
      }
      setResult(await res.json());
    } catch {
      setErr("Engine unreachable.");
    } finally {
      setLoading(false);
    }
  };

  const fetchPreviously = async () => {
    setLoading(true);
    setErr(null);
    setMode("previously");
    try {
      const res = await fetch(
        `${apiBase}/novels/${novelId}/previously?at=${atPosition}&local_only=${localOnly}`
      );
      if (!res.ok) {
        setErr("Could not build recap.");
        return;
      }
      setResult(await res.json());
    } catch {
      setErr("Engine unreachable.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <aside
      aria-label="Ask the Story So Far"
      data-testid="ask-drawer"
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-md flex-col border-l border-[var(--pp-border)] bg-[var(--pp-bg)] shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-[var(--pp-border)] px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">Ask the Story So Far</h2>
          <p className="text-[11px] text-[var(--pp-muted)]">
            Spoiler-locked · {positionLabel}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-2 py-1 text-xs text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
          aria-label="Close Ask drawer"
        >
          ✕
        </button>
      </div>

      <div className="border-b border-[var(--pp-border)] px-4 py-3">
        <form onSubmit={submitAsk} className="flex gap-2">
          <input
            type="text"
            data-testid="ask-input"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="e.g. Who is Orsk? Why did they leave?"
            className="flex-1 rounded border border-[var(--pp-border)] bg-transparent px-2.5 py-1.5 text-xs text-[var(--pp-fg)]"
          />
          <button
            type="submit"
            data-testid="ask-submit-btn"
            disabled={loading}
            className="rounded border border-[var(--pp-border-strong)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--pp-dialogue-bg)] disabled:opacity-50"
          >
            {loading && mode === "ask" ? "…" : "Ask"}
          </button>
        </form>

        <div className="mt-2.5 flex items-center justify-between text-[11px] text-[var(--pp-muted)]">
          <button
            type="button"
            data-testid="previously-btn"
            disabled={loading}
            onClick={fetchPreviously}
            className="rounded border border-[var(--pp-border)] px-2.5 py-1 text-[var(--pp-fg)] hover:border-[var(--pp-border-strong)]"
          >
            {loading && mode === "previously" ? "Building…" : "Previously (3-line recap)"}
          </button>

          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={localOnly}
              onChange={(e) => setLocalOnly(e.target.checked)}
              className="accent-sky-400"
            />
            <span>Local-only</span>
          </label>
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-xs">
        {err && <p className="text-red-400">{err}</p>}

        {result && (
          <>
            {result.sentences.length > 0 ? (
              <div className="space-y-2.5" data-testid="ask-answer-list">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--pp-muted)]">
                  {mode === "previously" ? "Previously" : "Verified Answer"}
                </div>
                {result.sentences.map((s, idx) => (
                  <p
                    key={idx}
                    className="rounded-lg border border-[var(--pp-border)] bg-[var(--pp-dialogue-bg)] p-3 leading-relaxed text-[var(--pp-fg)]"
                  >
                    <span>{s.text}</span>{" "}
                    {s.block_ids.map((bid) => {
                      const p = passageById.get(bid);
                      const chOrd = p?.chapter_ordinal ?? 0;
                      return (
                        <button
                          key={bid}
                          type="button"
                          data-testid={`cite-${bid}`}
                          onClick={() => onJumpToBlock(chOrd, bid)}
                          className="ml-1 inline-flex rounded border border-sky-400/50 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/20"
                        >
                          Ch {chOrd + 1}
                        </button>
                      );
                    })}
                  </p>
                ))}
              </div>
            ) : (
              <div
                data-testid="ask-passages-only-banner"
                className="rounded border border-[var(--pp-border)] px-3 py-2 text-[var(--pp-muted)]"
              >
                {result.passages.length > 0
                  ? "Showing verified passages from the text read so far."
                  : "No matching passages found up to your current reading position."}
              </div>
            )}

            {result.passages.length > 0 && (
              <div className="space-y-2">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--pp-muted)]">
                  Supporting Passages
                </div>
                {result.passages.map((p) => (
                  <button
                    key={p.block_id}
                    type="button"
                    onClick={() => onJumpToBlock(p.chapter_ordinal, p.block_id)}
                    className="block w-full rounded border border-[var(--pp-border)] p-2.5 text-left hover:border-[var(--pp-border-strong)]"
                  >
                    <div className="mb-1 font-mono text-[10px] text-[var(--pp-muted)]">
                      Chapter {p.chapter_ordinal + 1} · Line {p.block_ordinal + 1}
                    </div>
                    <div className="leading-relaxed text-[var(--pp-fg)]">
                      {p.text}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
