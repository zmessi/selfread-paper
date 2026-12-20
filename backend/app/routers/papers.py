from __future__ import annotations

import hashlib
import html
import json
import re
import shutil
import tempfile
import uuid
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel

from app.config import PAPERS_DIR, WORKSPACE_STATE_FILE
from app.db.session import db_session, utc_now_iso
from app.parsers.base import ParsedDocument
from app.parsers.markdown_dir import parse_markdown_folder
from app.translator.cache_guard import sync_paper_translations_json

router = APIRouter(prefix="/api", tags=["papers"])

_SAFE_PAPER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_SNIPPET_MARK_START = "\x01SELFREAD_MARK_START\x02"
_SNIPPET_MARK_END = "\x01SELFREAD_MARK_END\x02"


def _validate_paper_id(paper_id: str) -> str:
    if not _SAFE_PAPER_ID_RE.match(paper_id):
        raise HTTPException(status_code=400, detail="非法的文献 ID")
    return paper_id


def _sanitize_upload_relpath(raw_name: str) -> list[str]:
    """Normalize uploaded relative paths safely across Windows/macOS/Linux."""
    normalized = (raw_name or "doc.md").replace("\\", "/")
    parts = [
        p
        for p in PurePosixPath(normalized).parts
        if p not in ("", ".", "..", "/") and ":" not in p
    ]
    return parts or ["doc.md"]


def _safe_extract_zip(zip_path: Path, dest_dir: Path) -> None:
    """Extract a ZIP archive while preventing Zip Slip path traversal and symlink attacks."""
    dest_root = dest_dir.resolve()
    dest_root.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            # Skip symlinks (Unix mode 0o120000 in upper 16 bits of external_attr)
            if ((info.external_attr >> 16) & 0o170000) == 0o120000:
                continue
            member_name = info.filename.replace("\\", "/")
            if not member_name or member_name.startswith("/"):
                continue
            safe_parts = [
                p
                for p in PurePosixPath(member_name).parts
                if p not in ("", ".", "/")
            ]
            if not safe_parts or any(p == ".." or ":" in p for p in safe_parts):
                raise HTTPException(status_code=400, detail="压缩包包含不安全的文件路径")
            target = (dest_root.joinpath(*safe_parts)).resolve()
            if not target.is_relative_to(dest_root):
                raise HTTPException(status_code=400, detail="压缩包包含越权路径")
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src, target.open("wb") as dst:
                    shutil.copyfileobj(src, dst)


def _format_safe_snippet(raw: str | None) -> str:
    if not raw:
        return ""
    escaped = html.escape(raw)
    return escaped.replace(_SNIPPET_MARK_START, "<mark>").replace(_SNIPPET_MARK_END, "</mark>")


def _save_parsed_paper(
    parsed: ParsedDocument,
    source_type: str,
    source_path: str,
    source_fingerprint: str,
    paper_id: str,
    collection_id: str | None = None,
) -> dict[str, Any]:
    now = utc_now_iso()
    paper_dir = PAPERS_DIR / paper_id
    paper_dir.mkdir(parents=True, exist_ok=True)

    # Save parsed_ir.json snapshot
    ir_snapshot = {
        "paper_id": paper_id,
        "title": parsed.title,
        "authors": parsed.authors,
        "parser_engine": parsed.parser_engine,
        "blocks": [
            {
                "id": b.id,
                "order_index": b.order_index,
                "section_path": b.section_path,
                "zone": b.zone,
                "block_type": b.block_type,
                "heading_level": b.heading_level,
                "content_raw": b.content_raw,
                "content_hash": b.content_hash,
                "meta": b.meta,
                "translatable": b.translatable,
                "auto_translate": b.auto_translate,
            }
            for b in parsed.blocks
        ],
    }
    (paper_dir / "parsed_ir.json").write_text(
        json.dumps(ir_snapshot, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    total_auto = sum(1 for b in parsed.blocks if b.auto_translate)
    reused_count = 0

    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO papers (
                id, collection_id, title, title_zh, authors_json, source_type, source_path,
                source_fingerprint, parser_engine, status, read_status, last_opened_at,
                total_translatable_blocks, translated_blocks, default_prompt_id, created_at, updated_at
            ) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, 'ready', 'unread', ?, ?, 0, 'prompt_ai_academic', ?, ?)
            """,
            (
                paper_id,
                collection_id,
                parsed.title,
                json.dumps(parsed.authors, ensure_ascii=False),
                source_type,
                source_path,
                source_fingerprint,
                parsed.parser_engine,
                now,
                total_auto,
                now,
                now,
            ),
        )

        for b in parsed.blocks:
            active_tid = None
            translated_plain = ""

            # Auto-inherit locally saved translation if identical content_hash already exists in DB (0 Token!)
            if b.auto_translate:
                prev = conn.execute(
                    """
                    SELECT * FROM translations
                    WHERE content_hash = ?
                    ORDER BY is_manual_edited DESC, created_at DESC LIMIT 1
                    """,
                    (b.content_hash,),
                ).fetchone()
                if prev:
                    active_tid = f"tr_{uuid.uuid4().hex[:12]}"
                    translated_plain = prev["translated_text"]
                    reused_count += 1
                    conn.execute(
                        """
                        INSERT INTO blocks (
                            id, paper_id, order_index, section_path, zone, block_type,
                            heading_level, content_raw, content_plain, content_hash,
                            active_translation_id, translation_locked, meta_json, translatable, auto_translate
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?)
                        """,
                        (
                            b.id,
                            paper_id,
                            b.order_index,
                            b.section_path,
                            b.zone,
                            b.block_type,
                            b.heading_level,
                            b.content_raw,
                            b.content_plain,
                            b.content_hash,
                            json.dumps(b.meta, ensure_ascii=False),
                            1 if b.translatable else 0,
                            1 if b.auto_translate else 0,
                        ),
                    )
                    conn.execute(
                        """
                        INSERT INTO translations (
                            id, block_id, paper_id, prompt_profile_id, prompt_name_snapshot,
                            model_profile_id, model_name_snapshot, content_hash, cache_key,
                            translated_text, is_manual_edited, prompt_tokens, completion_tokens,
                            latency_ms, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)
                        """,
                        (
                            active_tid,
                            b.id,
                            paper_id,
                            prev["prompt_profile_id"],
                            prev["prompt_name_snapshot"],
                            prev["model_profile_id"],
                            prev["model_name_snapshot"],
                            b.content_hash,
                            prev["cache_key"],
                            prev["translated_text"],
                            now,
                        ),
                    )
                    conn.execute(
                        "UPDATE blocks SET active_translation_id = ? WHERE id = ?",
                        (active_tid, b.id),
                    )
                    if b.block_type == "heading" and b.heading_level <= 1 and b.order_index <= 2:
                        conn.execute(
                            "UPDATE papers SET title_zh = ? WHERE id = ?",
                            (prev["translated_text"].strip(), paper_id),
                        )
                else:
                    conn.execute(
                        """
                        INSERT INTO blocks (
                            id, paper_id, order_index, section_path, zone, block_type,
                            heading_level, content_raw, content_plain, content_hash,
                            active_translation_id, translation_locked, meta_json, translatable, auto_translate
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?)
                        """,
                        (
                            b.id,
                            paper_id,
                            b.order_index,
                            b.section_path,
                            b.zone,
                            b.block_type,
                            b.heading_level,
                            b.content_raw,
                            b.content_plain,
                            b.content_hash,
                            json.dumps(b.meta, ensure_ascii=False),
                            1 if b.translatable else 0,
                            1 if b.auto_translate else 0,
                        ),
                    )
            else:
                conn.execute(
                    """
                    INSERT INTO blocks (
                        id, paper_id, order_index, section_path, zone, block_type,
                        heading_level, content_raw, content_plain, content_hash,
                        active_translation_id, translation_locked, meta_json, translatable, auto_translate
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?)
                    """,
                    (
                        b.id,
                        paper_id,
                        b.order_index,
                        b.section_path,
                        b.zone,
                        b.block_type,
                        b.heading_level,
                        b.content_raw,
                        b.content_plain,
                        b.content_hash,
                        json.dumps(b.meta, ensure_ascii=False),
                        1 if b.translatable else 0,
                        1 if b.auto_translate else 0,
                    ),
                )

            conn.execute(
                "INSERT INTO search_index (paper_id, block_id, source_plain, translated_plain) VALUES (?, ?, ?, ?)",
                (paper_id, b.id, b.content_plain, translated_plain),
            )

        for c in parsed.citations:
            conn.execute(
                """
                INSERT INTO citations (id, paper_id, ref_key, target_block_id, raw_text, parsed_meta_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    f"cit_{uuid.uuid4().hex[:10]}",
                    paper_id,
                    c.ref_key,
                    c.target_block_id,
                    c.raw_text,
                    json.dumps(c.parsed_meta, ensure_ascii=False),
                ),
            )

        conn.execute(
            "UPDATE papers SET translated_blocks = ? WHERE id = ?",
            (reused_count, paper_id),
        )
        if reused_count > 0:
            sync_paper_translations_json(conn, paper_id)

        paper_row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        return {
            "paper": _serialize_paper(paper_row),
            "reused_local_translations": reused_count,
            "reference_count": len(parsed.citations),
        }


def _serialize_paper(row: Any) -> dict[str, Any]:
    d = dict(row)
    d["authors"] = json.loads(d.pop("authors_json", "[]") or "[]")
    d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
    d["is_starred"] = bool(d.get("is_starred"))
    return d


class MarkdownPathImportReq(BaseModel):
    folder_path: str
    collection_id: str | None = None
    allow_duplicate: bool = False


@router.post("/papers/import/markdown-path")
def import_markdown_path(req: MarkdownPathImportReq) -> dict[str, Any]:
    folder = Path(req.folder_path).expanduser().resolve()
    if not folder.exists():
        raise HTTPException(status_code=400, detail=f"路径不存在: {req.folder_path}")

    paper_id = f"pap_{uuid.uuid4().hex[:10]}"
    paper_dir = PAPERS_DIR / paper_id
    assets_dir = paper_dir / "assets"
    paper_dir.mkdir(parents=True, exist_ok=True)

    try:
        parsed = parse_markdown_folder(folder, assets_dir)
    except Exception as exc:
        shutil.rmtree(paper_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail=f"Markdown 解析失败: {exc}") from exc

    fp_raw = f"md|{parsed.title}|{len(parsed.blocks)}|{parsed.blocks[0].content_hash if parsed.blocks else ''}"
    fingerprint = hashlib.sha256(fp_raw.encode("utf-8")).hexdigest()

    if not req.allow_duplicate:
        with db_session() as conn:
            dup = conn.execute(
                "SELECT * FROM papers WHERE source_fingerprint = ? LIMIT 1", (fingerprint,)
            ).fetchone()
            if dup:
                shutil.rmtree(paper_dir, ignore_errors=True)
                return {
                    "duplicate": True,
                    "paper": _serialize_paper(dup),
                    "message": "该 Markdown 文献已在文献库中存在，已直接为您打开。",
                }

    return _save_parsed_paper(
        parsed=parsed,
        source_type="markdown_dir",
        source_path=str(folder),
        source_fingerprint=fingerprint,
        paper_id=paper_id,
        collection_id=req.collection_id,
    )


@router.post("/papers/import/markdown-upload")
async def import_markdown_upload(
    files: list[UploadFile] = File(...),
    collection_id: str | None = Form(default=None),
    allow_duplicate: bool = Form(default=False),
) -> dict[str, Any]:
    """Support uploading either a .zip archive, a single .md file, or a whole folder via webkitdirectory."""
    paper_id = f"pap_{uuid.uuid4().hex[:10]}"
    paper_dir = PAPERS_DIR / paper_id
    assets_dir = paper_dir / "assets"
    paper_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_root = Path(tmp)
        if len(files) == 1 and (files[0].filename or "").lower().endswith(".zip"):
            zip_path = tmp_root / "bundle.zip"
            zip_path.write_bytes(await files[0].read())
            try:
                _safe_extract_zip(zip_path, tmp_root / "extracted")
            except zipfile.BadZipFile as exc:
                shutil.rmtree(paper_dir, ignore_errors=True)
                raise HTTPException(status_code=400, detail="无效的 ZIP 压缩包") from exc
            except HTTPException:
                shutil.rmtree(paper_dir, ignore_errors=True)
                raise
            parse_target = tmp_root / "extracted"
            source_name = Path(files[0].filename or "markdown.zip").name
        else:
            for uf in files:
                safe_parts = _sanitize_upload_relpath(uf.filename or "doc.md")
                dest = (tmp_root.joinpath(*safe_parts)).resolve()
                if not dest.is_relative_to(tmp_root.resolve()):
                    shutil.rmtree(paper_dir, ignore_errors=True)
                    raise HTTPException(status_code=400, detail="上传文件包含非法路径")
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(await uf.read())
            parse_target = tmp_root
            source_name = _sanitize_upload_relpath(files[0].filename or "markdown_folder")[0]

        try:
            parsed = parse_markdown_folder(parse_target, assets_dir)
        except Exception as exc:
            shutil.rmtree(paper_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail=f"Markdown 解析失败: {exc}") from exc

    fp_raw = f"md|{parsed.title}|{len(parsed.blocks)}|{parsed.blocks[0].content_hash if parsed.blocks else ''}"
    fingerprint = hashlib.sha256(fp_raw.encode("utf-8")).hexdigest()

    if not allow_duplicate:
        with db_session() as conn:
            dup = conn.execute(
                "SELECT * FROM papers WHERE source_fingerprint = ? LIMIT 1", (fingerprint,)
            ).fetchone()
            if dup:
                shutil.rmtree(paper_dir, ignore_errors=True)
                return {
                    "duplicate": True,
                    "paper": _serialize_paper(dup),
                    "message": "该 Markdown 文献已在文献库中存在，已直接为您打开。",
                }

    return _save_parsed_paper(
        parsed=parsed,
        source_type="markdown_dir",
        source_path=source_name,
        source_fingerprint=fingerprint,
        paper_id=paper_id,
        collection_id=collection_id or None,
    )


@router.get("/papers")
def list_papers(
    collection_id: str | None = None,
    read_status: str | None = None,
    translate_status: str | None = None,
    starred: bool | None = None,
    tag: str | None = None,
    q: str | None = None,
    sort_by: str = Query(default="last_opened"),
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []

    if collection_id:
        clauses.append("collection_id = ?")
        params.append(collection_id)
    if read_status and read_status != "all":
        clauses.append("read_status = ?")
        params.append(read_status)
    if starred is True:
        clauses.append("is_starred = 1")
    if translate_status == "untranslated":
        clauses.append("translated_blocks = 0")
    elif translate_status == "partial":
        clauses.append("translated_blocks > 0 AND translated_blocks < total_translatable_blocks")
    elif translate_status == "done":
        clauses.append("total_translatable_blocks > 0 AND translated_blocks >= total_translatable_blocks")
    if tag:
        clauses.append("tags_json LIKE ?")
        params.append(f'%"{tag}"%')
    if q and q.strip():
        like = f"%{q.strip()}%"
        clauses.append("(title LIKE ? OR title_zh LIKE ? OR tags_json LIKE ?)")
        params.extend([like, like, like])

    where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    order_map = {
        "last_opened": "COALESCE(last_opened_at, created_at) DESC",
        "created_at": "created_at DESC",
        "title": "title ASC",
        "progress": "CASE WHEN total_translatable_blocks > 0 THEN CAST(translated_blocks AS REAL)/total_translatable_blocks ELSE 0 END DESC",
    }
    order_sql = order_map.get(sort_by, order_map["last_opened"])

    with db_session() as conn:
        rows = conn.execute(f"SELECT * FROM papers {where_sql} ORDER BY {order_sql}", params).fetchall()
        all_rows = conn.execute(
            "SELECT id, is_starred, translated_blocks, total_translatable_blocks, collection_id, tags_json FROM papers"
        ).fetchall()

    counts = {
        "all": len(all_rows),
        "starred": sum(1 for r in all_rows if r["is_starred"]),
        "untranslated": sum(1 for r in all_rows if r["translated_blocks"] == 0),
        "done": sum(
            1
            for r in all_rows
            if r["total_translatable_blocks"] > 0 and r["translated_blocks"] >= r["total_translatable_blocks"]
        ),
    }
    tag_counts: dict[str, int] = {}
    for r in all_rows:
        for t in json.loads(r["tags_json"] or "[]"):
            tag_counts[t] = tag_counts.get(t, 0) + 1

    return {
        "papers": [_serialize_paper(r) for r in rows],
        "counts": counts,
        "tags": sorted(tag_counts.items(), key=lambda x: (-x[1], x[0])),
    }


@router.get("/search")
def search_library(q: str = Query(..., min_length=1)) -> dict[str, Any]:
    term = q.strip()
    with db_session() as conn:
        like = f"%{term}%"
        paper_hits = conn.execute(
            "SELECT * FROM papers WHERE title LIKE ? OR title_zh LIKE ? ORDER BY last_opened_at DESC LIMIT 15",
            (like, like),
        ).fetchall()

        # FTS5 paragraph search
        fts_hits: list[dict[str, Any]] = []
        try:
            fts_query = '"' + term.replace('"', '""') + '"'
            rows = conn.execute(
                """
                SELECT s.paper_id, s.block_id, p.title, p.title_zh,
                       snippet(search_index, 2, ?, ?, '...', 24) AS src_snip,
                       snippet(search_index, 3, ?, ?, '...', 24) AS tr_snip
                FROM search_index s
                JOIN papers p ON p.id = s.paper_id
                WHERE search_index MATCH ?
                LIMIT 20
                """,
                (_SNIPPET_MARK_START, _SNIPPET_MARK_END, _SNIPPET_MARK_START, _SNIPPET_MARK_END, fts_query),
            ).fetchall()
            fts_hits = [
                {
                    "paper_id": r["paper_id"],
                    "block_id": r["block_id"],
                    "title": r["title"],
                    "title_zh": r["title_zh"],
                    "src_snip": _format_safe_snippet(r["src_snip"]),
                    "tr_snip": _format_safe_snippet(r["tr_snip"]),
                }
                for r in rows
            ]
        except Exception:
            pass

    return {
        "papers": [_serialize_paper(r) for r in paper_hits],
        "snippets": fts_hits,
    }


@router.get("/papers/{paper_id}")
def get_paper_detail(paper_id: str) -> dict[str, Any]:
    now = utc_now_iso()
    with db_session() as conn:
        paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise HTTPException(status_code=404, detail="文献不存在")

        conn.execute(
            "UPDATE papers SET last_opened_at = ?, read_status = CASE WHEN read_status = 'unread' THEN 'reading' ELSE read_status END WHERE id = ?",
            (now, paper_id),
        )
        paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()

        blocks_rows = conn.execute(
            """
            SELECT b.*,
                   t.id AS tr_id, t.translated_text, t.prompt_profile_id, t.prompt_name_snapshot,
                   t.model_profile_id, t.model_name_snapshot, t.is_manual_edited, t.created_at AS tr_created_at,
                   (SELECT COUNT(*) FROM translations t2 WHERE t2.block_id = b.id) AS version_count
            FROM blocks b
            LEFT JOIN translations t ON b.active_translation_id = t.id
            WHERE b.paper_id = ?
            ORDER BY b.order_index ASC
            """,
            (paper_id,),
        ).fetchall()

        citations_rows = conn.execute(
            "SELECT ref_key, target_block_id, raw_text FROM citations WHERE paper_id = ?",
            (paper_id,),
        ).fetchall()

        annotations_rows = conn.execute(
            "SELECT id, block_id, note_markdown, updated_at FROM annotations WHERE paper_id = ?",
            (paper_id,),
        ).fetchall()

        highlights_rows = conn.execute(
            """
            SELECT id, paper_id, block_id, target, quote, color, note, created_at, updated_at
            FROM highlights
            WHERE paper_id = ?
            ORDER BY created_at ASC
            """,
            (paper_id,),
        ).fetchall()

    ann_map = {r["block_id"]: dict(r) for r in annotations_rows}
    hl_map: dict[str, list[dict[str, Any]]] = {}
    for r in highlights_rows:
        hl_map.setdefault(r["block_id"], []).append(dict(r))
    blocks: list[dict[str, Any]] = []
    toc: list[dict[str, Any]] = []

    for r in blocks_rows:
        meta = json.loads(r["meta_json"] or "{}")
        blk = {
            "id": r["id"],
            "order_index": r["order_index"],
            "section_path": r["section_path"],
            "zone": r["zone"],
            "block_type": r["block_type"],
            "heading_level": r["heading_level"],
            "content_raw": r["content_raw"],
            "meta": meta,
            "translatable": bool(r["translatable"]),
            "auto_translate": bool(r["auto_translate"]),
            "translation_locked": bool(r["translation_locked"]),
            "version_count": r["version_count"],
            "annotation": ann_map.get(r["id"]),
            "highlights": hl_map.get(r["id"], []),
            "translation": (
                {
                    "id": r["tr_id"],
                    "translated_text": r["translated_text"],
                    "prompt_profile_id": r["prompt_profile_id"],
                    "prompt_name": r["prompt_name_snapshot"],
                    "model_profile_id": r["model_profile_id"],
                    "model_name": r["model_name_snapshot"],
                    "is_manual_edited": bool(r["is_manual_edited"]),
                    "created_at": r["tr_created_at"],
                }
                if r["tr_id"]
                else None
            ),
        }
        blocks.append(blk)
        if r["block_type"] == "heading":
            toc.append(
                {
                    "block_id": r["id"],
                    "title": r["content_raw"],
                    "title_zh": r["translated_text"] or "",
                    "level": r["heading_level"],
                    "zone": r["zone"],
                    "section_path": r["section_path"],
                }
            )

    citations_map = {
        r["ref_key"]: {"target_block_id": r["target_block_id"], "raw_text": r["raw_text"]}
        for r in citations_rows
    }

    return {
        "paper": _serialize_paper(paper),
        "toc": toc,
        "blocks": blocks,
        "citations": citations_map,
    }


@router.get("/papers/{paper_id}/assets/{filename:path}")
def get_paper_asset(paper_id: str, filename: str) -> FileResponse:
    _validate_paper_id(paper_id)
    assets_root = (PAPERS_DIR / paper_id / "assets").resolve()
    asset_path = (assets_root / filename).resolve()
    if not asset_path.is_relative_to(assets_root) or not asset_path.exists() or not asset_path.is_file():
        raise HTTPException(status_code=404, detail="图片资源不存在")
    return FileResponse(str(asset_path), headers={"Cache-Control": "public, max-age=31536000"})


class PaperUpdateReq(BaseModel):
    title: str | None = None
    title_zh: str | None = None
    collection_id: str | None = None
    is_starred: bool | None = None
    read_status: str | None = None
    read_progress_pct: float | None = None
    last_read_block_id: str | None = None
    tags: list[str] | None = None
    clear_collection: bool = False


@router.patch("/papers/{paper_id}")
def update_paper(paper_id: str, req: PaperUpdateReq) -> dict[str, Any]:
    fields: list[str] = []
    params: list[Any] = []
    if req.title is not None:
        fields.append("title = ?")
        params.append(req.title)
    if req.title_zh is not None:
        fields.append("title_zh = ?")
        params.append(req.title_zh)
    if req.clear_collection:
        fields.append("collection_id = NULL")
    elif req.collection_id is not None:
        fields.append("collection_id = ?")
        params.append(req.collection_id)
    if req.is_starred is not None:
        fields.append("is_starred = ?")
        params.append(1 if req.is_starred else 0)
    if req.read_status is not None:
        fields.append("read_status = ?")
        params.append(req.read_status)
    if req.read_progress_pct is not None:
        fields.append("read_progress_pct = ?")
        params.append(req.read_progress_pct)
    if req.last_read_block_id is not None:
        fields.append("last_read_block_id = ?")
        params.append(req.last_read_block_id)
    normalized_paper_tags: list[str] | None = None
    if req.tags is not None:
        normalized_paper_tags = _normalize_tags(req.tags)
        fields.append("tags_json = ?")
        params.append(json.dumps(normalized_paper_tags, ensure_ascii=False))

    if not fields:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")

    now = utc_now_iso()
    fields.append("updated_at = ?")
    params.append(now)
    params.append(paper_id)

    with db_session() as conn:
        conn.execute(f"UPDATE papers SET {', '.join(fields)} WHERE id = ?", params)
        if normalized_paper_tags:
            _record_library_tags(conn, normalized_paper_tags, now)
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="文献不存在")
        return {"paper": _serialize_paper(row)}


@router.delete("/papers/{paper_id}")
def delete_paper(paper_id: str) -> dict[str, Any]:
    _validate_paper_id(paper_id)
    with db_session() as conn:
        conn.execute("DELETE FROM search_index WHERE paper_id = ?", (paper_id,))
        cur = conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="文献不存在")
    target_dir = (PAPERS_DIR / paper_id).resolve()
    if target_dir.is_relative_to(PAPERS_DIR.resolve()):
        shutil.rmtree(target_dir, ignore_errors=True)
    return {"deleted": True}


class AnnotationReq(BaseModel):
    note_markdown: str


@router.put("/blocks/{block_id}/annotation")
def upsert_annotation(block_id: str, req: AnnotationReq) -> dict[str, Any]:
    now = utc_now_iso()
    with db_session() as conn:
        blk = conn.execute("SELECT paper_id FROM blocks WHERE id = ?", (block_id,)).fetchone()
        if not blk:
            raise HTTPException(status_code=404, detail="段落不存在")
        if not req.note_markdown.strip():
            conn.execute("DELETE FROM annotations WHERE block_id = ?", (block_id,))
            return {"annotation": None}
        existing = conn.execute("SELECT id FROM annotations WHERE block_id = ?", (block_id,)).fetchone()
        if existing:
            conn.execute(
                "UPDATE annotations SET note_markdown = ?, updated_at = ? WHERE id = ?",
                (req.note_markdown, now, existing["id"]),
            )
            aid = existing["id"]
        else:
            aid = f"ann_{uuid.uuid4().hex[:10]}"
            conn.execute(
                "INSERT INTO annotations (id, paper_id, block_id, note_markdown, updated_at) VALUES (?, ?, ?, ?, ?)",
                (aid, blk["paper_id"], block_id, req.note_markdown, now),
            )
        row = conn.execute("SELECT * FROM annotations WHERE id = ?", (aid,)).fetchone()
        return {"annotation": dict(row)}


_ALLOWED_HIGHLIGHT_COLORS = {"yellow", "green", "blue", "pink", "purple"}
_ALLOWED_HIGHLIGHT_TARGETS = {"original", "translation"}


class HighlightCreateReq(BaseModel):
    target: str = "original"
    quote: str
    color: str = "yellow"
    note: str = ""


class HighlightUpdateReq(BaseModel):
    color: str | None = None
    note: str | None = None


@router.post("/blocks/{block_id}/highlights")
def create_highlight(block_id: str, req: HighlightCreateReq) -> dict[str, Any]:
    quote = req.quote.strip()
    if not quote:
        raise HTTPException(status_code=400, detail="划线文本不能为空")
    target = req.target if req.target in _ALLOWED_HIGHLIGHT_TARGETS else "original"
    color = req.color if req.color in _ALLOWED_HIGHLIGHT_COLORS else "yellow"
    now = utc_now_iso()
    with db_session() as conn:
        blk = conn.execute("SELECT paper_id FROM blocks WHERE id = ?", (block_id,)).fetchone()
        if not blk:
            raise HTTPException(status_code=404, detail="段落不存在")
        hid = f"hl_{uuid.uuid4().hex[:10]}"
        conn.execute(
            """
            INSERT INTO highlights (id, paper_id, block_id, target, quote, color, note, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (hid, blk["paper_id"], block_id, target, quote[:2000], color, req.note.strip(), now, now),
        )
        row = conn.execute("SELECT * FROM highlights WHERE id = ?", (hid,)).fetchone()
    return {"highlight": dict(row)}


@router.patch("/highlights/{highlight_id}")
def update_highlight(highlight_id: str, req: HighlightUpdateReq) -> dict[str, Any]:
    fields: list[str] = []
    params: list[Any] = []
    if req.color is not None:
        if req.color not in _ALLOWED_HIGHLIGHT_COLORS:
            raise HTTPException(status_code=400, detail="不支持的高亮颜色")
        fields.append("color = ?")
        params.append(req.color)
    if req.note is not None:
        fields.append("note = ?")
        params.append(req.note.strip())
    if not fields:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    fields.append("updated_at = ?")
    params.append(utc_now_iso())
    params.append(highlight_id)
    with db_session() as conn:
        cur = conn.execute(f"UPDATE highlights SET {', '.join(fields)} WHERE id = ?", params)
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="高亮记录不存在")
        row = conn.execute("SELECT * FROM highlights WHERE id = ?", (highlight_id,)).fetchone()
    return {"highlight": dict(row)}


@router.delete("/highlights/{highlight_id}")
def delete_highlight(highlight_id: str) -> dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM highlights WHERE id = ?", (highlight_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="高亮记录不存在")
    return {"deleted": True}


@router.get("/papers/{paper_id}/export/markdown")
def export_bilingual_markdown(paper_id: str) -> PlainTextResponse:
    with db_session() as conn:
        paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise HTTPException(status_code=404, detail="文献不存在")
        rows = conn.execute(
            """
            SELECT b.*, t.translated_text
            FROM blocks b
            LEFT JOIN translations t ON b.active_translation_id = t.id
            WHERE b.paper_id = ?
            ORDER BY b.order_index ASC
            """,
            (paper_id,),
        ).fetchall()
        ann_rows = conn.execute(
            "SELECT block_id, note_markdown FROM annotations WHERE paper_id = ?",
            (paper_id,),
        ).fetchall()
        hl_rows = conn.execute(
            "SELECT block_id, quote, note FROM highlights WHERE paper_id = ? ORDER BY created_at ASC",
            (paper_id,),
        ).fetchall()

    ann_map = {r["block_id"]: (r["note_markdown"] or "").strip() for r in ann_rows}
    hl_map: dict[str, list[Any]] = {}
    for r in hl_rows:
        hl_map.setdefault(r["block_id"], []).append(r)

    lines: list[str] = [f"# {paper['title']}"]
    if paper["title_zh"]:
        lines.append(f"> {paper['title_zh']}")
    lines.append("")

    for r in rows:
        btype = r["block_type"]
        meta = json.loads(r["meta_json"] or "{}")
        tr = (r["translated_text"] or "").strip()

        if btype == "heading":
            hashes = "#" * max(1, min(4, r["heading_level"] or 2))
            lines.append(f"{hashes} {r['content_raw']}")
            if tr:
                lines.append(f"> {tr}")
            lines.append("")
        elif btype == "figure":
            img = meta.get("image_path", "")
            if img:
                lines.append(f"![](assets/{img})")
            if r["content_raw"]:
                lines.append(f"*{r['content_raw']}*")
            if tr:
                lines.append(f"> {tr}")
            lines.append("")
        elif btype == "formula":
            lines.append(f"$$\n{r['content_raw']}\n$$\n")
        elif btype == "code":
            lang = meta.get("lang", "")
            lines.append(f"```{lang}\n{r['content_raw']}\n```\n")
        else:
            lines.append(r["content_raw"])
            if tr:
                lines.append(f"\n> {tr}")
            lines.append("")

        blk_hls = hl_map.get(r["id"], [])
        for h in blk_hls:
            q = (h["quote"] or "").strip()
            hn = (h["note"] or "").strip()
            if q:
                lines.append(f"> **[高亮]** =={q}==" + (f" — {hn}" if hn else ""))
        blk_note = ann_map.get(r["id"], "")
        if blk_note:
            note_lines = blk_note.splitlines()
            lines.append(f"> **[笔记]** {note_lines[0]}")
            for nl in note_lines[1:]:
                lines.append(f"> {nl}")
        if blk_hls or blk_note:
            lines.append("")

    md_out = "\n".join(lines)
    safe_utf8 = "".join(c if c.isalnum() or c in " -_" else "_" for c in paper["title"])[:60].strip() or "paper"
    safe_ascii = "".join(c if c.isascii() and (c.isalnum() or c in " -_") else "_" for c in paper["title"])[:60].strip("_ ") or "paper"
    return PlainTextResponse(
        content=md_out,
        headers={
            "Content-Disposition": (
                f'attachment; filename="{safe_ascii}_bilingual.md"; '
                f"filename*=UTF-8''{quote(safe_utf8 + '_bilingual.md')}"
            )
        },
    )


# --- Collections & Tags CRUD ---
def _normalize_tags(raw_tags: list[str] | None) -> list[str]:
    if not raw_tags:
        return []
    seen: set[str] = set()
    cleaned: list[str] = []
    for item in raw_tags:
        for part in re.split(r"[,，]+", str(item or "")):
            tag = part.strip().lstrip("#").strip()
            if tag and tag not in seen:
                seen.add(tag)
                cleaned.append(tag[:40])
    return cleaned


def _record_library_tags(conn: Any, tags: list[str], now: str) -> None:
    for tag in tags:
        conn.execute(
            "INSERT OR IGNORE INTO library_tags (name, created_at) VALUES (?, ?)",
            (tag, now),
        )


def _serialize_collection(row: Any) -> dict[str, Any]:
    d = dict(row)
    raw = d.pop("tags_json", "[]") or "[]"
    try:
        tags = json.loads(raw)
        if not isinstance(tags, list):
            tags = []
    except Exception:
        tags = []
    d["tags"] = tags
    return d


class CollectionReq(BaseModel):
    name: str
    color: str = "#4F46E5"
    tags: list[str] = []


class CollectionUpdateReq(BaseModel):
    name: str | None = None
    color: str | None = None
    tags: list[str] | None = None


class CollectionApplyTagsReq(BaseModel):
    tags: list[str] | None = None


class TagCreateReq(BaseModel):
    name: str


@router.get("/collections")
def list_collections() -> dict[str, Any]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT c.*, (SELECT COUNT(*) FROM papers p WHERE p.collection_id = c.id) AS paper_count
            FROM collections c
            ORDER BY c.sort_order ASC, c.created_at ASC
            """
        ).fetchall()
    return {"collections": [_serialize_collection(r) for r in rows]}


@router.post("/collections")
def create_collection(req: CollectionReq) -> dict[str, Any]:
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="分类名称不能为空")
    cid = f"col_{uuid.uuid4().hex[:8]}"
    now = utc_now_iso()
    tags = _normalize_tags(req.tags)
    with db_session() as conn:
        conn.execute(
            "INSERT INTO collections (id, name, color, tags_json, sort_order, created_at) VALUES (?, ?, ?, ?, 0, ?)",
            (cid, name, req.color, json.dumps(tags, ensure_ascii=False), now),
        )
        _record_library_tags(conn, tags, now)
        row = conn.execute("SELECT * FROM collections WHERE id = ?", (cid,)).fetchone()
    d = _serialize_collection(row)
    d["paper_count"] = 0
    return {"collection": d}


@router.patch("/collections/{collection_id}")
def update_collection(collection_id: str, req: CollectionUpdateReq) -> dict[str, Any]:
    fields: list[str] = []
    params: list[Any] = []
    normalized_tags: list[str] | None = None

    if req.name is not None:
        name = req.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="分类名称不能为空")
        fields.append("name = ?")
        params.append(name)
    if req.color is not None:
        fields.append("color = ?")
        params.append(req.color.strip() or "#4F46E5")
    if req.tags is not None:
        normalized_tags = _normalize_tags(req.tags)
        fields.append("tags_json = ?")
        params.append(json.dumps(normalized_tags, ensure_ascii=False))

    if not fields:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")

    params.append(collection_id)
    now = utc_now_iso()
    with db_session() as conn:
        cur = conn.execute(f"UPDATE collections SET {', '.join(fields)} WHERE id = ?", params)
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="分类不存在")
        if normalized_tags:
            _record_library_tags(conn, normalized_tags, now)
        row = conn.execute(
            """
            SELECT c.*, (SELECT COUNT(*) FROM papers p WHERE p.collection_id = c.id) AS paper_count
            FROM collections c WHERE c.id = ?
            """,
            (collection_id,),
        ).fetchone()
    return {"collection": _serialize_collection(row)}


@router.post("/collections/{collection_id}/apply-tags")
def apply_collection_tags(collection_id: str, req: CollectionApplyTagsReq | None = None) -> dict[str, Any]:
    now = utc_now_iso()
    with db_session() as conn:
        col = conn.execute("SELECT * FROM collections WHERE id = ?", (collection_id,)).fetchone()
        if not col:
            raise HTTPException(status_code=404, detail="分类不存在")
        col_data = _serialize_collection(col)
        tags_to_apply = _normalize_tags(req.tags) if (req and req.tags is not None) else col_data["tags"]
        if not tags_to_apply:
            return {"updated_count": 0, "tags": []}
        _record_library_tags(conn, tags_to_apply, now)

        paper_rows = conn.execute(
            "SELECT id, tags_json FROM papers WHERE collection_id = ?",
            (collection_id,),
        ).fetchall()
        updated = 0
        for pr in paper_rows:
            existing = json.loads(pr["tags_json"] or "[]")
            merged = _normalize_tags([*existing, *tags_to_apply])
            if merged != existing:
                conn.execute(
                    "UPDATE papers SET tags_json = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(merged, ensure_ascii=False), now, pr["id"]),
                )
                updated += 1
    return {"updated_count": updated, "tags": tags_to_apply}


@router.delete("/collections/{collection_id}")
def delete_collection(collection_id: str) -> dict[str, Any]:
    with db_session() as conn:
        conn.execute("DELETE FROM collections WHERE id = ?", (collection_id,))
    return {"deleted": True}


@router.get("/tags")
def list_library_tags() -> dict[str, Any]:
    with db_session() as conn:
        saved_rows = conn.execute("SELECT name FROM library_tags ORDER BY created_at ASC").fetchall()
        paper_rows = conn.execute("SELECT tags_json FROM papers").fetchall()
        col_rows = conn.execute("SELECT tags_json FROM collections").fetchall()

    stats: dict[str, dict[str, int]] = {}
    for r in saved_rows:
        t = (r["name"] or "").strip()
        if t:
            stats.setdefault(t, {"paper_count": 0, "collection_count": 0})
    for r in paper_rows:
        for t in json.loads(r["tags_json"] or "[]"):
            if t:
                stats.setdefault(t, {"paper_count": 0, "collection_count": 0})
                stats[t]["paper_count"] += 1
    for r in col_rows:
        for t in json.loads(r["tags_json"] or "[]"):
            if t:
                stats.setdefault(t, {"paper_count": 0, "collection_count": 0})
                stats[t]["collection_count"] += 1

    items = [
        {
            "name": name,
            "paper_count": info["paper_count"],
            "collection_count": info["collection_count"],
        }
        for name, info in sorted(
            stats.items(),
            key=lambda kv: (-(kv[1]["paper_count"] + kv[1]["collection_count"]), kv[0]),
        )
    ]
    return {"tags": items}


@router.post("/tags")
def create_library_tag(req: TagCreateReq) -> dict[str, Any]:
    tags = _normalize_tags([req.name])
    if not tags:
        raise HTTPException(status_code=400, detail="标签名不能为空")
    now = utc_now_iso()
    with db_session() as conn:
        _record_library_tags(conn, tags, now)
    return {"tags": tags}


@router.delete("/tags/{tag_name}")
def delete_library_tag(tag_name: str) -> dict[str, Any]:
    target = tag_name.strip().lstrip("#").strip()
    if not target:
        raise HTTPException(status_code=400, detail="标签名不能为空")
    now = utc_now_iso()
    with db_session() as conn:
        conn.execute("DELETE FROM library_tags WHERE name = ?", (target,))
        for pr in conn.execute("SELECT id, tags_json FROM papers").fetchall():
            existing = json.loads(pr["tags_json"] or "[]")
            if target in existing:
                next_tags = [t for t in existing if t != target]
                conn.execute(
                    "UPDATE papers SET tags_json = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(next_tags, ensure_ascii=False), now, pr["id"]),
                )
        for cr in conn.execute("SELECT id, tags_json FROM collections").fetchall():
            existing = json.loads(cr["tags_json"] or "[]")
            if target in existing:
                next_tags = [t for t in existing if t != target]
                conn.execute(
                    "UPDATE collections SET tags_json = ? WHERE id = ?",
                    (json.dumps(next_tags, ensure_ascii=False), cr["id"]),
                )
    return {"deleted": True, "name": target}


# --- Workspace State (open paper tabs, default selections, theme) ---
@router.get("/workspace-state")
def get_workspace_state() -> dict[str, Any]:
    if WORKSPACE_STATE_FILE.exists():
        try:
            return json.loads(WORKSPACE_STATE_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {
        "open_paper_ids": [],
        "active_view": "library",
        "active_paper_id": None,
        "selected_model_id": None,
        "selected_prompt_id": "prompt_ai_academic",
        "display_mode": "interleaved",
        "translation_style": "dashed",
        "theme": "light",
        "font_size": 16,
    }


@router.put("/workspace-state")
def save_workspace_state(state: dict[str, Any]) -> dict[str, Any]:
    WORKSPACE_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    WORKSPACE_STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"saved": True}
