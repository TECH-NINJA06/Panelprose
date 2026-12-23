"use client";

import { useCallback, useEffect, useState } from "react";
import type { ArtStyle, ThemeMode } from "./theme";

export type ReaderMode = "calm" | "panel";
export type FontChoice = "serif" | "sans";
export type MeasureChoice = "narrow" | "normal" | "wide";

export interface Preferences {
  theme: ThemeMode;
  readerMode: ReaderMode;
  font: FontChoice;
  fontSize: number;
  lineHeight: number;
  measure: MeasureChoice;
  effects: boolean;
  focusBeat: boolean;
  focusDimPct: number;
  /** Art style chosen per novel id; falls back to defaultStyle */
  styleByNovel: Record<string, ArtStyle>;
  defaultStyle: ArtStyle;
}

export const DEFAULT_PREFS: Preferences = {
  theme: "dark",
  readerMode: "calm",
  font: "serif",
  fontSize: 19,
  lineHeight: 1.75,
  measure: "normal",
  effects: true,
  focusBeat: false,
  focusDimPct: 60,
  styleByNovel: {},
  defaultStyle: "webtoon",
};

const STORAGE_KEY = "panelprose:prefs:v1";

export const MEASURE_CH: Record<MeasureChoice, string> = {
  narrow: "56ch",
  normal: "66ch",
  wide: "78ch",
};

function readStored(): Preferences {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<Preferences>;
    // Focus Beat always starts off: it is opt-in per session
    return { ...DEFAULT_PREFS, ...parsed, focusBeat: false };
  } catch {
    return DEFAULT_PREFS;
  }
}

/**
 * Reader preferences persisted in localStorage. The first render uses defaults so the
 * server and client markup match; stored values are applied right after mount.
 */
export function usePreferences() {
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from storage once
    setPrefs(readStored());
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Storage full or disabled: preferences just won't persist
    }
  }, [prefs, loaded]);

  const update = useCallback(
    <K extends keyof Preferences>(key: K, value: Preferences[K] | ((prev: Preferences[K]) => Preferences[K])) => {
      setPrefs((prev) => ({
        ...prev,
        [key]:
          typeof value === "function"
            ? (value as (p: Preferences[K]) => Preferences[K])(prev[key])
            : value,
      }));
    },
    []
  );

  const styleFor = useCallback(
    (novelId: number | null | undefined): ArtStyle =>
      novelId != null ? prefs.styleByNovel[String(novelId)] ?? prefs.defaultStyle : prefs.defaultStyle,
    [prefs.styleByNovel, prefs.defaultStyle]
  );

  const setStyleFor = useCallback((novelId: number | null | undefined, style: ArtStyle) => {
    setPrefs((prev) =>
      novelId == null
        ? { ...prev, defaultStyle: style }
        : { ...prev, styleByNovel: { ...prev.styleByNovel, [String(novelId)]: style } }
    );
  }, []);

  return { prefs, update, styleFor, setStyleFor };
}

/** Small per-novel memory of what the reader has already been shown (toasts, reveal cards). */
export function readSeen(novelId: number, kind: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(`panelprose:seen:${kind}:${novelId}`);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

export function writeSeen(novelId: number, kind: string, values: Set<string>): void {
  try {
    window.localStorage.setItem(
      `panelprose:seen:${kind}:${novelId}`,
      JSON.stringify(Array.from(values).slice(-500))
    );
  } catch {
    // ignore
  }
}
