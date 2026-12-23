"use client";

import { useState } from "react";
import { API_BASE } from "../lib/api";
import type { components } from "../lib/api-types";
import { hashString, type ArtStyle } from "../lib/theme";
import { IconBook, IconUpload } from "./Icons";
import { Logo } from "./TopBar";

type NovelSummary = components["schemas"]["NovelSummaryDTO"];

interface Props {
  novels: NovelSummary[];
  engineOnline: boolean | null;
  needsKey: "missing" | "wrong" | null;
  onUnlock: (key: string) => void;
  uploading: boolean;
  styleFor: (novelId: number) => ArtStyle;
  onOpen: (novel: NovelSummary) => void;
  onImport: (file: File) => void;
}

export function Library({ novels, engineOnline, needsKey, onUnlock, uploading, styleFor, onOpen, onImport }: Props) {
  const [dragging, setDragging] = useState(false);
  const [key, setKey] = useState("");
  const isLocal = /127\.0\.0\.1|localhost/.test(API_BASE);

  if (needsKey) {
    return (
      <section className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-5 text-center font-sans">
        <Logo size={52} />
        <h1 className="mt-6 font-serif text-3xl font-semibold">This library is private</h1>
        <p className="mt-2 text-[14px] text-[var(--pp-muted)]">
          Enter the access key set as <code className="font-mono text-[12.5px]">PANELPROSE_ACCESS_TOKEN</code> on the engine. It is saved in this browser only.
        </p>
        <form
          className="mt-6 flex w-full gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onUnlock(key);
          }}
        >
          <input
            type="password"
            autoFocus
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Access key"
            aria-label="Access key"
            className="pp-focusable flex-1 rounded-xl border border-[var(--pp-border)] bg-[var(--pp-surface)] px-3.5 py-2.5 text-[14px] outline-none"
          />
          <button type="submit" className="pp-focusable rounded-xl bg-[var(--pp-accent)] px-4 text-[14px] font-semibold text-[var(--pp-accent-fg)]">
            Unlock
          </button>
        </form>
        {needsKey === "wrong" && <p className="mt-3 text-[13px] text-red-500">That key was not accepted.</p>}
      </section>
    );
  }

  const handleFiles = (files: FileList | null) => {
    const f = files?.[0];
    if (f) onImport(f);
  };

  return (
    <section
      className="mx-auto max-w-6xl px-5 pb-24 pt-24 font-sans"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        handleFiles(e.dataTransfer.files);
      }}
    >
      <div className="mb-12 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-[var(--pp-border)] px-3 py-1 text-[11.5px] text-[var(--pp-muted)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--pp-accent)]" /> Every word kept. Nothing invented.
          </div>
          <h1 className="font-serif text-4xl font-semibold tracking-tight md:text-5xl">Your library</h1>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-[var(--pp-muted)]">
            Webnovels, staged like a vertical-scroll comic. Speech bubbles, impact beats and mood
            lighting from the text you already own — read calmly, or flip to Panel Mode.
          </p>
        </div>
        <label className="pp-focusable inline-flex cursor-pointer items-center gap-2 self-start rounded-xl bg-[var(--pp-accent)] px-4 py-2.5 text-[14px] font-semibold text-[var(--pp-accent-fg)] shadow-lg transition-transform hover:-translate-y-0.5 md:self-auto">
          <IconUpload size={17} />
          {uploading ? "Importing…" : "Import EPUB or TXT"}
          <input
            type="file"
            accept=".epub,.txt"
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = "";
            }}
            disabled={uploading}
            className="hidden"
          />
        </label>
      </div>

      {engineOnline === false && (
        <div className="mb-10 rounded-2xl border border-red-500/30 bg-red-500/5 p-5 text-[14px]">
          <div className="font-semibold text-red-500">{isLocal ? "The engine isn't running" : "Waking up the engine…"}</div>
          {!isLocal ? (
            <p className="mt-1 text-[var(--pp-muted)]">
              A sleeping server can take up to a minute to start. This page retries on its own.
            </p>
          ) : (
          <p className="mt-1 text-[var(--pp-muted)]">
            Start both processes from the repository root with{" "}
            <code className="rounded bg-[var(--pp-surface-2)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--pp-fg)]">.\scripts\start.ps1</code>{" "}
            — or just the engine with{" "}
            <code className="rounded bg-[var(--pp-surface-2)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--pp-fg)]">uv run python -m uvicorn panelprose.api:app</code>.
          </p>
          )}
        </div>
      )}

      {novels.length === 0 ? (
        <div
          className={`flex flex-col items-center justify-center rounded-3xl border-2 border-dashed px-6 py-20 text-center transition-colors ${
            dragging ? "border-[var(--pp-accent)] bg-[var(--pp-accent-soft)]" : "border-[var(--pp-border)]"
          }`}
        >
          <Logo size={48} />
          <h2 className="mt-5 text-xl font-semibold">Drop a book to begin</h2>
          <p className="mt-2 max-w-md text-[14px] text-[var(--pp-muted)]">
            Any EPUB or TXT you own. No book handy? Import{" "}
            <code className="rounded bg-[var(--pp-surface-2)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--pp-fg)]">demo\the_fog_at_pier_nine.txt</code>{" "}
            — a three-chapter harbour mystery written to show off every panel.
          </p>
        </div>
      ) : (
        <>
          <ul className={`grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3 lg:grid-cols-5 ${dragging ? "opacity-60" : ""}`}>
            {novels.map((n) => {
              const chapterIdx = Math.min(Math.floor(n.position / 100_000), Math.max(0, n.chapter_count - 1));
              const finished = n.furthest_finished > 0 ? Math.floor(n.furthest_finished / 100_000) + 1 : 0;
              const pct = n.chapter_count > 0 ? Math.min(1, finished / n.chapter_count) : 0;
              const started = n.position > 0 || finished > 0;
              return (
                <li key={n.id}>
                  <button type="button" onClick={() => onOpen(n)} className="pp-focusable group block w-full rounded-xl text-left">
                    <BookCover title={n.title} author={n.author} style={styleFor(n.id)} />
                    <div className="mt-3 line-clamp-2 text-[14px] font-semibold leading-snug">{n.title}</div>
                    <div className="mt-0.5 truncate text-[12px] text-[var(--pp-muted)]">{n.author || "Unknown author"}</div>
                    <div className="mt-2 flex items-center gap-2 text-[11px] text-[var(--pp-muted)]">
                      <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--pp-surface-2)]">
                        <div className="h-full rounded-full bg-[var(--pp-accent)]" style={{ width: `${Math.max(pct * 100, started ? 3 : 0)}%` }} />
                      </div>
                      <span className="shrink-0 tabular-nums">
                        {started ? `Ch ${chapterIdx + 1}/${n.chapter_count}` : `${n.chapter_count} ch`}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="mt-14 text-center text-[12.5px] text-[var(--pp-muted)]">
            <IconBook size={14} className="mr-1 inline-block align-[-2px]" /> Drag a file anywhere on this page to import it.
          </p>
        </>
      )}
    </section>
  );
}

const COVER_PALETTES = [
  ["#1e3a5f", "#4f8cc9", "#f5b65b"],
  ["#3b0d1c", "#b91c48", "#fcd34d"],
  ["#0f2e2a", "#14b8a6", "#f0fdfa"],
  ["#2e1065", "#8b5cf6", "#fde68a"],
  ["#3f2a14", "#c2813a", "#fef3c7"],
  ["#111827", "#475569", "#f472b6"],
  ["#052e16", "#4d7c0f", "#facc15"],
  ["#4a1d0d", "#ea580c", "#fed7aa"],
];

/** A generated cover: deterministic from the title, styled to the book's art style. */
export function BookCover({ title, author, style }: { title: string; author: string; style: ArtStyle }) {
  const h = hashString(title);
  const [deep, mid, pop] = COVER_PALETTES[h % COVER_PALETTES.length];
  const angle = (h >> 4) % 360;
  const shortTitle = title.replace(/\s*(Volume|Vol\.?|Book)\s+\d+.*$/i, "").trim() || title;

  const bg =
    style === "manga"
      ? `radial-gradient(circle, rgba(0,0,0,0.55) 1px, transparent 1.6px) 0 0/6px 6px, linear-gradient(${angle}deg, #f8f8f5, #d9d9d4)`
      : style === "noir"
      ? `radial-gradient(ellipse at 30% 20%, #3a3a3f, #050506 70%)`
      : `radial-gradient(circle at 80% 15%, ${pop}55, transparent 40%), linear-gradient(${angle}deg, ${deep}, ${mid})`;
  const ink = style === "manga" ? "#0a0a0a" : style === "noir" ? "#f5f5f5" : "#fffaf0";
  const accent = style === "manga" ? "#0a0a0a" : style === "noir" ? "#e11d48" : pop;

  return (
    <div
      aria-hidden="true"
      className="pp-cover relative aspect-[2/3] overflow-hidden rounded-xl shadow-lg"
      style={{ background: bg, color: ink, border: style === "manga" ? "3px solid #0a0a0a" : undefined }}
    >
      {style !== "noir" && (
        <div
          className="absolute -inset-1/2 opacity-[0.13]"
          style={{
            background: `repeating-conic-gradient(from ${angle}deg at 70% 35%, ${ink} 0deg 1.5deg, transparent 1.5deg 9deg)`,
          }}
        />
      )}
      <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/45 to-transparent" style={style === "manga" ? { display: "none" } : undefined} />
      <div className="absolute left-4 top-4 h-[3px] w-8 rounded" style={{ background: accent }} />
      <div className="absolute inset-x-4 bottom-4">
        <div
          className="line-clamp-4 font-serif text-[clamp(1rem,2.1vw,1.35rem)] font-bold leading-[1.08] tracking-tight"
          style={style === "manga" ? { fontFamily: "var(--font-display)", letterSpacing: "0.03em", fontWeight: 400 } : undefined}
        >
          {/* Drawn via CSS attr() so the decorative cover never duplicates the title in page text */}
          <span className="pp-attr-text" data-text={shortTitle} />
        </div>
        {author && (
          <div className="mt-2 truncate text-[10.5px] uppercase tracking-[0.18em] opacity-80">
            <span className="pp-attr-text" data-text={author} />
          </div>
        )}
      </div>
    </div>
  );
}
