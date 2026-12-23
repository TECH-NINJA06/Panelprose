"use client";

import { useState } from "react";
import { apiFetch } from "../lib/api";
import type { components } from "../lib/api-types";
import { HUE_SLOTS, type ThemeMode } from "../lib/theme";

type CastMember = components["schemas"]["CastMemberDTO"];
type ChapterPatch = components["schemas"]["ChapterPatchDTO"];
type CorrectionSaved = components["schemas"]["CorrectionSavedDTO"];

interface Props {
  apiBase: string;
  novelId: number;
  chapterId: number;
  blockId: number;
  utf16Start: number;
  utf16End: number;
  currentLabel: string | null;
  castMembers: CastMember[];
  theme: ThemeMode;
  onApplied: (patch: ChapterPatch) => void;
  onClose: () => void;
}

export function CorrectionPopover({
  apiBase,
  novelId,
  chapterId,
  blockId,
  utf16Start,
  utf16End,
  currentLabel,
  castMembers,
  theme,
  onApplied,
  onClose,
}: Props) {
  const [nameInput, setNameInput] = useState(currentLabel ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const saveValue = async (value: string) => {
    setSaving(true);
    setErr(null);
    try {
      const res = await apiFetch(`${apiBase}/novels/${novelId}/corrections`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chapter_id: chapterId,
          block_id: blockId,
          utf16_start: utf16Start,
          utf16_end: utf16End,
          field: "speaker",
          value,
        }),
      });
      if (!res.ok) {
        setErr("Could not save correction.");
        return;
      }
      const data: CorrectionSaved = await res.json();
      onApplied(data.patch);
      onClose();
    } catch {
      setErr("Engine unreachable.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Correct speaker"
      className="pp-pop relative z-10 mt-2 rounded-xl border border-[var(--pp-border-strong)] bg-[var(--pp-surface)] p-3 font-sans text-xs not-italic shadow-xl"
    >
      <div className="mb-2 flex items-center justify-between text-[var(--pp-muted)]">
        <span className="font-medium text-[var(--pp-fg)]">Reassign speaker</span>
        <button
          type="button"
          onClick={onClose}
          className="px-1 hover:text-[var(--pp-fg)]"
          aria-label="Close speaker editor"
        >
          ✕
        </button>
      </div>

      {castMembers.length > 0 && (
        <div className="mb-2.5 flex flex-wrap gap-1.5">
          {castMembers.slice(0, 12).map((m) => {
            const color = HUE_SLOTS[theme][m.hue_slot];
            return (
              <button
                key={m.canonical_id}
                type="button"
                disabled={saving}
                onClick={() => saveValue(String(m.canonical_id))}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--pp-border)] px-2 py-0.5 hover:border-[var(--pp-border-strong)]"
              >
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: color }}
                />
                <span>{m.display_name}</span>
              </button>
            );
          })}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveValue(nameInput.trim());
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <input
          type="text"
          value={nameInput}
          onChange={(e) => setNameInput(e.target.value)}
          placeholder="Type name (blank = unknown)"
          className="min-w-[160px] flex-1 rounded-md border border-[var(--pp-border)] bg-[var(--pp-bg)] px-2 py-1 text-[var(--pp-fg)]"
        />
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-[var(--pp-accent)] px-2.5 py-1 font-semibold text-[var(--pp-accent-fg)] disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => saveValue("")}
          className="rounded border border-[var(--pp-border)] px-2 py-1 text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
        >
          Unknown
        </button>
      </form>

      {err && <p className="mt-1.5 text-red-400">{err}</p>}
    </div>
  );
}
