"use client";

import { useState } from "react";
import type { components } from "../lib/api-types";
import { spansMatchCanonicalText } from "../lib/integrity";
import type { GutterSize, PanelItem } from "../lib/panelLayout";
import {
  colorForName,
  HUE_SLOTS,
  initialsForName,
  type ThemeMode,
} from "../lib/theme";
import { CorrectionPopover } from "./CorrectionPopover";
import { XrayPopover, type SpanInspect } from "./XrayPopover";

type CastMember = components["schemas"]["CastMemberDTO"];
type ChapterPatch = components["schemas"]["ChapterPatchDTO"];
type InspectMap = Map<string, SpanInspect>;
type CastMemberMap = Map<number, CastMember>;

const GUTTER_CLASS: Record<GutterSize, string> = {
  none: "mt-0",
  tight: "mt-2",
  normal: "mt-5",
  wide: "mt-12",
  scene: "mt-16",
};

interface Props {
  item: PanelItem;
  theme: ThemeMode;
  highlighted?: boolean;
  xrayActive?: boolean;
  inspectBySpan?: InspectMap;
  novelId?: number;
  chapterId?: number;
  castMembers?: CastMember[];
  castByMemberId?: CastMemberMap;
  apiBase?: string;
  onPinXray?: () => void;
  onGoldSaved?: (total: number) => void;
  onCorrectionApplied?: (patch: ChapterPatch) => void;
}

export function PanelRenderer({
  item,
  theme,
  highlighted = false,
  xrayActive = false,
  inspectBySpan,
  novelId,
  chapterId,
  castMembers = [],
  castByMemberId,
  apiBase = "http://127.0.0.1:8000",
  onPinXray,
  onGoldSaved,
  onCorrectionApplied,
}: Props) {
  const [openSpanIdx, setOpenSpanIdx] = useState<number | null>(null);
  const [correctOpen, setCorrectOpen] = useState(false);

  const { block, kind, gutterBefore, side, showSpeakerLabel, placeLabel, systemRows } =
    item;
  const gutterCls = GUTTER_CLASS[gutterBefore];
  const highlightCls = highlighted
    ? "ring-2 ring-amber-400/70 transition-shadow duration-500"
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
      <div {...wrapperAttrs} className={`pp-panel ${gutterCls} ${highlightCls}`}>
        <p className="mx-auto max-w-[62ch] leading-[1.75] text-[var(--pp-fg)]">
          {block.text}
        </p>
      </div>
    );
  }

  // Optional place header before a non-scene-cut block that starts a new scene
  const placeBanner =
    placeLabel && kind !== "scene_cut" ? (
      <div className="mb-4 flex items-center justify-center gap-3 text-[11px] uppercase tracking-[0.22em] text-[var(--pp-muted)]">
        <span className="h-px flex-1 bg-[var(--pp-border)]" />
        <span>{placeLabel}</span>
        <span className="h-px flex-1 bg-[var(--pp-border)]" />
      </div>
    ) : null;

  if (kind === "scene_cut") {
    return (
      <div
        {...wrapperAttrs}
        role="separator"
        aria-label={placeLabel ? `Scene break: ${placeLabel}` : "Scene break"}
        className={`pp-panel ${gutterCls} my-4 flex flex-col items-center gap-2 py-4 text-center`}
      >
        <div className="flex w-full items-center justify-center gap-4 text-xs tracking-[0.35em] text-[var(--pp-muted)] select-none">
          <span className="h-px flex-1 bg-[var(--pp-border)]" />
          <span>{placeLabel ?? block.text}</span>
          <span className="h-px flex-1 bg-[var(--pp-border)]" />
        </div>
      </div>
    );
  }

  if (kind === "beat") {
    return (
      <div
        {...wrapperAttrs}
        className={`pp-panel ${gutterCls} flex min-h-[200px] flex-col items-center justify-center rounded-xl border border-[var(--pp-border)]/70 bg-[var(--pp-dialogue-bg)] px-6 py-12 text-center ${highlightCls}`}
      >
        {placeBanner}
        <p className="max-w-[34ch] text-2xl font-semibold leading-snug tracking-tight text-[var(--pp-fg)]">
          {block.text}
        </p>
      </div>
    );
  }

  if (kind === "system_panel") {
    return (
      <div
        {...wrapperAttrs}
        className={`pp-panel ${gutterCls} rounded-lg border border-[var(--pp-sys-border)] bg-[var(--pp-sys-bg)] px-5 py-4 font-mono text-sm leading-relaxed text-[var(--pp-sys-fg)] shadow-sm ${highlightCls}`}
      >
        {placeBanner}
        <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-[var(--pp-muted)]">
          System
        </div>
        {systemRows ? (
          <dl className="grid grid-cols-[minmax(90px,auto)_1fr] gap-x-4 gap-y-1.5">
            {systemRows.map((row, idx) => (
              <div key={idx} className="contents">
                <dt className="font-semibold text-[var(--pp-muted)]">{row.key}</dt>
                <dd className="text-[var(--pp-sys-fg)]">{row.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <div>{block.text}</div>
        )}
      </div>
    );
  }

  if (kind === "letter") {
    return (
      <div
        {...wrapperAttrs}
        className={`pp-panel ${gutterCls} rounded-md border border-[var(--pp-border-strong)]/60 bg-[var(--pp-letter-bg)] px-7 py-6 font-serif leading-[1.82] text-[var(--pp-fg)] shadow-inner ${highlightCls}`}
      >
        {placeBanner}
        <p className="italic">{block.text}</p>
      </div>
    );
  }

  if (kind === "thought") {
    return (
      <div
        {...wrapperAttrs}
        className={`pp-panel ${gutterCls} mx-auto max-w-[56ch] px-6 py-1 italic leading-[1.78] text-[var(--pp-fg)] ${highlightCls}`}
      >
        {placeBanner}
        <p>{block.text}</p>
      </div>
    );
  }

  if (kind === "exchange") {
    const firstSpeech = block.spans.find((s) => s.type === "speech");
    const matchedMember =
      firstSpeech?.speaker != null
        ? castByMemberId?.get(firstSpeech.speaker)
        : undefined;
    const speakerLabel =
      matchedMember?.display_name ?? firstSpeech?.explicit_name ?? null;
    const accent = matchedMember
      ? HUE_SLOTS[theme][matchedMember.hue_slot]
      : colorForName(speakerLabel, theme);
    const initials =
      matchedMember?.initials ??
      (speakerLabel ? initialsForName(speakerLabel) : "");

    const activeInspect =
      openSpanIdx !== null
        ? inspectBySpan?.get(`${block.block_id}:${openSpanIdx}`)
        : undefined;

    const canEditSpeaker =
      novelId !== undefined &&
      chapterId !== undefined &&
      firstSpeech !== undefined &&
      onCorrectionApplied !== undefined;

    const alignCls =
      side === "right"
        ? "ml-auto rounded-2xl rounded-br-sm border-r-[3px]"
        : side === "left"
        ? "mr-auto rounded-2xl rounded-bl-sm border-l-[3px]"
        : "mx-auto rounded-xl border-l-[3px]";

    const borderStyle =
      side === "right"
        ? { borderRightColor: accent ?? "var(--pp-border-strong)" }
        : { borderLeftColor: accent ?? "var(--pp-border-strong)" };

    return (
      <div {...wrapperAttrs} className={`pp-panel ${gutterCls}`}>
        {placeBanner}
        <div
          className={`group max-w-[88%] border border-[var(--pp-border)]/70 bg-[var(--pp-dialogue-bg)] px-4 py-3 ${alignCls} ${highlightCls}`}
          style={borderStyle}
        >
          {speakerLabel && showSpeakerLabel ? (
            <div
              className={`mb-1 flex items-center gap-2 text-xs font-semibold tracking-wide ${
                side === "right" ? "justify-end" : "justify-start"
              }`}
            >
              <button
                type="button"
                disabled={!canEditSpeaker}
                onClick={() => setCorrectOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded px-1 hover:bg-[var(--pp-border)]/40 disabled:hover:bg-transparent"
                title={canEditSpeaker ? "Click to reassign speaker" : undefined}
              >
                <span
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold"
                  style={{
                    border: `1px solid ${accent ?? "var(--pp-border-strong)"}`,
                    color: accent ?? "var(--pp-fg)",
                  }}
                >
                  {initials}
                </span>
                <span style={{ color: accent ?? "var(--pp-fg)" }}>
                  {speakerLabel}
                </span>
              </button>
            </div>
          ) : (
            canEditSpeaker && (
              <div
                className={`mb-0.5 flex ${
                  side === "right" ? "justify-end" : "justify-start"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setCorrectOpen((v) => !v)}
                  className="hidden text-[10px] text-[var(--pp-muted)] hover:text-[var(--pp-fg)] group-hover:inline-block"
                >
                  {speakerLabel ? `Edit (${speakerLabel})` : "+ Assign speaker"}
                </button>
              </div>
            )
          )}

          <p className="leading-[1.72] text-[var(--pp-fg)]">
            {block.spans.map((sp, i) => {
              const slice = block.text.slice(sp.start, sp.end);
              if (sp.type === "speech") {
                const info = inspectBySpan?.get(`${block.block_id}:${i}`);
                return (
                  <span key={i} className="text-[var(--pp-fg)]">
                    {xrayActive && info && (
                      <button
                        type="button"
                        onClick={() => {
                          onPinXray?.();
                          setOpenSpanIdx((prev) => (prev === i ? null : i));
                        }}
                        className="mr-1.5 inline-flex items-center rounded border border-amber-400/50 bg-amber-500/15 px-1.5 py-0.5 align-middle font-mono text-[10px] text-amber-400 hover:bg-amber-500/25"
                        title={info.reason}
                      >
                        q{info.q_id} · {info.source} · {info.score.toFixed(2)}
                      </button>
                    )}
                    {slice}
                  </span>
                );
              }
              return (
                <span key={i} className="text-[var(--pp-muted)]">
                  {slice}
                </span>
              );
            })}
          </p>

          {correctOpen && canEditSpeaker && (
            <CorrectionPopover
              apiBase={apiBase}
              novelId={novelId}
              chapterId={chapterId}
              blockId={block.block_id}
              utf16Start={firstSpeech.start}
              utf16End={firstSpeech.end}
              currentLabel={speakerLabel}
              castMembers={castMembers}
              theme={theme}
              onApplied={onCorrectionApplied}
              onClose={() => setCorrectOpen(false)}
            />
          )}

          {activeInspect && chapterId !== undefined && (
            <XrayPopover
              item={activeInspect}
              chapterId={chapterId}
              apiBase={apiBase}
              onSaved={(total) => onGoldSaved?.(total)}
              onClose={() => setOpenSpanIdx(null)}
            />
          )}
        </div>
      </div>
    );
  }

  // Narration panel (62ch column, 1.75 line height, display-only paragraph breaks)
  if (block.display_breaks.length > 0) {
    const points = [0, ...block.display_breaks, block.text.length];
    return (
      <div
        {...wrapperAttrs}
        className={`pp-panel ${gutterCls} mx-auto max-w-[62ch] space-y-3.5 leading-[1.75] text-[var(--pp-fg)] ${highlightCls}`}
      >
        {placeBanner}
        {points.slice(0, -1).map((start, idx) => (
          <p key={idx}>{block.text.slice(start, points[idx + 1])}</p>
        ))}
      </div>
    );
  }

  return (
    <div
      {...wrapperAttrs}
      className={`pp-panel ${gutterCls} mx-auto max-w-[62ch] leading-[1.75] text-[var(--pp-fg)] ${highlightCls}`}
    >
      {placeBanner}
      <p>{block.text}</p>
    </div>
  );
}
