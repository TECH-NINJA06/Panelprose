"use client";

import { useEffect, useRef } from "react";
import type { components } from "../lib/api-types";
import type { MeasureChoice, Preferences } from "../lib/prefs";
import type { ArtStyle, ThemeMode } from "../lib/theme";
import { Segmented } from "./Drawer";

type EngineStatus = components["schemas"]["EngineStatusDTO"];

interface Props {
  prefs: Preferences;
  update: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
  artStyle: ArtStyle;
  onArtStyle: (style: ArtStyle) => void;
  artStyleScope: string;
  engine: EngineStatus | null;
  onLocalOnly: (value: boolean) => void;
  onClose: () => void;
}

const THEMES: { value: ThemeMode; label: string; bg: string; fg: string }[] = [
  { value: "dark", label: "Night", bg: "#0F1115", fg: "#E6E8EC" },
  { value: "light", label: "Day", bg: "#F8F5EE", fg: "#1F2329" },
  { value: "sepia", label: "Sepia", bg: "#F3EAD7", fg: "#3B2F22" },
];

const STYLES: { value: ArtStyle; label: string; blurb: string }[] = [
  { value: "webtoon", label: "Webtoon", blurb: "Full colour, soft glow" },
  { value: "manga", label: "Manga", blurb: "Ink, screentone, speed lines" },
  { value: "noir", label: "Noir", blurb: "Grain, shadow, one red" },
];

export function SettingsPanel({ prefs, update, artStyle, onArtStyle, artStyleScope, engine, onLocalOnly, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current && !ref.current.contains(target) && !(target as HTMLElement).closest?.("[data-settings-anchor]")) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);

  const cloud = engine?.providers.filter((p) => p.locality === "cloud") ?? [];
  const local = engine?.providers.filter((p) => p.locality !== "cloud") ?? [];

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Reading settings"
      className="pp-pop fixed right-4 top-16 z-40 max-h-[calc(100vh-5rem)] w-[340px] overflow-y-auto rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-surface)] p-4 font-sans text-[13px] shadow-2xl"
    >
      <Section title="Theme">
        <div className="grid grid-cols-3 gap-2">
          {THEMES.map((t) => (
            <button
              key={t.value}
              type="button"
              aria-pressed={prefs.theme === t.value}
              onClick={() => update("theme", t.value)}
              className={`pp-focusable flex flex-col items-center gap-1.5 rounded-xl border p-2.5 ${
                prefs.theme === t.value ? "border-[var(--pp-accent)]" : "border-[var(--pp-border)]"
              }`}
            >
              <span className="flex h-8 w-full items-center justify-center rounded-lg font-serif text-[15px] font-semibold" style={{ background: t.bg, color: t.fg }}>
                Aa
              </span>
              <span className="text-[11.5px]">{t.label}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section title={`Art style · ${artStyleScope}`}>
        <div className="grid grid-cols-3 gap-2">
          {STYLES.map((s) => (
            <button
              key={s.value}
              type="button"
              aria-pressed={artStyle === s.value}
              onClick={() => onArtStyle(s.value)}
              className={`pp-focusable rounded-xl border p-2 text-left ${
                artStyle === s.value ? "border-[var(--pp-accent)] bg-[var(--pp-accent-soft)]" : "border-[var(--pp-border)]"
              }`}
            >
              <StyleSwatch style={s.value} />
              <div className="mt-1.5 text-[12px] font-semibold">{s.label}</div>
              <div className="text-[10.5px] leading-tight text-[var(--pp-muted)]">{s.blurb}</div>
            </button>
          ))}
        </div>
      </Section>

      <Section title="Text">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[var(--pp-muted)]">Typeface</span>
          <Segmented
            label="Typeface"
            value={prefs.font}
            onChange={(v) => update("font", v)}
            options={[
              { value: "serif", label: <span className="font-serif">Serif</span> },
              { value: "sans", label: <span className="font-sans">Sans</span> },
            ]}
          />
        </div>
        <Slider label="Size" value={prefs.fontSize} min={15} max={26} step={1} display={`${prefs.fontSize}px`} onChange={(v) => update("fontSize", v)} />
        <Slider label="Spacing" value={prefs.lineHeight} min={1.4} max={2.1} step={0.05} display={prefs.lineHeight.toFixed(2)} onChange={(v) => update("lineHeight", v)} />
        <div className="mt-3 flex items-center justify-between">
          <span className="text-[var(--pp-muted)]">Width</span>
          <Segmented<MeasureChoice>
            label="Line width"
            value={prefs.measure}
            onChange={(v) => update("measure", v)}
            options={[
              { value: "narrow", label: "Narrow" },
              { value: "normal", label: "Normal" },
              { value: "wide", label: "Wide" },
            ]}
          />
        </div>
      </Section>

      <Section title="Panel Mode">
        <Toggle
          label="Mood effects"
          hint="Fog, embers, rain behind the panels. Off when your system asks for reduced motion."
          checked={prefs.effects}
          onChange={(v) => update("effects", v)}
        />
      </Section>

      <Section title="Engine" last>
        {engine ? (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className={`h-2 w-2 rounded-full ${engine.worker_running ? "bg-emerald-500" : "bg-red-500"}`} />
              <span>{engine.worker_running ? "Enrichment worker running" : "Worker stopped"}</span>
              {engine.queued_jobs + engine.running_jobs > 0 && (
                <span className="text-[var(--pp-muted)]">· {engine.queued_jobs + engine.running_jobs} queued</span>
              )}
            </div>
            <div className="mb-3 text-[12px] text-[var(--pp-muted)]">
              {cloud.length + local.length === 0
                ? "No model configured: names come from explicit tags, staging from rules."
                : `Models: ${[...cloud, ...local].map((p) => `${p.name} (${p.locality})`).join(", ")}`}
            </div>
            <Toggle
              label="Local only"
              hint="Never send chapter text to a cloud model. Cloud providers receive chapter text when this is off."
              checked={engine.local_only}
              onChange={onLocalOnly}
            />
          </>
        ) : (
          <div className="text-[12px] text-[var(--pp-muted)]">Engine status unavailable.</div>
        )}
      </Section>
    </div>
  );
}

function Section({ title, children, last = false }: { title: string; children: React.ReactNode; last?: boolean }) {
  return (
    <div className={last ? "" : "mb-4 border-b border-[var(--pp-border)] pb-4"}>
      <div className="mb-2.5 text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--pp-muted)]">{title}</div>
      {children}
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="mt-2 flex items-center gap-3">
      <span className="w-14 text-[var(--pp-muted)]">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="pp-range flex-1" />
      <span className="w-10 text-right font-mono text-[11px] tabular-nums">{display}</span>
    </label>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3">
      <span>
        <span className="block font-medium">{label}</span>
        <span className="block text-[11.5px] leading-snug text-[var(--pp-muted)]">{hint}</span>
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
        <span className="h-5 w-9 rounded-full bg-[var(--pp-border-strong)] transition-colors peer-checked:bg-[var(--pp-accent)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--pp-accent)]" />
        <span className="absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
      </span>
    </label>
  );
}

function StyleSwatch({ style }: { style: ArtStyle }) {
  if (style === "manga") {
    return (
      <div className="relative h-10 overflow-hidden rounded-md border-2 border-black" style={{ background: "radial-gradient(circle, rgba(0,0,0,.5) 1px, transparent 1.4px) 0 0/5px 5px, #fafaf7" }}>
        <div className="absolute left-1.5 top-1.5 h-4 w-9 rounded-[50%] border-2 border-black bg-white" />
      </div>
    );
  }
  if (style === "noir") {
    return (
      <div className="relative h-10 overflow-hidden rounded-md" style={{ background: "radial-gradient(ellipse at 30% 30%, #3a3a3f, #050506 75%)" }}>
        <div className="absolute inset-x-0 top-0 h-1.5 bg-black" />
        <div className="absolute inset-x-0 bottom-0 h-1.5 bg-black" />
        <div className="absolute bottom-3 left-2 h-1 w-6 bg-[#e11d48]" />
      </div>
    );
  }
  return (
    <div className="relative h-10 overflow-hidden rounded-md" style={{ background: "linear-gradient(135deg, #1e3a5f, #4f8cc9)" }}>
      <div className="absolute left-1.5 top-1.5 h-4 w-9 rounded-full bg-white/90 shadow" />
      <div className="absolute bottom-1.5 right-1.5 h-3 w-6 rounded-full bg-[#f5b65b]/90" />
    </div>
  );
}
