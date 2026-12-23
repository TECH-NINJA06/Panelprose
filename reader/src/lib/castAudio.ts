"use client";

import type { components } from "./api-types";
import type { CastIndex } from "./speakers";

export type BlockDTO = components["schemas"]["BlockDTO"];
export type CastMember = components["schemas"]["CastMemberDTO"];

export const NARRATOR_VOICE = "af_bella";

// Curated English Kokoro voice IDs (distinct timbres; narrator stays reserved)
const CHARACTER_VOICES = [
  "am_adam",
  "af_sarah",
  "am_michael",
  "af_nicole",
  "bf_emma",
  "bm_george",
  "af_sky",
  "bm_lewis",
  "bf_isabella",
  "am_eric",
] as const;

export interface WordTiming {
  word: string;
  startOffset: number; // UTF-16 offset within block.text
  endOffset: number;
  startMs: number;
  durationMs: number;
}

export interface SpeechSegment {
  blockId: number;
  blockOrdinal: number;
  spanIndex: number;
  startOffset: number;
  endOffset: number;
  text: string;
  voiceId: string;
  speakerLabel: string;
}

export interface SynthesizedClip {
  cacheKey: string;
  audioBuffer?: AudioBuffer;
  timings: WordTiming[];
  engine: "headtts" | "webspeech" | "synthetic";
}

export interface SpeechBackend {
  name: "headtts" | "webspeech" | "synthetic";
  synthesize(segment: SpeechSegment, speed: number): Promise<SynthesizedClip>;
  play(
    clip: SynthesizedClip,
    segment: SpeechSegment,
    speed: number,
    onWord: (timing: WordTiming) => void,
    signal: AbortSignal
  ): Promise<void>;
}

export function voiceForSpeaker(
  speakerId: number | null | undefined,
  speakerName: string | null | undefined
): string {
  if (speakerId == null && !speakerName) return NARRATOR_VOICE;
  const key = speakerId != null ? `id:${speakerId}` : `name:${speakerName!.toLowerCase()}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return CHARACTER_VOICES[hash % CHARACTER_VOICES.length];
}

/**
 * Split a block into span-level speech segments (v2.1 refinement):
 * - Attributed speech spans use the character's steady voice.
 * - Unattributed speech, narration, thoughts, and system notices use the narrator's voice.
 */
export function buildSegmentsForBlock(
  block: BlockDTO,
  cast: CastIndex
): SpeechSegment[] {
  if (block.layout === "scene_cut" || !block.text.trim()) return [];

  const segments: SpeechSegment[] = [];
  for (let i = 0; i < block.spans.length; i++) {
    const sp = block.spans[i];
    const raw = block.text.slice(sp.start, sp.end);
    if (!raw.trim()) continue;

    if (sp.type === "speech") {
      const member =
        (sp.speaker != null ? cast.byMemberId.get(sp.speaker) : undefined) ??
        (sp.explicit_name ? cast.byName.get(sp.explicit_name.trim().toLowerCase()) : undefined);
      const label = member?.display_name ?? sp.explicit_name ?? null;
      const voiceId = label ? voiceForSpeaker(member?.canonical_id ?? sp.speaker, label) : NARRATOR_VOICE;
      segments.push({
        blockId: block.block_id,
        blockOrdinal: block.ordinal,
        spanIndex: i,
        startOffset: sp.start,
        endOffset: sp.end,
        text: raw,
        voiceId,
        speakerLabel: label ?? "Narrator",
      });
    } else {
      segments.push({
        blockId: block.block_id,
        blockOrdinal: block.ordinal,
        spanIndex: i,
        startOffset: sp.start,
        endOffset: sp.end,
        text: raw,
        voiceId: NARRATOR_VOICE,
        speakerLabel: "Narrator",
      });
    }
  }
  return segments;
}

export function estimateWordTimings(
  text: string,
  baseOffset: number,
  speed: number
): WordTiming[] {
  const timings: WordTiming[] = [];
  const regex = /\S+/g;
  const msPerChar = 52 / Math.max(0.5, speed);
  let cursorMs = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const word = match[0];
    const dur = Math.max(90, Math.round(word.length * msPerChar));
    timings.push({
      word,
      startOffset: baseOffset + match.index,
      endOffset: baseOffset + match.index + word.length,
      startMs: cursorMs,
      durationMs: dur,
    });
    cursorMs += dur + Math.round(35 / Math.max(0.5, speed));
  }
  return timings;
}

/**
 * Highlight a UTF-16 range inside a rendered block using the CSS Custom Highlight API
 * (zero extra DOM elements inserted into the story text).
 */
export function highlightBlockRange(
  blockId: number,
  startOffset: number,
  endOffset: number
): boolean {
  if (typeof window === "undefined") return false;
  const cssAny = CSS as unknown as { highlights?: Map<string, unknown> };
  const HighlightCtor = (
    window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
  ).Highlight;
  if (!cssAny?.highlights || !HighlightCtor) return false;

  const container = document.querySelector<HTMLElement>(
    `[data-block-id="${blockId}"]`
  );
  if (!container) return false;

  // Walk text nodes inside <p> / prose content (skip speaker pills and X-ray badges)
  const textRoot = container.matches("[data-text-root]")
    ? container
    : container.querySelector<HTMLElement>("[data-text-root]") ?? container.querySelector("p") ?? container;
  const walker = document.createTreeWalker(textRoot, NodeFilter.SHOW_TEXT);

  let pos = 0;
  let startNode: Text | null = null;
  let startLocal = 0;
  let endNode: Text | null = null;
  let endLocal = 0;

  let node: Node | null;
  while ((node = walker.nextNode()) !== null) {
    const parentEl = node.parentElement;
    if (parentEl?.closest("button")) continue; // skip X-ray badges
    const textNode = node as Text;
    const len = textNode.data.length;
    const nextPos = pos + len;

    if (!startNode && startOffset >= pos && startOffset <= nextPos) {
      startNode = textNode;
      startLocal = startOffset - pos;
    }
    if (!endNode && endOffset >= pos && endOffset <= nextPos) {
      endNode = textNode;
      endLocal = endOffset - pos;
    }
    pos = nextPos;
    if (startNode && endNode) break;
  }

  if (!startNode || !endNode) return false;
  const range = document.createRange();
  range.setStart(startNode, startLocal);
  range.setEnd(endNode, endLocal);
  cssAny.highlights.set("panelprose-spoken", new HighlightCtor(range));
  return true;
}

export function clearSpokenHighlight(): void {
  if (typeof window === "undefined") return;
  const cssAny = CSS as unknown as { highlights?: Map<string, unknown> };
  cssAny?.highlights?.delete("panelprose-spoken");
}

/**
 * Web Speech API backend (built-in local fallback with boundary word events).
 * Supports optional window.__PANELPROSE_FAST_TTS__ hook for deterministic Playwright tests.
 */
export class WebSpeechBackend implements SpeechBackend {
  name: "webspeech" | "synthetic" = "webspeech";

  async synthesize(segment: SpeechSegment, speed: number): Promise<SynthesizedClip> {
    const fastTestMode = Boolean(
      typeof window !== "undefined" &&
        (window as unknown as { __PANELPROSE_FAST_TTS__?: boolean })
          .__PANELPROSE_FAST_TTS__
    );
    const key = `${segment.voiceId}|${speed.toFixed(2)}|${segment.text}`;
    return {
      cacheKey: key,
      timings: estimateWordTimings(segment.text, segment.startOffset, speed),
      engine: fastTestMode ? "synthetic" : "webspeech",
    };
  }

  async play(
    clip: SynthesizedClip,
    segment: SpeechSegment,
    speed: number,
    onWord: (timing: WordTiming) => void,
    signal: AbortSignal
  ): Promise<void> {
    if (signal.aborted) return;

    // Fast deterministic timer mode for Playwright or headless browsers without TTS voices
    if (
      clip.engine === "synthetic" ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      for (const t of clip.timings) {
        if (signal.aborted) return;
        onWord(t);
        const waitMs = clip.engine === "synthetic" ? 18 : t.durationMs;
        await new Promise<void>((resolve) => {
          const id = window.setTimeout(resolve, waitMs);
          signal.addEventListener(
            "abort",
            () => {
              window.clearTimeout(id);
              resolve();
            },
            { once: true }
          );
        });
      }
      return;
    }

    await new Promise<void>((resolve) => {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utter = new SpeechSynthesisUtterance(segment.text);
      utter.rate = speed;

      // Pick a consistent system English voice per Kokoro voiceId
      const voices = synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en"));
      if (voices.length > 0) {
        const idx =
          segment.voiceId === NARRATOR_VOICE
            ? 0
            : (CHARACTER_VOICES.indexOf(segment.voiceId as (typeof CHARACTER_VOICES)[number]) + 1) %
              voices.length;
        utter.voice = voices[Math.max(0, idx)];
      }

      utter.onboundary = (evt) => {
        if (evt.name !== "word") return;
        const absStart = segment.startOffset + evt.charIndex;
        const len = evt.charLength || 1;
        onWord({
          word: segment.text.slice(evt.charIndex, evt.charIndex + len),
          startOffset: absStart,
          endOffset: absStart + len,
          startMs: evt.elapsedTime * 1000,
          durationMs: 120,
        });
      };

      const finish = () => resolve();
      utter.onend = finish;
      utter.onerror = finish;
      signal.addEventListener(
        "abort",
        () => {
          synth.cancel();
          resolve();
        },
        { once: true }
      );
      synth.speak(utter);
    });
  }
}

/**
 * Lookahead Audio Cache + Controller:
 * Buffers 2 blocks ahead by (text, voice, speed) so chapters play start-to-finish without gaps.
 */
export class CastAudioController {
  private cache = new Map<string, SynthesizedClip>();
  private backend: SpeechBackend;
  private abortCtrl: AbortController | null = null;
  private playing = false;

  constructor(backend: SpeechBackend = new WebSpeechBackend()) {
    this.backend = backend;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  private async getOrSynthesize(
    seg: SpeechSegment,
    speed: number
  ): Promise<SynthesizedClip> {
    const key = `${seg.voiceId}|${speed.toFixed(2)}|${seg.text}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const clip = await this.backend.synthesize(seg, speed);
    this.cache.set(key, clip);
    return clip;
  }

  private prefetchAhead(
    blocks: BlockDTO[],
    startIdx: number,
    cast: CastIndex,
    speed: number
  ): void {
    // Generate 2 blocks ahead in background
    for (let offset = 1; offset <= 2; offset++) {
      const next = blocks[startIdx + offset];
      if (!next) break;
      const segs = buildSegmentsForBlock(next, cast);
      for (const s of segs) {
        void this.getOrSynthesize(s, speed);
      }
    }
  }

  stop(): void {
    this.playing = false;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    clearSpokenHighlight();
  }

  async playFrom(
    blocks: BlockDTO[],
    startIndex: number,
    cast: CastIndex,
    speed: number,
    callbacks: {
      onSegmentStart: (seg: SpeechSegment, blockIndex: number) => void;
      onFinished: () => void;
    }
  ): Promise<void> {
    this.stop();
    this.playing = true;
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    try {
      for (let bIdx = startIndex; bIdx < blocks.length; bIdx++) {
        if (ctrl.signal.aborted || !this.playing) break;
        const blk = blocks[bIdx];
        this.prefetchAhead(blocks, bIdx, cast, speed);

        const segs = buildSegmentsForBlock(blk, cast);
        for (const seg of segs) {
          if (ctrl.signal.aborted || !this.playing) break;
          callbacks.onSegmentStart(seg, bIdx);
          const clip = await this.getOrSynthesize(seg, speed);
          if (ctrl.signal.aborted || !this.playing) break;

          await this.backend.play(
            clip,
            seg,
            speed,
            (timing) => {
              if (!ctrl.signal.aborted) {
                highlightBlockRange(
                  seg.blockId,
                  timing.startOffset,
                  timing.endOffset
                );
              }
            },
            ctrl.signal
          );
        }
      }
    } finally {
      if (!ctrl.signal.aborted) {
        this.playing = false;
        clearSpokenHighlight();
        callbacks.onFinished();
      }
    }
  }
}
