"use client";

import type { ReaderMode } from "../lib/prefs";
import { Segmented } from "./Drawer";
import {
  IconChat,
  IconFocus,
  IconHeadphones,
  IconKeyboard,
  IconList,
  IconType,
  IconUsers,
  IconXray,
} from "./Icons";

interface Props {
  hidden: boolean;
  inChapter: boolean;
  novelTitle: string | null;
  chapterLabel: string | null;
  progress: number;
  readerMode: ReaderMode;
  onReaderMode: (m: ReaderMode) => void;
  focusBeat: boolean;
  onFocusBeat: () => void;
  focusDimPct: number;
  onFocusDim: (pct: number) => void;
  tier: "rules" | "provisional" | "model" | null;
  enrichingOrdinal: number | null;
  castCount: number;
  castOpen: boolean;
  askOpen: boolean;
  tocOpen: boolean;
  listenOpen: boolean;
  xrayActive: boolean;
  goldCount: number | null;
  settingsOpen: boolean;
  onHome: () => void;
  onToc: () => void;
  onListen: () => void;
  onAsk: () => void;
  onCast: () => void;
  onXray: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
}

const TIER_LABEL = {
  rules: { text: "Rules", title: "Speaker names from explicit tags only (no model)" },
  provisional: { text: "Provisional", title: "Model-enriched before earlier chapters finished; will refine" },
  model: { text: "Enriched", title: "Speakers, scenes and beats enriched by the attribution ladder" },
} as const;

export function TopBar(p: Props) {
  return (
    <header
      data-hidden={p.hidden ? "true" : "false"}
      className="pp-topbar fixed inset-x-0 top-0 z-20 border-b border-[var(--pp-border)] bg-[color-mix(in_srgb,var(--pp-bg)_86%,transparent)] font-sans backdrop-blur-md"
    >
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4">
        <button
          type="button"
          onClick={p.onHome}
          className="pp-focusable group flex min-w-0 items-center gap-2.5 rounded-lg pr-2"
          title="Back to library"
        >
          <Logo />
          {p.inChapter ? (
            <span className="min-w-0 text-left leading-tight">
              <span className="block truncate text-[13px] font-semibold">{p.novelTitle}</span>
              <span className="block truncate text-[11.5px] text-[var(--pp-muted)]">{p.chapterLabel}</span>
            </span>
          ) : (
            <span className="text-[15px] font-bold tracking-tight">
              Panel<span className="text-[var(--pp-accent)]">Prose</span>
            </span>
          )}
        </button>

        {p.inChapter && p.tier && (
          <span
            title={p.enrichingOrdinal !== null ? `Enriching chapter ${p.enrichingOrdinal + 1}` : TIER_LABEL[p.tier].title}
            className="hidden shrink-0 items-center gap-1.5 rounded-full border border-[var(--pp-border)] px-2.5 py-0.5 text-[11px] text-[var(--pp-muted)] lg:inline-flex"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${p.enrichingOrdinal !== null ? "animate-pulse" : ""}`}
              style={{ background: p.enrichingOrdinal !== null ? "var(--pp-xray)" : p.tier === "rules" ? "var(--pp-muted)" : "var(--pp-accent)" }}
            />
            {p.enrichingOrdinal !== null ? `Enriching Ch ${p.enrichingOrdinal + 1}…` : TIER_LABEL[p.tier].text}
          </span>
        )}

        <div className="ml-auto flex items-center gap-1">
          {p.inChapter && (
            <>
              <Segmented
                label="Reader mode"
                value={p.readerMode}
                onChange={p.onReaderMode}
                options={[
                  { value: "calm", label: "Calm", testId: "mode-calm-btn", title: "Calm Mode (p)" },
                  { value: "panel", label: "Panel", testId: "mode-panel-btn", title: "Panel Mode (p)" },
                ]}
              />
              {p.readerMode === "panel" && (
                <div className="ml-1 flex items-center">
                  <button
                    type="button"
                    data-testid="focus-beat-toggle"
                    aria-pressed={p.focusBeat}
                    onClick={p.onFocusBeat}
                    className="pp-iconbtn"
                    title="Focus Beat: dim panels away from the reading line"
                  >
                    <IconFocus size={17} />
                  </button>
                  {p.focusBeat && (
                    <label className="flex items-center gap-1.5 pr-1 text-[11px] text-[var(--pp-muted)]">
                      <input
                        type="range"
                        aria-label="Focus Beat dim opacity"
                        data-testid="focus-dim-slider"
                        min={40}
                        max={90}
                        step={5}
                        value={p.focusDimPct}
                        onChange={(e) => p.onFocusDim(Number(e.target.value))}
                        className="pp-range w-16"
                      />
                      <span className="w-7 tabular-nums">{p.focusDimPct}%</span>
                    </label>
                  )}
                </div>
              )}
              <span className="mx-1.5 h-5 w-px bg-[var(--pp-border)]" />
              <button type="button" onClick={p.onToc} aria-pressed={p.tocOpen} className="pp-iconbtn" title="Chapters (l)">
                <IconList size={17} />
              </button>
              <button
                type="button"
                data-testid="open-cast-mode-btn"
                onClick={p.onListen}
                aria-pressed={p.listenOpen}
                className="pp-iconbtn"
                title="Listen: Cast Mode audio drama"
              >
                <IconHeadphones size={17} />
              </button>
              <button type="button" data-testid="open-ask-btn" onClick={p.onAsk} aria-pressed={p.askOpen} className="pp-iconbtn" title="Ask the story so far (a)">
                <IconChat size={17} />
              </button>
              <button type="button" onClick={p.onCast} aria-pressed={p.castOpen} className="pp-iconbtn" title="Cast (c)">
                <IconUsers size={17} />
                <span className="text-[12px] font-semibold tabular-nums">{p.castCount}</span>
              </button>
              <button
                type="button"
                onClick={p.onXray}
                aria-pressed={p.xrayActive}
                className="pp-iconbtn"
                style={p.xrayActive ? { color: "var(--pp-xray)", background: "var(--pp-xray-soft)" } : undefined}
                title="Attribution X-ray: hold X to peek, click to pin"
              >
                <IconXray size={17} />
                {p.goldCount !== null && <span className="text-[11px] tabular-nums">{p.goldCount}</span>}
              </button>
            </>
          )}
          <button type="button" onClick={p.onSettings} aria-pressed={p.settingsOpen} className="pp-iconbtn" title="Reading settings (s)">
            <IconType size={18} />
          </button>
          <button type="button" onClick={p.onShortcuts} className="pp-iconbtn hidden md:inline-flex" title="Keyboard shortcuts (?)">
            <IconKeyboard size={17} />
          </button>
        </div>
      </div>
      {p.inChapter && (
        <div className="absolute inset-x-0 bottom-[-1px] h-[2px]" aria-hidden="true">
          <div className="h-full bg-[var(--pp-accent)] transition-[width] duration-150" style={{ width: `${Math.round(p.progress * 1000) / 10}%` }} />
        </div>
      )}
    </header>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
      <rect x="2" y="2" width="28" height="28" rx="7" fill="var(--pp-accent)" />
      <path d="M8 9h9v6H8zM19 9h5v14h-5zM8 17h9v6H8z" fill="var(--pp-accent-fg)" opacity="0.92" />
    </svg>
  );
}
