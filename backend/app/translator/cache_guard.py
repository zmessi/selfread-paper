from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from typing import Any

from app.config import PAPERS_DIR
from app.db.session import utc_now_iso


def compute_cache_key(
    content_hash: str,
    prompt_profile_id: str,
    prompt_version: int,
    model_profile_id: str,
    glossary_hash: str,
) -> str:
    raw = f"{content_hash}|{prompt_profile_id}|v{prompt_version}|{model_profile_id}|{glossary_hash}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def lookup_local_or_cache(
    conn: sqlite3.Connection,
    block: sqlite3.Row,
    model_profile_id: str,
    prompt_profile_id: str,
    prompt_version: int,
    glossary_hash: str,
    reuse_policy: str = "skip_translated",
    reuse_cross_paper_cache: bool = True,
) -> tuple[str | None, dict[str, Any] | None]:
    """
    Four-level anti-duplicate guard before calling LLM API:
    - Guard 2: skip_translated -> if block already has ANY active local translation, skip!
    - Guard 3: translation_locked -> protect manually edited translations.
    - Guard 4a: exact cache hit for (block_id, cache_key) -> 0 Token activate.
    - Guard 4b: cross-paper content_hash hit -> 0 Token clone & activate.
    """
    active_tid = block["active_translation_id"]

    # Guard 2: Default zero-waste skip if block already translated locally
    if reuse_policy == "skip_translated" and active_tid:
        row = conn.execute("SELECT * FROM translations WHERE id = ?", (active_tid,)).fetchone()
        if row:
            return "skipped_local", dict(row)

    # Guard 3: Protect manually edited / locked translations
    if block["translation_locked"] and reuse_policy != "force_unlock":
        if active_tid:
            row = conn.execute("SELECT * FROM translations WHERE id = ?", (active_tid,)).fetchone()
            if row:
                return "skipped_locked", dict(row)

    # Guard 4a: Exact cache hit on this block for selected (model, prompt, glossary)
    cache_key = compute_cache_key(
        block["content_hash"], prompt_profile_id, prompt_version, model_profile_id, glossary_hash
    )
    if reuse_policy != "force_retranslate":
        exact = conn.execute(
            "SELECT * FROM translations WHERE block_id = ? AND cache_key = ?",
            (block["id"], cache_key),
        ).fetchone()
        if exact:
            conn.execute(
                "UPDATE blocks SET active_translation_id = ? WHERE id = ?",
                (exact["id"], block["id"]),
            )
            _refresh_paper_counts(conn, block["paper_id"])
            return "reused_exact_cache", dict(exact)

    # Guard 4b: Cross-paper content_hash dedup (e.g. re-imported Markdown)
    if reuse_cross_paper_cache and reuse_policy != "force_retranslate":
        cross = conn.execute(
            """
            SELECT * FROM translations
            WHERE content_hash = ? AND block_id != ?
            ORDER BY is_manual_edited DESC, created_at DESC
            LIMIT 1
            """,
            (block["content_hash"], block["id"]),
        ).fetchone()
        if cross:
            new_tid = f"tr_{uuid.uuid4().hex[:12]}"
            now = utc_now_iso()
            conn.execute(
                """
                INSERT OR REPLACE INTO translations (
                    id, block_id, paper_id, prompt_profile_id, prompt_name_snapshot,
                    model_profile_id, model_name_snapshot, content_hash, cache_key,
                    translated_text, is_manual_edited, prompt_tokens, completion_tokens,
                    latency_ms, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)
                """,
                (
                    new_tid,
                    block["id"],
                    block["paper_id"],
                    cross["prompt_profile_id"],
                    cross["prompt_name_snapshot"],
                    cross["model_profile_id"],
                    cross["model_name_snapshot"],
                    block["content_hash"],
                    cache_key,
                    cross["translated_text"],
                    now,
                ),
            )
            conn.execute(
                "UPDATE blocks SET active_translation_id = ? WHERE id = ?",
                (new_tid, block["id"]),
            )
            _sync_fts_block(conn, block["paper_id"], block["id"], block["content_plain"], cross["translated_text"])
            _refresh_paper_counts(conn, block["paper_id"])
            cloned = conn.execute("SELECT * FROM translations WHERE id = ?", (new_tid,)).fetchone()
            return "reused_cross_paper", dict(cloned)

    return None, None


def persist_translation(
    conn: sqlite3.Connection,
    block: sqlite3.Row,
    translated_text: str,
    prompt_profile_id: str,
    prompt_name: str,
    prompt_version: int,
    model_profile_id: str,
    model_name: str,
    glossary_hash: str,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    latency_ms: int = 0,
    is_manual_edited: bool = False,
) -> dict[str, Any]:
    now = utc_now_iso()
    cache_key = compute_cache_key(
        block["content_hash"], prompt_profile_id, prompt_version, model_profile_id, glossary_hash
    )
    existing = conn.execute(
        "SELECT id FROM translations WHERE block_id = ? AND cache_key = ?",
        (block["id"], cache_key),
    ).fetchone()

    if existing:
        tid = existing["id"]
        conn.execute(
            """
            UPDATE translations
            SET translated_text = ?, is_manual_edited = ?, prompt_tokens = ?,
                completion_tokens = ?, latency_ms = ?, created_at = ?,
                prompt_name_snapshot = ?, model_name_snapshot = ?
            WHERE id = ?
            """,
            (
                translated_text,
                1 if is_manual_edited else 0,
                prompt_tokens,
                completion_tokens,
                latency_ms,
                now,
                prompt_name,
                model_name,
                tid,
            ),
        )
    else:
        tid = f"tr_{uuid.uuid4().hex[:12]}"
        conn.execute(
            """
            INSERT INTO translations (
                id, block_id, paper_id, prompt_profile_id, prompt_name_snapshot,
                model_profile_id, model_name_snapshot, content_hash, cache_key,
                translated_text, is_manual_edited, prompt_tokens, completion_tokens,
                latency_ms, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tid,
                block["id"],
                block["paper_id"],
                prompt_profile_id,
                prompt_name,
                model_profile_id,
                model_name,
                block["content_hash"],
                cache_key,
                translated_text,
                1 if is_manual_edited else 0,
                prompt_tokens,
                completion_tokens,
                latency_ms,
                now,
            ),
        )

    lock_flag = 1 if is_manual_edited else block["translation_locked"]
    conn.execute(
        "UPDATE blocks SET active_translation_id = ?, translation_locked = ? WHERE id = ?",
        (tid, lock_flag, block["id"]),
    )

    # If this is the title block (first H1), also update paper.title_zh
    if block["block_type"] == "heading" and block["heading_level"] <= 1 and block["order_index"] <= 2:
        conn.execute(
            "UPDATE papers SET title_zh = ?, updated_at = ? WHERE id = ?",
            (translated_text.strip(), now, block["paper_id"]),
        )

    _sync_fts_block(conn, block["paper_id"], block["id"], block["content_plain"], translated_text)
    _refresh_paper_counts(conn, block["paper_id"])

    row = conn.execute("SELECT * FROM translations WHERE id = ?", (tid,)).fetchone()
    return dict(row)


def _sync_fts_block(
    conn: sqlite3.Connection, paper_id: str, block_id: str, source_plain: str, translated_plain: str
) -> None:
    conn.execute("DELETE FROM search_index WHERE block_id = ?", (block_id,))
    conn.execute(
        "INSERT INTO search_index (paper_id, block_id, source_plain, translated_plain) VALUES (?, ?, ?, ?)",
        (paper_id, block_id, source_plain, translated_plain),
    )


def _refresh_paper_counts(conn: sqlite3.Connection, paper_id: str) -> None:
    total = conn.execute(
        "SELECT COUNT(*) FROM blocks WHERE paper_id = ? AND auto_translate = 1",
        (paper_id,),
    ).fetchone()[0]
    done = conn.execute(
        "SELECT COUNT(*) FROM blocks WHERE paper_id = ? AND auto_translate = 1 AND active_translation_id IS NOT NULL",
        (paper_id,),
    ).fetchone()[0]
    conn.execute(
        "UPDATE papers SET total_translatable_blocks = ?, translated_blocks = ?, updated_at = ? WHERE id = ?",
        (total, done, utc_now_iso(), paper_id),
    )


def sync_paper_translations_json(conn: sqlite3.Connection, paper_id: str) -> None:
    """Layer-2 local backup: write human-readable translations.json into paper folder."""
    paper_dir = PAPERS_DIR / paper_id
    paper_dir.mkdir(parents=True, exist_ok=True)
    rows = conn.execute(
        """
        SELECT b.id AS block_id, b.order_index, b.content_hash, b.active_translation_id,
               b.translation_locked, t.id AS tid, t.translated_text,
               t.prompt_name_snapshot, t.model_name_snapshot, t.is_manual_edited, t.created_at
        FROM blocks b
        LEFT JOIN translations t ON b.id = t.block_id
        WHERE b.paper_id = ? AND t.id IS NOT NULL
        ORDER BY b.order_index ASC, t.created_at DESC
        """,
        (paper_id,),
    ).fetchall()

    grouped: dict[str, Any] = {}
    for r in rows:
        bid = r["block_id"]
        if bid not in grouped:
            grouped[bid] = {
                "order_index": r["order_index"],
                "content_hash": r["content_hash"],
                "active_translation_id": r["active_translation_id"],
                "translation_locked": bool(r["translation_locked"]),
                "versions": [],
            }
        grouped[bid]["versions"].append(
            {
                "id": r["tid"],
                "translated_text": r["translated_text"],
                "prompt_name": r["prompt_name_snapshot"],
                "model_name": r["model_name_snapshot"],
                "is_manual_edited": bool(r["is_manual_edited"]),
                "created_at": r["created_at"],
            }
        )

    out_path = paper_dir / "translations.json"
    out_path.write_text(json.dumps(grouped, ensure_ascii=False, indent=2), encoding="utf-8")
