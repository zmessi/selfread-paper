from __future__ import annotations

import hashlib
import re
import shutil
from pathlib import Path
from urllib.parse import unquote

from markdown_it import MarkdownIt

from app.parsers.base import ParsedDocument, RawBlock
from app.parsers.reflow import reflow_document

IMG_MD_RE = re.compile(r"!\[([^\]]*)\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
IMG_HTML_RE = re.compile(r"<img[^>]+src=[\"']([^\"']+)[\"'][^>]*>", re.IGNORECASE)
DISPLAY_MATH_BLOCK_RE = re.compile(r"^\s*(?:\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\])\s*$")


def _copy_asset(src_path: Path, assets_dir: Path) -> str | None:
    if not src_path.exists() or not src_path.is_file():
        return None
    assets_dir.mkdir(parents=True, exist_ok=True)
    data = src_path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()[:10]
    ext = src_path.suffix.lower() or ".png"
    safe_stem = re.sub(r"[^a-zA-Z0-9_-]", "_", src_path.stem)[:32]
    dest_name = f"{safe_stem}_{digest}{ext}"
    dest_path = assets_dir / dest_name
    if not dest_path.exists():
        shutil.copy2(src_path, dest_path)
    return dest_name


def _resolve_image(raw_ref: str, base_dir: Path, assets_dir: Path) -> str | None:
    decoded = unquote(raw_ref.strip()).replace("\\", "/")
    if decoded.startswith(("http://", "https://", "data:")):
        return decoded
    base_root = base_dir.resolve()
    candidate = (base_root / decoded).resolve()
    if candidate.is_relative_to(base_root) and candidate.exists() and candidate.is_file():
        return _copy_asset(candidate, assets_dir)
    # Search by basename inside base_dir
    name = Path(decoded).name
    if not name or name in (".", ".."):
        return None
    for found in base_root.rglob(name):
        resolved_found = found.resolve()
        if resolved_found.is_relative_to(base_root) and resolved_found.is_file():
            return _copy_asset(resolved_found, assets_dir)
    return None


def find_primary_markdown(folder: Path) -> Path:
    if folder.is_file() and folder.suffix.lower() in (".md", ".markdown"):
        return folder
    md_files = sorted(
        [p for p in folder.rglob("*.md") if not p.name.startswith(".") and "__MACOSX" not in str(p)],
        key=lambda p: p.stat().st_size,
        reverse=True,
    )
    if not md_files:
        raise FileNotFoundError(f"文件夹中未找到任何 .md 文件: {folder}")
    return md_files[0]


def parse_markdown_folder(folder_path: Path, assets_dir: Path) -> ParsedDocument:
    md_file = find_primary_markdown(folder_path)
    base_dir = md_file.parent
    raw_text = md_file.read_text(encoding="utf-8", errors="replace")

    # Normalize \[ ... \] display math to $$ ... $$
    raw_text = re.sub(r"\\\[([\s\S]*?)\\\]", lambda m: f"\n$$\n{m.group(1).strip()}\n$$\n", raw_text)

    md = MarkdownIt("commonmark", {"html": True}).enable("table")
    tokens = md.parse(raw_text)

    raw_blocks: list[RawBlock] = []
    i = 0
    n = len(tokens)

    while i < n:
        tok = tokens[i]

        if tok.type == "heading_open":
            level = int(tok.tag[1]) if tok.tag and len(tok.tag) > 1 and tok.tag[1].isdigit() else 1
            content = tokens[i + 1].content.strip() if i + 1 < n else ""
            raw_blocks.append(RawBlock(block_type="heading", content_raw=content, heading_level=level))
            i += 3
            continue

        if tok.type == "fence" or tok.type == "code_block":
            lang = tok.info.strip() if tok.info else ""
            raw_blocks.append(
                RawBlock(
                    block_type="code",
                    content_raw=tok.content.rstrip("\n"),
                    meta={"lang": lang},
                )
            )
            i += 1
            continue

        if tok.type == "html_block":
            html_content = tok.content.strip()
            if "<table" in html_content.lower():
                raw_blocks.append(
                    RawBlock(block_type="table", content_raw=html_content, meta={"format": "html"})
                )
            elif "<img" in html_content.lower():
                img_match = IMG_HTML_RE.search(html_content)
                if img_match:
                    resolved = _resolve_image(img_match.group(1), base_dir, assets_dir)
                    if resolved:
                        raw_blocks.append(
                            RawBlock(
                                block_type="figure",
                                content_raw="",
                                meta={"image_path": resolved},
                            )
                        )
            i += 1
            continue

        if tok.type == "table_open":
            # Reconstruct markdown table lines from token map
            if tok.map:
                lines = raw_text.splitlines()[tok.map[0] : tok.map[1]]
                raw_blocks.append(
                    RawBlock(
                        block_type="table",
                        content_raw="\n".join(lines).strip(),
                        meta={"format": "markdown"},
                    )
                )
            # Advance to table_close
            while i < n and tokens[i].type != "table_close":
                i += 1
            i += 1
            continue

        if tok.type == "blockquote_open":
            parts: list[str] = []
            i += 1
            while i < n and tokens[i].type != "blockquote_close":
                if tokens[i].type == "inline":
                    parts.append(tokens[i].content.strip())
                i += 1
            joined = "\n".join(p for p in parts if p)
            if joined:
                raw_blocks.append(RawBlock(block_type="blockquote", content_raw=joined))
            i += 1
            continue

        if tok.type in ("bullet_list_open", "ordered_list_open"):
            ordered = tok.type == "ordered_list_open"
            items: list[str] = []
            depth = 1
            i += 1
            while i < n and depth > 0:
                if tokens[i].type in ("bullet_list_open", "ordered_list_open"):
                    depth += 1
                elif tokens[i].type in ("bullet_list_close", "ordered_list_close"):
                    depth -= 1
                elif tokens[i].type == "inline":
                    txt = re.sub(r"\s*\n\s*", " ", tokens[i].content.strip())
                    if txt:
                        prefix = f"{len(items) + 1}. " if ordered else "- "
                        items.append(f"{prefix}{txt}")
                i += 1
            if items:
                raw_blocks.append(RawBlock(block_type="list", content_raw="\n".join(items)))
            continue

        if tok.type == "paragraph_open":
            inline_content = tokens[i + 1].content.strip() if i + 1 < n else ""
            i += 3
            if not inline_content:
                continue

            # Display math paragraph
            if DISPLAY_MATH_BLOCK_RE.match(inline_content):
                latex = inline_content.strip()
                if latex.startswith("$$") and latex.endswith("$$"):
                    latex = latex[2:-2].strip()
                raw_blocks.append(RawBlock(block_type="formula", content_raw=latex))
                continue

            # Check for embedded images inside paragraph
            img_matches = list(IMG_MD_RE.finditer(inline_content))
            html_img_matches = list(IMG_HTML_RE.finditer(inline_content))
            if img_matches or html_img_matches:
                # Extract images as figure blocks; keep leftover text as caption/paragraph
                remaining = inline_content
                for m in img_matches:
                    resolved = _resolve_image(m.group(2), base_dir, assets_dir)
                    if resolved:
                        raw_blocks.append(
                            RawBlock(
                                block_type="figure",
                                content_raw="",
                                meta={"image_path": resolved},
                            )
                        )
                    remaining = remaining.replace(m.group(0), "").strip()
                for m in html_img_matches:
                    resolved = _resolve_image(m.group(1), base_dir, assets_dir)
                    if resolved:
                        raw_blocks.append(
                            RawBlock(
                                block_type="figure",
                                content_raw="",
                                meta={"image_path": resolved},
                            )
                        )
                    remaining = remaining.replace(m.group(0), "").strip()
                if remaining:
                    cleaned_rem = re.sub(r"(?<!\n)\n(?!\n)", " ", remaining)
                    raw_blocks.append(RawBlock(block_type="paragraph", content_raw=cleaned_rem))
                continue

            # Regular paragraph: unwrap accidental single hard line-breaks
            cleaned = re.sub(r"-\s*\n\s*", "", inline_content)
            cleaned = re.sub(r"\s*\n\s*", " ", cleaned)
            raw_blocks.append(RawBlock(block_type="paragraph", content_raw=cleaned))
            continue

        i += 1

    fallback_title = md_file.stem.replace("_", " ").replace("-", " ").strip()
    return reflow_document(raw_blocks, fallback_title=fallback_title, parser_engine="markdown_ast")
