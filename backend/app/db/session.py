from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator

from app.config import DB_PATH, SEEDS_DIR, ensure_data_dirs


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_connection() -> sqlite3.Connection:
    ensure_data_dirs()
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


@contextmanager
def db_session() -> Iterator[sqlite3.Connection]:
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT,
    color TEXT DEFAULT '#4F46E5',
    tags_json TEXT DEFAULT '[]',
    sort_order INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS library_tags (
    name TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_profiles (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    system_prompt TEXT NOT NULL,
    user_prompt_template TEXT NOT NULL,
    use_glossary INTEGER DEFAULT 0,
    use_context_window INTEGER DEFAULT 1,
    is_builtin INTEGER DEFAULT 0,
    version INTEGER DEFAULT 1,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider_type TEXT NOT NULL DEFAULT 'openai_compat',
    base_url TEXT NOT NULL,
    api_key_secret TEXT DEFAULT '',
    model_name TEXT NOT NULL,
    temperature REAL DEFAULT 0.2,
    max_tokens INTEGER DEFAULT 2048,
    max_concurrency INTEGER DEFAULT 3,
    rpm_limit INTEGER DEFAULT 60,
    extra_headers_json TEXT DEFAULT '{}',
    last_test_status TEXT DEFAULT 'untested',
    last_test_latency_ms INTEGER,
    last_test_error TEXT DEFAULT '',
    is_default INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    title_zh TEXT DEFAULT '',
    authors_json TEXT DEFAULT '[]',
    source_type TEXT NOT NULL,
    source_path TEXT DEFAULT '',
    source_fingerprint TEXT DEFAULT '',
    parser_engine TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready',
    error_message TEXT DEFAULT '',
    is_starred INTEGER DEFAULT 0,
    read_status TEXT DEFAULT 'unread',
    read_progress_pct REAL DEFAULT 0.0,
    last_read_block_id TEXT,
    last_opened_at TEXT,
    total_translatable_blocks INTEGER DEFAULT 0,
    translated_blocks INTEGER DEFAULT 0,
    default_prompt_id TEXT REFERENCES prompt_profiles(id) ON DELETE SET NULL,
    default_model_id TEXT REFERENCES model_profiles(id) ON DELETE SET NULL,
    tags_json TEXT DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blocks (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    order_index INTEGER NOT NULL,
    section_path TEXT DEFAULT '',
    zone TEXT NOT NULL DEFAULT 'body',
    block_type TEXT NOT NULL,
    heading_level INTEGER DEFAULT 0,
    content_raw TEXT NOT NULL,
    content_plain TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    active_translation_id TEXT,
    translation_locked INTEGER DEFAULT 0,
    meta_json TEXT DEFAULT '{}',
    translatable INTEGER DEFAULT 1,
    auto_translate INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS translations (
    id TEXT PRIMARY KEY,
    block_id TEXT NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    prompt_profile_id TEXT,
    prompt_name_snapshot TEXT DEFAULT '',
    model_profile_id TEXT,
    model_name_snapshot TEXT DEFAULT '',
    content_hash TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    translated_text TEXT NOT NULL,
    is_manual_edited INTEGER DEFAULT 0,
    prompt_tokens INTEGER DEFAULT 0,
    completion_tokens INTEGER DEFAULT 0,
    latency_ms INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS citations (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    ref_key TEXT NOT NULL,
    target_block_id TEXT REFERENCES blocks(id) ON DELETE CASCADE,
    raw_text TEXT NOT NULL,
    parsed_meta_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS glossary_terms (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL DEFAULT 'ai',
    source_term TEXT NOT NULL,
    target_term TEXT NOT NULL,
    enabled INTEGER DEFAULT 1,
    notes TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS annotations (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    block_id TEXT NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    note_markdown TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS highlights (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    block_id TEXT NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    target TEXT NOT NULL DEFAULT 'original',
    quote TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'yellow',
    note TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_papers_fingerprint ON papers(source_fingerprint);
CREATE INDEX IF NOT EXISTS idx_papers_last_opened ON papers(last_opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_blocks_paper_order ON blocks(paper_id, order_index);
CREATE INDEX IF NOT EXISTS idx_blocks_content_hash ON blocks(content_hash);
CREATE INDEX IF NOT EXISTS idx_translations_block ON translations(block_id);
CREATE INDEX IF NOT EXISTS idx_translations_content_hash ON translations(content_hash);
CREATE UNIQUE INDEX IF NOT EXISTS uq_translations_block_cache_key ON translations(block_id, cache_key);
CREATE INDEX IF NOT EXISTS idx_citations_paper_key ON citations(paper_id, ref_key);
CREATE INDEX IF NOT EXISTS idx_highlights_paper ON highlights(paper_id);
CREATE INDEX IF NOT EXISTS idx_highlights_block ON highlights(block_id);

CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
    paper_id UNINDEXED,
    block_id UNINDEXED,
    source_plain,
    translated_plain
);
"""


def _ensure_migrations(conn: sqlite3.Connection) -> None:
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(collections)").fetchall()}
    if "tags_json" not in cols:
        conn.execute("ALTER TABLE collections ADD COLUMN tags_json TEXT DEFAULT '[]'")


def init_db() -> None:
    with db_session() as conn:
        conn.executescript(SCHEMA_SQL)
        _ensure_migrations(conn)
        _seed_builtin_prompts(conn)
        _seed_ai_glossary(conn)


def _seed_builtin_prompts(conn: sqlite3.Connection) -> None:
    prompts_file = SEEDS_DIR / "builtin_prompts.json"
    if not prompts_file.exists():
        return
    prompts = json.loads(prompts_file.read_text(encoding="utf-8"))
    now = utc_now_iso()
    for p in prompts:
        existing = conn.execute(
            "SELECT id FROM prompt_profiles WHERE id = ? OR code = ?", (p["id"], p["code"])
        ).fetchone()
        if not existing:
            conn.execute(
                """
                INSERT INTO prompt_profiles (
                    id, code, name, description, system_prompt, user_prompt_template,
                    use_glossary, use_context_window, is_builtin, version, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    p["id"],
                    p["code"],
                    p["name"],
                    p.get("description", ""),
                    p["system_prompt"],
                    p["user_prompt_template"],
                    1 if p.get("use_glossary") else 0,
                    1 if p.get("use_context_window", True) else 0,
                    1,
                    p.get("version", 1),
                    now,
                ),
            )


def _seed_ai_glossary(conn: sqlite3.Connection) -> None:
    count = conn.execute("SELECT COUNT(*) FROM glossary_terms WHERE scope = 'ai'").fetchone()[0]
    if count > 0:
        return
    glossary_file = SEEDS_DIR / "ai_glossary.json"
    if not glossary_file.exists():
        return
    terms = json.loads(glossary_file.read_text(encoding="utf-8"))
    for t in terms:
        conn.execute(
            """
            INSERT INTO glossary_terms (id, scope, source_term, target_term, enabled, notes)
            VALUES (?, 'ai', ?, ?, 1, ?)
            """,
            (f"term_{uuid.uuid4().hex[:10]}", t["source_term"], t["target_term"], t.get("notes", "")),
        )
