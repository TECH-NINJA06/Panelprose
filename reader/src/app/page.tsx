"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { components } from "../lib/api-types";
import { AskDrawer } from "../components/AskDrawer";
import { BlockRenderer } from "../components/BlockRenderer";
import { CastAudioBar } from "../components/CastAudioBar";
import { CastDrawer } from "../components/CastDrawer";
import { PanelRenderer } from "../components/PanelRenderer";
import type { SpanInspect } from "../components/XrayPopover";
import { CastAudioController } from "../lib/castAudio";
import {
  computePanelLayout,
  resolveSceneMoodAtBlock,
  type MoodKey,
} from "../lib/panelLayout";
import type { ThemeMode } from "../lib/theme";
import { useChapterEvents } from "../lib/useChapterEvents";

const API_BASE = "http://127.0.0.1:8000";

type NovelSummary = components["schemas"]["NovelSummaryDTO"];
type CompiledChapter = components["schemas"]["CompiledChapterDTO"];
type ChapterMeta = components["schemas"]["ChapterMetaDTO"];
type ChapterInspect = components["schemas"]["ChapterInspectDTO"];
type CastMember = components["schemas"]["CastMemberDTO"];
type CastResponse = components["schemas"]["CastResponseDTO"];
type Correction = components["schemas"]["CorrectionDTO"];
type InspectMap = Map<string, SpanInspect>;
type CastMemberMap = Map<number, CastMember>;
type ReaderMode = "calm" | "panel";

export default function HomePage() {
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [readerMode, setReaderMode] = useState<ReaderMode>("calm");
  const [focusBeat, setFocusBeat] = useState(false);
  const [focusDimPct, setFocusDimPct] = useState(60);

  const [novels, setNovels] = useState<NovelSummary[]>([]);
  const [activeNovel, setActiveNovel] = useState<NovelSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterMeta[]>([]);
  const [chapter, setChapter] = useState<CompiledChapter | null>(null);
  const [inspectBySpan, setInspectBySpan] = useState<InspectMap>(
    () => new Map()
  );

  const [castOpen, setCastOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [castScope, setCastScope] = useState<"current" | "furthest">("current");
  const [castMembers, setCastMembers] = useState<CastMember[]>([]);
  const [orphanedCorrections, setOrphanedCorrections] = useState<Correction[]>(
    []
  );
  const [visibleOrdinal, setVisibleOrdinal] = useState(0);
  const [currentBlockId, setCurrentBlockId] = useState<number | null>(null);
  const [highlightedBlockId, setHighlightedBlockId] = useState<number | null>(
    null
  );
  const pendingFocusBlockRef = useRef<number | null>(null);

  const [castModeOpen, setCastModeOpen] = useState(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [audioSpeed, setAudioSpeed] = useState(1);
  const [audioBlockIdx, setAudioBlockIdx] = useState(0);
  const [audioSpeaker, setAudioSpeaker] = useState<string | null>(null);
  const audioCtrlRef = useRef<CastAudioController | null>(null);

  const [xrayHeld, setXrayHeld] = useState(false);
  const [xrayPinned, setXrayPinned] = useState(false);
  const [goldCount, setGoldCount] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const xrayActive = xrayHeld || xrayPinned;

  const castByMemberId = useMemo<CastMemberMap>(() => {
    const map: CastMemberMap = new Map();
    for (const m of castMembers) {
      for (const id of m.member_ids) map.set(id, m);
    }
    return map;
  }, [castMembers]);

  useEffect(() => {
    const ctrl = new CastAudioController();
    audioCtrlRef.current = ctrl;
    return () => ctrl.stop();
  }, []);

  // Stop audio cleanly when leaving or changing chapters
  useEffect(() => {
    audioCtrlRef.current?.stop();
    setIsAudioPlaying(false);
    setAudioBlockIdx(0);
    setAudioSpeaker(null);
  }, [chapter?.chapter_id]);

  const startCastPlayback = useCallback(
    (startIndex: number, speedOverride?: number) => {
      if (!chapter || !audioCtrlRef.current) return;
      const clamped = Math.max(
        0,
        Math.min(startIndex, chapter.blocks.length - 1)
      );
      setCastModeOpen(true);
      setIsAudioPlaying(true);
      setAudioBlockIdx(clamped);
      void audioCtrlRef.current.playFrom(
        chapter.blocks,
        clamped,
        castByMemberId,
        speedOverride ?? audioSpeed,
        {
          onSegmentStart: (seg, idx) => {
            setAudioBlockIdx(idx);
            setAudioSpeaker(seg.speakerLabel);
            setCurrentBlockId(seg.blockId);
            const el = document.querySelector<HTMLElement>(
              `[data-block-id="${seg.blockId}"]`
            );
            el?.scrollIntoView({ behavior: "smooth", block: "center" });
          },
          onFinished: () => {
            setIsAudioPlaying(false);
          },
        }
      );
    },
    [chapter, castByMemberId, audioSpeed]
  );

  const panelItems = useMemo(() => {
    if (!chapter || readerMode !== "panel") return [];
    return computePanelLayout(chapter.blocks, chapter.scenes);
  }, [chapter, readerMode]);

  // Mood is derived from the scene containing the current line (accurate on jumps & upward scroll)
  const activeMood: MoodKey = useMemo(() => {
    if (!chapter || chapter.blocks.length === 0) return "neutral";
    const targetId = currentBlockId ?? chapter.blocks[0].block_id;
    return resolveSceneMoodAtBlock(chapter.blocks, chapter.scenes, targetId);
  }, [chapter, currentBlockId]);

  const loadNovels = useCallback(async () => {
    const res = await fetch(`${API_BASE}/novels`);
    if (res.ok) setNovels(await res.json());
  }, []);

  useEffect(() => {
    loadNovels().catch(() =>
      setError("Engine offline — start uvicorn on 127.0.0.1:8000")
    );
  }, [loadNovels]);

  const loadInspect = useCallback(async (chapterId: number) => {
    try {
      const res = await fetch(`${API_BASE}/chapters/${chapterId}/inspect`);
      if (!res.ok) return;
      const data: ChapterInspect = await res.json();
      const map: InspectMap = new Map();
      for (const item of data.items) {
        map.set(`${item.block_id}:${item.span_index}`, item);
      }
      setInspectBySpan(map);
    } catch {
      // Optional overlay metadata
    }
  }, []);

  const loadCorrections = useCallback(async (novelId: number) => {
    try {
      const res = await fetch(`${API_BASE}/novels/${novelId}/corrections`);
      if (!res.ok) return;
      const list: Correction[] = await res.json();
      setOrphanedCorrections(list.filter((c) => c.status === "orphaned"));
    } catch {
      // Non-blocking
    }
  }, []);

  const openChapter = useCallback(
    async (novelId: number, ordinal: number, focusBlockId?: number) => {
      setError(null);
      setInspectBySpan(new Map());
      pendingFocusBlockRef.current = focusBlockId ?? null;
      const res = await fetch(
        `${API_BASE}/novels/${novelId}/chapters/${ordinal}`
      );
      if (!res.ok) {
        setError(`Could not load chapter ${ordinal + 1}`);
        return;
      }
      const data: CompiledChapter = await res.json();
      setChapter(data);
      setVisibleOrdinal(0);
      setCurrentBlockId(data.blocks[0]?.block_id ?? null);
      if (focusBlockId === undefined) {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      }
      loadInspect(data.chapter_id);

      await fetch(`${API_BASE}/novels/${novelId}/progress`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ position: ordinal * 100_000 }),
      });
    },
    [loadInspect]
  );

  // Scroll to target reveal or citation block after chapter render completes
  useEffect(() => {
    const bid = pendingFocusBlockRef.current;
    if (!bid || !chapter) return;
    pendingFocusBlockRef.current = null;
    const el = document.querySelector<HTMLElement>(`[data-block-id="${bid}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setCurrentBlockId(bid);
      setHighlightedBlockId(bid);
      const timer = window.setTimeout(() => setHighlightedBlockId(null), 1800);
      return () => window.clearTimeout(timer);
    }
  }, [chapter]);

  // Track active reading line & furthest visible ordinal (works on both downward & upward scroll)
  useEffect(() => {
    if (!chapter) return;
    let rafId = 0;

    const updateVisibleLine = () => {
      rafId = 0;
      const nodes = document.querySelectorAll<HTMLElement>("[data-block-id]");
      const bandY = window.innerHeight * 0.35;
      let bestBlockId: number | null = null;
      let bestDist = Infinity;
      let maxVisibleOrd = -1;

      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        const bid = Number(el.dataset.blockId);
        const ord = Number(el.dataset.ordinal);
        if (!Number.isFinite(bid) || !Number.isFinite(ord)) continue;

        if (rect.bottom > 56 && rect.top < window.innerHeight - 40) {
          if (ord > maxVisibleOrd) maxVisibleOrd = ord;
        }

        const mid = (rect.top + rect.bottom) / 2;
        const dist = Math.abs(mid - bandY);
        if (dist < bestDist) {
          bestDist = dist;
          bestBlockId = bid;
        }
      }

      if (bestBlockId !== null) setCurrentBlockId(bestBlockId);
      if (maxVisibleOrd >= 0) setVisibleOrdinal(maxVisibleOrd);
    };

    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(updateVisibleLine);
    };

    updateVisibleLine();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [chapter?.chapter_id, chapter?.blocks.length, readerMode]);

  const activePosition = useMemo(() => {
    if (!chapter) return 0;
    if (
      castScope === "furthest" &&
      activeNovel &&
      activeNovel.furthest_finished > 0
    ) {
      return activeNovel.furthest_finished;
    }
    return chapter.ordinal * 100_000 + visibleOrdinal;
  }, [chapter, castScope, activeNovel, visibleOrdinal]);

  // Fetch cast strictly at activePosition (debounced 150ms during scrolling)
  useEffect(() => {
    if (!activeNovel || !chapter) return;
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `${API_BASE}/novels/${activeNovel.id}/cast?at=${activePosition}`
        );
        if (!res.ok) return;
        const data: CastResponse = await res.json();
        setCastMembers(data.members);
      } catch {
        // Non-blocking
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [activeNovel, chapter, activePosition]);

  const {
    pendingCount,
    activeJobOrdinal,
    applyImmediate,
    flushPendingWithAnchor,
  } = useChapterEvents({
    apiBase: API_BASE,
    novelId: activeNovel?.id ?? null,
    chapter,
    setChapter,
    onVersionMismatch: (nid, ord) => openChapter(nid, ord),
  });

  const openNovel = useCallback(
    async (novel: NovelSummary) => {
      setActiveNovel(novel);
      setCastScope("current");
      const res = await fetch(`${API_BASE}/novels/${novel.id}/chapters`);
      if (res.ok) setChapters(await res.json());
      loadCorrections(novel.id);
      const startOrdinal = Math.floor(novel.position / 100_000);
      await openChapter(
        novel.id,
        Math.min(startOrdinal, Math.max(0, novel.chapter_count - 1))
      );
    },
    [openChapter, loadCorrections]
  );

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${API_BASE}/novels`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ detail: "Import failed" }));
        setError(body.detail ?? "Import failed");
        return;
      }
      await loadNovels();
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const handleJumpToReveal = useCallback(
    (chOrd: number, evidenceBlockId: number) => {
      if (!chapter) return;
      if (chOrd === chapter.ordinal) {
        const el = document.querySelector<HTMLElement>(
          `[data-block-id="${evidenceBlockId}"]`
        );
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          setCurrentBlockId(evidenceBlockId);
          setHighlightedBlockId(evidenceBlockId);
          window.setTimeout(() => setHighlightedBlockId(null), 1800);
        }
      } else {
        openChapter(chapter.novel_id, chOrd, evidenceBlockId);
      }
    },
    [chapter, openChapter]
  );

  // Keyboard shortcuts: [ prev, ] next, t theme, p Calm/Panel, c Cast, a Ask, hold X X-ray
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement;

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "x" || e.key === "X") {
        if (!e.repeat) setXrayHeld(true);
      } else if (e.key === "p" && chapter) {
        setReaderMode((m) => (m === "calm" ? "panel" : "calm"));
      } else if (e.key === "c" && chapter) {
        setCastOpen((v) => !v);
        setAskOpen(false);
      } else if (e.key === "a" && chapter) {
        setAskOpen((v) => !v);
        setCastOpen(false);
      } else if (e.key === "t") {
        setTheme((prev) => (prev === "dark" ? "light" : "dark"));
      } else if (
        e.key === "]" &&
        chapter &&
        chapter.ordinal + 1 < chapter.total_chapters
      ) {
        openChapter(chapter.novel_id, chapter.ordinal + 1);
      } else if (e.key === "[" && chapter && chapter.ordinal > 0) {
        openChapter(chapter.novel_id, chapter.ordinal - 1);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "x" || e.key === "X") setXrayHeld(false);
    };
    const onBlur = () => setXrayHeld(false);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [chapter, openChapter]);

  const themeVars =
    theme === "dark"
      ? ({
          "--pp-bg": "#0F1115",
          "--pp-fg": "#E6E8EC",
          "--pp-muted": "#9AA3B2",
          "--pp-border": "#242934",
          "--pp-border-strong": "#3B4454",
          "--pp-dialogue-bg": "rgba(255,255,255,0.03)",
          "--pp-sys-bg": "#151923",
          "--pp-sys-border": "#2E3B52",
          "--pp-sys-fg": "#C9D8F0",
          "--pp-letter-bg": "#171612",
          "--pp-focus-dim": String(focusDimPct / 100),
        } as React.CSSProperties)
      : ({
          "--pp-bg": "#F8F5EE",
          "--pp-fg": "#1F2329",
          "--pp-muted": "#5C6470",
          "--pp-border": "#DDD6C7",
          "--pp-border-strong": "#B6AC98",
          "--pp-dialogue-bg": "rgba(31,35,41,0.035)",
          "--pp-sys-bg": "#EFECE4",
          "--pp-sys-border": "#B8C4D4",
          "--pp-sys-fg": "#1E293B",
          "--pp-letter-bg": "#F2EBDC",
          "--pp-focus-dim": String(focusDimPct / 100),
        } as React.CSSProperties);

  const positionLabel =
    castScope === "furthest" && activeNovel && activeNovel.furthest_finished > 0
      ? `Up to end of Ch ${Math.floor(activeNovel.furthest_finished / 100_000) + 1}`
      : chapter
      ? `Up to Ch ${chapter.ordinal + 1}, line ${visibleOrdinal + 1}`
      : "";

  return (
    <div
      style={themeVars}
      data-theme={theme}
      data-mood={readerMode === "panel" ? activeMood : "neutral"}
      data-testid="reader-root"
      className="pp-root min-h-screen text-[var(--pp-fg)]"
    >
      <header className="sticky top-0 z-10 border-b border-[var(--pp-border)] bg-[var(--pp-bg)]/90 backdrop-blur">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-5 py-3">
          <button
            onClick={() => {
              audioCtrlRef.current?.stop();
              setIsAudioPlaying(false);
              setCastModeOpen(false);
              setAudioSpeaker(null);
              setAudioBlockIdx(0);
              setActiveNovel(null);
              setChapter(null);
              setCastOpen(false);
              setAskOpen(false);
              setCastMembers([]);
              setInspectBySpan(new Map());
              setXrayPinned(false);
            }}
            className="text-sm font-semibold tracking-wide"
          >
            PanelProse
          </button>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {pendingCount > 0 && (
              <button
                type="button"
                data-testid="apply-pending-btn"
                onClick={flushPendingWithAnchor}
                className="rounded border border-sky-400/60 bg-sky-500/15 px-2.5 py-1 text-sky-400 hover:bg-sky-500/25"
              >
                Apply {pendingCount} update{pendingCount === 1 ? "" : "s"}
              </button>
            )}

            {activeJobOrdinal !== null && (
              <span className="hidden text-[11px] text-[var(--pp-muted)] sm:inline">
                Enriching Ch {activeJobOrdinal + 1}…
              </span>
            )}

            {chapter && chapters.length > 0 && (
              <select
                aria-label="Select chapter"
                value={chapter.ordinal}
                onChange={(e) =>
                  openChapter(chapter.novel_id, Number(e.target.value))
                }
                className="max-w-[190px] truncate rounded border border-[var(--pp-border)] bg-[var(--pp-bg)] px-2 py-1 text-[var(--pp-fg)]"
              >
                {chapters.map((c) => (
                  <option key={c.id} value={c.ordinal}>
                    {c.ordinal + 1}. {c.title}
                  </option>
                ))}
              </select>
            )}

            {chapter && (
              <div
                role="group"
                aria-label="Reader mode"
                className="inline-flex overflow-hidden rounded border border-[var(--pp-border)]"
              >
                <button
                  type="button"
                  data-testid="mode-calm-btn"
                  onClick={() => setReaderMode("calm")}
                  className={`px-2.5 py-1 ${
                    readerMode === "calm"
                      ? "bg-[var(--pp-dialogue-bg)] font-medium text-[var(--pp-fg)]"
                      : "text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
                  }`}
                >
                  Calm
                </button>
                <button
                  type="button"
                  data-testid="mode-panel-btn"
                  onClick={() => setReaderMode("panel")}
                  className={`border-l border-[var(--pp-border)] px-2.5 py-1 ${
                    readerMode === "panel"
                      ? "bg-[var(--pp-dialogue-bg)] font-medium text-[var(--pp-fg)]"
                      : "text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
                  }`}
                  title="Toggle Panel Mode (p)"
                >
                  Panel
                </button>
              </div>
            )}

            {chapter && readerMode === "panel" && (
              <div className="inline-flex items-center gap-1.5 rounded border border-[var(--pp-border)] px-2 py-0.5">
                <button
                  type="button"
                  data-testid="focus-beat-toggle"
                  onClick={() => setFocusBeat((v) => !v)}
                  className={
                    focusBeat
                      ? "font-medium text-[var(--pp-fg)]"
                      : "text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
                  }
                >
                  Focus
                </button>
                {focusBeat && (
                  <label className="inline-flex items-center gap-1 text-[10px] text-[var(--pp-muted)]">
                    <input
                      type="range"
                      aria-label="Focus Beat dim opacity"
                      data-testid="focus-dim-slider"
                      min={40}
                      max={90}
                      step={5}
                      value={focusDimPct}
                      onChange={(e) => setFocusDimPct(Number(e.target.value))}
                      className="w-14 accent-sky-400"
                    />
                    <span>{focusDimPct}%</span>
                  </label>
                )}
              </div>
            )}

            {chapter && (
              <button
                type="button"
                data-testid="open-cast-mode-btn"
                onClick={() => {
                  if (castModeOpen) {
                    audioCtrlRef.current?.stop();
                    setIsAudioPlaying(false);
                    setCastModeOpen(false);
                  } else {
                    setCastModeOpen(true);
                  }
                }}
                className={`rounded border px-2.5 py-1 transition-colors ${
                  castModeOpen
                    ? "border-sky-400/70 bg-sky-500/15 text-sky-400"
                    : "border-[var(--pp-border)] text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
                }`}
                title="Open Cast Mode audio drama player"
              >
                Listen
              </button>
            )}

            {chapter && (
              <button
                type="button"
                data-testid="open-ask-btn"
                onClick={() => {
                  setAskOpen((v) => !v);
                  setCastOpen(false);
                }}
                className={`rounded border px-2.5 py-1 transition-colors ${
                  askOpen
                    ? "border-[var(--pp-border-strong)] bg-[var(--pp-dialogue-bg)] text-[var(--pp-fg)]"
                    : "border-[var(--pp-border)] text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
                }`}
                title="Ask the Story So Far (a)"
              >
                Ask
              </button>
            )}

            {chapter && (
              <button
                type="button"
                onClick={() => {
                  setCastOpen((v) => !v);
                  setAskOpen(false);
                }}
                className={`rounded border px-2.5 py-1 transition-colors ${
                  castOpen
                    ? "border-[var(--pp-border-strong)] bg-[var(--pp-dialogue-bg)] text-[var(--pp-fg)]"
                    : "border-[var(--pp-border)] text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
                }`}
                title="Toggle Cast drawer (c)"
              >
                Cast ({castMembers.length})
              </button>
            )}

            {chapter && (
              <button
                type="button"
                onClick={() => setXrayPinned((prev) => !prev)}
                className={`rounded border px-2.5 py-1 transition-colors ${
                  xrayActive
                    ? "border-amber-400/70 bg-amber-500/15 text-amber-400"
                    : "border-[var(--pp-border)] text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
                }`}
                title="Hold X to peek or click to pin Attribution X-ray"
              >
                X-ray{goldCount !== null ? ` (${goldCount})` : ""}
              </button>
            )}

            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              className="rounded border border-[var(--pp-border)] px-2.5 py-1 text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
              title="Toggle theme (t)"
            >
              {theme === "dark" ? "Light" : "Dark"}
            </button>
          </div>
        </div>
      </header>

      <main
        className={`mx-auto max-w-[65ch] px-5 py-10 ${
          castModeOpen ? "pb-28" : ""
        }`}
      >
        {error && (
          <div className="mb-6 rounded border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-400">
            {error}
          </div>
        )}

        {!activeNovel ? (
          <section>
            <div className="mb-6 flex items-center justify-between">
              <h1 className="text-xl font-semibold">Library</h1>
              <label className="cursor-pointer rounded border border-[var(--pp-border-strong)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--pp-dialogue-bg)]">
                {uploading ? "Importing..." : "Import EPUB / TXT"}
                <input
                  type="file"
                  accept=".epub,.txt"
                  onChange={handleUpload}
                  disabled={uploading}
                  className="hidden"
                />
              </label>
            </div>

            {novels.length === 0 ? (
              <p className="text-sm text-[var(--pp-muted)]">
                No novels imported yet. Drop in an EPUB or TXT file to start
                reading in Calm Mode.
              </p>
            ) : (
              <ul className="space-y-3">
                {novels.map((n) => (
                  <li key={n.id}>
                    <button
                      onClick={() => openNovel(n)}
                      className="w-full rounded-lg border border-[var(--pp-border)] px-4 py-3.5 text-left hover:border-[var(--pp-border-strong)]"
                    >
                      <div className="font-medium">{n.title}</div>
                      <div className="mt-1 text-xs text-[var(--pp-muted)]">
                        {n.author || "Unknown author"} · {n.chapter_count}{" "}
                        chapter
                        {n.chapter_count === 1 ? "" : "s"} ·{" "}
                        {n.source_format.toUpperCase()}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : chapter ? (
          <article>
            <div className="mb-8 flex items-baseline justify-between gap-4">
              <h1 className="text-2xl font-semibold tracking-tight">
                {chapter.title}
              </h1>
              {readerMode === "panel" && activeMood !== "neutral" && (
                <span
                  data-testid="active-mood-pill"
                  className="shrink-0 rounded-full border border-[var(--pp-border)] px-2.5 py-0.5 text-[10px] uppercase tracking-widest text-[var(--pp-muted)]"
                >
                  {activeMood}
                </span>
              )}
            </div>

            {readerMode === "panel" ? (
              <div
                data-testid="panel-stage"
                data-motion="on"
                data-focus-beat={focusBeat ? "on" : "off"}
                className="pp-panel-stage text-[17px]"
              >
                {panelItems.map((item) => (
                  <PanelRenderer
                    key={item.block.block_id}
                    item={item}
                    theme={theme}
                    highlighted={highlightedBlockId === item.block.block_id}
                    xrayActive={xrayActive}
                    inspectBySpan={inspectBySpan}
                    novelId={chapter.novel_id}
                    chapterId={chapter.chapter_id}
                    castMembers={castMembers}
                    castByMemberId={castByMemberId}
                    apiBase={API_BASE}
                    onPinXray={() => setXrayPinned(true)}
                    onGoldSaved={(total) => setGoldCount(total)}
                    onCorrectionApplied={(patch) => {
                      applyImmediate(patch, { compensateAnchor: true });
                      loadInspect(chapter.chapter_id);
                    }}
                  />
                ))}
              </div>
            ) : (
              <div className="text-[17px]">
                {chapter.blocks.map((blk, i) => (
                  <BlockRenderer
                    key={blk.block_id}
                    block={blk}
                    theme={theme}
                    prevWasExchange={
                      i > 0 && chapter.blocks[i - 1].layout === "exchange"
                    }
                    highlighted={highlightedBlockId === blk.block_id}
                    xrayActive={xrayActive}
                    inspectBySpan={inspectBySpan}
                    novelId={chapter.novel_id}
                    chapterId={chapter.chapter_id}
                    castMembers={castMembers}
                    castByMemberId={castByMemberId}
                    apiBase={API_BASE}
                    onPinXray={() => setXrayPinned(true)}
                    onGoldSaved={(total) => setGoldCount(total)}
                    onCorrectionApplied={(patch) => {
                      applyImmediate(patch, { compensateAnchor: true });
                      loadInspect(chapter.chapter_id);
                    }}
                  />
                ))}
              </div>
            )}

            <nav className="mt-14 flex items-center justify-between border-t border-[var(--pp-border)] pt-6 text-sm">
              <button
                disabled={chapter.ordinal === 0}
                onClick={() => openChapter(chapter.novel_id, chapter.ordinal - 1)}
                className="rounded border border-[var(--pp-border)] px-4 py-2 disabled:opacity-35"
              >
                ← Previous ([)
              </button>
              <span className="text-xs text-[var(--pp-muted)]">
                {chapter.ordinal + 1} / {chapter.total_chapters}
              </span>
              <button
                disabled={chapter.ordinal + 1 >= chapter.total_chapters}
                onClick={async () => {
                  const res = await fetch(
                    `${API_BASE}/novels/${chapter.novel_id}/progress`,
                    {
                      method: "PUT",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        position: (chapter.ordinal + 1) * 100_000,
                        finished_chapter: chapter.ordinal,
                      }),
                    }
                  );
                  if (res.ok) {
                    const prog = await res.json();
                    setActiveNovel((prev) =>
                      prev
                        ? { ...prev, furthest_finished: prog.furthest_finished }
                        : prev
                    );
                  }
                  await openChapter(chapter.novel_id, chapter.ordinal + 1);
                }}
                className="rounded border border-[var(--pp-border)] px-4 py-2 disabled:opacity-35"
              >
                Next (]) →
              </button>
            </nav>
          </article>
        ) : (
          <p className="text-sm text-[var(--pp-muted)]">Loading chapter…</p>
        )}
      </main>

      <CastDrawer
        open={castOpen}
        onClose={() => setCastOpen(false)}
        scope={castScope}
        onScopeChange={setCastScope}
        positionLabel={positionLabel}
        furthestFinished={activeNovel?.furthest_finished ?? 0}
        members={castMembers}
        orphanedCorrections={orphanedCorrections}
        theme={theme}
        onJumpToReveal={handleJumpToReveal}
      />

      {chapter && castModeOpen && (
        <CastAudioBar
          isPlaying={isAudioPlaying}
          speed={audioSpeed}
          currentSpeaker={audioSpeaker}
          currentBlockOrdinal={audioBlockIdx}
          totalBlocks={chapter.blocks.length}
          onPlayPause={() => {
            if (isAudioPlaying) {
              audioCtrlRef.current?.stop();
              setIsAudioPlaying(false);
            } else {
              startCastPlayback(audioBlockIdx);
            }
          }}
          onStop={() => {
            audioCtrlRef.current?.stop();
            setIsAudioPlaying(false);
            setCastModeOpen(false);
          }}
          onPrevBlock={() => startCastPlayback(Math.max(0, audioBlockIdx - 1))}
          onNextBlock={() =>
            startCastPlayback(
              Math.min(chapter.blocks.length - 1, audioBlockIdx + 1)
            )
          }
          onSpeedChange={(spd) => {
            setAudioSpeed(spd);
            if (isAudioPlaying) startCastPlayback(audioBlockIdx, spd);
          }}
        />
      )}

      {activeNovel && chapter && (
        <AskDrawer
          open={askOpen}
          onClose={() => setAskOpen(false)}
          apiBase={API_BASE}
          novelId={activeNovel.id}
          atPosition={activePosition}
          positionLabel={positionLabel}
          onJumpToBlock={(chOrd, bid) => {
            setAskOpen(false);
            handleJumpToReveal(chOrd, bid);
          }}
        />
      )}
    </div>
  );
}
