"use client";

import { useState } from "react";
import type { components } from "../lib/api-types";
import type { BlockDTO } from "../lib/integrity";
import { spansMatchCanonicalText } from "../lib/integrity";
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

interface Props {
  block: BlockDTO;
  theme: ThemeMode;
  prevWasExchange: boolean;
  highlighted?: boolean;
  xrayActive?: boolean;
  inspectBySpan?: Map<string, SpanInspect>;
  novelId?: number;
  chapterId?: number;
  castMembers?: CastMember[];
  castByMemberId?: Map<number, CastMember>;
  apiBase?: string;
  onPinXray?: () => void;
  onGoldSaved?: (total: number) => void;
  onCorrectionApplied?: (patch: ChapterPatch) => void;
}

export function BlockRenderer({
  block,
  theme,
  prevWasExchange,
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

  const wrapperAttrs = {
    "data-block-id": block.block_id,
    "data-ordinal": block.ordinal,
    "data-testid": `block-${block.block_id}`,
  };
  const highlightClass = highlighted
    ? "ring-2 ring-amber-400/70 transition-shadow duration-500"
    : "";

  if (!spansMatchCanonicalText(block)) {
    return (
      <p
        {...wrapperAttrs}
        className={`mb-5 leading-[1.78] text-[var(--pp-fg)] ${highlightClass}`}
      >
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
        className="my-10 flex items-center justify-center gap-4 text-xs tracking-[0.4em] text-[var(--pp-muted)] select-none"
      >
        <span className="h-px w-16 bg-[var(--pp-border)]" />
        <span>{block.text}</span>
        <span className="h-px w-16 bg-[var(--pp-border)]" />
      </div>
    );
  }

  if (block.layout === "system_panel") {
    return (
      <div
        {...wrapperAttrs}
        className={`my-6 rounded-lg border border-[var(--pp-sys-border)] bg-[var(--pp-sys-bg)] px-4 py-3 font-mono text-sm leading-relaxed text-[var(--pp-sys-fg)] shadow-sm ${highlightClass}`}
      >
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--pp-muted)]">
          System Notice
        </div>
        <div>{block.text}</div>
      </div>
    );
  }

  if (block.layout === "letter") {
    return (
      <div
        {...wrapperAttrs}
        className={`my-6 rounded-md border border-[var(--pp-border)] bg-[var(--pp-letter-bg)] px-6 py-5 font-serif italic leading-[1.8] text-[var(--pp-fg)] ${highlightClass}`}
      >
        {block.text}
      </div>
    );
  }

  if (block.layout === "beat") {
    return (
      <p
        {...wrapperAttrs}
        className={`my-12 text-center text-xl font-semibold tracking-tight leading-snug text-[var(--pp-fg)] ${highlightClass}`}
      >
        {block.text}
      </p>
    );
  }

  if (block.spans.length === 1 && block.spans[0].type === "thought") {
    return (
      <p
        {...wrapperAttrs}
        className={`mb-5 border-l-2 border-dashed border-[var(--pp-border)] pl-4 italic leading-[1.78] text-[var(--pp-fg)] ${highlightClass}`}
      >
        {block.text}
      </p>
    );
  }

  if (block.layout === "exchange") {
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
    const gapClass = prevWasExchange ? "mt-2" : "mt-5";

    const activeInspect =
      openSpanIdx !== null
        ? inspectBySpan?.get(`${block.block_id}:${openSpanIdx}`)
        : undefined;

    const canEditSpeaker =
      novelId !== undefined &&
      chapterId !== undefined &&
      firstSpeech !== undefined &&
      onCorrectionApplied !== undefined;

    return (
      <div
        {...wrapperAttrs}
        className={`group ${gapClass} mb-2 rounded-r-lg border-l-[3px] bg-[var(--pp-dialogue-bg)] px-4 py-2.5 ${highlightClass}`}
        style={{ borderLeftColor: accent ?? "var(--pp-border-strong)" }}
      >
        {speakerLabel && !firstSpeech?.continues_previous ? (
          <div className="mb-1 flex items-center gap-2 text-xs font-semibold tracking-wide">
            <button
              type="button"
              disabled={!canEditSpeaker}
              onClick={() => setCorrectOpen((v) => !v)}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded pr-1 hover:bg-[var(--pp-border)]/40 disabled:hover:bg-transparent"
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
              {firstSpeech?.source === "user" && (
                <span className="text-[10px] font-normal text-[var(--pp-muted)]">
                  (edited)
                </span>
              )}
            </button>
          </div>
        ) : (
          canEditSpeaker && (
            <button
              type="button"
              onClick={() => setCorrectOpen((v) => !v)}
              className="mb-0.5 hidden text-[10px] text-[var(--pp-muted)] hover:text-[var(--pp-fg)] group-hover:inline-block"
            >
              + Assign speaker
            </button>
          )
        )}

        <p className="leading-[1.75] text-[var(--pp-fg)]">
          {block.spans.map((sp, i) => {
            const slice = block.text.slice(sp.start, sp.end);
            if (sp.type === "speech") {
              const info = inspectBySpan?.get(`${block.block_id}:${i}`);
              return (
                <span key={i} className="font-normal text-[var(--pp-fg)]">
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
    );
  }

  if (block.display_breaks.length > 0) {
    const points = [0, ...block.display_breaks, block.text.length];
    return (
      <div
        {...wrapperAttrs}
        className={`mb-5 space-y-3.5 leading-[1.78] text-[var(--pp-fg)] ${highlightClass}`}
      >
        {points.slice(0, -1).map((start, idx) => (
          <p key={idx}>{block.text.slice(start, points[idx + 1])}</p>
        ))}
      </div>
    );
  }

  return (
    <p
      {...wrapperAttrs}
      className={`mb-5 leading-[1.78] text-[var(--pp-fg)] ${highlightClass}`}
    >
      {block.text}
    </p>
  );
}
