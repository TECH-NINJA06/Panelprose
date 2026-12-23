"use client";

import { useState } from "react";
import { apiFetch } from "../lib/api";
import type { components } from "../lib/api-types";

export type SpanInspect = components["schemas"]["SpanInspectDTO"];

interface Props {
  item: SpanInspect;
  chapterId: number;
  apiBase: string;
  onSaved: (total: number) => void;
  onClose: () => void;
}

export function XrayPopover({ item, chapterId, apiBase, onSaved, onClose }: Props) {
  const [speaker, setSpeaker] = useState(item.explicit_name ?? "");
  const [cue, setCue] = useState<"explicit" | "pronoun" | "none">("explicit");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch(`${apiBase}/chapters/${chapterId}/gold-labels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          q_id: item.q_id,
          block_id: item.block_id,
          span_index: item.span_index,
          quote_text: item.quote_text,
          gold_speaker: speaker.trim() || null,
          cue,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        onSaved(data.total_labeled);
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="pp-pop mt-2 rounded-xl border bg-[var(--pp-surface)] p-3 font-sans text-xs not-italic shadow-xl" style={{ borderColor: "color-mix(in srgb, var(--pp-xray) 50%, transparent)" }}
    >
      <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--pp-muted)]">
        <span>
          q{item.q_id} · {item.source} · {item.score.toFixed(2)} — {item.reason}
        </span>
        <button type="button" onClick={onClose} className="hover:text-[var(--pp-fg)]">
          ✕
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          placeholder="Gold speaker (blank = unknown)"
          value={speaker}
          onChange={(e) => setSpeaker(e.target.value)}
          className="min-w-[180px] flex-1 rounded-md border border-[var(--pp-border)] bg-[var(--pp-bg)] px-2 py-1 text-[var(--pp-fg)]"
        />
        <select
          value={cue}
          onChange={(e) => setCue(e.target.value as "explicit" | "pronoun" | "none")}
          className="rounded border border-[var(--pp-border)] bg-[var(--pp-bg)] px-2 py-1 text-[var(--pp-fg)]"
        >
          <option value="explicit">explicit</option>
          <option value="pronoun">pronoun</option>
          <option value="none">none</option>
        </select>
        <button
          type="submit"
          disabled={saving}
          className="rounded-md px-2.5 py-1 font-semibold" style={{ background: "var(--pp-xray-soft)", color: "var(--pp-xray)" }}
        >
          {saving ? "Saving..." : "Save Gold"}
        </button>
      </div>
    </form>
  );
}
