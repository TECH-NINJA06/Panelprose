import type { components } from "./api-types";
import { colorForName, HUE_SLOTS, initialsForName, type ThemeMode } from "./theme";

type CastMember = components["schemas"]["CastMemberDTO"];
type SpanDTO = components["schemas"]["SpanDTO"];

export interface CastIndex {
  byMemberId: Map<number, CastMember>;
  byName: Map<string, CastMember>;
}

export function buildCastIndex(members: CastMember[]): CastIndex {
  const byMemberId = new Map<number, CastMember>();
  const byName = new Map<string, CastMember>();
  for (const m of members) {
    for (const id of m.member_ids) byMemberId.set(id, m);
    byName.set(m.display_name.trim().toLowerCase(), m);
    for (const alias of m.aliases) {
      const key = alias.trim().toLowerCase();
      if (!byName.has(key)) byName.set(key, m);
    }
  }
  return { byMemberId, byName };
}

export interface ResolvedSpeaker {
  label: string;
  member: CastMember | null;
  accent: string | null;
  initials: string;
  /** Stable key for crest shape and voice choice */
  key: string;
}

/**
 * Resolve the speaker of a speech span against the cast known at the reader's position.
 * Falls back to matching the rule-extracted name so a character introduced in this chapter
 * gets their cast colour before the engine has assigned an id. Returns null for an
 * unattributed line: it is shown with no name rather than a guess.
 */
export function resolveSpeaker(
  span: SpanDTO | undefined,
  cast: CastIndex,
  theme: ThemeMode
): ResolvedSpeaker | null {
  if (!span) return null;
  let member: CastMember | null = null;
  if (span.speaker != null) member = cast.byMemberId.get(span.speaker) ?? null;
  if (!member && span.explicit_name) {
    member = cast.byName.get(span.explicit_name.trim().toLowerCase()) ?? null;
  }
  const label = member?.display_name ?? span.explicit_name ?? null;
  if (!label) return null;
  return {
    label,
    member,
    accent: member ? HUE_SLOTS[theme][member.hue_slot] : colorForName(label, theme),
    initials: member?.initials ?? initialsForName(label),
    key: member ? `id:${member.canonical_id}` : `name:${label.toLowerCase()}`,
  };
}
