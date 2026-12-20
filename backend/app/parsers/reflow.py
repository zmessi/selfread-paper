from __future__ import annotations

import re
import uuid
from typing import Iterable

from app.parsers.base import (
    NormalizedBlock,
    ParsedCitation,
    ParsedDocument,
    RawBlock,
    compute_content_hash,
    strip_markdown_plain,
)

REF_HEADING_RE = re.compile(
    r"^(?:\d+\.?\s*)?(references|bibliography|works\s+cited|参考文献)\s*$",
    re.IGNORECASE,
)
APPENDIX_HEADING_RE = re.compile(
    r"^(?:appendix|appendices|supplementary(?:\s+material)?|附录|[A-Z]\.?\s+[A-Z][\w\s-]{2,})\b",
    re.IGNORECASE,
)
ABSTRACT_HEADING_RE = re.compile(r"^(?:abstract|摘要)\s*$", re.IGNORECASE)
BODY_START_RE = re.compile(r"^(?:1\.?\s+|I\.?\s+)?(?:introduction|引言|绪论|background)\b", re.IGNORECASE)
CAPTION_RE = re.compile(r"^(?:\*{1,3}|_{1,3})?(?:Figure|Fig\.?|图)\s*(\d+[a-zA-Z]?)\s*[:.\-：]\s+", re.IGNORECASE)
TABLE_CAPTION_RE = re.compile(r"^(?:\*{1,3}|_{1,3})?(?:Table|Tab\.?|表)\s*(\d+[a-zA-Z]?)\s*[:.\-：]\s+", re.IGNORECASE)
NUM_REF_SPLIT_RE = re.compile(r"(?:^|\n)\s*\[(\d{1,3})\]\s+")
INLINE_CITATIONS_RE = re.compile(r"\[(\d{1,3}(?:\s*[,–\-]\s*\d{1,3})*)\]")
FOOTNOTE_RE = re.compile(
    r"^(?:"
    r"\[\^[^\]]+\]:\s*"
    r"|(?!\*\*)\*(?!\*)\s*(?:Equal|Corresponding|Work|Indicates|Denotes|Note|The\s|We\s|†|‡|[A-Z][a-z]+\s+contribution)"
    r"|[†‡§∗¹²³⁴⁵⁶⁷⁸⁹]\s*"
    r"|\$\^?\{?[\*†‡§\d]+\}?\$\s*"
    r"|\^\{?[\*†‡§\d]+\}?\s*"
    r"|\d{1,2}\s+https?://"
    r"|https?://\S+\s*$"
    r"|(?:Equal\s+contribution|Corresponding\s+author|Work\s+done\s+during|Code\s+(?:is\s+)?available\s+at|Project\s+page|Preprint\.?\s*Under\s+review|Published\s+as\s+a\s+conference\s+paper)"
    r")",
    re.IGNORECASE,
)
AUTHOR_META_RE = re.compile(
    r"(?:@|university|institute|department|laboratory|lab\b|school\s+of|college\s+of|academy|research|microsoft|google|meta|openai|alibaba|tencent|bytedance|tsinghua|peking|stanford|mit\b|cmu\b|berkeley|equal\s+contribution|corresponding|\$\^|github\.com|huggingface\.co)",
    re.IGNORECASE,
)


def _looks_like_author_block(text: str) -> bool:
    """Detect author / affiliation / email blocks in front_matter so they never flip zone to body."""
    if AUTHOR_META_RE.search(text):
        return True
    # Multiple comma-separated short capitalized names without normal prose sentences
    if text.count(". ") == 0 and len(text) < 500:
        return True
    return False


def _is_footnote_text(text: str) -> bool:
    stripped = text.strip()
    if not stripped or len(stripped) > 480:
        return False
    return bool(FOOTNOTE_RE.match(stripped))


def _extract_inline_citation_keys(text: str) -> list[str]:
    keys: list[str] = []
    for match in INLINE_CITATIONS_RE.finditer(text or ""):
        inner = match.group(1)
        for part in re.split(r"\s*,\s*", inner):
            if "-" in part or "–" in part:
                bounds = re.split(r"\s*[-–]\s*", part)
                if len(bounds) == 2 and bounds[0].isdigit() and bounds[1].isdigit():
                    start, end = int(bounds[0]), int(bounds[1])
                    if 0 < end - start <= 20:
                        for n in range(start, end + 1):
                            keys.append(str(n))
                        continue
            if part.isdigit():
                keys.append(part)
    seen: set[str] = set()
    result: list[str] = []
    for k in keys:
        if k not in seen:
            seen.add(k)
            result.append(k)
    return result


def _mark_caption_blocks(raw_blocks: list[RawBlock]) -> list[RawBlock]:
    """Keep figure captions and table titles as standalone translatable blocks right next to images/tables."""
    result: list[RawBlock] = []
    for rb in raw_blocks:
        if rb.block_type == "paragraph":
            stripped = rb.content_raw.strip()
            fm = CAPTION_RE.match(stripped)
            tm = TABLE_CAPTION_RE.match(stripped)
            if fm:
                meta = dict(rb.meta)
                meta["is_caption"] = True
                meta["caption_kind"] = "figure"
                meta["figure_label"] = f"Figure {fm.group(1)}"
                result.append(RawBlock(block_type="paragraph", content_raw=stripped, meta=meta))
                continue
            if tm:
                meta = dict(rb.meta)
                meta["is_caption"] = True
                meta["caption_kind"] = "table"
                meta["table_label"] = f"Table {tm.group(1)}"
                result.append(RawBlock(block_type="paragraph", content_raw=stripped, meta=meta))
                continue
        result.append(rb)
    return result


def _split_reference_entries(text: str) -> list[tuple[str, str]]:
    """Split a block in references zone into (ref_key, raw_entry) pairs."""
    stripped = text.strip()
    if not stripped:
        return []
    matches = list(NUM_REF_SPLIT_RE.finditer(stripped))
    if matches:
        entries: list[tuple[str, str]] = []
        for idx, m in enumerate(matches):
            key = m.group(1)
            start = m.start()
            end = matches[idx + 1].start() if idx + 1 < len(matches) else len(stripped)
            entry_text = stripped[start:end].strip()
            entry_text = re.sub(r"\s+", " ", entry_text)
            entries.append((key, entry_text))
        return entries

    # Fallback: split by lines if multiple lines look like separate bibliography items
    lines = [ln.strip() for ln in stripped.splitlines() if ln.strip()]
    if len(lines) > 1 and all(len(ln) > 35 for ln in lines[:3]):
        return [("", ln) for ln in lines]
    return [("", re.sub(r"\s+", " ", stripped))]


def _looks_like_dense_references(raw_blocks: list[RawBlock], idx: int) -> bool:
    """Heuristic when a Markdown document lacks an explicit 'References' heading."""
    if idx < len(raw_blocks) * 0.55:
        return False
    hits = 0
    for b in raw_blocks[idx : idx + 6]:
        if re.match(r"^\s*\[\d{1,3}\]\s+[A-Z]", b.content_raw.strip()):
            hits += 1
    return hits >= 3


def reflow_document(
    raw_blocks: Iterable[RawBlock],
    fallback_title: str,
    parser_engine: str,
    authors: list[str] | None = None,
) -> ParsedDocument:
    paired = _mark_caption_blocks(list(raw_blocks))

    title = fallback_title
    detected_authors = list(authors or [])
    normalized: list[NormalizedBlock] = []
    citations: list[ParsedCitation] = []

    zone = "front_matter"
    section_stack: list[tuple[int, str]] = []
    ref_auto_counter = 1
    title_captured = False

    def current_section_path() -> str:
        return " > ".join(s for _, s in section_stack)

    for idx, rb in enumerate(paired):
        text = rb.content_raw.strip()
        if not text and rb.block_type != "figure":
            continue

        # Capture title from first H1 if not yet captured
        if not title_captured and rb.block_type == "heading" and rb.heading_level <= 1:
            plain_t = strip_markdown_plain(text)
            if len(plain_t) >= 4:
                title = plain_t
                title_captured = True

        # Zone state machine transitions
        if rb.block_type == "heading":
            h_plain = strip_markdown_plain(text)
            if ABSTRACT_HEADING_RE.match(h_plain):
                zone = "abstract"
            elif REF_HEADING_RE.match(h_plain):
                zone = "references"
            elif zone == "references" and APPENDIX_HEADING_RE.match(h_plain):
                zone = "appendix"
            elif zone in ("front_matter", "abstract") and (
                BODY_START_RE.match(h_plain) or re.match(r"^\d+\.?\s+\S+", h_plain)
            ):
                zone = "body"
            elif zone == "front_matter" and title_captured and rb.heading_level >= 2:
                zone = "body"

            # Update section stack
            lvl = max(1, rb.heading_level or 1)
            while section_stack and section_stack[-1][0] >= lvl:
                section_stack.pop()
            section_stack.append((lvl, h_plain))
        else:
            if zone == "front_matter":
                if re.match(r"^(?:\*\*)?(?:abstract|摘要)(?:\*\*)?[:.\s]", text, re.IGNORECASE):
                    zone = "abstract"
                elif len(text) > 320 and not _looks_like_author_block(text) and text.count(". ") >= 2:
                    zone = "abstract"
            elif zone == "body" and _looks_like_dense_references(paired, idx):
                zone = "references"

        # Handle References zone specially: split into individual reference_item blocks
        if zone == "references" and rb.block_type != "heading":
            entries = _split_reference_entries(text)
            for ref_key, entry_text in entries:
                if not ref_key:
                    m_lead = re.match(r"^\[?(\d{1,3})\]?[\.\)]\s+", entry_text)
                    ref_key = m_lead.group(1) if m_lead else str(ref_auto_counter)
                ref_auto_counter += 1
                block_id = f"blk_{uuid.uuid4().hex[:12]}"
                plain = strip_markdown_plain(entry_text)
                meta = dict(rb.meta)
                meta["ref_key"] = ref_key
                normalized.append(
                    NormalizedBlock(
                        id=block_id,
                        order_index=len(normalized),
                        section_path=current_section_path() or "References",
                        zone="references",
                        block_type="reference_item",
                        heading_level=0,
                        content_raw=entry_text,
                        content_plain=plain,
                        content_hash=compute_content_hash(entry_text),
                        meta=meta,
                        translatable=True,
                        auto_translate=False,  # 参考文献默认跳过自动翻译
                    )
                )
                citations.append(
                    ParsedCitation(
                        ref_key=ref_key,
                        target_block_id=block_id,
                        raw_text=plain,
                        parsed_meta={},
                    )
                )
            continue

        # Classify footnotes in paragraph blocks (never misclassify Figure/Table captions as footnotes)
        effective_type = rb.block_type
        if effective_type == "paragraph" and not rb.meta.get("is_caption") and _is_footnote_text(text):
            effective_type = "footnote"

        # Determine translatable / auto_translate policies
        # Rules:
        # 1. Figures/images: keep original, do NOT translate
        # 2. Tables: keep original, do NOT translate
        # 3. Author/affiliation front_matter (non-title): keep original, do NOT translate
        # 4. Footnotes: keep original, do NOT translate
        # 5. Formulas & code: keep original, do NOT translate
        translatable = True
        auto_translate = True
        if effective_type in ("formula", "code", "figure", "table", "footnote"):
            translatable = False
            auto_translate = False
        elif effective_type == "heading" and zone == "references":
            translatable = True
            auto_translate = False
        elif zone == "front_matter" and not (effective_type == "heading" and rb.heading_level <= 1):
            # Authors, affiliations, emails, dates, project URLs -> preserve verbatim, do NOT translate
            translatable = False
            auto_translate = False

        meta = dict(rb.meta)
        inline_cites = _extract_inline_citation_keys(text)
        if inline_cites:
            meta["citations"] = inline_cites

        block_id = f"blk_{uuid.uuid4().hex[:12]}"
        plain = strip_markdown_plain(text)

        normalized.append(
            NormalizedBlock(
                id=block_id,
                order_index=len(normalized),
                section_path=current_section_path(),
                zone=zone,
                block_type=effective_type,
                heading_level=rb.heading_level,
                content_raw=text,
                content_plain=plain,
                content_hash=compute_content_hash(text),
                meta=meta,
                translatable=translatable,
                auto_translate=auto_translate,
            )
        )

    return ParsedDocument(
        title=title,
        authors=detected_authors,
        parser_engine=parser_engine,
        blocks=normalized,
        citations=citations,
    )
