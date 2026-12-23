"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AskDrawer } from "../components/AskDrawer";
import { BlockRenderer } from "../components/BlockRenderer";
import { CastAudioBar } from "../components/CastAudioBar";
import { CastDrawer } from "../components/CastDrawer";
import { Library } from "../components/Library";
import {
  RevealCard,
  ShortcutsOverlay,
  ToastStack,
  TocDrawer,
  type RevealView,
  type ToastItem,
} from "../components/Overlays";
import { PanelRenderer } from "../components/PanelRenderer";
import { SettingsPanel } from "../components/SettingsPanel";
import type { RenderCtx } from "../components/SpanText";
import { ChapterEnd, MoodFx, MoodStrip } from "../components/Stage";
import { TopBar } from "../components/TopBar";
import type { SpanInspect } from "../components/XrayPopover";
import type { components } from "../lib/api-types";
import { API_BASE, apiFetch, setAccessToken } from "../lib/api";
import { CastAudioController } from "../lib/castAudio";
import { computePanelLayout, resolveSceneMoodAtBlock, type MoodKey } from "../lib/panelLayout";
import { MEASURE_CH, readSeen, usePreferences, writeSeen } from "../lib/prefs";
import { buildCastIndex, resolveSpeaker } from "../lib/speakers";
import { normalizeTitle, wordCount } from "../lib/staging";
import { HUE_SLOTS, type ArtStyle, type ThemeMode } from "../lib/theme";
import { useChapterEvents } from "../lib/useChapterEvents";

const STRIDE = 100_000;

type NovelSummary = components["schemas"]["NovelSummaryDTO"];
type CompiledChapter = components["schemas"]["CompiledChapterDTO"];
type ChapterMeta = components["schemas"]["ChapterMetaDTO"];
type ChapterInspect = components["schemas"]["ChapterInspectDTO"];
type CastMember = components["schemas"]["CastMemberDTO"];
type CastResponse = components["schemas"]["CastResponseDTO"];
type Correction = components["schemas"]["CorrectionDTO"];
type EngineStatus = components["schemas"]["EngineStatusDTO"];
type ImportResponse = components["schemas"]["ImportNovelResponseDTO"];
type InspectMap = Map<string, SpanInspect>;
type Focus = { blockId?: number; ordinal?: number; highlight: boolean };

const THEME_CYCLE: ThemeMode[] = ["dark", "light", "sepia"];
const STYLE_CYCLE: ArtStyle[] = ["webtoon", "manga", "noir"];

export default function HomePage() {
  const { prefs, update, styleFor, setStyleFor } = usePreferences();
  const theme = prefs.theme;
  const readerMode = prefs.readerMode;

  const [novels, setNovels] = useState<NovelSummary[]>([]);
  const [engineOnline, setEngineOnline] = useState<boolean | null>(null);
  const [needsKey, setNeedsKey] = useState<"missing" | "wrong" | null>(null);
  const [engineStatus, setEngineStatus] = useState<EngineStatus | null>(null);
  const [activeNovel, setActiveNovel] = useState<NovelSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterMeta[]>([]);
  const [chapter, setChapter] = useState<CompiledChapter | null>(null);
  const [inspectBySpan, setInspectBySpan] = useState<InspectMap>(() => new Map());

  const [castOpen, setCastOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [castScope, setCastScope] = useState<"current" | "furthest">("current");
  const [castMembers, setCastMembers] = useState<CastMember[]>([]);
  const [orphanedCorrections, setOrphanedCorrections] = useState<Correction[]>([]);

  const [visibleOrdinal, setVisibleOrdinal] = useState(0);
  const [currentBlockId, setCurrentBlockId] = useState<number | null>(null);
  const [highlightedBlockId, setHighlightedBlockId] = useState<number | null>(null);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [topbarHidden, setTopbarHidden] = useState(false);
  const pendingFocusRef = useRef<Focus | null>(null);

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

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [reveal, setReveal] = useState<RevealView | null>(null);
  const toastIdRef = useRef(1);

  const xrayActive = xrayHeld || xrayPinned;
  const artStyle: ArtStyle = activeNovel ? styleFor(activeNovel.id) : "webtoon";
  const cast = useMemo(() => buildCastIndex(castMembers), [castMembers]);

  /* ───────────── Toasts ───────────── */
  const pushToast = useCallback((t: Omit<ToastItem, "id">) => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev.slice(-2), { ...t, id }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)), 5500);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((prev) => prev.filter((x) => x.id !== id)), []);

  /* ───────────── Audio ───────────── */
  useEffect(() => {
    const ctrl = new CastAudioController();
    audioCtrlRef.current = ctrl;
    return () => ctrl.stop();
  }, []);

  const startCastPlayback = useCallback(
    (startIndex: number, speedOverride?: number) => {
      if (!chapter || !audioCtrlRef.current) return;
      const clamped = Math.max(0, Math.min(startIndex, chapter.blocks.length - 1));
      setCastModeOpen(true);
      setIsAudioPlaying(true);
      setAudioBlockIdx(clamped);
      void audioCtrlRef.current.playFrom(chapter.blocks, clamped, cast, speedOverride ?? audioSpeed, {
        onSegmentStart: (seg, idx) => {
          setAudioBlockIdx(idx);
          setAudioSpeaker(seg.speakerLabel);
          setCurrentBlockId(seg.blockId);
          document
            .querySelector<HTMLElement>(`[data-block-id="${seg.blockId}"]`)
            ?.scrollIntoView({ behavior: "smooth", block: "center" });
        },
        onFinished: () => setIsAudioPlaying(false),
      });
    },
    [chapter, cast, audioSpeed]
  );

  const stopAudio = useCallback(() => {
    audioCtrlRef.current?.stop();
    setIsAudioPlaying(false);
  }, []);

  /* ───────────── Chapter-derived data ───────────── */
  const headingBlock = useMemo(() => {
    const first = chapter?.blocks[0];
    if (!chapter || !first) return null;
    return normalizeTitle(first.text) === normalizeTitle(chapter.title) ? first : null;
  }, [chapter]);

  const bodyBlocks = useMemo(
    () => (chapter ? (headingBlock ? chapter.blocks.slice(1) : chapter.blocks) : []),
    [chapter, headingBlock]
  );

  const panelItems = useMemo(() => {
    if (!chapter || readerMode !== "panel") return [];
    return computePanelLayout(bodyBlocks, chapter.scenes);
  }, [chapter, bodyBlocks, readerMode]);

  const beatIds = useMemo(() => {
    if (readerMode === "panel") return new Set(panelItems.filter((p) => p.kind === "beat").map((p) => p.block.block_id));
    return new Set(bodyBlocks.filter((b) => b.layout === "beat").map((b) => b.block_id));
  }, [readerMode, panelItems, bodyBlocks]);

  const activeMood: MoodKey = useMemo(() => {
    if (!chapter || chapter.blocks.length === 0) return "neutral";
    const targetId = currentBlockId ?? chapter.blocks[0].block_id;
    return resolveSceneMoodAtBlock(chapter.blocks, chapter.scenes, targetId);
  }, [chapter, currentBlockId]);

  const chapterStats = useMemo(() => {
    const lines = new Map<number, number>();
    const speakerKeys = new Set<string>();
    let words = 0;
    for (const b of chapter?.blocks ?? []) {
      words += wordCount(b.text);
      if (b.layout !== "exchange") continue;
      const sp = resolveSpeaker(b.spans.find((s) => s.type === "speech"), cast, theme);
      if (!sp) continue;
      speakerKeys.add(sp.key);
      if (sp.member) lines.set(sp.member.canonical_id, (lines.get(sp.member.canonical_id) ?? 0) + 1);
    }
    return { lines, words, speakers: speakerKeys.size };
  }, [chapter, cast, theme]);

  /* ───────────── Loading ───────────── */
  const loadNovels = useCallback(async () => {
    try {
      const res = await apiFetch(`${API_BASE}/novels`);
      if (res.status === 401) {
        setEngineOnline(true);
        setNeedsKey((prev) => (prev === null ? "missing" : "wrong"));
      } else if (res.ok) {
        setNovels(await res.json());
        setEngineOnline(true);
        setNeedsKey(null);
      } else {
        setEngineOnline(false);
      }
    } catch {
      setEngineOnline(false);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiFetch(`${API_BASE}/status`);
      if (res.ok) setEngineStatus(await res.json());
    } catch {
      // Optional
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount
    void loadNovels();
    void loadStatus();
  }, [loadNovels, loadStatus]);

  // A sleeping hosted engine can take a minute to wake: keep retrying quietly
  useEffect(() => {
    if (engineOnline !== false) return;
    const id = window.setInterval(() => void loadNovels(), 5000);
    return () => window.clearInterval(id);
  }, [engineOnline, loadNovels]);

  const unlock = useCallback(
    async (key: string) => {
      setAccessToken(key.trim() || null);
      await loadNovels();
      void loadStatus();
    },
    [loadNovels, loadStatus]
  );

  const loadInspect = useCallback(async (chapterId: number) => {
    try {
      const res = await apiFetch(`${API_BASE}/chapters/${chapterId}/inspect`);
      if (!res.ok) return;
      const data: ChapterInspect = await res.json();
      const map: InspectMap = new Map();
      for (const item of data.items) map.set(`${item.block_id}:${item.span_index}`, item);
      setInspectBySpan(map);
    } catch {
      // Optional overlay metadata
    }
  }, []);

  const loadCorrections = useCallback(async (novelId: number) => {
    try {
      const res = await apiFetch(`${API_BASE}/novels/${novelId}/corrections`);
      if (!res.ok) return;
      const list: Correction[] = await res.json();
      setOrphanedCorrections(list.filter((c) => c.status === "orphaned"));
    } catch {
      // Non-blocking
    }
  }, []);

  const putProgress = useCallback(async (novelId: number, position: number, finishedChapter?: number) => {
    try {
      const res = await apiFetch(`${API_BASE}/novels/${novelId}/progress`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          finishedChapter === undefined ? { position } : { position, finished_chapter: finishedChapter }
        ),
      });
      return res.ok ? ((await res.json()) as { furthest_finished: number }) : null;
    } catch {
      return null;
    }
  }, []);

  const openChapter = useCallback(
    async (novelId: number, ordinal: number, focus?: Focus) => {
      setInspectBySpan(new Map());
      pendingFocusRef.current = focus ?? null;
      let data: CompiledChapter;
      try {
        const res = await apiFetch(`${API_BASE}/novels/${novelId}/chapters/${ordinal}`);
        if (!res.ok) throw new Error(String(res.status));
        data = await res.json();
      } catch {
        pushToast({ title: `Could not load chapter ${ordinal + 1}`, body: "Is the engine running?", tone: "error" });
        return;
      }
      // Stop any Cast Mode playback from the previous chapter
      audioCtrlRef.current?.stop();
      setIsAudioPlaying(false);
      setAudioBlockIdx(0);
      setAudioSpeaker(null);
      setChapter(data);
      setVisibleOrdinal(0);
      setTocOpen(false);
      setCurrentBlockId(data.blocks[0]?.block_id ?? null);
      if (!focus) window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      void loadInspect(data.chapter_id);
      void putProgress(novelId, ordinal * STRIDE);
    },
    [loadInspect, putProgress, pushToast]
  );

  // Scroll to a restored position, reveal line or citation once the chapter has rendered
  useEffect(() => {
    const focus = pendingFocusRef.current;
    if (!focus || !chapter) return;
    pendingFocusRef.current = null;
    const blockId =
      focus.blockId ?? chapter.blocks.find((b) => b.ordinal === focus.ordinal)?.block_id;
    if (blockId === undefined) return;
    const el = document.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: focus.highlight ? "smooth" : ("instant" as ScrollBehavior), block: focus.highlight ? "center" : "start" });
    setCurrentBlockId(blockId);
    if (focus.highlight) {
      setHighlightedBlockId(blockId);
      const timer = window.setTimeout(() => setHighlightedBlockId(null), 1800);
      return () => window.clearTimeout(timer);
    }
  }, [chapter]);

  /* ───────────── Reading line, progress and top bar ───────────── */
  useEffect(() => {
    let rafId = 0;
    let lastY = window.scrollY;

    const update = () => {
      rafId = 0;
      const y = window.scrollY;
      const dy = y - lastY;
      lastY = y;
      if (y < 80) setTopbarHidden(false);
      else if (dy > 6) setTopbarHidden(true);
      else if (dy < -6) setTopbarHidden(false);

      const docH = document.documentElement.scrollHeight - window.innerHeight;
      setScrollProgress(docH > 0 ? Math.min(1, Math.max(0, y / docH)) : 0);

      if (!chapter) return;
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
        if (rect.bottom > 56 && rect.top < window.innerHeight - 40 && ord > maxVisibleOrd) maxVisibleOrd = ord;
        const dist = Math.abs((rect.top + rect.bottom) / 2 - bandY);
        if (dist < bestDist) {
          bestDist = dist;
          bestBlockId = bid;
        }
      }
      if (bestBlockId !== null) setCurrentBlockId(bestBlockId);
      if (maxVisibleOrd >= 0) setVisibleOrdinal(maxVisibleOrd);
    };
    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(update);
    };
    // Pointing at the top edge brings the hidden toolbar back without scrolling
    const onMouseMove = (e: MouseEvent) => {
      if (e.clientY < 72) setTopbarHidden(false);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    window.addEventListener("mousemove", onMouseMove, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("mousemove", onMouseMove);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [chapter?.chapter_id, chapter?.blocks.length, readerMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Save the exact reading line (debounced) so reopening the book lands on it
  useEffect(() => {
    if (!activeNovel || !chapter || currentBlockId === null) return;
    const blk = chapter.blocks.find((b) => b.block_id === currentBlockId);
    if (!blk) return;
    const pos = chapter.ordinal * STRIDE + blk.ordinal;
    const timer = window.setTimeout(() => void putProgress(activeNovel.id, pos), 1200);
    return () => window.clearTimeout(timer);
  }, [activeNovel, chapter, currentBlockId, putProgress]);

  /* ───────────── Cast at position, new-character toasts and reveals ───────────── */
  const activePosition = useMemo(() => {
    if (!chapter) return 0;
    if (castScope === "furthest" && activeNovel && activeNovel.furthest_finished > 0) {
      return activeNovel.furthest_finished;
    }
    return chapter.ordinal * STRIDE + visibleOrdinal;
  }, [chapter, castScope, activeNovel, visibleOrdinal]);

  const castBaselineRef = useRef<string | null>(null);
  const knownNamesRef = useRef<Map<number, { name: string; initials: string; hue: number }>>(new Map());

  useEffect(() => {
    if (!activeNovel || !chapter) return;
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch(`${API_BASE}/novels/${activeNovel.id}/cast?at=${activePosition}`);
        if (!res.ok) return;
        const data: CastResponse = await res.json();
        setCastMembers(data.members);
      } catch {
        // Non-blocking
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [activeNovel, chapter, activePosition]);

  useEffect(() => {
    if (!activeNovel || !chapter || castScope !== "current") return;
    const novelId = activeNovel.id;
    const baselineKey = `${novelId}:${chapter.chapter_id}`;
    const isBaseline = castBaselineRef.current !== baselineKey;
    castBaselineRef.current = baselineKey;

    // Remember every name a character id has had, so a reveal can show who they were
    const known = knownNamesRef.current;
    const prevKnown = new Map(known);
    for (const m of castMembers) {
      for (const id of m.member_ids) {
        if (!known.has(id) || id === m.canonical_id) {
          known.set(id, { name: id === m.canonical_id ? m.display_name : m.aliases[0] ?? m.display_name, initials: m.initials, hue: m.hue_slot });
        }
      }
    }

    const seenChars = readSeen(novelId, "chars");
    const fresh = castMembers.filter((m) => !seenChars.has(String(m.canonical_id)));
    for (const m of castMembers) seenChars.add(String(m.canonical_id));
    writeSeen(novelId, "chars", seenChars);
    if (!isBaseline) {
      for (const m of fresh.slice(0, 2)) {
        const color = HUE_SLOTS[theme][m.hue_slot];
        pushToast({
          eyebrow: "New character",
          title: m.display_name,
          body: "Added to your cast. Press c to see everyone so far.",
          crest: { initials: m.initials, color, seed: `id:${m.canonical_id}` },
        });
      }
    }

    const seenReveals = readSeen(novelId, "reveals");
    for (const m of castMembers) {
      for (const rv of m.reveals) {
        const key = `${rv.from_character_id}>${rv.to_character_id}@${rv.known_at}`;
        if (seenReveals.has(key) || rv.known_at > activePosition) continue;
        seenReveals.add(key);
        writeSeen(novelId, "reveals", seenReveals);
        const fromInfo = prevKnown.get(rv.from_character_id) ?? known.get(rv.from_character_id);
        const toInfo = known.get(rv.to_character_id);
        const fromName =
          fromInfo && fromInfo.name !== m.display_name ? fromInfo.name : m.aliases[0] ?? "A stranger";
        setReveal({
          key,
          fromName,
          fromInitials: fromInfo?.initials ?? fromName.slice(0, 2).toUpperCase(),
          fromColor: fromInfo ? HUE_SLOTS[theme][fromInfo.hue] : null,
          fromSeed: `id:${rv.from_character_id}`,
          toName: toInfo && rv.to_character_id === m.canonical_id ? m.display_name : m.display_name,
          toInitials: m.initials,
          color: HUE_SLOTS[theme][m.hue_slot],
          toSeed: `id:${m.canonical_id}`,
          evidence: rv.evidence_text,
          chapterOrdinal: Math.floor(rv.known_at / STRIDE),
          evidenceBlock: rv.evidence_block,
        });
        return;
      }
    }
  }, [castMembers]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ───────────── Live patches ───────────── */
  const { pendingCount, activeJobOrdinal, applyImmediate, flushPendingWithAnchor } = useChapterEvents({
    apiBase: API_BASE,
    novelId: activeNovel?.id ?? null,
    chapter,
    setChapter,
    onVersionMismatch: (nid, ord) => openChapter(nid, ord),
  });

  /* ───────────── Navigation ───────────── */
  const openNovel = useCallback(
    async (novel: NovelSummary) => {
      setActiveNovel(novel);
      setCastScope("current");
      setCastMembers([]);
      knownNamesRef.current = new Map();
      castBaselineRef.current = null;
      try {
        const res = await apiFetch(`${API_BASE}/novels/${novel.id}/chapters`);
        if (res.ok) setChapters(await res.json());
      } catch {
        // The chapter fetch below reports errors
      }
      void loadCorrections(novel.id);
      const startOrdinal = Math.min(Math.floor(novel.position / STRIDE), Math.max(0, novel.chapter_count - 1));
      const blockOrd = novel.position % STRIDE;
      await openChapter(novel.id, startOrdinal, blockOrd > 0 ? { ordinal: blockOrd, highlight: false } : undefined);
    },
    [openChapter, loadCorrections]
  );

  const goHome = useCallback(() => {
    stopAudio();
    setCastModeOpen(false);
    setAudioSpeaker(null);
    setAudioBlockIdx(0);
    setActiveNovel(null);
    setChapter(null);
    setCastOpen(false);
    setAskOpen(false);
    setTocOpen(false);
    setCastMembers([]);
    setInspectBySpan(new Map());
    setXrayPinned(false);
    setReveal(null);
    window.scrollTo({ top: 0 });
    void loadNovels();
  }, [stopAudio, loadNovels]);

  const handleImport = useCallback(
    async (file: File) => {
      if (!/\.(epub|txt)$/i.test(file.name)) {
        pushToast({ title: "Only EPUB and TXT files can be imported", tone: "error" });
        return;
      }
      setUploading(true);
      try {
        const form = new FormData();
        form.append("file", file);
        const res = await apiFetch(`${API_BASE}/novels`, { method: "POST", body: form });
        if (!res.ok) {
          const body = await res.json().catch(() => ({ detail: "Import failed" }));
          pushToast({ title: "Import failed", body: String(body.detail ?? ""), tone: "error" });
          return;
        }
        const data: ImportResponse = await res.json();
        pushToast({
          eyebrow: data.deduplicated ? "Already in your library" : "Imported",
          title: data.title,
          body: `${data.chapter_count} chapter${data.chapter_count === 1 ? "" : "s"}`,
        });
        await loadNovels();
      } catch {
        pushToast({ title: "Import failed", body: "The engine is unreachable.", tone: "error" });
      } finally {
        setUploading(false);
      }
    },
    [loadNovels, pushToast]
  );

  const jumpToBlock = useCallback(
    (chOrd: number, blockId: number) => {
      if (!chapter) return;
      if (chOrd === chapter.ordinal) {
        const el = document.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          setCurrentBlockId(blockId);
          setHighlightedBlockId(blockId);
          window.setTimeout(() => setHighlightedBlockId(null), 1800);
        }
      } else {
        void openChapter(chapter.novel_id, chOrd, { blockId, highlight: true });
      }
    },
    [chapter, openChapter]
  );

  const markFinished = useCallback(async () => {
    if (!activeNovel || !chapter) return;
    const last = chapter.blocks[chapter.blocks.length - 1]?.ordinal ?? 0;
    const prog = await putProgress(activeNovel.id, chapter.ordinal * STRIDE + last, chapter.ordinal);
    if (prog) {
      setActiveNovel((prev) => (prev ? { ...prev, furthest_finished: prog.furthest_finished } : prev));
    }
  }, [activeNovel, chapter, putProgress]);

  const setLocalOnly = useCallback(async (value: boolean) => {
    try {
      const res = await apiFetch(`${API_BASE}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ local_only: value }),
      });
      if (res.ok) setEngineStatus(await res.json());
    } catch {
      // ignore
    }
  }, []);

  /* ───────────── Keyboard ───────────── */
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) =>
      target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (k === "x" || k === "X") {
        if (!e.repeat && chapter) setXrayHeld(true);
      } else if (k === "?") {
        setShortcutsOpen((v) => !v);
      } else if (k === "t") {
        update("theme", (prev) => THEME_CYCLE[(THEME_CYCLE.indexOf(prev) + 1) % THEME_CYCLE.length]);
      } else if (k === "s") {
        setSettingsOpen((v) => !v);
      } else if (!chapter) {
        return;
      } else if (k === "p") {
        update("readerMode", (m) => (m === "calm" ? "panel" : "calm"));
      } else if (k === "m") {
        setStyleFor(activeNovel?.id, STYLE_CYCLE[(STYLE_CYCLE.indexOf(artStyle) + 1) % STYLE_CYCLE.length]);
      } else if (k === "c") {
        setCastOpen((v) => !v);
        setAskOpen(false);
        setTocOpen(false);
      } else if (k === "a") {
        setAskOpen((v) => !v);
        setCastOpen(false);
        setTocOpen(false);
      } else if (k === "l") {
        setTocOpen((v) => !v);
        setCastOpen(false);
        setAskOpen(false);
      } else if (k === "]" && chapter.ordinal + 1 < chapter.total_chapters) {
        void openChapter(chapter.novel_id, chapter.ordinal + 1);
      } else if (k === "[" && chapter.ordinal > 0) {
        void openChapter(chapter.novel_id, chapter.ordinal - 1);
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
  }, [chapter, openChapter, update, setStyleFor, activeNovel, artStyle]);

  /* ───────────── Render ───────────── */
  const renderCtx: RenderCtx | null = useMemo(
    () =>
      chapter
        ? {
            theme,
            cast,
            castMembers,
            xrayActive,
            inspectBySpan,
            novelId: chapter.novel_id,
            chapterId: chapter.chapter_id,
            apiBase: API_BASE,
            onPinXray: () => setXrayPinned(true),
            onGoldSaved: (total: number) => setGoldCount(total),
            onCorrectionApplied: (patch) => {
              applyImmediate(patch, { compensateAnchor: true });
              void loadInspect(chapter.chapter_id);
            },
          }
        : null,
    [chapter, theme, cast, castMembers, xrayActive, inspectBySpan, applyImmediate, loadInspect]
  );

  const rootStyle = {
    "--pp-focus-dim": String(prefs.focusDimPct / 100),
    "--pp-reading-font": prefs.font === "serif" ? "var(--font-serif)" : "var(--font-sans)",
    "--pp-font-size": `${prefs.fontSize}px`,
    "--pp-line-height": String(prefs.lineHeight),
    "--pp-measure": MEASURE_CH[prefs.measure],
  } as React.CSSProperties;

  const positionLabel =
    castScope === "furthest" && activeNovel && activeNovel.furthest_finished > 0
      ? `Up to the end of Ch ${Math.floor(activeNovel.furthest_finished / STRIDE) + 1}`
      : chapter
      ? `Up to Ch ${chapter.ordinal + 1}, line ${visibleOrdinal + 1}`
      : "";

  const nextChapterTitle = chapter ? chapters.find((c) => c.ordinal === chapter.ordinal + 1)?.title ?? null : null;
  const minutes = Math.max(1, Math.round(chapterStats.words / 230));
  const audioMember = audioSpeaker ? cast.byName.get(audioSpeaker.toLowerCase()) : undefined;
  const audioColor = audioMember ? HUE_SLOTS[theme][audioMember.hue_slot] : null;
  const anyPanelOpen = castOpen || askOpen || tocOpen || settingsOpen;

  return (
    <div
      style={rootStyle}
      data-theme={theme}
      data-style={chapter ? artStyle : "webtoon"}
      data-mood={readerMode === "panel" ? activeMood : "neutral"}
      data-testid="reader-root"
      className="pp-root min-h-screen"
    >
      <div className="pp-grain" aria-hidden="true" />
      {chapter && readerMode === "panel" && <MoodFx mood={activeMood} enabled={prefs.effects} />}

      <TopBar
        hidden={topbarHidden && !anyPanelOpen && !!chapter}
        inChapter={!!chapter}
        novelTitle={activeNovel?.title ?? null}
        chapterLabel={chapter ? `Chapter ${chapter.ordinal + 1} of ${chapter.total_chapters}` : null}
        progress={scrollProgress}
        readerMode={readerMode}
        onReaderMode={(m) => update("readerMode", m)}
        focusBeat={prefs.focusBeat}
        onFocusBeat={() => update("focusBeat", (v) => !v)}
        focusDimPct={prefs.focusDimPct}
        onFocusDim={(pct) => update("focusDimPct", pct)}
        tier={chapter?.enrichment_tier ?? null}
        enrichingOrdinal={activeJobOrdinal}
        castCount={castMembers.length}
        castOpen={castOpen}
        askOpen={askOpen}
        tocOpen={tocOpen}
        listenOpen={castModeOpen}
        xrayActive={xrayActive}
        goldCount={goldCount}
        settingsOpen={settingsOpen}
        onHome={goHome}
        onToc={() => {
          setTocOpen((v) => !v);
          setCastOpen(false);
          setAskOpen(false);
        }}
        onListen={() => {
          if (castModeOpen) {
            stopAudio();
            setCastModeOpen(false);
          } else {
            setCastModeOpen(true);
          }
        }}
        onAsk={() => {
          setAskOpen((v) => !v);
          setCastOpen(false);
          setTocOpen(false);
        }}
        onCast={() => {
          setCastOpen((v) => !v);
          setAskOpen(false);
          setTocOpen(false);
        }}
        onXray={() => setXrayPinned((v) => !v)}
        onSettings={() => {
          setSettingsOpen((v) => !v);
          void loadStatus();
        }}
        onShortcuts={() => setShortcutsOpen(true)}
      />

      {pendingCount > 0 && (
        <button
          type="button"
          data-testid="apply-pending-btn"
          onClick={flushPendingWithAnchor}
          className="pp-toast fixed left-1/2 top-[68px] z-30 -translate-x-1/2 rounded-full border px-4 py-1.5 font-sans text-[12.5px] font-semibold shadow-xl backdrop-blur"
          style={{
            borderColor: "color-mix(in srgb, var(--pp-xray) 55%, transparent)",
            background: "color-mix(in srgb, var(--pp-surface) 92%, transparent)",
            color: "var(--pp-xray)",
          }}
        >
          ✦ Apply {pendingCount} update{pendingCount === 1 ? "" : "s"}
        </button>
      )}

      {!activeNovel ? (
        <main className="relative z-[1]">
          <Library
            novels={novels}
            engineOnline={engineOnline}
            needsKey={needsKey}
            onUnlock={(k) => void unlock(k)}
            uploading={uploading}
            styleFor={styleFor}
            onOpen={(n) => void openNovel(n)}
            onImport={(f) => void handleImport(f)}
          />
        </main>
      ) : chapter && renderCtx ? (
        <main className={`relative z-[1] px-5 pb-40 pt-28 ${castModeOpen ? "pb-56" : ""}`}>
          <article className={`mx-auto ${readerMode === "panel" ? "max-w-3xl" : "pp-measure"}`}>
            <header className="mx-auto mb-14 max-w-2xl text-center font-sans">
              {!/^(chapter|prologue|epilogue|interlude|side story)\b/i.test(chapter.title.trim()) && (
                <div className="text-[11px] font-bold uppercase tracking-[0.32em] text-[var(--pp-accent)]">
                  Chapter {chapter.ordinal + 1}
                </div>
              )}
              {headingBlock ? (
                <h1
                  data-block-id={headingBlock.block_id}
                  data-ordinal={headingBlock.ordinal}
                  data-testid={`block-${headingBlock.block_id}`}
                  data-text-root
                  className="mt-3 font-serif text-[clamp(1.9rem,4vw,2.8rem)] font-semibold leading-tight tracking-tight text-balance"
                >
                  {headingBlock.text}
                </h1>
              ) : (
                <h1 className="mt-3 font-serif text-[clamp(1.9rem,4vw,2.8rem)] font-semibold leading-tight tracking-tight text-balance">
                  {chapter.title}
                </h1>
              )}
              <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12.5px] text-[var(--pp-muted)]">
                <span>{minutes} min read</span>
                <span aria-hidden="true">·</span>
                <span>{chapterStats.words.toLocaleString()} words</span>
                {chapterStats.speakers > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{chapterStats.speakers} speaking</span>
                  </>
                )}
                {readerMode === "panel" && activeMood !== "neutral" && (
                  <span
                    data-testid="active-mood-pill"
                    className="rounded-full border border-[var(--pp-border)] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.2em]"
                  >
                    {activeMood}
                  </span>
                )}
              </div>
            </header>

            {readerMode === "panel" ? (
              <div
                data-testid="panel-stage"
                data-motion="on"
                data-focus-beat={prefs.focusBeat ? "on" : "off"}
                className="pp-panel-stage pp-prose"
              >
                {panelItems.map((item) => (
                  <PanelRenderer
                    key={item.block.block_id}
                    item={item}
                    ctx={renderCtx}
                    highlighted={highlightedBlockId === item.block.block_id}
                  />
                ))}
              </div>
            ) : (
              <div className="pp-calm pp-prose">
                {bodyBlocks.map((blk, i) => (
                  <BlockRenderer
                    key={blk.block_id}
                    block={blk}
                    ctx={renderCtx}
                    prevWasExchange={i > 0 && bodyBlocks[i - 1].layout === "exchange"}
                    highlighted={highlightedBlockId === blk.block_id}
                  />
                ))}
              </div>
            )}

            <ChapterEnd
              ordinal={chapter.ordinal}
              total={chapter.total_chapters}
              nextTitle={nextChapterTitle}
              words={chapterStats.words}
              speakers={chapterStats.speakers}
              onNext={() => void openChapter(chapter.novel_id, chapter.ordinal + 1)}
              onReachedEnd={() => void markFinished()}
            />
          </article>

          <MoodStrip
            blocks={chapter.blocks}
            scenes={chapter.scenes}
            currentBlockId={currentBlockId}
            beatIds={beatIds}
            onJump={(bid) => jumpToBlock(chapter.ordinal, bid)}
          />
        </main>
      ) : (
        <main className="relative z-[1] flex min-h-screen items-center justify-center font-sans text-[var(--pp-muted)]">
          <div className="h-1 w-40 overflow-hidden rounded-full bg-[var(--pp-surface-2)]">
            <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--pp-accent)]" />
          </div>
        </main>
      )}

      {settingsOpen && (
        <SettingsPanel
          prefs={prefs}
          update={update}
          artStyle={activeNovel ? styleFor(activeNovel.id) : prefs.defaultStyle}
          onArtStyle={(s) => setStyleFor(activeNovel?.id, s)}
          artStyleScope={activeNovel ? "this book" : "default"}
          engine={engineStatus}
          onLocalOnly={(v) => void setLocalOnly(v)}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      <CastDrawer
        open={castOpen}
        onClose={() => setCastOpen(false)}
        scope={castScope}
        onScopeChange={setCastScope}
        positionLabel={positionLabel}
        furthestFinished={activeNovel?.furthest_finished ?? 0}
        members={castMembers}
        linesInChapter={chapterStats.lines}
        orphanedCorrections={orphanedCorrections}
        theme={theme}
        onJumpToReveal={(ch, bid) => {
          setCastOpen(false);
          jumpToBlock(ch, bid);
        }}
      />

      {chapter && (
        <TocDrawer
          open={tocOpen}
          onClose={() => setTocOpen(false)}
          chapters={chapters}
          currentOrdinal={chapter.ordinal}
          furthestFinished={activeNovel?.furthest_finished ?? 0}
          onPick={(ord) => activeNovel && void openChapter(activeNovel.id, ord)}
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
          suggestedNames={[...castMembers]
            .sort((a, b) => (chapterStats.lines.get(b.canonical_id) ?? 0) - (chapterStats.lines.get(a.canonical_id) ?? 0))
            .map((m) => m.display_name)}
          localOnly={engineStatus?.local_only ?? false}
          onJumpToBlock={(chOrd, bid) => {
            setAskOpen(false);
            jumpToBlock(chOrd, bid);
          }}
        />
      )}

      {chapter && castModeOpen && (
        <CastAudioBar
          isPlaying={isAudioPlaying}
          speed={audioSpeed}
          currentSpeaker={audioSpeaker}
          speakerColor={audioColor}
          currentBlockOrdinal={audioBlockIdx}
          totalBlocks={chapter.blocks.length}
          onPlayPause={() => (isAudioPlaying ? stopAudio() : startCastPlayback(audioBlockIdx))}
          onStop={() => {
            stopAudio();
            setCastModeOpen(false);
          }}
          onPrevBlock={() => startCastPlayback(Math.max(0, audioBlockIdx - 1))}
          onNextBlock={() => startCastPlayback(Math.min(chapter.blocks.length - 1, audioBlockIdx + 1))}
          onSpeedChange={(spd) => {
            setAudioSpeed(spd);
            if (isAudioPlaying) startCastPlayback(audioBlockIdx, spd);
          }}
        />
      )}

      {reveal && (
        <RevealCard
          reveal={reveal}
          onClose={() => setReveal(null)}
          onJump={() => {
            const r = reveal;
            setReveal(null);
            jumpToBlock(r.chapterOrdinal, r.evidenceBlock);
          }}
        />
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
      <ShortcutsOverlay open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
