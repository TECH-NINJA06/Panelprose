import type { components } from "./api-types";

export type BlockDTO = components["schemas"]["BlockDTO"];
export type SpanDTO = components["schemas"]["SpanDTO"];

export function spansMatchCanonicalText(block: BlockDTO): boolean {
  const text = block.text;
  if (text.length === 0) return block.spans.length === 0;
  if (block.spans.length === 0) return false;

  let cursor = 0;
  let rebuilt = "";
  for (const sp of block.spans) {
    if (sp.start !== cursor || sp.end <= sp.start || sp.end > text.length) {
      return false;
    }
    rebuilt += text.slice(sp.start, sp.end);
    cursor = sp.end;
  }
  return cursor === text.length && rebuilt === text;
}
