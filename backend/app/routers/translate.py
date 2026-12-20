from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.db.session import db_session
from app.translator.cache_guard import (
    compute_cache_key,
    persist_translation,
    sync_paper_translations_json,
)
from app.translator.scheduler import match_glossary_terms, scheduler

router = APIRouter(prefix="/api", tags=["translate"])


class EstimateReq(BaseModel):
    model_profile_id: str
    prompt_profile_id: str
    section_path: str | None = None
    reuse_policy: str = "skip_translated"  # skip_translated | reuse_exact_cache | force_retranslate
    reuse_cross_paper_cache: bool = True
    translation_mode: str = "batch"  # batch | large_batch | single


@router.post("/papers/{paper_id}/translate/estimate")
def estimate_translation(paper_id: str, req: EstimateReq) -> dict[str, Any]:
    with db_session() as conn:
        prompt = conn.execute("SELECT * FROM prompt_profiles WHERE id = ?", (req.prompt_profile_id,)).fetchone()
        if not prompt:
            raise HTTPException(status_code=404, detail="提示词配置不存在")

        ref_count = conn.execute(
            "SELECT COUNT(*) FROM blocks WHERE paper_id = ? AND zone = 'references' AND block_type = 'reference_item'",
            (paper_id,),
        ).fetchone()[0]

        if req.section_path:
            blocks = conn.execute(
                """
                SELECT * FROM blocks
                WHERE paper_id = ? AND auto_translate = 1
                  AND block_type NOT IN ('figure', 'table', 'formula', 'code', 'footnote', 'reference_item')
                  AND NOT (zone = 'front_matter' AND block_type != 'heading')
                  AND section_path LIKE ?
                ORDER BY order_index ASC
                """,
                (paper_id, f"{req.section_path}%"),
            ).fetchall()
        else:
            blocks = conn.execute(
                """
                SELECT * FROM blocks
                WHERE paper_id = ? AND auto_translate = 1
                  AND block_type NOT IN ('figure', 'table', 'formula', 'code', 'footnote', 'reference_item')
                  AND NOT (zone = 'front_matter' AND block_type != 'heading')
                ORDER BY order_index ASC
                """,
                (paper_id,),
            ).fetchall()

        glossary_rows = conn.execute(
            "SELECT source_term, target_term FROM glossary_terms WHERE enabled = 1 AND scope IN ('ai', ?)",
            (f"paper:{paper_id}",),
        ).fetchall()
        glossary_list = [dict(r) for r in glossary_rows]

        skipped_local = 0
        skipped_locked = 0
        reused_cache = 0
        pending_new = 0
        est_input_chars = 0

        for b in blocks:
            if req.reuse_policy == "skip_translated" and b["active_translation_id"]:
                skipped_local += 1
                continue
            if b["translation_locked"]:
                skipped_locked += 1
                continue

            if req.reuse_policy != "force_retranslate":
                _, g_hash = (
                    match_glossary_terms(b["content_raw"], glossary_list)
                    if prompt["use_glossary"]
                    else ([], "none")
                )
                ckey = compute_cache_key(
                    b["content_hash"], req.prompt_profile_id, prompt["version"], req.model_profile_id, g_hash
                )
                exact = conn.execute(
                    "SELECT 1 FROM translations WHERE block_id = ? AND cache_key = ?", (b["id"], ckey)
                ).fetchone()
                if exact:
                    reused_cache += 1
                    continue
                if req.reuse_cross_paper_cache:
                    cross = conn.execute(
                        "SELECT 1 FROM translations WHERE content_hash = ? AND block_id != ? LIMIT 1",
                        (b["content_hash"], b["id"]),
                    ).fetchone()
                    if cross:
                        reused_cache += 1
                        continue

            pending_new += 1
            est_input_chars += len(b["content_raw"]) + 450

    # Compute estimated API request count based on translation_mode
    pending_lengths: list[int] = []
    # Re-estimate pending lengths cleanly
    if pending_new > 0:
        avg_len = max(120, int((est_input_chars - pending_new * 450) / pending_new))
        pending_lengths = [avg_len] * pending_new

    if req.translation_mode == "single":
        est_requests = pending_new
    else:
        c_lim = 4800 if req.translation_mode == "large_batch" else 2400
        m_items = 15 if req.translation_mode == "large_batch" else 8
        est_requests = 0
        cur_c = 0
        cur_n = 0
        for ln in pending_lengths:
            if cur_n > 0 and (cur_c + ln > c_lim or cur_n >= m_items):
                est_requests += 1
                cur_c = 0
                cur_n = 0
            cur_c += ln
            cur_n += 1
        if cur_n > 0:
            est_requests += 1

    # Batch mode also saves repeated system prompt tokens!
    prompt_overhead = est_requests * 380
    raw_content_chars = max(0, est_input_chars - pending_new * 450)
    est_input_tokens = int((raw_content_chars + prompt_overhead) / 3.6) if pending_new > 0 else 0
    est_output_tokens = int(raw_content_chars / 3.6 * 0.85) if pending_new > 0 else 0

    return {
        "total_translatable": len(blocks),
        "skipped_local_count": skipped_local,
        "skipped_locked_count": skipped_locked,
        "reused_cache_count": reused_cache,
        "pending_new_count": pending_new,
        "skipped_reference_count": ref_count,
        "estimated_requests": est_requests,
        "estimated_input_tokens": est_input_tokens,
        "estimated_output_tokens": est_output_tokens,
    }


class StartTranslateReq(BaseModel):
    model_profile_id: str
    prompt_profile_id: str
    section_path: str | None = None
    reuse_policy: str = "skip_translated"
    reuse_cross_paper_cache: bool = True
    translation_mode: str = "batch"


@router.post("/papers/{paper_id}/translate/start")
async def start_translation(paper_id: str, req: StartTranslateReq) -> dict[str, Any]:
    with db_session() as conn:
        model = conn.execute("SELECT id FROM model_profiles WHERE id = ?", (req.model_profile_id,)).fetchone()
        if not model:
            raise HTTPException(status_code=400, detail="请先配置并选择一个有效的 API 模型")
        prompt = conn.execute("SELECT id FROM prompt_profiles WHERE id = ?", (req.prompt_profile_id,)).fetchone()
        if not prompt:
            raise HTTPException(status_code=400, detail="提示词配置不存在")

    return await scheduler.start_batch(
        paper_id=paper_id,
        model_profile_id=req.model_profile_id,
        prompt_profile_id=req.prompt_profile_id,
        section_path=req.section_path,
        reuse_policy=req.reuse_policy,
        reuse_cross_paper_cache=req.reuse_cross_paper_cache,
        translation_mode=req.translation_mode,
    )


class ViewportReq(BaseModel):
    block_ids: list[str]


@router.post("/papers/{paper_id}/translate/viewport")
def update_viewport(paper_id: str, req: ViewportReq) -> dict[str, Any]:
    scheduler.prioritize_viewport(paper_id, req.block_ids)
    return {"ok": True}


class ControlReq(BaseModel):
    action: str  # pause | resume | cancel


@router.post("/papers/{paper_id}/translate/control")
def control_translation(paper_id: str, req: ControlReq) -> dict[str, Any]:
    return scheduler.control_job(paper_id, req.action)


@router.get("/papers/{paper_id}/translate/status")
def get_translate_status(paper_id: str) -> dict[str, Any]:
    return scheduler.get_job_status(paper_id)


@router.get("/papers/{paper_id}/translate/stream")
async def stream_translation_events(paper_id: str) -> StreamingResponse:
    queue = scheduler.subscribe(paper_id)

    async def event_gen() -> AsyncIterator[str]:
        try:
            yield f"data: {json.dumps({'type': 'connected', 'status': scheduler.get_job_status(paper_id)}, ensure_ascii=False)}\n\n"
            while True:
                try:
                    ev = await asyncio.wait_for(queue.get(), timeout=20.0)
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            scheduler.unsubscribe(paper_id, queue)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class SingleBlockTranslateReq(BaseModel):
    model_profile_id: str
    prompt_profile_id: str
    force_retranslate: bool = True


@router.post("/blocks/{block_id}/translate")
async def translate_single_block(block_id: str, req: SingleBlockTranslateReq) -> dict[str, Any]:
    try:
        return await scheduler.translate_single_block(
            block_id=block_id,
            model_profile_id=req.model_profile_id,
            prompt_profile_id=req.prompt_profile_id,
            force_retranslate=req.force_retranslate,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


class ManualTranslationReq(BaseModel):
    translated_text: str
    lock: bool = True


@router.put("/blocks/{block_id}/translation")
def save_manual_translation(block_id: str, req: ManualTranslationReq) -> dict[str, Any]:
    with db_session() as conn:
        blk = conn.execute("SELECT * FROM blocks WHERE id = ?", (block_id,)).fetchone()
        if not blk:
            raise HTTPException(status_code=404, detail="段落不存在")
        saved = persist_translation(
            conn=conn,
            block=blk,
            translated_text=req.translated_text.strip(),
            prompt_profile_id="manual",
            prompt_name="人工精修",
            prompt_version=1,
            model_profile_id="manual",
            model_name="手动编辑",
            glossary_hash="manual",
            is_manual_edited=req.lock,
        )
        sync_paper_translations_json(conn, blk["paper_id"])
    return {"translation": saved}


@router.get("/blocks/{block_id}/translations")
def list_block_translations(block_id: str) -> dict[str, Any]:
    with db_session() as conn:
        blk = conn.execute("SELECT active_translation_id FROM blocks WHERE id = ?", (block_id,)).fetchone()
        if not blk:
            raise HTTPException(status_code=404, detail="段落不存在")
        rows = conn.execute(
            "SELECT * FROM translations WHERE block_id = ? ORDER BY created_at DESC",
            (block_id,),
        ).fetchall()
    return {
        "active_translation_id": blk["active_translation_id"],
        "versions": [dict(r) for r in rows],
    }


@router.post("/blocks/{block_id}/translations/{translation_id}/activate")
def activate_block_translation(block_id: str, translation_id: str) -> dict[str, Any]:
    with db_session() as conn:
        tr = conn.execute(
            "SELECT * FROM translations WHERE id = ? AND block_id = ?",
            (translation_id, block_id),
        ).fetchone()
        if not tr:
            raise HTTPException(status_code=404, detail="译文版本不存在")
        conn.execute(
            "UPDATE blocks SET active_translation_id = ? WHERE id = ?",
            (translation_id, block_id),
        )
        sync_paper_translations_json(conn, tr["paper_id"])
    return {"translation": dict(tr)}
