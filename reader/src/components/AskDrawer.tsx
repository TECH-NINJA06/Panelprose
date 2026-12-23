"use client";

import { useState } from "react";
import { apiFetch } from "../lib/api";
import type { components } from "../lib/api-types";
import { Drawer } from "./Drawer";
import { IconLock } from "./Icons";

type AskResponse = components["schemas"]["AskResponseDTO"];

interface Props {
  open: boolean;
  onClose: () => void;
  apiBase: string;
  novelId: number;
  atPosition: number;
  positionLabel: string;
  suggestedNames: string[];
  localOnly: boolean;
  onJumpToBlock: (chapterOrdinal: number, blockId: number) => void;
}

export function AskDrawer({
  open,
  onClose,
  apiBase,
  novelId,
  atPosition,
  positionLabel,
  suggestedNames,
  localOnly,
  onJumpToBlock,
}: Props) {
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<"ask" | "previously">("ask");
  const [result, setResult] = useState<AskResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const passageById = new Map((result?.passages ?? []).map((p) => [p.block_id, p]));

  const runAsk = async (q: string) => {
    if (!q.trim()) return;
    setLoading(true);
    setErr(null);
    setMode("ask");
    setAsked(q.trim());
    try {
      const res = await apiFetch(`${apiBase}/novels/${novelId}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q.trim(), at: atPosition, local_only: localOnly }),
      });
      if (!res.ok) {
        setErr("Could not query the story right now.");
        return;
      }
      setResult(await res.json());
    } catch {
      setErr("The engine is unreachable.");
    } finally {
      setLoading(false);
    }
  };

  const fetchPreviously = async () => {
    setLoading(true);
    setErr(null);
    setMode("previously");
    setAsked(null);
    try {
      const res = await apiFetch(
        `${apiBase}/novels/${novelId}/previously?at=${atPosition}&local_only=${localOnly}`
      );
      if (!res.ok) {
        setErr("Could not build a recap.");
        return;
      }
      setResult(await res.json());
    } catch {
      setErr("The engine is unreachable.");
    } finally {
      setLoading(false);
    }
  };

  const suggestions = [
    ...suggestedNames.slice(0, 3).map((n) => `Who is ${n}?`),
    "What just happened?",
  ];

  return (
    <Drawer
      open={open}
      onClose={onClose}
      ariaLabel="Ask the Story So Far"
      testId="ask-drawer"
      title="Ask the story so far"
      subtitle={
        <span className="inline-flex items-center gap-1.5">
          <IconLock size={12} /> Spoiler-locked · {positionLabel}
        </span>
      }
      toolbar={
        <div className="space-y-2.5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAsk(question);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              data-testid="ask-input"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Who is Orsk? Why did they leave?"
              className="pp-focusable flex-1 rounded-lg border border-[var(--pp-border)] bg-[var(--pp-surface)] px-3 py-2 text-[13px] outline-none placeholder:text-[var(--pp-muted)] focus:border-[var(--pp-border-strong)]"
            />
            <button
              type="submit"
              data-testid="ask-submit-btn"
              disabled={loading}
              className="pp-focusable rounded-lg bg-[var(--pp-accent)] px-4 py-2 text-[13px] font-semibold text-[var(--pp-accent-fg)] disabled:opacity-50"
            >
              {loading && mode === "ask" ? "…" : "Ask"}
            </button>
          </form>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="previously-btn"
              disabled={loading}
              onClick={fetchPreviously}
              className="pp-focusable rounded-full border border-[var(--pp-accent)]/50 bg-[var(--pp-accent-soft)] px-3 py-1 text-[12px] font-medium text-[var(--pp-fg)]"
            >
              {loading && mode === "previously" ? "Building recap…" : "✦ Previously…"}
            </button>
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                disabled={loading}
                onClick={() => {
                  setQuestion(s);
                  void runAsk(s);
                }}
                className="pp-focusable rounded-full border border-[var(--pp-border)] px-3 py-1 text-[12px] text-[var(--pp-muted)] hover:border-[var(--pp-border-strong)] hover:text-[var(--pp-fg)]"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-[13px]">
        {err && <p className="text-red-500">{err}</p>}

        {loading && (
          <div className="space-y-2" aria-label="Loading">
            {[80, 95, 60].map((w) => (
              <div key={w} className="h-3 animate-pulse rounded bg-[var(--pp-surface-2)]" style={{ width: `${w}%` }} />
            ))}
          </div>
        )}

        {!loading && !result && !err && (
          <div className="rounded-xl border border-dashed border-[var(--pp-border)] px-4 py-6 text-center text-[var(--pp-muted)]">
            Answers come only from lines you have already read, with a link to each one.
          </div>
        )}

        {!loading && result && (
          <>
            {asked && <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-[var(--pp-surface-2)] px-3.5 py-2">{asked}</div>}
            {result.sentences.length > 0 ? (
              <div className="space-y-2" data-testid="ask-answer-list">
                <div className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--pp-muted)]">
                  {mode === "previously" ? "Previously" : "Verified answer"}
                </div>
                {result.sentences.map((s, idx) => (
                  <p key={idx} className="rounded-xl border border-[var(--pp-border)] bg-[var(--pp-surface)] p-3 font-serif text-[14px] leading-relaxed">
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
                          className="ml-1 inline-flex rounded-md border px-1.5 py-0.5 align-middle font-mono text-[10px]"
                          style={{
                            borderColor: "color-mix(in srgb, var(--pp-xray) 45%, transparent)",
                            background: "var(--pp-xray-soft)",
                            color: "var(--pp-xray)",
                          }}
                        >
                          Ch {chOrd + 1}
                        </button>
                      );
                    })}
                  </p>
                ))}
              </div>
            ) : (
              <div data-testid="ask-passages-only-banner" className="rounded-lg border border-[var(--pp-border)] px-3 py-2 text-[var(--pp-muted)]">
                {result.passages.length > 0
                  ? "No model answer, so here are the matching passages from what you have read."
                  : "Nothing matching up to your current reading position."}
              </div>
            )}

            {result.passages.length > 0 && (
              <div className="space-y-2">
                <div className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--pp-muted)]">Supporting passages</div>
                {result.passages.map((p) => (
                  <button
                    key={p.block_id}
                    type="button"
                    onClick={() => onJumpToBlock(p.chapter_ordinal, p.block_id)}
                    className="pp-focusable block w-full rounded-xl border border-[var(--pp-border)] p-3 text-left hover:border-[var(--pp-border-strong)]"
                  >
                    <div className="mb-1 font-mono text-[10px] text-[var(--pp-muted)]">
                      Chapter {p.chapter_ordinal + 1} · Line {p.block_ordinal + 1}
                    </div>
                    <div className="font-serif leading-relaxed">{p.text}</div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
