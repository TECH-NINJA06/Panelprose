"use client";

import type { components } from "../lib/api-types";
import { HUE_SLOTS, type ThemeMode } from "../lib/theme";

type CastMember = components["schemas"]["CastMemberDTO"];
type Correction = components["schemas"]["CorrectionDTO"];

interface Props {
  open: boolean;
  onClose: () => void;
  scope: "current" | "furthest";
  onScopeChange: (scope: "current" | "furthest") => void;
  positionLabel: string;
  furthestFinished: number;
  members: CastMember[];
  orphanedCorrections: Correction[];
  theme: ThemeMode;
  onJumpToReveal: (chapterOrdinal: number, evidenceBlockId: number) => void;
}

export function CastDrawer({
  open,
  onClose,
  scope,
  onScopeChange,
  positionLabel,
  furthestFinished,
  members,
  orphanedCorrections,
  theme,
  onJumpToReveal,
}: Props) {
  if (!open) return null;

  return (
    <aside
      aria-label="Spoiler-free cast drawer"
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-sm flex-col border-l border-[var(--pp-border)] bg-[var(--pp-bg)] shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-[var(--pp-border)] px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">Cast</h2>
          <p className="text-[11px] text-[var(--pp-muted)]">{positionLabel}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-2 py-1 text-xs text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
          aria-label="Close cast drawer"
        >
          ✕
        </button>
      </div>

      <div className="flex gap-1.5 border-b border-[var(--pp-border)] px-4 py-2 text-xs">
        <button
          type="button"
          onClick={() => onScopeChange("current")}
          className={`rounded border px-2.5 py-1 ${
            scope === "current"
              ? "border-[var(--pp-border-strong)] bg-[var(--pp-dialogue-bg)] font-medium text-[var(--pp-fg)]"
              : "border-[var(--pp-border)] text-[var(--pp-muted)]"
          }`}
        >
          Current line
        </button>
        <button
          type="button"
          disabled={furthestFinished === 0}
          onClick={() => onScopeChange("furthest")}
          className={`rounded border px-2.5 py-1 disabled:opacity-40 ${
            scope === "furthest"
              ? "border-[var(--pp-border-strong)] bg-[var(--pp-dialogue-bg)] font-medium text-[var(--pp-fg)]"
              : "border-[var(--pp-border)] text-[var(--pp-muted)]"
          }`}
          title={
            furthestFinished === 0
              ? "Finish a chapter to unlock everything-read view"
              : "Show characters from chapters you finished"
          }
        >
          Everything read
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {orphanedCorrections.length > 0 && (
          <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
            <div className="font-medium">
              {orphanedCorrections.length} orphaned correction
              {orphanedCorrections.length === 1 ? "" : "s"} after re-import
            </div>
            <ul className="mt-1 space-y-0.5 text-[11px] opacity-90">
              {orphanedCorrections.slice(0, 3).map((c) => (
                <li key={c.id} className="truncate">
                  “{c.exact}” → {c.value || "unknown"}
                </li>
              ))}
            </ul>
          </div>
        )}

        {members.length === 0 ? (
          <p className="text-xs text-[var(--pp-muted)]">
            No characters recorded up to this line yet.
          </p>
        ) : (
          members.map((m) => {
            const accent = HUE_SLOTS[theme][m.hue_slot];
            return (
              <div
                key={m.canonical_id}
                className="rounded-lg border border-[var(--pp-border)] bg-[var(--pp-dialogue-bg)] p-3 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                    style={{ border: `1.5px solid ${accent}`, color: accent }}
                  >
                    {m.initials}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-semibold" style={{ color: accent }}>
                      {m.display_name}
                    </div>
                    {m.aliases.length > 0 && (
                      <div className="truncate text-[11px] text-[var(--pp-muted)]">
                        aka {m.aliases.join(", ")}
                      </div>
                    )}
                  </div>
                </div>

                {(m.traits.length > 0 || m.relations.length > 0) && (
                  <div className="mt-2 space-y-1 text-[11px] text-[var(--pp-muted)]">
                    {m.traits.length > 0 && <div>Traits: {m.traits.join(" · ")}</div>}
                    {m.relations.length > 0 && (
                      <div>Relations: {m.relations.join(" · ")}</div>
                    )}
                  </div>
                )}

                {m.reveals.length > 0 && (
                  <div className="mt-2 space-y-1.5 border-t border-[var(--pp-border)] pt-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--pp-muted)]">
                      Identity reveals
                    </div>
                    {m.reveals.map((rv, idx) => {
                      const chOrd = Math.floor(rv.known_at / 100_000);
                      return (
                        <button
                          key={`${rv.from_character_id}-${rv.to_character_id}-${idx}`}
                          type="button"
                          onClick={() => onJumpToReveal(chOrd, rv.evidence_block)}
                          className="block w-full rounded border border-[var(--pp-border)] px-2 py-1 text-left text-[11px] hover:border-[var(--pp-border-strong)]"
                        >
                          <span className="font-medium text-[var(--pp-fg)]">
                            Ch {chOrd + 1}:
                          </span>{" "}
                          <span className="italic text-[var(--pp-muted)]">
                            “{rv.evidence_text}”
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
