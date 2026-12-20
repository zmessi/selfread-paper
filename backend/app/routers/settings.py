from __future__ import annotations

import json
import uuid
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.config import SEEDS_DIR
from app.db.session import db_session, utc_now_iso
from app.translator.providers import fetch_remote_models, test_model_connection

router = APIRouter(prefix="/api", tags=["settings"])


def _validate_http_url(raw_url: str) -> str:
    url = raw_url.strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Base URL 必须为合法的 http:// 或 https:// 地址")
    return url


def _mask_key(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "****"
    return f"{secret[:4]}****{secret[-4:]}"


def _serialize_model(row: Any) -> dict[str, Any]:
    d = dict(row)
    secret = d.pop("api_key_secret", "") or ""
    d["api_key_masked"] = _mask_key(secret)
    d["has_api_key"] = bool(secret.strip())
    d["is_default"] = bool(d.get("is_default"))
    return d


@router.get("/provider-presets")
def get_provider_presets() -> dict[str, Any]:
    pfile = SEEDS_DIR / "provider_presets.json"
    presets = json.loads(pfile.read_text(encoding="utf-8")) if pfile.exists() else []
    return {"presets": presets}


@router.get("/models")
def list_models() -> dict[str, Any]:
    with db_session() as conn:
        rows = conn.execute("SELECT * FROM model_profiles ORDER BY is_default DESC, created_at ASC").fetchall()
    return {"models": [_serialize_model(r) for r in rows]}


class ModelProfileReq(BaseModel):
    name: str
    provider_type: str = "openai_compat"
    base_url: str
    api_key: str | None = None
    model_name: str
    temperature: float = 0.2
    max_tokens: int = 2048
    max_concurrency: int = 3
    rpm_limit: int = 60
    extra_headers_json: str = "{}"
    is_default: bool = False


@router.post("/models")
def create_model(req: ModelProfileReq) -> dict[str, Any]:
    base_url = _validate_http_url(req.base_url)
    mid = f"mdl_{uuid.uuid4().hex[:8]}"
    now = utc_now_iso()
    with db_session() as conn:
        existing_count = conn.execute("SELECT COUNT(*) FROM model_profiles").fetchone()[0]
        is_def = 1 if (req.is_default or existing_count == 0) else 0
        if is_def:
            conn.execute("UPDATE model_profiles SET is_default = 0")
        conn.execute(
            """
            INSERT INTO model_profiles (
                id, name, provider_type, base_url, api_key_secret, model_name,
                temperature, max_tokens, max_concurrency, rpm_limit, extra_headers_json,
                is_default, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                mid,
                req.name.strip(),
                req.provider_type,
                base_url,
                (req.api_key or "").strip(),
                req.model_name.strip(),
                req.temperature,
                req.max_tokens,
                req.max_concurrency,
                req.rpm_limit,
                req.extra_headers_json or "{}",
                is_def,
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM model_profiles WHERE id = ?", (mid,)).fetchone()
    return {"model": _serialize_model(row)}


@router.put("/models/{model_id}")
def update_model(model_id: str, req: ModelProfileReq) -> dict[str, Any]:
    base_url = _validate_http_url(req.base_url)
    now = utc_now_iso()
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM model_profiles WHERE id = ?", (model_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="模型配置不存在")

        # Keep existing api_key if frontend sends None or masked placeholder,
        # but refuse reusing an old secret if base_url changed.
        new_key = existing["api_key_secret"]
        if req.api_key is not None and "****" not in req.api_key:
            new_key = req.api_key.strip()
        elif new_key and base_url.rstrip("/") != (existing["base_url"] or "").strip().rstrip("/"):
            raise HTTPException(status_code=400, detail="修改 Base URL 后请重新输入对应的 API Key")

        if req.is_default:
            conn.execute("UPDATE model_profiles SET is_default = 0")

        conn.execute(
            """
            UPDATE model_profiles
            SET name = ?, provider_type = ?, base_url = ?, api_key_secret = ?, model_name = ?,
                temperature = ?, max_tokens = ?, max_concurrency = ?, rpm_limit = ?,
                extra_headers_json = ?, is_default = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                req.name.strip(),
                req.provider_type,
                base_url,
                new_key,
                req.model_name.strip(),
                req.temperature,
                req.max_tokens,
                req.max_concurrency,
                req.rpm_limit,
                req.extra_headers_json or "{}",
                1 if req.is_default else existing["is_default"],
                now,
                model_id,
            ),
        )
        row = conn.execute("SELECT * FROM model_profiles WHERE id = ?", (model_id,)).fetchone()
    return {"model": _serialize_model(row)}


@router.delete("/models/{model_id}")
def delete_model(model_id: str) -> dict[str, Any]:
    with db_session() as conn:
        conn.execute("DELETE FROM model_profiles WHERE id = ?", (model_id,))
        has_def = conn.execute("SELECT 1 FROM model_profiles WHERE is_default = 1").fetchone()
        if not has_def:
            first = conn.execute("SELECT id FROM model_profiles ORDER BY created_at ASC LIMIT 1").fetchone()
            if first:
                conn.execute("UPDATE model_profiles SET is_default = 1 WHERE id = ?", (first["id"],))
    return {"deleted": True}


@router.post("/models/{model_id}/test")
async def test_model(model_id: str) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute("SELECT * FROM model_profiles WHERE id = ?", (model_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="模型配置不存在")
        m = dict(row)

    ok, latency_ms, err = await test_model_connection(
        base_url=m["base_url"],
        api_key=m["api_key_secret"],
        model_name=m["model_name"],
        extra_headers_json=m["extra_headers_json"],
    )
    with db_session() as conn:
        conn.execute(
            "UPDATE model_profiles SET last_test_status = ?, last_test_latency_ms = ?, last_test_error = ?, updated_at = ? WHERE id = ?",
            ("ok" if ok else "error", latency_ms, err, utc_now_iso(), model_id),
        )
    return {"ok": ok, "latency_ms": latency_ms, "error": err}


class FetchModelsReq(BaseModel):
    base_url: str
    api_key: str = ""
    model_id: str | None = None
    extra_headers_json: str = "{}"


@router.post("/models/fetch-remote-models")
async def api_fetch_remote_models(req: FetchModelsReq) -> dict[str, Any]:
    target_url = _validate_http_url(req.base_url)
    key = req.api_key
    if req.model_id and (not key or "****" in key):
        with db_session() as conn:
            row = conn.execute(
                "SELECT base_url, api_key_secret FROM model_profiles WHERE id = ?",
                (req.model_id,),
            ).fetchone()
            if row:
                stored_url = (row["base_url"] or "").strip().rstrip("/")
                if stored_url != target_url.rstrip("/"):
                    raise HTTPException(
                        status_code=400,
                        detail="修改 Base URL 后请重新输入对应的 API Key 再拉取模型列表",
                    )
                key = row["api_key_secret"]
    try:
        models = await fetch_remote_models(target_url, key, req.extra_headers_json)
        return {"models": models}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# --- Prompt Profiles CRUD ---
@router.get("/prompts")
def list_prompts() -> dict[str, Any]:
    with db_session() as conn:
        rows = conn.execute("SELECT * FROM prompt_profiles ORDER BY is_builtin DESC, id ASC").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["use_glossary"] = bool(d["use_glossary"])
        d["use_context_window"] = bool(d["use_context_window"])
        d["is_builtin"] = bool(d["is_builtin"])
        out.append(d)
    return {"prompts": out}


class PromptReq(BaseModel):
    name: str
    description: str = ""
    system_prompt: str
    user_prompt_template: str
    use_glossary: bool = False
    use_context_window: bool = True


@router.post("/prompts")
def create_prompt(req: PromptReq) -> dict[str, Any]:
    pid = f"prompt_custom_{uuid.uuid4().hex[:8]}"
    now = utc_now_iso()
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO prompt_profiles (
                id, code, name, description, system_prompt, user_prompt_template,
                use_glossary, use_context_window, is_builtin, version, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)
            """,
            (
                pid,
                pid,
                req.name.strip(),
                req.description.strip(),
                req.system_prompt,
                req.user_prompt_template,
                1 if req.use_glossary else 0,
                1 if req.use_context_window else 0,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM prompt_profiles WHERE id = ?", (pid,)).fetchone()
    return {"prompt": dict(row)}


@router.put("/prompts/{prompt_id}")
def update_prompt(prompt_id: str, req: PromptReq) -> dict[str, Any]:
    now = utc_now_iso()
    with db_session() as conn:
        existing = conn.execute("SELECT version FROM prompt_profiles WHERE id = ?", (prompt_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="提示词不存在")
        conn.execute(
            """
            UPDATE prompt_profiles
            SET name = ?, description = ?, system_prompt = ?, user_prompt_template = ?,
                use_glossary = ?, use_context_window = ?, version = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                req.name.strip(),
                req.description.strip(),
                req.system_prompt,
                req.user_prompt_template,
                1 if req.use_glossary else 0,
                1 if req.use_context_window else 0,
                existing["version"] + 1,
                now,
                prompt_id,
            ),
        )
        row = conn.execute("SELECT * FROM prompt_profiles WHERE id = ?", (prompt_id,)).fetchone()
    return {"prompt": dict(row)}


@router.delete("/prompts/{prompt_id}")
def delete_prompt(prompt_id: str) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute("SELECT is_builtin FROM prompt_profiles WHERE id = ?", (prompt_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="提示词不存在")
        if row["is_builtin"]:
            raise HTTPException(status_code=400, detail="内置提示词不可删除，但可直接编辑或复制")
        conn.execute("DELETE FROM prompt_profiles WHERE id = ?", (prompt_id,))
    return {"deleted": True}


# --- Glossary CRUD ---
@router.get("/glossary")
def list_glossary(scope: str = "ai") -> dict[str, Any]:
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM glossary_terms WHERE scope = ? ORDER BY source_term ASC",
            (scope,),
        ).fetchall()
    return {"terms": [dict(r) for r in rows]}


class GlossaryTermReq(BaseModel):
    scope: str = "ai"
    source_term: str
    target_term: str
    notes: str = ""
    enabled: bool = True


@router.post("/glossary")
def add_glossary_term(req: GlossaryTermReq) -> dict[str, Any]:
    tid = f"term_{uuid.uuid4().hex[:10]}"
    with db_session() as conn:
        conn.execute(
            "INSERT INTO glossary_terms (id, scope, source_term, target_term, enabled, notes) VALUES (?, ?, ?, ?, ?, ?)",
            (tid, req.scope, req.source_term.strip(), req.target_term.strip(), 1 if req.enabled else 0, req.notes),
        )
        row = conn.execute("SELECT * FROM glossary_terms WHERE id = ?", (tid,)).fetchone()
    return {"term": dict(row)}


@router.delete("/glossary/{term_id}")
def delete_glossary_term(term_id: str) -> dict[str, Any]:
    with db_session() as conn:
        conn.execute("DELETE FROM glossary_terms WHERE id = ?", (term_id,))
    return {"deleted": True}
