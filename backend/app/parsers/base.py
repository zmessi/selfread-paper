from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Any


def normalize_text_for_hash(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    return cleaned


def compute_content_hash(text: str) -> str:
    norm = normalize_text_for_hash(text)
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


def strip_markdown_plain(text: str) -> str:
    s = re.sub(r"```[\s\S]*?```", " ", text or "")
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"\*([^*]+)\*", r"\1", s)
    s = re.sub(r"!\[[^\]]*\]\([^)]+\)", " ", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", s).strip()


@dataclass
class RawBlock:
    block_type: str  # heading | paragraph | figure | table | formula | code | list | blockquote | reference_item
    content_raw: str
    heading_level: int = 0
    meta: dict[str, Any] = field(default_factory=dict)


@dataclass
class NormalizedBlock:
    id: str
    order_index: int
    section_path: str
    zone: str  # front_matter | abstract | body | references | appendix
    block_type: str
    heading_level: int
    content_raw: str
    content_plain: str
    content_hash: str
    meta: dict[str, Any]
    translatable: bool
    auto_translate: bool


@dataclass
class ParsedCitation:
    ref_key: str
    target_block_id: str
    raw_text: str
    parsed_meta: dict[str, Any] = field(default_factory=dict)


@dataclass
class ParsedDocument:
    title: str
    authors: list[str]
    parser_engine: str
    blocks: list[NormalizedBlock]
    citations: list[ParsedCitation]
