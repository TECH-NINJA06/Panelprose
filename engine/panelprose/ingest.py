from __future__ import annotations

import hashlib
import posixpath
import re
import unicodedata
import zipfile
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path

from bs4 import BeautifulSoup, Tag
from defusedxml import ElementTree as DefusedET

from .models import RawBlock

NORMALISER_VERSION = 1
MAX_UNPACKED_BYTES = 200 * 1024 * 1024  # 200 MB
MAX_ARCHIVE_ENTRIES = 5_000

# Strictly 1-code-point -> 1-code-point. Never add multi-char expansions like '…' -> '...'.
_SHADOW_CHAR_MAP: dict[str, str] = {
    "\u201c": '"',  # “
    "\u201d": '"',  # ”
    "\u201e": '"',  # „
    "\u201f": '"',  # ‟
    "\u00ab": '"',  # «
    "\u00bb": '"',  # »
    "\u300c": '"',  # 「
    "\u300d": '"',  # 」
    "\u300e": '"',  # 『
    "\u300f": '"',  # 』
    "\u2018": "'",  # ‘
    "\u2019": "'",  # ’
    "\u201a": "'",  # ‚
    "\u201b": "'",  # ‛
    "\u2013": "-",  # –
    "\u2014": "-",  # —
    "\u2015": "-",  # ―
    "\u3010": "[",  # 【
    "\u3011": "]",  # 】
    "\uff3b": "[",  # ［
    "\uff3d": "]",  # ］
    "\u00a0": " ",  # NBSP
    "\u2002": " ",  # EN SPACE
    "\u2003": " ",  # EM SPACE
    "\u3000": " ",  # IDEOGRAPHIC SPACE
}
assert all(len(k) == 1 and len(v) == 1 for k, v in _SHADOW_CHAR_MAP.items())
_SHADOW_TABLE = str.maketrans(_SHADOW_CHAR_MAP)

_INLINE_WS_RE = re.compile(r"[ \t\r\f\v]+")


class ArchiveSecurityError(ValueError):
    """Raised when an EPUB fails size, entry-count, or path-traversal checks."""


@dataclass(frozen=True)
class ParsedChapter:
    ordinal: int
    title: str
    canonical_text: str
    text_sha256: str
    blocks: list[RawBlock]


@dataclass(frozen=True)
class ParsedNovel:
    title: str
    author: str
    source_format: str
    source_sha256: str
    chapters: list[ParsedChapter]


def build_shadow_string(canonical: str) -> str:
    """Return a 1:1 equal-length normalized string for deterministic regex matching."""
    shadow = canonical.translate(_SHADOW_TABLE)
    assert len(shadow) == len(canonical)
    return shadow


def normalize_paragraph(raw: str) -> str:
    # Strip any lone surrogates so UTF-8 and UTF-16 conversions are always valid
    safe = raw.encode("utf-8", errors="replace").decode("utf-8")
    nfc = unicodedata.normalize("NFC", safe)
    # Collapse internal newlines and horizontal whitespace inside a single paragraph
    collapsed = _INLINE_WS_RE.sub(" ", nfc.replace("\n", " ")).strip()
    return collapsed


def build_canonical_chapter(
    ordinal: int,
    title: str,
    raw_items: list[tuple[str, bool, bool, bool]],
) -> ParsedChapter:
    """
    raw_items: list of (raw_text, is_italic, is_heading, is_hr).
    Joins non-empty normalized paragraphs with a single '\\n' and records exact offsets.
    """
    paragraphs: list[tuple[str, bool, bool, bool]] = []
    for raw_text, is_italic, is_heading, is_hr in raw_items:
        if is_hr:
            paragraphs.append(("***", False, False, True))
            continue
        norm = normalize_paragraph(raw_text)
        if norm:
            paragraphs.append((norm, is_italic, is_heading, False))

    canonical_text = "\n".join(p[0] for p in paragraphs)
    blocks: list[RawBlock] = []
    cursor = 0
    for idx, (text, is_italic, is_heading, is_hr) in enumerate(paragraphs):
        end = cursor + len(text)
        blocks.append(
            RawBlock(
                ordinal=idx,
                start=cursor,
                end=end,
                text=text,
                is_italic=is_italic,
                is_heading=is_heading,
                is_hr=is_hr,
            )
        )
        cursor = end + 1  # account for the single '\n' delimiter

    digest = hashlib.sha256(canonical_text.encode("utf-8")).hexdigest()
    return ParsedChapter(
        ordinal=ordinal,
        title=normalize_paragraph(title) or f"Chapter {ordinal + 1}",
        canonical_text=canonical_text,
        text_sha256=digest,
        blocks=blocks,
    )


def validate_epub_archive(zf: zipfile.ZipFile) -> None:
    infos = zf.infolist()
    if len(infos) > MAX_ARCHIVE_ENTRIES:
        raise ArchiveSecurityError(
            f"Archive exceeds {MAX_ARCHIVE_ENTRIES} entries ({len(infos)})"
        )

    total_unpacked = 0
    for info in infos:
        # Reject absolute paths or traversal segments
        raw_name = info.filename.replace("\\", "/")
        if raw_name.startswith("/") or ".." in raw_name.split("/"):
            raise ArchiveSecurityError(f"Unsafe archive entry path: {info.filename!r}")
        normalized = posixpath.normpath(raw_name)
        if normalized.startswith("..") or normalized.startswith("/"):
            raise ArchiveSecurityError(f"Path leaves archive root: {info.filename!r}")

        total_unpacked += info.file_size
        if total_unpacked > MAX_UNPACKED_BYTES:
            raise ArchiveSecurityError(
                f"Archive unpacked size exceeds {MAX_UNPACKED_BYTES} bytes"
            )


def _extract_xhtml_blocks(xhtml_bytes: bytes) -> tuple[str, list[tuple[str, bool, bool, bool]]]:
    soup = BeautifulSoup(xhtml_bytes, "html.parser")
    for junk in soup(["script", "style", "head", "nav", "svg"]):
        junk.decompose()

    body = soup.body or soup
    title = ""
    items: list[tuple[str, bool, bool, bool]] = []

    block_tags = ("h1", "h2", "h3", "h4", "p", "blockquote", "hr")
    for el in body.find_all(block_tags, recursive=True):
        # Skip nested paragraphs inside blockquotes to avoid duplication
        if el.find_parent(block_tags) is not None:
            continue
        if el.name == "hr":
            items.append(("***", False, False, True))
            continue

        text = el.get_text(" ", strip=True)
        if not text:
            continue

        is_heading = el.name in ("h1", "h2", "h3", "h4")
        if is_heading and not title:
            title = text

        # Detect whole-paragraph italics (common webnovel inner-thought convention)
        is_italic = _is_wholly_italic(el)
        items.append((text, is_italic, is_heading, False))

    return title, items


def _is_wholly_italic(el: Tag) -> bool:
    italic_tags = el.find_all(["em", "i"])
    if not italic_tags:
        return False
    full_text = "".join(el.get_text().split())
    italic_text = "".join("".join(t.get_text().split()) for t in italic_tags)
    return bool(full_text) and full_text == italic_text


def ingest_epub(path: Path) -> ParsedNovel:
    raw_bytes = path.read_bytes()
    source_sha256 = hashlib.sha256(raw_bytes).hexdigest()

    with zipfile.ZipFile(path, "r") as zf:
        validate_epub_archive(zf)

        container_xml = zf.read("META-INF/container.xml")
        container_root = DefusedET.fromstring(container_xml)
        rootfile_el = container_root.find(".//{*}rootfile")
        if rootfile_el is None or "full-path" not in rootfile_el.attrib:
            raise ValueError("EPUB missing OPF rootfile")
        opf_path = rootfile_el.attrib["full-path"]
        opf_dir = posixpath.dirname(opf_path)

        opf_root = DefusedET.fromstring(zf.read(opf_path))
        title_el = opf_root.find(".//{*}metadata/{*}title")
        author_el = opf_root.find(".//{*}metadata/{*}creator")
        novel_title = (title_el.text or path.stem) if title_el is not None else path.stem
        novel_author = (author_el.text or "") if author_el is not None else ""

        manifest: dict[str, tuple[str, str]] = {}
        for item in opf_root.findall(".//{*}manifest/{*}item"):
            item_id = item.attrib.get("id", "")
            href = item.attrib.get("href", "")
            media_type = item.attrib.get("media-type", "")
            if item_id and href:
                full_href = posixpath.normpath(posixpath.join(opf_dir, href))
                manifest[item_id] = (full_href, media_type)

        chapters: list[ParsedChapter] = []
        ordinal = 0
        for itemref in opf_root.findall(".//{*}spine/{*}itemref"):
            idref = itemref.attrib.get("idref", "")
            if idref not in manifest:
                continue
            href, media_type = manifest[idref]
            if "html" not in media_type and not href.endswith((".xhtml", ".html", ".htm")):
                continue
            if href not in zf.namelist():
                continue

            ch_title, items = _extract_xhtml_blocks(zf.read(href))
            if not items:
                continue
            chapters.append(build_canonical_chapter(ordinal, ch_title, items))
            ordinal += 1

    return ParsedNovel(
        title=normalize_paragraph(novel_title) or path.stem,
        author=normalize_paragraph(novel_author),
        source_format="epub",
        source_sha256=source_sha256,
        chapters=chapters,
    )


_TXT_HEADING_RE = re.compile(
    r"^(?:chapter|prologue|epilogue|interlude|part|book|side story|afterword)\b[^\n]{0,90}$",
    re.IGNORECASE,
)
_TXT_BYLINE_RE = re.compile(r"^by\s+(.{1,80})$", re.IGNORECASE)


def _is_txt_heading(paragraph: str) -> bool:
    line = paragraph.strip()
    return "\n" not in line and bool(_TXT_HEADING_RE.match(line))


def ingest_txt(path: Path, title: str | None = None, author: str = "") -> ParsedNovel:
    """Plain-text import. Paragraphs are separated by blank lines.

    Lines such as "Chapter 3: The Lantern" or "Prologue" start a new chapter and stay in
    it as its first (heading) block. A short front matter before the first heading
    ("The Fog at Pier Nine" / "by A. Writer") supplies the title and author instead of
    becoming a chapter of its own.
    """
    raw_bytes = path.read_bytes()
    source_sha256 = hashlib.sha256(raw_bytes).hexdigest()
    text = raw_bytes.decode("utf-8", errors="replace").lstrip("\ufeff")

    raw_paras = [p for p in re.split(r"\r?\n\s*\r?\n", text) if p.strip()]
    heading_idx = [i for i, p in enumerate(raw_paras) if _is_txt_heading(p)]

    novel_title = title or path.stem
    novel_author = author

    if not heading_idx:
        items = [(p, False, False, False) for p in raw_paras]
        chapters = [build_canonical_chapter(0, novel_title, items)]
    else:
        front = raw_paras[: heading_idx[0]]
        groups: list[tuple[str, list[str]]] = []
        if front:
            short_front = len(front) <= 3 and all(len(p.split()) <= 14 for p in front)
            if short_front:
                novel_title = normalize_paragraph(front[0]) or novel_title
                for p in front[1:]:
                    m = _TXT_BYLINE_RE.match(normalize_paragraph(p))
                    if m and not novel_author:
                        novel_author = m.group(1)
            else:
                groups.append((novel_title, front))
        bounds = heading_idx + [len(raw_paras)]
        for start, end in pairwise(bounds):
            groups.append((normalize_paragraph(raw_paras[start]), raw_paras[start:end]))

        chapters = []
        for ordinal, (ch_title, paras) in enumerate(groups):
            items = [
                (p, False, _is_txt_heading(p) and i == 0, False)
                for i, p in enumerate(paras)
            ]
            chapters.append(build_canonical_chapter(ordinal, ch_title, items))

    return ParsedNovel(
        title=normalize_paragraph(novel_title) or path.stem,
        author=normalize_paragraph(novel_author),
        source_format="txt",
        source_sha256=source_sha256,
        chapters=chapters,
    )
