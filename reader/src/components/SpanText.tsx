"use client";

import type { components } from "../lib/api-types";
import { splitSfx } from "../lib/staging";
import type { SpanInspect } from "./XrayPopover";

type BlockDTO = components["schemas"]["BlockDTO"];
type CastMember = components["schemas"]["CastMemberDTO"];
type ChapterPatch = components["schemas"]["ChapterPatchDTO"];

/** Everything a block renderer needs from the page, passed as one stable object. */
export interface RenderCtx {
  theme: import("../lib/theme").ThemeMode;
  cast: import("../lib/speakers").CastIndex;
  castMembers: CastMember[];
  xrayActive: boolean;
  inspectBySpan: Map<string, SpanInspect>;
  novelId: number;
  chapterId: number;
  apiBase: string;
  onPinXray: () => void;
  onGoldSaved: (total: number) => void;
  onCorrectionApplied: (patch: ChapterPatch) => void;
}

/** Render a text slice, styling known onomatopoeia without changing a character. */
export function SfxText({ text, wholeBlock = false }: { text: string; wholeBlock?: boolean }) {
  const pieces = splitSfx(text, wholeBlock);
  if (pieces.length === 1 && !pieces[0].sfx) return <>{text}</>;
  return (
    <>
      {pieces.map((p, i) =>
        p.sfx ? (
          <span key={i} className="pp-sfx">
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        )
      )}
    </>
  );
}

interface SpanTextProps {
  block: BlockDTO;
  ctx: RenderCtx;
  onBadge: (spanIndex: number) => void;
  /** Narration inside a dialogue block (the speaker tag) uses a quieter colour */
  quietNarration?: boolean;
}

/**
 * The text of one block as its spans, in original order. X-ray badges are buttons so the
 * Cast Mode highlighter (which skips buttons) still counts offsets on story text only.
 */
export function SpanText({ block, ctx, onBadge, quietNarration = true }: SpanTextProps) {
  return (
    <>
      {block.spans.map((sp, i) => {
        const slice = block.text.slice(sp.start, sp.end);
        if (sp.type === "speech") {
          const info = ctx.inspectBySpan.get(`${block.block_id}:${i}`);
          return (
            <span key={i} className="pp-speech">
              {ctx.xrayActive && info && (
                <button
                  type="button"
                  onClick={() => {
                    ctx.onPinXray();
                    onBadge(i);
                  }}
                  className="mr-1.5 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 align-middle font-mono text-[10px] leading-none not-italic"
                  style={{
                    borderColor: "color-mix(in srgb, var(--pp-xray) 50%, transparent)",
                    background: "var(--pp-xray-soft)",
                    color: "var(--pp-xray)",
                  }}
                  title={info.reason}
                >
                  q{info.q_id} · {info.source} · {info.score.toFixed(2)}
                </button>
              )}
              <SfxText text={slice} />
            </span>
          );
        }
        return (
          <span
            key={i}
            className={quietNarration ? "text-[var(--pp-muted)]" : undefined}
          >
            <SfxText text={slice} />
          </span>
        );
      })}
    </>
  );
}
