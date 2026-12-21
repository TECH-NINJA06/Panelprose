from __future__ import annotations

from .models import AnnotatedBlock, Span


def codepoint_to_utf16_map(text: str) -> list[int]:
    """Map each Python code-point boundary [0..len(text)] to its UTF-16 code-unit index."""
    mapping = [0] * (len(text) + 1)
    utf16_pos = 0
    for i, ch in enumerate(text):
        utf16_pos += 2 if ord(ch) > 0xFFFF else 1
        mapping[i + 1] = utf16_pos
    return mapping


def to_utf16_block(block: AnnotatedBlock) -> dict:
    """Serialize an AnnotatedBlock with UTF-16 span offsets for the TypeScript reader."""
    offset_map = codepoint_to_utf16_map(block.text)
    return {
        "block_id": block.block_id,
        "ordinal": block.ordinal,
        "text": block.text,
        "layout": block.layout,
        "display_breaks": [offset_map[b] for b in block.display_breaks],
        "spans": [
            {
                "start": offset_map[sp.start],
                "end": offset_map[sp.end],
                "type": sp.type,
                "speaker": sp.speaker,
                "explicit_name": sp.explicit_name,
                "continues_previous": sp.continues_previous,
                "score": sp.score,
                "source": sp.source,
            }
            for sp in block.spans
        ],
    }
