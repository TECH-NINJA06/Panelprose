export type ThemeMode = "dark" | "light" | "sepia";
export type ArtStyle = "webtoon" | "manga" | "noir";

export const THEME_BG: Record<ThemeMode, string> = {
  dark: "#0F1115",
  light: "#F8F5EE",
  sepia: "#F3EAD7",
};

const LIGHT_SLOTS = [
  "#B42318", "#9A3412", "#854D0E", "#4D6B12", "#166534", "#0F6E6E",
  "#0369A1", "#1D4ED8", "#4338CA", "#6D28D9", "#A21CAF", "#BE185D",
] as const;

// Synchronized with engine/tests/test_api.py (all verified >= 4.5:1 WCAG AA on each background)
export const HUE_SLOTS: Record<ThemeMode, readonly string[]> = {
  light: LIGHT_SLOTS,
  sepia: LIGHT_SLOTS,
  dark: [
    "#F87171", "#FB923C", "#FACC15", "#A3E635", "#34D399", "#2DD4BF",
    "#38BDF8", "#60A5FA", "#818CF8", "#A78BFA", "#E879F9", "#FB7185",
  ],
};

export function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function colorForName(name: string | null | undefined, theme: ThemeMode): string | null {
  if (!name) return null;
  return HUE_SLOTS[theme][hashString(name) % 12];
}

export function initialsForName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export const MOOD_COLORS: Record<string, string> = {
  neutral: "#6b7280",
  calm: "#d4a24c",
  mystery: "#4f8cc9",
  tense: "#c2414f",
  action: "#e8742a",
  somber: "#7c86a2",
};
