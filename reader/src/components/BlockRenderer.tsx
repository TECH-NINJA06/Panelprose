"use client";

import { useState } from "react";
import type { BlockDTO } from "../lib/integrity";
import { spansMatchCanonicalText } from "../lib/integrity";
import { parseSystemRows } from "../lib/panelLayout";
import { resolveSpeaker } from "../lib/speakers";
import { CorrectionPopover } from "./CorrectionPopover";
import { Crest } from "./Crest";
import { SfxText, SpanText, type RenderCtx } from "./SpanText";
import { XrayPopover } from "./XrayPopover";

interface Props {
  block: BlockDTO;
  ctx: RenderCtx;
  prevWasExchange: boolean;
  highlighted?: boolean;
}

/** Calm Mode: comfortable prose with speaker labels, in the book's own order. */
export function BlockRenderer({ block, ctx, prevWasExchange, highlighted = false }: Props) {
  const [openSpanIdx, setOpenSpanIdx] = useState<number | null>(null);
  const [correctOpen, setCorrectOpen] = useState(false);

  const wrapperAttrs = {
    "data-block-id": block.block_id,
    "data-ordinal": block.ordinal,
    "data-testid": `block-${block.block_id}`,
  };
  const hl = highlighted ? "rounded-md ring-2 ring-[var(--pp-accent)] ring-offset-4 ring-offset-[var(--pp-bg)] transition-shadow duration-500" : "";

  if (!spansMatchCanonicalText(block)) {
    return (
      <p {...wrapperAttrs} data-text-root className={`mb-[1.1em] ${hl}`}>
        {block.text}
      </p>
    );
  }

  if (block.layout === "scene_cut") {
    return (
      <div
        {...wrapperAttrs}
        role="separator"
        aria-label="Scene break"
        className="my-[2.4em] flex select-none items-center justify-center gap-5 text-[var(--pp-muted)]"
      >
        <span className="h-px w-20 bg-gradient-to-r from-transparent to-[var(--pp-border-strong)]" />
        <span data-text-root className="font-sans text-xs tracking-[0.5em]">
          {block.text}
        </span>
        <span className="h-px w-20 bg-gradient-to-l from-transparent to-[var(--pp-border-strong)]" />
      </div>
    );
  }

  if (block.layout === "system_panel") {
    const rows = parseSystemRows(block.text);
    return (
      <div
        {...wrapperAttrs}
        className={`pp-system my-[1.6em] rounded-lg px-5 py-4 font-mono text-[0.82em] leading-relaxed text-[var(--pp-sys-fg)] ${hl}`}
      >
        <div className="mb-2 flex items-center gap-2 font-sans text-[10px] font-bold uppercase tracking-[0.22em] opacity-80">
          <span className="inline-block h-1.5 w-1.5 rotate-45 bg-current" /> System
        </div>
        {rows ? (
          <dl data-text-root className="grid grid-cols-[minmax(110px,auto)_1fr] gap-x-5 gap-y-1">
            {rows.map((row, idx) => (
              <div key={idx} className="contents">
                <dt className="opacity-70">{row.key}</dt>
                <dd className="font-semibold">{row.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <div data-text-root>{block.text}</div>
        )}
      </div>
    );
  }

  if (block.layout === "letter") {
    return (
      <div
        {...wrapperAttrs}
        className={`pp-letter my-[1.8em] rounded-sm px-7 py-6 italic leading-[1.9] ${hl}`}
      >
        <p data-text-root>{block.text}</p>
      </div>
    );
  }

  if (block.layout === "beat") {
    // Calm Mode keeps beats calm: a little air and weight, no theatre
    return (
      <p
        {...wrapperAttrs}
        data-text-root
        className={`my-[1.8em] text-center text-[1.08em] font-semibold italic ${hl}`}
      >
        <SfxText text={block.text} wholeBlock />
      </p>
    );
  }

  if (block.spans.length === 1 && block.spans[0].type === "thought") {
    return (
      <p
        {...wrapperAttrs}
        data-text-root
        className={`mb-[1.1em] border-l-2 border-dashed border-[var(--pp-border-strong)] pl-4 italic ${hl}`}
      >
        {block.text}
      </p>
    );
  }

  if (block.layout === "exchange") {
    const firstSpeech = block.spans.find((s) => s.type === "speech");
    const speaker = resolveSpeaker(firstSpeech, ctx.cast, ctx.theme);
    const activeInspect =
      openSpanIdx !== null ? ctx.inspectBySpan.get(`${block.block_id}:${openSpanIdx}`) : undefined;
    const showLabel = speaker && !firstSpeech?.continues_previous;

    return (
      <div
        {...wrapperAttrs}
        className={`group pp-calm-dialogue ${prevWasExchange ? "mt-[0.5em]" : "mt-[1.3em]"} mb-[0.6em] rounded-r-lg bg-[var(--pp-dialogue-bg)] py-2.5 pl-4 pr-3 ${hl}`}
        style={{ "--pp-speaker": speaker?.accent ?? undefined } as React.CSSProperties}
      >
        {showLabel ? (
          <button
            type="button"
            onClick={() => setCorrectOpen((v) => !v)}
            className="pp-focusable mb-1 inline-flex items-center gap-2 rounded-md pr-1.5 font-sans text-[12.5px] font-semibold tracking-wide hover:bg-[var(--pp-border)]/50"
            title="Click to reassign speaker"
          >
            <Crest initials={speaker.initials} color={speaker.accent} seed={speaker.key} size={20} />
            <span className="pp-speaker-name" style={{ color: speaker.accent ?? undefined }}>
              {speaker.label}
            </span>
            {firstSpeech?.source === "user" && (
              <span className="text-[10px] font-normal text-[var(--pp-muted)]">(edited)</span>
            )}
          </button>
        ) : (
          firstSpeech && (
            <button
              type="button"
              onClick={() => setCorrectOpen((v) => !v)}
              className="mb-0.5 hidden font-sans text-[11px] text-[var(--pp-muted)] hover:text-[var(--pp-fg)] group-hover:inline-block"
            >
              + Assign speaker
            </button>
          )
        )}

        <p data-text-root>
          <SpanText block={block} ctx={ctx} onBadge={(i) => setOpenSpanIdx((p) => (p === i ? null : i))} />
        </p>

        {correctOpen && firstSpeech && (
          <CorrectionPopover
            apiBase={ctx.apiBase}
            novelId={ctx.novelId}
            chapterId={ctx.chapterId}
            blockId={block.block_id}
            utf16Start={firstSpeech.start}
            utf16End={firstSpeech.end}
            currentLabel={speaker?.label ?? null}
            castMembers={ctx.castMembers}
            theme={ctx.theme}
            onApplied={ctx.onCorrectionApplied}
            onClose={() => setCorrectOpen(false)}
          />
        )}
        {activeInspect && (
          <XrayPopover
            item={activeInspect}
            chapterId={ctx.chapterId}
            apiBase={ctx.apiBase}
            onSaved={ctx.onGoldSaved}
            onClose={() => setOpenSpanIdx(null)}
          />
        )}
      </div>
    );
  }

  if (block.display_breaks.length > 0) {
    const points = [0, ...block.display_breaks, block.text.length];
    return (
      <div {...wrapperAttrs} data-text-root className={`mb-[1.1em] space-y-[0.75em] ${hl}`}>
        {points.slice(0, -1).map((start, idx) => (
          <p key={idx}>
            <SfxText text={block.text.slice(start, points[idx + 1])} />
          </p>
        ))}
      </div>
    );
  }

  return (
    <p {...wrapperAttrs} data-text-root className={`mb-[1.1em] ${hl}`}>
      <SfxText text={block.text} />
    </p>
  );
}
