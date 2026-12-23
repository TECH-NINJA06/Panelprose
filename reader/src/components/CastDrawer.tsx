"use client";

import { useMemo, useState } from "react";
import type { components } from "../lib/api-types";
import { HUE_SLOTS, type ThemeMode } from "../lib/theme";
import { Crest } from "./Crest";
import { Drawer, Segmented } from "./Drawer";
import { IconMask, IconSearch } from "./Icons";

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
  /** Number of attributed lines per canonical id in the open chapter */
  linesInChapter: Map<number, number>;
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
  linesInChapter,
  orphanedCorrections,
  theme,
  onJumpToReveal,
}: Props) {
  const [query, setQuery] = useState("");

  const sorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...members]
      .filter(
        (m) =>
          !q ||
          m.display_name.toLowerCase().includes(q) ||
          m.aliases.some((a) => a.toLowerCase().includes(q))
      )
      .sort(
        (a, b) =>
          (linesInChapter.get(b.canonical_id) ?? 0) - (linesInChapter.get(a.canonical_id) ?? 0) ||
          a.first_seen_at - b.first_seen_at
      );
  }, [members, query, linesInChapter]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      ariaLabel="Spoiler-free cast drawer"
      title={
        <span className="inline-flex items-center gap-2">
          Cast <span className="rounded-full bg-[var(--pp-surface-2)] px-2 text-[11px] font-semibold text-[var(--pp-muted)]">{members.length}</span>
        </span>
      }
      subtitle={<span>Spoiler-safe · {positionLabel}</span>}
      width="max-w-sm"
      toolbar={
        <div className="flex flex-col gap-2.5">
          <Segmented
            label="Cast scope"
            value={scope}
            onChange={onScopeChange}
            options={[
              { value: "current", label: "Up to this line" },
              {
                value: "furthest",
                label: "Everything read",
                disabled: furthestFinished === 0,
                title:
                  furthestFinished === 0
                    ? "Finish a chapter to unlock the everything-read view"
                    : "Characters from every chapter you have finished",
              },
            ]}
          />
          <label className="flex items-center gap-2 rounded-lg border border-[var(--pp-border)] bg-[var(--pp-surface)] px-2.5 py-1.5 text-[13px]">
            <IconSearch size={14} className="text-[var(--pp-muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a character"
              className="w-full bg-transparent outline-none placeholder:text-[var(--pp-muted)]"
            />
          </label>
        </div>
      }
    >
      <div className="space-y-3">
        {orphanedCorrections.length > 0 && (
          <div className="rounded-lg border border-[var(--pp-accent)]/40 bg-[var(--pp-accent-soft)] px-3 py-2 text-xs">
            <div className="font-semibold">
              {orphanedCorrections.length} correction{orphanedCorrections.length === 1 ? "" : "s"} could not be reattached after re-import
            </div>
            <ul className="mt-1 space-y-0.5 text-[11px] text-[var(--pp-muted)]">
              {orphanedCorrections.slice(0, 3).map((c) => (
                <li key={c.id} className="truncate">
                  “{c.exact}” → {c.value || "unknown"}
                </li>
              ))}
            </ul>
          </div>
        )}

        {sorted.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--pp-border)] px-4 py-8 text-center text-[13px] text-[var(--pp-muted)]">
            {members.length === 0
              ? "No characters met yet. Names appear here the moment the story gives them."
              : "No one by that name — yet."}
          </div>
        ) : (
          sorted.map((m) => {
            const accent = HUE_SLOTS[theme][m.hue_slot];
            const lines = linesInChapter.get(m.canonical_id) ?? 0;
            const firstCh = Math.floor(m.first_seen_at / 100_000) + 1;
            return (
              <article
                key={m.canonical_id}
                className="rounded-xl border border-[var(--pp-border)] bg-[var(--pp-surface)] p-3.5 text-[13px]"
                style={{ boxShadow: `inset 3px 0 0 ${accent}` }}
              >
                <div className="flex items-center gap-3">
                  <Crest initials={m.initials} color={accent} seed={`id:${m.canonical_id}`} size={38} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-semibold" style={{ color: accent }}>
                      {m.display_name}
                    </div>
                    <div className="text-[11.5px] text-[var(--pp-muted)]">
                      First seen in Ch {firstCh}
                      {lines > 0 && ` · ${lines} line${lines === 1 ? "" : "s"} here`}
                    </div>
                  </div>
                </div>

                {m.aliases.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {m.aliases.map((a) => (
                      <span key={a} className="rounded-full border border-[var(--pp-border)] px-2 py-0.5 text-[11px] text-[var(--pp-fg-soft)]">
                        aka {a}
                      </span>
                    ))}
                  </div>
                )}

                {(m.traits.length > 0 || m.relations.length > 0) && (
                  <div className="mt-2 space-y-0.5 text-[12px] text-[var(--pp-muted)]">
                    {m.traits.length > 0 && <div>{m.traits.join(" · ")}</div>}
                    {m.relations.length > 0 && <div>{m.relations.join(" · ")}</div>}
                  </div>
                )}

                {m.reveals.length > 0 && (
                  <div className="mt-3 space-y-1.5 border-t border-[var(--pp-border)] pt-2.5">
                    <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--pp-accent)]">
                      <IconMask size={13} /> Identity revealed
                    </div>
                    {m.reveals.map((rv, idx) => {
                      const chOrd = Math.floor(rv.known_at / 100_000);
                      return (
                        <button
                          key={`${rv.from_character_id}-${rv.to_character_id}-${idx}`}
                          type="button"
                          onClick={() => onJumpToReveal(chOrd, rv.evidence_block)}
                          className="pp-focusable block w-full rounded-lg border border-[var(--pp-border)] px-2.5 py-1.5 text-left text-[12px] hover:border-[var(--pp-border-strong)]"
                        >
                          <span className="font-semibold">Ch {chOrd + 1}</span>{" "}
                          <span className="font-serif italic text-[var(--pp-fg-soft)]">“{rv.evidence_text}”</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </Drawer>
  );
}
