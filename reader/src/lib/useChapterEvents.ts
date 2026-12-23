"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { eventsUrl } from "./api";
import type { components } from "./api-types";

export type CompiledChapter = components["schemas"]["CompiledChapterDTO"];
export type ChapterPatch = components["schemas"]["ChapterPatchDTO"];
export type BlockDTO = components["schemas"]["BlockDTO"];

export interface JobStatusEvent {
  type: "job_status";
  job_id: number;
  state: "running" | "done" | "requeued_or_failed";
  payload: { novel_id: number; ordinal: number };
}

function hasSpeakerPill(block: BlockDTO): boolean {
  if (block.layout !== "exchange") return false;
  const firstSpeech = block.spans.find((s) => s.type === "speech");
  return Boolean(firstSpeech?.explicit_name) && !firstSpeech?.continues_previous;
}

function willChangeHeight(oldBlock: BlockDTO, newBlock: BlockDTO): boolean {
  if (oldBlock.layout !== newBlock.layout) return true;
  if (oldBlock.display_breaks.length !== newBlock.display_breaks.length) {
    return true;
  }
  if (hasSpeakerPill(oldBlock) !== hasSpeakerPill(newBlock)) return true;
  if (oldBlock.spans.length !== newBlock.spans.length) return true;
  return false;
}

function findReadingAnchor(): { blockId: number; top: number } | null {
  const nodes = document.querySelectorAll<HTMLElement>("[data-block-id]");
  for (const el of nodes) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom > 64) {
      const id = Number(el.dataset.blockId);
      if (Number.isFinite(id)) return { blockId: id, top: rect.top };
    }
  }
  return null;
}

interface Options {
  apiBase: string;
  novelId: number | null;
  chapter: CompiledChapter | null;
  setChapter: React.Dispatch<React.SetStateAction<CompiledChapter | null>>;
  onVersionMismatch: (novelId: number, ordinal: number) => void;
}

export function useChapterEvents({
  apiBase,
  novelId,
  chapter,
  setChapter,
  onVersionMismatch,
}: Options) {
  const [pendingCount, setPendingCount] = useState(0);
  const [activeJobOrdinal, setActiveJobOrdinal] = useState<number | null>(null);

  const chapterRef = useRef<CompiledChapter | null>(chapter);
  const serverVersionRef = useRef<number>(chapter?.version ?? 0);
  const pendingBlocksRef = useRef<Map<number, BlockDTO>>(new Map());
  const anchorRef = useRef<{ blockId: number; top: number } | null>(null);

  useEffect(() => {
    chapterRef.current = chapter;
    if (chapter && chapter.version > serverVersionRef.current) {
      serverVersionRef.current = chapter.version;
    }
  }, [chapter]);

  // Reset buffered blocks when switching chapters
  useEffect(() => {
    pendingBlocksRef.current = new Map();
    serverVersionRef.current = chapter?.version ?? 0;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset buffered count on chapter switch
    setPendingCount(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapter?.chapter_id]);

  // Restore exact viewport Y position of the anchor block after flushing buffered patches
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    anchorRef.current = null;
    const el = document.querySelector<HTMLElement>(
      `[data-block-id="${anchor.blockId}"]`
    );
    if (!el) return;
    const delta = el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) > 0.5) {
      window.scrollBy({ top: delta, behavior: "instant" as ScrollBehavior });
    }
  }, [chapter]);

  const applyImmediate = useCallback(
    (patch: ChapterPatch, { compensateAnchor = false } = {}) => {
      const current = chapterRef.current;
      if (!current || patch.chapter_id !== current.chapter_id) return;
      if (patch.version <= serverVersionRef.current) return;

      if (compensateAnchor) {
        anchorRef.current = findReadingAnchor();
      }
      serverVersionRef.current = patch.version;

      const byId = new Map(patch.changed_blocks.map((b) => [b.block_id, b]));
      for (const id of byId.keys()) {
        pendingBlocksRef.current.delete(id);
      }
      setPendingCount(pendingBlocksRef.current.size);

      setChapter((prev) => {
        if (!prev || prev.chapter_id !== patch.chapter_id) return prev;
        return {
          ...prev,
          version: patch.version,
          enrichment_tier: patch.enrichment_tier,
          scenes: patch.scenes,
          blocks: prev.blocks.map((b) => byId.get(b.block_id) ?? b),
        };
      });
    },
    [setChapter]
  );

  const handleIncomingPatch = useCallback(
    (patch: ChapterPatch) => {
      const current = chapterRef.current;
      if (!current || patch.chapter_id !== current.chapter_id) return;

      // Idempotent guard: ignore duplicates already applied (e.g. from PUT /corrections)
      if (patch.version <= serverVersionRef.current) return;

      // Base mismatch: refetch full chapter instead of patching stale state
      if (patch.base !== serverVersionRef.current) {
        onVersionMismatch(patch.novel_id, patch.ordinal);
        return;
      }

      serverVersionRef.current = patch.version;
      const currentById = new Map(current.blocks.map((b) => [b.block_id, b]));
      const applyNow = new Map<number, BlockDTO>();

      for (const nextBlk of patch.changed_blocks) {
        const prevBlk = currentById.get(nextBlk.block_id);
        if (!prevBlk) continue;

        const el = document.querySelector<HTMLElement>(
          `[data-block-id="${nextBlk.block_id}"]`
        );
        const isStrictlyBelowViewport =
          el !== null && el.getBoundingClientRect().top >= window.innerHeight;

        if (!willChangeHeight(prevBlk, nextBlk) || isStrictlyBelowViewport) {
          applyNow.set(nextBlk.block_id, nextBlk);
          pendingBlocksRef.current.delete(nextBlk.block_id);
        } else {
          pendingBlocksRef.current.set(nextBlk.block_id, nextBlk);
        }
      }

      setPendingCount(pendingBlocksRef.current.size);
      setChapter((prev) => {
        if (!prev || prev.chapter_id !== patch.chapter_id) return prev;
        return {
          ...prev,
          version: patch.version,
          enrichment_tier: patch.enrichment_tier,
          scenes: patch.scenes,
          blocks:
            applyNow.size === 0
              ? prev.blocks
              : prev.blocks.map((b) => applyNow.get(b.block_id) ?? b),
        };
      });
    },
    [onVersionMismatch, setChapter]
  );

  // Flush any deferred block automatically once it scrolls strictly below the viewport
  useEffect(() => {
    let rafId = 0;
    const onScroll = () => {
      if (rafId || pendingBlocksRef.current.size === 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const ready = new Map<number, BlockDTO>();
        for (const [bid, blk] of pendingBlocksRef.current.entries()) {
          const el = document.querySelector<HTMLElement>(
            `[data-block-id="${bid}"]`
          );
          if (el && el.getBoundingClientRect().top >= window.innerHeight) {
            ready.set(bid, blk);
          }
        }
        if (ready.size === 0) return;
        for (const bid of ready.keys()) {
          pendingBlocksRef.current.delete(bid);
        }
        setPendingCount(pendingBlocksRef.current.size);
        setChapter((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            blocks: prev.blocks.map((b) => ready.get(b.block_id) ?? b),
          };
        });
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [setChapter]);

  // Manual flush keeps the active reading line locked via layout-effect scroll compensation
  const flushPendingWithAnchor = useCallback(() => {
    if (pendingBlocksRef.current.size === 0) return;
    anchorRef.current = findReadingAnchor();
    const toApply = new Map(pendingBlocksRef.current);
    pendingBlocksRef.current.clear();
    setPendingCount(0);
    setChapter((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.map((b) => toApply.get(b.block_id) ?? b),
      };
    });
  }, [setChapter]);

  // Subscribe to FastAPI named SSE stream
  useEffect(() => {
    if (novelId === null) return;
    const es = new EventSource(eventsUrl(`${apiBase}/novels/${novelId}/events`));

    const onPatch = (evt: MessageEvent) => {
      try {
        const parsed: ChapterPatch = JSON.parse(evt.data);
        handleIncomingPatch(parsed);
      } catch {
        // Ignore malformed payloads
      }
    };

    const onJobStatus = (evt: MessageEvent) => {
      try {
        const parsed: JobStatusEvent = JSON.parse(evt.data);
        if (parsed.state === "running") {
          setActiveJobOrdinal(parsed.payload.ordinal);
        } else {
          setActiveJobOrdinal(null);
        }
      } catch {
        // Ignore malformed payloads
      }
    };

    es.addEventListener("chapter_patch", onPatch as EventListener);
    es.addEventListener("job_status", onJobStatus as EventListener);

    return () => {
      es.removeEventListener("chapter_patch", onPatch as EventListener);
      es.removeEventListener("job_status", onJobStatus as EventListener);
      es.close();
    };
  }, [apiBase, novelId, handleIncomingPatch]);

  return {
    pendingCount,
    activeJobOrdinal,
    applyImmediate,
    flushPendingWithAnchor,
  };
}
