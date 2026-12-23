"use client";

import { useState } from "react";
import { spansMatchCanonicalText } from "../lib/integrity";
import type { GutterSize, PanelItem } from "../lib/panelLayout";
import { resolveSpeaker } from "../lib/speakers";
import { detectDelivery, isSfxOnlyBlock } from "../lib/staging";
import { CorrectionPopover } from "./CorrectionPopover";
import { Crest } from "./Crest";
import { SfxText, SpanText, type RenderCtx } from "./SpanText";
import { XrayPopover } from "./XrayPopover";

const GUTTER_CLASS: Record<GutterSize, string> = {
  none: "mt-0",
  tight: "mt-3",
  normal: "mt-7",
  wide: "mt-16",
  scene: "mt-24",
};

interface Props {
  item: PanelItem;
  ctx: RenderCtx;
  highlighted?: boolean;
}

/**
 * Panel Mode: stages one block like a vertical-scroll comic panel, using type, space and
 * colour only. Every word of the block is rendered, in order.
 */
export function PanelRenderer({ item, ctx, highlighted = false }: Props) {
  const [openSpanIdx, setOpenSpanIdx] = useState<number | null>(null);
  const [correctOpen, setCorrectOpen] = useState(false);

  const { block, gutterBefore, side, showSpeakerLabel, placeLabel, systemRows } = item;
  const sfxOnly = item.kind === "narration" && isSfxOnlyBlock(block);
  const kind = sfxOnly ? "sfx" : item.kind;
  const gutterCls = GUTTER_CLASS[gutterBefore];
  const hl = highlighted
    ? "ring-2 ring-[var(--pp-accent)] ring-offset-4 ring-offset-[var(--pp-bg)] transition-shadow duration-500"
    : "";

  const wrapperAttrs = {
    "data-block-id": block.block_id,
    "data-ordinal": block.ordinal,
    "data-panel-kind": kind,
    "data-panel-side": side,
    "data-testid": `block-${block.block_id}`,
  };

  if (!spansMatchCanonicalText(block)) {
    return (
      <div {...wrapperAttrs} className={`pp-panel ${gutterCls} ${hl}`}>
        <p data-text-root className="pp-measure mx-auto">
          {block.text}
        </p>
      </div>
    );
  }

  const placeBanner =
    placeLabel && kind !== "scene_cut" ? (
      <div className="mb-6 flex items-center justify-center gap-4 font-sans text-[11px] font-semibold uppercase tracking-[0.3em] text-[var(--pp-muted)]">
        <span className="pp-scene-cut-line h-px flex-1 bg-[var(--pp-border)]" />
        <span>{placeLabel}</span>
        <span className="pp-scene-cut-line h-px flex-1 bg-[var(--pp-border)]" />
      </div>
    ) : null;

  if (kind === "scene_cut") {
    return (
      <div
        {...wrapperAttrs}
        role="separator"
        aria-label={placeLabel ? `Scene break: ${placeLabel}` : "Scene break"}
        className={`pp-panel ${gutterCls} mb-10 flex flex-col items-center gap-3 py-6 text-center`}
      >
        <div className="flex w-full items-center gap-5 text-[var(--pp-muted)] select-none">
          <span className="pp-scene-cut-line h-px flex-1 bg-gradient-to-r from-transparent to-[var(--pp-border-strong)]" />
          <span data-text-root className="font-sans text-xs tracking-[0.6em]">
            {block.text}
          </span>
          <span className="pp-scene-cut-line h-px flex-1 bg-gradient-to-l from-transparent to-[var(--pp-border-strong)]" />
        </div>
        {placeLabel && (
          <div className="font-sans text-[13px] font-semibold uppercase tracking-[0.32em] text-[var(--pp-fg-soft)]">
            {placeLabel}
          </div>
        )}
      </div>
    );
  }

  if (kind === "sfx") {
    return (
      <div
        {...wrapperAttrs}
        className={`pp-panel pp-sfx-panel ${gutterCls} flex min-h-[200px] items-center justify-center py-10 ${hl}`}
      >
        {placeBanner}
        <p data-text-root className="text-center">
          <SfxText text={block.text} wholeBlock />
        </p>
      </div>
    );
  }

  if (kind === "beat") {
    return (
      <div {...wrapperAttrs} className={`pp-panel ${gutterCls} mb-16`}>
        {placeBanner}
        <div
          className={`pp-beat flex min-h-[min(62vh,520px)] items-center justify-center rounded-2xl px-8 py-16 text-center ${hl}`}
        >
          <div className="pp-speedlines" aria-hidden="true" />
          <p data-text-root className="pp-beat-text max-w-[22ch]">
            <SfxText text={block.text} wholeBlock />
          </p>
        </div>
      </div>
    );
  }

  if (kind === "system_panel") {
    const [head, ...rest] = systemRows ?? [];
    return (
      <div {...wrapperAttrs} className={`pp-panel ${gutterCls} mx-auto max-w-[560px]`}>
        {placeBanner}
        <div className={`pp-system rounded-xl px-6 py-5 font-mono text-[0.8em] leading-relaxed text-[var(--pp-sys-fg)] ${hl}`}>
          <div data-text-root>
            {systemRows && head ? (
              <>
                <div className="pp-sys-row mb-3 flex items-center justify-between gap-4 border-b border-[var(--pp-sys-border)] pb-3" style={{ "--i": 0 } as React.CSSProperties}>
                  <span className="flex items-center gap-2 font-sans text-[11px] font-bold uppercase tracking-[0.28em]">
                    <span className="inline-block h-2 w-2 rotate-45 bg-current" aria-hidden="true" />
                    {head.key}
                  </span>
                  <span className="rounded-full border border-[var(--pp-sys-border)] px-2.5 py-0.5 font-sans text-[11px] font-semibold">
                    {head.value}
                  </span>
                </div>
                {rest.length > 0 && (
                  <dl className="grid grid-cols-[minmax(120px,auto)_1fr] gap-x-6 gap-y-1.5">
                    {rest.map((row, idx) => (
                      <div key={idx} className="pp-sys-row contents" style={{ "--i": idx + 1 } as React.CSSProperties}>
                        <dt className="pp-sys-row opacity-70" style={{ "--i": idx + 1 } as React.CSSProperties}>{row.key}</dt>
                        <dd className="pp-sys-row font-semibold" style={{ "--i": idx + 1 } as React.CSSProperties}>{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </>
            ) : (
              <div className="pp-sys-row">{block.text}</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (kind === "letter") {
    return (
      <div {...wrapperAttrs} className={`pp-panel ${gutterCls} mx-auto max-w-[540px] py-2`}>
        {placeBanner}
        <div className={`pp-letter rounded-sm px-8 py-7 text-[0.98em] italic leading-[1.9] ${hl}`}>
          <p data-text-root>{block.text}</p>
        </div>
      </div>
    );
  }

  if (kind === "thought") {
    return (
      <div {...wrapperAttrs} className={`pp-panel ${gutterCls} mx-auto max-w-[52ch]`}>
        {placeBanner}
        <div className={`rounded-[2rem] border border-dashed border-[var(--pp-border-strong)] bg-[var(--pp-dialogue-bg)] px-7 py-4 text-center italic ${hl}`}>
          <p data-text-root>{block.text}</p>
        </div>
      </div>
    );
  }

  if (kind === "exchange") {
    const firstSpeech = block.spans.find((s) => s.type === "speech");
    const speaker = side === "neutral" ? null : resolveSpeaker(firstSpeech, ctx.cast, ctx.theme);
    const delivery = detectDelivery(block);
    const activeInspect =
      openSpanIdx !== null ? ctx.inspectBySpan.get(`${block.block_id}:${openSpanIdx}`) : undefined;

    const tail = side === "right" ? "right" : side === "left" ? "left" : "center";
    const showCrest = speaker && showSpeakerLabel;
    const crest = (
      <div className="w-10 shrink-0 self-end pb-1" aria-hidden={!showCrest}>
        {showCrest && <Crest initials={speaker.initials} color={speaker.accent} seed={speaker.key} size={40} />}
      </div>
    );

    return (
      <div {...wrapperAttrs} className={`pp-panel ${gutterCls}`}>
        {placeBanner}
        <div
          className={`flex items-end gap-3 ${
            side === "right" ? "flex-row-reverse" : side === "neutral" ? "justify-center" : ""
          }`}
        >
          {side !== "neutral" && crest}
          <div
            className={`pp-bubble group max-w-[min(78%,620px)] px-5 py-3.5 ${hl}`}
            data-tail={delivery === "shout" ? undefined : tail}
            data-delivery={delivery}
            data-side={side}
            data-speaker-color={speaker?.accent ? "" : undefined}
            style={{ "--pp-speaker": speaker?.accent ?? undefined } as React.CSSProperties}
          >
            {speaker && showSpeakerLabel ? (
              <button
                type="button"
                onClick={() => setCorrectOpen((v) => !v)}
                className={`pp-focusable mb-1 flex w-full items-center gap-2 font-sans text-[12px] font-bold tracking-wide ${
                  side === "right" ? "justify-end" : "justify-start"
                }`}
                title="Click to reassign speaker"
              >
                <span className="pp-speaker-name" style={{ color: speaker.accent ?? undefined }}>
                  {speaker.label}
                </span>
                {firstSpeech?.source === "user" && (
                  <span className="text-[10px] font-normal text-[var(--pp-muted)]">(edited)</span>
                )}
              </button>
            ) : (
              firstSpeech && (
                <div className={`flex ${side === "right" ? "justify-end" : "justify-start"}`}>
                  <button
                    type="button"
                    onClick={() => setCorrectOpen((v) => !v)}
                    className="mb-0.5 hidden font-sans text-[11px] text-[var(--pp-muted)] hover:text-[var(--pp-fg)] group-hover:inline-block"
                  >
                    {speaker ? `Edit (${speaker.label})` : "+ Assign speaker"}
                  </button>
                </div>
              )
            )}

            <p data-text-root className="leading-[1.65]">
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
          {side !== "neutral" && <div className="w-10 shrink-0" aria-hidden="true" />}
        </div>
      </div>
    );
  }

  // Narration panel: a readable column, display-only paragraph breaks
  const points = [0, ...block.display_breaks, block.text.length];
  return (
    <div {...wrapperAttrs} className={`pp-panel ${gutterCls} pp-measure mx-auto ${hl}`}>
      {placeBanner}
      <div data-text-root className="pp-narration-panel space-y-[0.75em]">
        {points.slice(0, -1).map((start, idx) => (
          <p key={idx}>
            <SfxText text={block.text.slice(start, points[idx + 1])} />
          </p>
        ))}
      </div>
    </div>
  );
}
