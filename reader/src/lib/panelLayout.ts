import type { components } from "./api-types";

export type BlockDTO = components["schemas"]["BlockDTO"];
export type SceneDTO = components["schemas"]["SceneDTO"];
export type MoodKey =
  | "neutral"
  | "calm"
  | "mystery"
  | "tense"
  | "action"
  | "somber";

export type PanelKind =
  | "narration"
  | "exchange"
  | "beat"
  | "system_panel"
  | "thought"
  | "letter"
  | "scene_cut";

export type GutterSize = "none" | "tight" | "normal" | "wide" | "scene";
export type BubbleSide = "left" | "right" | "neutral";

export interface SystemRow {
  key: string;
  value: string;
}

export interface PanelItem {
  block: BlockDTO;
  kind: PanelKind;
  gutterBefore: GutterSize;
  side: BubbleSide;
  showSpeakerLabel: boolean;
  speakerKey: string | null;
  placeLabel: string | null;
  systemRows: SystemRow[] | null;
  sceneMood: MoodKey;
}

const VALID_MOODS = new Set<MoodKey>([
  "neutral",
  "calm",
  "mystery",
  "tense",
  "action",
  "somber",
]);

export function normalizeMood(raw: string | undefined): MoodKey {
  if (!raw) return "neutral";
  const lower = raw.toLowerCase();
  if (VALID_MOODS.has(lower as MoodKey)) return lower as MoodKey;
  if (lower.includes("mystery") || lower.includes("cold")) return "mystery";
  if (lower.includes("tense") || lower.includes("conflict")) return "tense";
  if (lower.includes("calm") || lower.includes("warm")) return "calm";
  if (lower.includes("action") || lower.includes("combat")) return "action";
  if (lower.includes("somber") || lower.includes("sad")) return "somber";
  return "neutral";
}

function speakerIdentity(block: BlockDTO): string | null {
  const sp = block.spans.find((s) => s.type === "speech");
  if (!sp) return null;
  if (sp.speaker !== null && sp.speaker !== undefined) {
    return `id:${sp.speaker}`;
  }
  if (sp.explicit_name) {
    return `name:${sp.explicit_name.trim().toLowerCase()}`;
  }
  return null;
}

export function parseSystemRows(text: string): SystemRow[] | null {
  const trimmed = text.trim();
  const inner =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1).trim()
      : trimmed;

  const segments = inner
    .split(/\s*(?:\||—|;|\n)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const rows: SystemRow[] = [];
  for (const seg of segments) {
    const colonIdx = seg.indexOf(":");
    if (colonIdx > 0 && colonIdx < seg.length - 1) {
      rows.push({
        key: seg.slice(0, colonIdx).trim(),
        value: seg.slice(colonIdx + 1).trim(),
      });
    }
  }
  return rows.length >= 1 && rows.length === segments.length ? rows : null;
}

/**
 * Determine active scene mood for any block_id (stays accurate after jumps and upward scroll).
 */
export function resolveSceneMoodAtBlock(
  blocks: BlockDTO[],
  scenes: SceneDTO[],
  targetBlockId: number
): MoodKey {
  if (scenes.length === 0 || blocks.length === 0) return "neutral";
  const ordById = new Map<number, number>();
  for (const b of blocks) ordById.set(b.block_id, b.ordinal);

  const targetOrd = ordById.get(targetBlockId) ?? 0;
  let activeMood: MoodKey = "neutral";
  let bestStartOrd = -1;

  for (const sc of scenes) {
    const startOrd = ordById.get(sc.first_block);
    if (startOrd !== undefined && startOrd <= targetOrd && startOrd >= bestStartOrd) {
      bestStartOrd = startOrd;
      activeMood = normalizeMood(sc.mood);
    }
  }
  return activeMood;
}

/**
 * Deterministic Panel Mode layout engine:
 * - Enforces at most 3 beats per chapter, spaced at least 8 blocks apart.
 * - Alternates sides by speaker across consecutive exchanges; hides repeated speaker labels.
 * - Computes pacing gutters (tight / normal / wide / scene).
 */
export function computePanelLayout(
  blocks: BlockDTO[],
  scenes: SceneDTO[]
): PanelItem[] {
  const sceneByFirstBlock = new Map<number, SceneDTO>();
  for (const sc of scenes) {
    sceneByFirstBlock.set(sc.first_block, sc);
  }

  // Enforce beat cap: max 3 per chapter, at least 8 blocks apart
  const acceptedBeats = new Set<number>();
  let lastBeatOrdinal = -100;
  for (const blk of blocks) {
    if (blk.layout !== "beat") continue;
    if (acceptedBeats.size >= 3) break;
    if (blk.ordinal - lastBeatOrdinal >= 8) {
      acceptedBeats.add(blk.block_id);
      lastBeatOrdinal = blk.ordinal;
    }
  }

  const items: PanelItem[] = [];
  let currentMood: MoodKey = "neutral";
  let prevKind: PanelKind | null = null;
  let prevSpeakerKey: string | null = null;
  let prevSide: BubbleSide = "left";
  const sideBySpeakerInRun = new Map<string, BubbleSide>();

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    const sceneStart = sceneByFirstBlock.get(blk.block_id);
    if (sceneStart) {
      currentMood = normalizeMood(sceneStart.mood);
    }

    let kind: PanelKind = "narration";
    if (blk.layout === "scene_cut") {
      kind = "scene_cut";
    } else if (blk.layout === "system_panel") {
      kind = "system_panel";
    } else if (blk.layout === "letter") {
      kind = "letter";
    } else if (blk.layout === "beat" && acceptedBeats.has(blk.block_id)) {
      kind = "beat";
    } else if (blk.spans.length === 1 && blk.spans[0].type === "thought") {
      kind = "thought";
    } else if (blk.layout === "exchange") {
      kind = "exchange";
    }

    // Reset alternating side assignment outside consecutive exchanges
    if (kind !== "exchange") {
      sideBySpeakerInRun.clear();
      prevSpeakerKey = null;
      prevSide = "left";
    }

    let side: BubbleSide = "neutral";
    let showSpeakerLabel = false;
    let spkKey: string | null = null;

    if (kind === "exchange") {
      spkKey = speakerIdentity(blk);
      const firstSpeech = blk.spans.find((s) => s.type === "speech");
      const continuesPrev = Boolean(firstSpeech?.continues_previous);

      if (spkKey !== null) {
        if (sideBySpeakerInRun.has(spkKey)) {
          side = sideBySpeakerInRun.get(spkKey)!;
        } else if (sideBySpeakerInRun.size === 0) {
          side = "left";
          sideBySpeakerInRun.set(spkKey, side);
        } else {
          side = prevSide === "left" ? "right" : "left";
          sideBySpeakerInRun.set(spkKey, side);
        }
        showSpeakerLabel = !continuesPrev && spkKey !== prevSpeakerKey;
        prevSpeakerKey = spkKey;
        prevSide = side;
      } else {
        // Unattributed exchange stays neutral; never guess alternation visually
        side = "neutral";
        showSpeakerLabel = false;
        prevSpeakerKey = null;
      }
    }

    // Gutter pacing rules
    let gutterBefore: GutterSize = "normal";
    if (i === 0) {
      gutterBefore = "none";
    } else if (kind === "scene_cut" || (sceneStart && i > 0)) {
      gutterBefore = "scene";
    } else if (kind === "beat" || prevKind === "beat") {
      gutterBefore = "wide";
    } else if (kind === "exchange" && prevKind === "exchange") {
      gutterBefore = "tight";
    }

    // Attach place quote to scene cuts or scene start transitions
    let placeLabel: string | null = null;
    if (kind === "scene_cut") {
      const nextBlk = blocks[i + 1];
      const nextScene = nextBlk ? sceneByFirstBlock.get(nextBlk.block_id) : undefined;
      placeLabel =
        (nextScene?.place_quote?.trim() || sceneStart?.place_quote?.trim()) ?? null;
    } else if (sceneStart?.place_quote?.trim() && i > 0) {
      placeLabel = sceneStart.place_quote.trim();
    }

    items.push({
      block: blk,
      kind,
      gutterBefore,
      side,
      showSpeakerLabel,
      speakerKey: spkKey,
      placeLabel: placeLabel || null,
      systemRows: kind === "system_panel" ? parseSystemRows(blk.text) : null,
      sceneMood: currentMood,
    });

    prevKind = kind;
  }

  return items;
}
