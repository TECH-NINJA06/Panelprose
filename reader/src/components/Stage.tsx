"use client";

import { useEffect, useMemo, useRef } from "react";
import type { components } from "../lib/api-types";
import type { MoodKey } from "../lib/panelLayout";
import { normalizeMood } from "../lib/panelLayout";
import { MOOD_COLORS } from "../lib/theme";
import { IconChevronRight } from "./Icons";

type BlockDTO = components["schemas"]["BlockDTO"];
type SceneDTO = components["schemas"]["SceneDTO"];

/* ───────────────────────── Ambient mood effects ─────────────────────────
   Pure CSS particles behind the panels, keyed to the scene being read. */

function seeded(i: number, salt: number): number {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function MoodFx({ mood, enabled }: { mood: MoodKey; enabled: boolean }) {
  const embers = useMemo(
    () =>
      Array.from({ length: 26 }, (_, i) => ({
        left: `${seeded(i, 1) * 100}%`,
        delay: `${-seeded(i, 2) * 14}s`,
        dur: `${9 + seeded(i, 3) * 9}s`,
        drift: `${(seeded(i, 4) - 0.5) * 120}px`,
        size: 2 + Math.round(seeded(i, 5) * 2),
      })),
    []
  );
  const motes = useMemo(
    () =>
      Array.from({ length: 9 }, (_, i) => ({
        left: `${seeded(i, 6) * 100}%`,
        top: `${seeded(i, 7) * 100}%`,
        size: 80 + seeded(i, 8) * 160,
        dur: `${7 + seeded(i, 9) * 8}s`,
      })),
    []
  );
  if (!enabled) return null;
  const on = (m: MoodKey[]) => (m.includes(mood) ? "true" : "false");
  return (
    <div className="pp-moodfx" aria-hidden="true">
      <div className="pp-fx-layer" data-on={on(["mystery"])}>
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="pp-fog-blob"
            style={{ top: `${15 + i * 28}%`, animationDelay: `${-i * 15}s`, animationDuration: `${40 + i * 12}s` }}
          />
        ))}
      </div>
      <div className="pp-fx-layer" data-on={on(["action", "tense"])}>
        {embers.map((e, i) => (
          <span
            key={i}
            className="pp-ember"
            style={
              {
                left: e.left,
                width: e.size,
                height: e.size,
                animationDelay: e.delay,
                animationDuration: e.dur,
                "--drift": e.drift,
              } as React.CSSProperties
            }
          />
        ))}
      </div>
      <div className="pp-fx-layer" data-on={on(["tense"])}>
        <div className="pp-pulse" />
      </div>
      <div className="pp-fx-layer" data-on={on(["somber"])}>
        <div className="pp-rain" />
      </div>
      <div className="pp-fx-layer" data-on={on(["calm"])}>
        {motes.map((m, i) => (
          <span key={i} className="pp-mote" style={{ left: m.left, top: m.top, width: m.size, height: m.size, animationDuration: m.dur }} />
        ))}
      </div>
    </div>
  );
}

/* ───────────────────────── Mood strip (chapter minimap) ───────────────────────── */

export function MoodStrip({
  blocks,
  scenes,
  currentBlockId,
  beatIds,
  onJump,
}: {
  blocks: BlockDTO[];
  scenes: SceneDTO[];
  currentBlockId: number | null;
  beatIds: Set<number>;
  onJump: (blockId: number) => void;
}) {
  const segments = useMemo(() => {
    if (blocks.length === 0) return [];
    const idxById = new Map(blocks.map((b, i) => [b.block_id, i]));
    const starts = scenes
      .map((s) => ({ idx: idxById.get(s.first_block), mood: normalizeMood(s.mood), id: s.first_block }))
      .filter((s): s is { idx: number; mood: MoodKey; id: number } => s.idx !== undefined)
      .sort((a, b) => a.idx - b.idx);
    if (starts.length === 0 || starts[0].idx > 0) {
      starts.unshift({ idx: 0, mood: "neutral", id: blocks[0].block_id });
    }
    return starts.map((s, i) => ({
      ...s,
      end: i + 1 < starts.length ? starts[i + 1].idx : blocks.length,
    }));
  }, [blocks, scenes]);

  if (blocks.length < 8) return null;
  const total = blocks.length;
  const curIdx = Math.max(0, blocks.findIndex((b) => b.block_id === currentBlockId));

  return (
    <nav
      aria-label="Chapter mood map"
      className="fixed right-3 top-1/2 z-10 hidden h-[56vh] w-2.5 -translate-y-1/2 xl:block"
    >
      <div className="relative h-full w-full overflow-visible rounded-full bg-[var(--pp-surface-2)]">
        {segments.map((s) => (
          <button
            key={`${s.id}-${s.idx}`}
            type="button"
            onClick={() => onJump(s.id)}
            title={`${s.mood === "neutral" ? "Scene" : s.mood[0].toUpperCase() + s.mood.slice(1)} · line ${s.idx + 1}`}
            className="absolute inset-x-0 rounded-full opacity-80 transition-opacity hover:opacity-100"
            style={{
              top: `${(s.idx / total) * 100}%`,
              height: `calc(${((s.end - s.idx) / total) * 100}% - 3px)`,
              background: s.mood === "neutral" ? "var(--pp-border-strong)" : MOOD_COLORS[s.mood],
            }}
          />
        ))}
        {blocks.map((b, i) =>
          beatIds.has(b.block_id) ? (
            <span
              key={b.block_id}
              className="absolute -left-1 h-[3px] w-[18px] rounded bg-[var(--pp-fg)]"
              style={{ top: `${(i / total) * 100}%` }}
              aria-hidden="true"
            />
          ) : null
        )}
        <span
          className="absolute -left-[5px] h-5 w-5 -translate-y-1/2 rounded-full border-[3px] border-[var(--pp-bg)] bg-[var(--pp-accent)] shadow transition-[top] duration-300"
          style={{ top: `${((curIdx + 0.5) / total) * 100}%` }}
          aria-hidden="true"
        />
      </div>
    </nav>
  );
}

/* ───────────────────────── End of chapter ───────────────────────── */

export function ChapterEnd({
  ordinal,
  total,
  nextTitle,
  words,
  speakers,
  onNext,
  onReachedEnd,
}: {
  ordinal: number;
  total: number;
  nextTitle: string | null;
  words: number;
  speakers: number;
  onNext: () => void;
  onReachedEnd: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const firedRef = useRef(false);

  useEffect(() => {
    firedRef.current = false;
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !firedRef.current) {
          firedRef.current = true;
          onReachedEnd();
        }
      },
      { threshold: 0.6 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [ordinal, onReachedEnd]);

  const hasNext = ordinal + 1 < total;
  return (
    <div ref={ref} className="mx-auto mt-24 max-w-xl pb-8 text-center font-sans">
      <div className="mx-auto mb-5 flex w-40 items-center gap-3 text-[var(--pp-muted)]">
        <span className="h-px flex-1 bg-[var(--pp-border-strong)]" />
        <span className="h-1.5 w-1.5 rotate-45 bg-[var(--pp-accent)]" />
        <span className="h-px flex-1 bg-[var(--pp-border-strong)]" />
      </div>
      <div className="text-[11px] font-bold uppercase tracking-[0.3em] text-[var(--pp-muted)]">End of chapter {ordinal + 1}</div>
      <div className="mt-2 text-[13px] text-[var(--pp-muted)]">
        {words.toLocaleString()} words · {Math.max(1, Math.round(words / 230))} min · {speakers} speaker{speakers === 1 ? "" : "s"}
      </div>
      {hasNext ? (
        <button
          type="button"
          onClick={onNext}
          className="pp-focusable group mt-8 flex w-full items-center justify-between gap-4 rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-surface)] px-6 py-5 text-left shadow-lg transition-transform hover:-translate-y-0.5 hover:border-[var(--pp-accent)]"
        >
          <span className="min-w-0">
            <span className="block text-[11px] font-bold uppercase tracking-[0.2em] text-[var(--pp-accent)]">Next chapter</span>
            <span className="mt-1 block truncate font-serif text-[19px] font-semibold">{nextTitle ?? `Chapter ${ordinal + 2}`}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2 text-[12px] text-[var(--pp-muted)]">
            <kbd className="pp-kbd">]</kbd>
            <IconChevronRight size={22} className="text-[var(--pp-accent)] transition-transform group-hover:translate-x-1" />
          </span>
        </button>
      ) : (
        <div className="mt-8 rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-surface)] px-6 py-6">
          <div className="font-serif text-[20px] font-semibold">You&apos;ve reached the end.</div>
          <div className="mt-1 text-[13px] text-[var(--pp-muted)]">Every chapter of this book, read.</div>
        </div>
      )}
    </div>
  );
}
