"use client";

import { useEffect, useMemo, useState } from "react";
import type { components } from "../lib/api-types";
import { Crest } from "./Crest";
import { Drawer } from "./Drawer";
import { IconCheck, IconClose, IconMask, IconSearch } from "./Icons";

type ChapterMeta = components["schemas"]["ChapterMetaDTO"];

/* ───────────────────────── Table of contents ───────────────────────── */

export function TocDrawer({
  open,
  onClose,
  chapters,
  currentOrdinal,
  furthestFinished,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  chapters: ChapterMeta[];
  currentOrdinal: number;
  furthestFinished: number;
  onPick: (ordinal: number) => void;
}) {
  const [query, setQuery] = useState("");
  const finishedThrough = furthestFinished > 0 ? Math.floor(furthestFinished / 100_000) : -1;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return chapters.filter((c) => !q || c.title.toLowerCase().includes(q) || String(c.ordinal + 1) === q);
  }, [chapters, query]);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => {
      document.querySelector(`[data-toc-ordinal="${currentOrdinal}"]`)?.scrollIntoView({ block: "center" });
    }, 30);
    return () => window.clearTimeout(id);
  }, [open, currentOrdinal]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      side="left"
      width="max-w-sm"
      ariaLabel="Chapters"
      title="Chapters"
      subtitle={`${finishedThrough + 1} of ${chapters.length} finished`}
      toolbar={
        <label className="flex items-center gap-2 rounded-lg border border-[var(--pp-border)] bg-[var(--pp-surface)] px-2.5 py-1.5 text-[13px]">
          <IconSearch size={14} className="text-[var(--pp-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search titles or jump to a number"
            className="w-full bg-transparent outline-none placeholder:text-[var(--pp-muted)]"
          />
        </label>
      }
    >
      <ol className="-mx-2 space-y-0.5 text-[13px]">
        {shown.map((c) => {
          const current = c.ordinal === currentOrdinal;
          const done = c.ordinal <= finishedThrough;
          return (
            <li key={c.id}>
              <button
                type="button"
                data-toc-ordinal={c.ordinal}
                onClick={() => onPick(c.ordinal)}
                aria-current={current ? "true" : undefined}
                className={`pp-focusable flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left ${
                  current ? "bg-[var(--pp-accent-soft)] font-semibold" : "hover:bg-[var(--pp-dialogue-bg)]"
                }`}
              >
                <span className="w-8 shrink-0 text-right font-mono text-[11px] text-[var(--pp-muted)]">{c.ordinal + 1}</span>
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                {done && <IconCheck size={14} className="shrink-0 text-[var(--pp-accent)]" />}
              </button>
            </li>
          );
        })}
      </ol>
    </Drawer>
  );
}

/* ───────────────────────── Keyboard shortcuts ───────────────────────── */

const SHORTCUTS: [string, string][] = [
  ["[  ]", "Previous / next chapter"],
  ["p", "Calm ↔ Panel Mode"],
  ["c", "Cast drawer"],
  ["a", "Ask the story so far"],
  ["l", "Chapter list"],
  ["s", "Reading settings"],
  ["m", "Cycle art style (Webtoon · Manga · Noir)"],
  ["t", "Cycle theme"],
  ["hold X", "Peek attribution X-ray"],
  ["?", "This help"],
  ["Esc", "Close any panel"],
];

export function ShortcutsOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="pp-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Keyboard shortcuts"
        className="pp-pop w-full max-w-md rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-surface)] p-6 font-sans shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Keyboard shortcuts</h2>
          <button type="button" onClick={onClose} className="pp-iconbtn" aria-label="Close shortcuts">
            <IconClose size={16} />
          </button>
        </div>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-5 gap-y-2.5 text-[13.5px]">
          {SHORTCUTS.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="flex gap-1">
                {k.split(/\s{2}/).map((part) => (
                  <kbd key={part} className="pp-kbd">{part}</kbd>
                ))}
              </dt>
              <dd className="text-[var(--pp-fg-soft)]">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/* ───────────────────────── Toasts ───────────────────────── */

export interface ToastItem {
  id: number;
  title: string;
  body?: string;
  eyebrow?: string;
  crest?: { initials: string; color: string | null; seed: string };
  tone?: "info" | "error";
}

export function ToastStack({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
  return (
    <div className="pointer-events-none fixed bottom-24 left-5 z-40 flex w-[min(92vw,340px)] flex-col gap-2 font-sans" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pp-toast pointer-events-auto flex items-center gap-3 rounded-2xl border bg-[var(--pp-surface)]/95 p-3 pr-2 shadow-2xl backdrop-blur ${
            t.tone === "error" ? "border-red-500/40" : "border-[var(--pp-border-strong)]"
          }`}
        >
          {t.crest && <Crest initials={t.crest.initials} color={t.crest.color} seed={t.crest.seed} size={38} />}
          <div className="min-w-0 flex-1">
            {t.eyebrow && (
              <div className="text-[10px] font-bold uppercase tracking-[0.18em]" style={{ color: t.crest?.color ?? "var(--pp-accent)" }}>
                {t.eyebrow}
              </div>
            )}
            <div className="truncate text-[14px] font-semibold">{t.title}</div>
            {t.body && <div className="line-clamp-2 text-[12px] text-[var(--pp-muted)]">{t.body}</div>}
          </div>
          <button type="button" onClick={() => onDismiss(t.id)} className="pp-iconbtn shrink-0" aria-label="Dismiss">
            <IconClose size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/* ───────────────────────── Identity reveal card ───────────────────────── */

export interface RevealView {
  key: string;
  fromName: string;
  fromInitials: string;
  toName: string;
  toInitials: string;
  color: string | null;
  fromColor: string | null;
  evidence: string;
  chapterOrdinal: number;
  evidenceBlock: number;
  fromSeed: string;
  toSeed: string;
}

export function RevealCard({ reveal, onClose, onJump }: { reveal: RevealView; onClose: () => void; onJump: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="pp-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Identity revealed"
        className="pp-reveal relative w-full max-w-lg overflow-hidden rounded-3xl border border-[var(--pp-border-strong)] bg-[var(--pp-surface)] p-8 text-center font-sans shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pp-speedlines" aria-hidden="true" style={{ opacity: 0.08 }} />
        <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-[var(--pp-accent)]/50 bg-[var(--pp-accent-soft)] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.24em] text-[var(--pp-accent)]">
          <IconMask size={14} /> Identity revealed
        </div>
        <div className="flex items-center justify-center gap-5">
          <div className="pp-reveal-from flex flex-col items-center gap-2">
            <Crest initials={reveal.fromInitials} color={reveal.fromColor} seed={reveal.fromSeed} size={72} />
            <span className="text-[15px] font-semibold text-[var(--pp-muted)] line-through decoration-[var(--pp-accent)] decoration-2">{reveal.fromName}</span>
          </div>
          <span className="pb-7 text-3xl uppercase tracking-wider text-[var(--pp-accent)]" style={{ fontFamily: "var(--font-display)" }}>
            is
          </span>
          <div className="pp-reveal-to flex flex-col items-center gap-2">
            <Crest initials={reveal.toInitials} color={reveal.color} seed={reveal.toSeed} size={88} />
            <span className="text-[18px] font-bold" style={{ color: reveal.color ?? undefined }}>
              {reveal.toName}
            </span>
          </div>
        </div>
        <blockquote className="mx-auto mt-7 max-w-sm font-serif text-[17px] italic leading-relaxed text-[var(--pp-fg-soft)]">“{reveal.evidence}”</blockquote>
        <div className="mt-1 text-[12px] text-[var(--pp-muted)]">Chapter {reveal.chapterOrdinal + 1}</div>
        <div className="mt-7 flex justify-center gap-2">
          <button type="button" onClick={onJump} className="pp-focusable rounded-xl border border-[var(--pp-border)] px-4 py-2 text-[13px] font-medium hover:border-[var(--pp-border-strong)]">
            Show me the line
          </button>
          <button type="button" onClick={onClose} className="pp-focusable rounded-xl bg-[var(--pp-accent)] px-4 py-2 text-[13px] font-semibold text-[var(--pp-accent-fg)]">
            Keep reading
          </button>
        </div>
      </div>
    </div>
  );
}
