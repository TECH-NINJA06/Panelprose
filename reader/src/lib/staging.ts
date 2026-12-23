import type { components } from "./api-types";

type BlockDTO = components["schemas"]["BlockDTO"];

export type Delivery = "normal" | "shout" | "whisper";

const SHOUT_VERBS =
  /\b(shouted|shouts|yelled|yells|screamed|screams|roared|roars|bellowed|bellows|cried out|exclaimed|barked|howled|hollered|thundered|snarled)\b/i;
const WHISPER_VERBS =
  /\b(whispered|whispers|murmured|murmurs|muttered|mutters|breathed|mumbled|hissed|hisses|sighed|said softly|said quietly|said quietly)\b/i;

/**
 * Decide how a dialogue block is delivered, from the words already in it:
 * the speech verb in its narration ("Mara whispered") or an all-caps / "!!" line.
 * Purely presentational; the text itself is never changed.
 */
export function detectDelivery(block: BlockDTO): Delivery {
  let narration = "";
  let speech = "";
  for (const sp of block.spans) {
    const slice = block.text.slice(sp.start, sp.end);
    if (sp.type === "speech") speech += slice;
    else narration += ` ${slice}`;
  }
  if (WHISPER_VERBS.test(narration)) return "whisper";
  if (SHOUT_VERBS.test(narration)) return "shout";
  const capsWords = speech.match(/\b[A-Z]{2,}\b/g) ?? [];
  if (capsWords.filter((w) => w !== "I" && w.length > 1).length >= 2 || /!!|!\?|\?!/.test(speech)) {
    return "shout";
  }
  return "normal";
}

const SFX_WORDS = new Set([
  "BOOM", "BANG", "CRACK", "CRASH", "THUD", "THUMP", "SLAM", "WHAM", "BAM", "POW",
  "SNAP", "CLANG", "CLANK", "CLATTER", "THWACK", "WHACK", "SMASH", "SPLASH", "SPLAT",
  "WHOOSH", "SWISH", "SWOOSH", "ZAP", "KRAK", "KABOOM", "RUMBLE", "SHATTER", "THUNK",
  "CREAK", "KNOCK", "DING", "DONG", "BOOM-BOOM", "RATTLE", "SCREECH", "HISS", "ROAR",
  "FWOOSH", "THRUM", "PING", "CLICK", "TAP", "RRRING", "BZZT",
]);

export interface TextPiece {
  text: string;
  sfx: boolean;
}

const WORD_RE = /[A-Za-z][A-Za-z-]*[A-Za-z]|[A-Za-z]/g;

/**
 * Split text into plain and sound-effect pieces. A word counts as a sound effect when it is
 * a known onomatopoeia written in capitals ("CRACK"), or when the whole block is just one
 * onomatopoeia ("Crack!"). Joining the pieces always returns the input exactly.
 */
export function splitSfx(text: string, wholeBlock = false): TextPiece[] {
  const pieces: TextPiece[] = [];
  let cursor = 0;
  const soloWord = wholeBlock ? soloSfxWord(text) : null;
  for (const m of text.matchAll(WORD_RE)) {
    const word = m[0];
    const upper = word.toUpperCase();
    const isSfx =
      SFX_WORDS.has(upper) && (word === upper && word.length >= 3 ? true : soloWord === upper);
    if (!isSfx) continue;
    const start = m.index ?? 0;
    if (start > cursor) pieces.push({ text: text.slice(cursor, start), sfx: false });
    pieces.push({ text: word, sfx: true });
    cursor = start + word.length;
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), sfx: false });
  return pieces.length ? pieces : [{ text, sfx: false }];
}

function soloSfxWord(text: string): string | null {
  const words = text.match(WORD_RE) ?? [];
  if (words.length !== 1) return null;
  const upper = words[0].toUpperCase();
  return SFX_WORDS.has(upper) ? upper : null;
}

/** True when a narration-only block is nothing but one sound effect, e.g. "CRACK." */
export function isSfxOnlyBlock(block: BlockDTO): boolean {
  if (block.layout === "exchange" || block.spans.some((s) => s.type === "speech")) return false;
  return soloSfxWord(block.text) !== null && block.text.trim().length <= 24;
}

export function normalizeTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

export function wordCount(text: string): number {
  return (text.match(/\S+/g) ?? []).length;
}
