from __future__ import annotations

import asyncio
import hashlib
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any, AsyncIterator

from app.db.session import db_session
from app.translator.cache_guard import (
    lookup_local_or_cache,
    persist_translation,
    sync_paper_translations_json,
)
from app.translator.protector import protect_inline_elements, verify_and_restore
from app.translator.providers import stream_openai_compat


def match_glossary_terms(text: str, terms: list[dict[str, str]]) -> tuple[list[dict[str, str]], str]:
    matched: list[dict[str, str]] = []
    lower_text = text.lower()
    for t in terms:
        src = t["source_term"]
        if not src:
            continue
        if re.search(r"\b" + re.escape(src.lower()) + r"\b", lower_text):
            matched.append(t)
    matched.sort(key=lambda x: x["source_term"].lower())
    g_raw = "|".join(f"{m['source_term']}={m['target_term']}" for m in matched)
    g_hash = hashlib.sha256(g_raw.encode("utf-8")).hexdigest()[:12]
    return matched, g_hash


def build_messages(
    paper_title: str,
    section_heading: str,
    protected_text: str,
    prompt_row: dict[str, Any],
    matched_terms: list[dict[str, str]],
    prev_source: str,
    prev_translation: str,
) -> list[dict[str, str]]:
    glossary_section = ""
    if prompt_row["use_glossary"] and matched_terms:
        lines = [f"- {m['source_term']} -> {m['target_term']}" for m in matched_terms[:25]]
        glossary_section = "<glossary>\n" + "\n".join(lines) + "\n</glossary>\n"

    context_section = ""
    if prompt_row["use_context_window"] and prev_source:
        ctx_src = prev_source[:450]
        ctx_tr = prev_translation[:450] if prev_translation else ""
        context_section = (
            "<previous_context_readonly>\n"
            f"前文原文: {ctx_src}\n"
            + (f"前文译文: {ctx_tr}\n" if ctx_tr else "")
            + "</previous_context_readonly>\n"
        )

    user_content = prompt_row["user_prompt_template"].format(
        paper_title=paper_title,
        section_heading=section_heading or "正文",
        glossary_section=glossary_section,
        context_section=context_section,
        target_text=protected_text,
    )
    return [
        {"role": "system", "content": prompt_row["system_prompt"]},
        {"role": "user", "content": user_content},
    ]


@dataclass
class PaperJob:
    paper_id: str
    model_profile_id: str
    prompt_profile_id: str
    reuse_policy: str
    reuse_cross_paper_cache: bool
    block_ids: list[str]
    translation_mode: str = "batch"  # batch | large_batch | single
    viewport_priority: list[str] = field(default_factory=list)
    paused: bool = False
    cancelled: bool = False
    task: asyncio.Task[None] | None = None
    total: int = 0
    completed: int = 0
    reused: int = 0
    errors: int = 0


class TranslationScheduler:
    def __init__(self) -> None:
        self._jobs: dict[str, PaperJob] = {}
        self._in_flight: set[str] = set()
        self._subscribers: dict[str, list[asyncio.Queue[dict[str, Any]]]] = {}

    def subscribe(self, paper_id: str) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._subscribers.setdefault(paper_id, []).append(q)
        return q

    def unsubscribe(self, paper_id: str, q: asyncio.Queue[dict[str, Any]]) -> None:
        subs = self._subscribers.get(paper_id, [])
        if q in subs:
            subs.remove(q)

    async def _publish(self, paper_id: str, event: dict[str, Any]) -> None:
        for q in list(self._subscribers.get(paper_id, [])):
            await q.put(event)

    def get_job_status(self, paper_id: str) -> dict[str, Any]:
        job = self._jobs.get(paper_id)
        if not job:
            return {"active": False, "paused": False, "total": 0, "completed": 0, "reused": 0, "errors": 0}
        return {
            "active": job.task is not None and not job.task.done(),
            "paused": job.paused,
            "total": job.total,
            "completed": job.completed,
            "reused": job.reused,
            "errors": job.errors,
        }

    def has_active_jobs(self) -> int:
        return sum(1 for j in self._jobs.values() if j.task and not j.task.done())

    def prioritize_viewport(self, paper_id: str, visible_block_ids: list[str]) -> None:
        job = self._jobs.get(paper_id)
        if job:
            job.viewport_priority = list(visible_block_ids)

    def control_job(self, paper_id: str, action: str) -> dict[str, Any]:
        job = self._jobs.get(paper_id)
        if not job:
            return {"ok": False, "message": "当前没有运行中的翻译任务"}
        if action == "pause":
            job.paused = True
        elif action == "resume":
            job.paused = False
        elif action == "cancel":
            job.cancelled = True
            if job.task and not job.task.done():
                job.task.cancel()
        return {"ok": True, "status": self.get_job_status(paper_id)}

    async def start_batch(
        self,
        paper_id: str,
        model_profile_id: str,
        prompt_profile_id: str,
        section_path: str | None = None,
        reuse_policy: str = "skip_translated",
        reuse_cross_paper_cache: bool = True,
        translation_mode: str = "batch",
    ) -> dict[str, Any]:
        # Cancel existing job for this paper if any
        existing = self._jobs.get(paper_id)
        if existing and existing.task and not existing.task.done():
            existing.cancelled = True
            existing.task.cancel()

        with db_session() as conn:
            if section_path:
                rows = conn.execute(
                    """
                    SELECT id FROM blocks
                    WHERE paper_id = ? AND auto_translate = 1
                      AND block_type NOT IN ('figure', 'table', 'formula', 'code', 'footnote', 'reference_item')
                      AND NOT (zone = 'front_matter' AND block_type != 'heading')
                      AND section_path LIKE ?
                    ORDER BY order_index ASC
                    """,
                    (paper_id, f"{section_path}%"),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT id FROM blocks
                    WHERE paper_id = ? AND auto_translate = 1
                      AND block_type NOT IN ('figure', 'table', 'formula', 'code', 'footnote', 'reference_item')
                      AND NOT (zone = 'front_matter' AND block_type != 'heading')
                    ORDER BY order_index ASC
                    """,
                    (paper_id,),
                ).fetchall()
            block_ids = [r["id"] for r in rows]

        job = PaperJob(
            paper_id=paper_id,
            model_profile_id=model_profile_id,
            prompt_profile_id=prompt_profile_id,
            reuse_policy=reuse_policy,
            reuse_cross_paper_cache=reuse_cross_paper_cache,
            block_ids=block_ids,
            translation_mode=translation_mode,
            total=len(block_ids),
        )
        self._jobs[paper_id] = job
        if translation_mode in ("batch", "large_batch"):
            job.task = asyncio.create_task(self._run_grouped_job(job))
        else:
            job.task = asyncio.create_task(self._run_job(job))
        return {"started": True, "total_blocks": len(block_ids), "translation_mode": translation_mode}

    async def translate_single_block(
        self,
        block_id: str,
        model_profile_id: str,
        prompt_profile_id: str,
        force_retranslate: bool = True,
    ) -> dict[str, Any]:
        """P0 immediate translation for a single block (including manual ref item translate)."""
        if block_id in self._in_flight:
            return {"status": "in_flight"}

        with db_session() as conn:
            blk = conn.execute("SELECT * FROM blocks WHERE id = ?", (block_id,)).fetchone()
            if not blk:
                raise ValueError("段落不存在")
            paper_id = blk["paper_id"]

        policy = "force_retranslate" if force_retranslate else "reuse_exact_cache"
        result = await self._process_block(
            paper_id=paper_id,
            block_id=block_id,
            model_profile_id=model_profile_id,
            prompt_profile_id=prompt_profile_id,
            reuse_policy=policy,
            reuse_cross_paper_cache=not force_retranslate,
        )
        with db_session() as conn:
            sync_paper_translations_json(conn, paper_id)
        return result

    async def _run_job(self, job: PaperJob) -> None:
        with db_session() as conn:
            mp = conn.execute("SELECT * FROM model_profiles WHERE id = ?", (job.model_profile_id,)).fetchone()
            concurrency = max(1, min(int(mp["max_concurrency"]) if mp else 3, 10))

        pending = list(job.block_ids)
        sem = asyncio.Semaphore(concurrency)

        await self._publish(
            job.paper_id,
            {"type": "job_started", "total": job.total, "completed": 0, "reused": 0},
        )

        async def worker(bid: str) -> None:
            async with sem:
                while job.paused and not job.cancelled:
                    await asyncio.sleep(0.3)
                if job.cancelled:
                    return
                res = await self._process_block(
                    paper_id=job.paper_id,
                    block_id=bid,
                    model_profile_id=job.model_profile_id,
                    prompt_profile_id=job.prompt_profile_id,
                    reuse_policy=job.reuse_policy,
                    reuse_cross_paper_cache=job.reuse_cross_paper_cache,
                )
                job.completed += 1
                if res.get("reused"):
                    job.reused += 1
                if res.get("error"):
                    job.errors += 1
                await self._publish(
                    job.paper_id,
                    {
                        "type": "job_progress",
                        "total": job.total,
                        "completed": job.completed,
                        "reused": job.reused,
                        "errors": job.errors,
                    },
                )

        active_tasks: set[asyncio.Task[None]] = set()
        try:
            while pending and not job.cancelled:
                while job.paused and not job.cancelled:
                    await asyncio.sleep(0.3)
                if job.cancelled:
                    break

                # Pick viewport-prioritized block first if present in pending
                next_bid = None
                for vbid in job.viewport_priority:
                    if vbid in pending:
                        next_bid = vbid
                        pending.remove(vbid)
                        break
                if next_bid is None:
                    next_bid = pending.pop(0)

                t = asyncio.create_task(worker(next_bid))
                active_tasks.add(t)
                t.add_done_callback(active_tasks.discard)

                # Throttle spawning slightly so viewport updates take effect smoothly
                while len(active_tasks) >= concurrency * 2 and not job.cancelled:
                    await asyncio.sleep(0.08)

            if active_tasks:
                await asyncio.gather(*active_tasks, return_exceptions=True)
        finally:
            with db_session() as conn:
                sync_paper_translations_json(conn, job.paper_id)
            await self._publish(
                job.paper_id,
                {
                    "type": "job_finished",
                    "cancelled": job.cancelled,
                    "total": job.total,
                    "completed": job.completed,
                    "reused": job.reused,
                    "errors": job.errors,
                },
            )

    async def _run_grouped_job(self, job: PaperJob) -> None:
        """Pack multiple untranslated paragraphs into a single LLM request to minimize RPM pressure."""
        char_limit = 4800 if job.translation_mode == "large_batch" else 2400
        max_items = 15 if job.translation_mode == "large_batch" else 8

        await self._publish(
            job.paper_id,
            {"type": "job_started", "total": job.total, "completed": 0, "reused": 0},
        )

        try:
            # Step 1: Filter out locally cached / skipped blocks first (0 Token!)
            to_translate: list[tuple[str, str, str]] = []  # (block_id, source_text, glossary_hash)

            with db_session() as conn:
                prompt = conn.execute(
                    "SELECT * FROM prompt_profiles WHERE id = ?", (job.prompt_profile_id,)
                ).fetchone()
                model = conn.execute(
                    "SELECT * FROM model_profiles WHERE id = ?", (job.model_profile_id,)
                ).fetchone()
                paper = conn.execute("SELECT * FROM papers WHERE id = ?", (job.paper_id,)).fetchone()
                if not prompt or not model or not paper:
                    return

                glossary_rows = conn.execute(
                    "SELECT source_term, target_term FROM glossary_terms WHERE enabled = 1 AND scope IN ('ai', ?)",
                    (f"paper:{job.paper_id}",),
                ).fetchall()
                glossary_list = [dict(r) for r in glossary_rows]
                prompt_dict = dict(prompt)
                model_dict = dict(model)
                paper_title = paper["title"]

                for bid in job.block_ids:
                    if job.cancelled:
                        break
                    blk = conn.execute("SELECT * FROM blocks WHERE id = ?", (bid,)).fetchone()
                    if not blk:
                        continue
                    meta = json.loads(blk["meta_json"] or "{}")
                    src_text = meta.get("caption_raw", blk["content_raw"]) if blk["block_type"] == "table" else blk["content_raw"]
                    if not src_text.strip():
                        job.completed += 1
                        job.reused += 1
                        continue

                    _, g_hash = (
                        match_glossary_terms(src_text, glossary_list)
                        if prompt_dict["use_glossary"]
                        else ([], "none")
                    )
                    reason, cached_tr = lookup_local_or_cache(
                        conn=conn,
                        block=blk,
                        model_profile_id=job.model_profile_id,
                        prompt_profile_id=job.prompt_profile_id,
                        prompt_version=prompt_dict["version"],
                        glossary_hash=g_hash,
                        reuse_policy=job.reuse_policy,
                        reuse_cross_paper_cache=job.reuse_cross_paper_cache,
                    )
                    if reason and cached_tr:
                        job.completed += 1
                        job.reused += 1
                        await self._publish(
                            job.paper_id,
                            {"type": "block_reused", "block_id": bid, "reason": reason, "translation": cached_tr},
                        )
                    else:
                        to_translate.append((bid, src_text, g_hash))

            await self._publish(
                job.paper_id,
                {
                    "type": "job_progress",
                    "total": job.total,
                    "completed": job.completed,
                    "reused": job.reused,
                    "errors": job.errors,
                },
            )

            # Step 2: Partition remaining untranslated blocks into grouped chunks
            chunks: list[list[tuple[str, str, str]]] = []
            cur_chunk: list[tuple[str, str, str]] = []
            cur_chars = 0
            for item in to_translate:
                item_len = len(item[1])
                if cur_chunk and (cur_chars + item_len > char_limit or len(cur_chunk) >= max_items):
                    chunks.append(cur_chunk)
                    cur_chunk = []
                    cur_chars = 0
                cur_chunk.append(item)
                cur_chars += item_len
            if cur_chunk:
                chunks.append(cur_chunk)

            # Step 3: Process chunks sequentially (1 request at a time = zero concurrency pressure!)
            for chunk in chunks:
                while job.paused and not job.cancelled:
                    await asyncio.sleep(0.3)
                if job.cancelled:
                    break
                await self._process_grouped_chunk(
                    job=job,
                    chunk=chunk,
                    paper_title=paper_title,
                    prompt_dict=prompt_dict,
                    model_dict=model_dict,
                    glossary_list=glossary_list,
                )
        finally:
            with db_session() as conn:
                sync_paper_translations_json(conn, job.paper_id)
            await self._publish(
                job.paper_id,
                {
                    "type": "job_finished",
                    "cancelled": job.cancelled,
                    "total": job.total,
                    "completed": job.completed,
                    "reused": job.reused,
                    "errors": job.errors,
                },
            )

    async def _process_grouped_chunk(
        self,
        job: PaperJob,
        chunk: list[tuple[str, str, str]],
        paper_title: str,
        prompt_dict: dict[str, Any],
        model_dict: dict[str, Any],
        glossary_list: list[dict[str, str]],
    ) -> None:
        """Send a single grouped API request using <p id="k">...</p> tags and save each block live as it closes."""
        if len(chunk) == 1:
            bid = chunk[0][0]
            res = await self._process_block(
                paper_id=job.paper_id,
                block_id=bid,
                model_profile_id=job.model_profile_id,
                prompt_profile_id=job.prompt_profile_id,
                reuse_policy=job.reuse_policy,
                reuse_cross_paper_cache=job.reuse_cross_paper_cache,
            )
            job.completed += 1
            if res.get("error"):
                job.errors += 1
            await self._publish(
                job.paper_id,
                {"type": "job_progress", "total": job.total, "completed": job.completed, "reused": job.reused, "errors": job.errors},
            )
            return

        # Lock all blocks in this chunk
        chunk_ids = [c[0] for c in chunk]
        for bid in chunk_ids:
            self._in_flight.add(bid)

        validated_results: dict[int, tuple[str, str, str, int]] = {}  # idx -> (bid, restored_text, g_hash, latency_ms)
        batch_valid = False

        try:
            protected_items: dict[int, tuple[str, str, dict[str, str], str]] = {}  # idx -> (bid, src_text, pmap, g_hash)
            xml_parts: list[str] = []
            combined_src_for_glossary: list[str] = []

            for idx, (bid, src_text, g_hash) in enumerate(chunk, start=1):
                prot, pmap = protect_inline_elements(src_text)
                protected_items[idx] = (bid, src_text, pmap, g_hash)
                xml_parts.append(f'<p id="SEG_{idx}">{prot}</p>')
                combined_src_for_glossary.append(src_text)
                await self._publish(job.paper_id, {"type": "block_started", "block_id": bid})

            matched_terms, _ = (
                match_glossary_terms("\n".join(combined_src_for_glossary), glossary_list)
                if prompt_dict["use_glossary"]
                else ([], "none")
            )
            glossary_block = ""
            if matched_terms:
                glossary_block = (
                    "<glossary>\n"
                    + "\n".join(f"- {m['source_term']} -> {m['target_term']}" for m in matched_terms[:35])
                    + "\n</glossary>\n"
                )

            batch_system = (
                prompt_dict["system_prompt"]
                + "\n\n【严格一对一批量翻译协议】\n"
                f"用户本次共提供 {len(chunk)} 个段落，分别用 <p id=\"SEG_1\">...</p> 到 <p id=\"SEG_{len(chunk)}\">...</p> 包裹。\n"
                "你必须严格按相同序号逐一翻译所有段落（包括简短的章节标题，绝对不可跳过任何编号！），"
                f"输出完整的 {len(chunk)} 个 <p id=\"SEG_k\">中文译文</p> 标签。\n"
                "严禁合并、拆分、错位或遗漏任何编号；严禁输出标签之外的任何多余说明。"
            )
            batch_user = (
                f"<paper_info>\n标题: {paper_title}\n</paper_info>\n"
                f"{glossary_block}"
                "<paragraphs>\n"
                + "\n".join(xml_parts)
                + "\n</paragraphs>"
            )
            messages = [
                {"role": "system", "content": batch_system},
                {"role": "user", "content": batch_user},
            ]

            t0 = time.perf_counter()
            buffer_parts: list[str] = []
            batch_max_tokens = max(int(model_dict["max_tokens"]), 4096)

            async for delta, _usage in stream_openai_compat(
                base_url=model_dict["base_url"],
                api_key=model_dict["api_key_secret"],
                model_name=model_dict["model_name"],
                messages=messages,
                temperature=float(model_dict["temperature"]),
                max_tokens=batch_max_tokens,
                extra_headers_json=model_dict["extra_headers_json"],
                timeout_s=180.0,
            ):
                if job.cancelled:
                    break
                if delta:
                    buffer_parts.append(delta)

            if not job.cancelled:
                full_output = "".join(buffer_parts)
                latency_ms = int((time.perf_counter() - t0) * 1000)
                tag_re = re.compile(r'<p\s+id=["\']?(?:SEG_)?(\d+)["\']?\s*>([\s\S]*?)</p>', re.IGNORECASE)
                parsed_map: dict[int, str] = {}
                for m in tag_re.finditer(full_output):
                    idx = int(m.group(1))
                    if idx in protected_items and idx not in parsed_map:
                        parsed_map[idx] = m.group(2).strip()

                # Rule A: Strict count & exact ID set match (prevents off-by-one shifting!)
                if len(parsed_map) == len(protected_items):
                    all_sane = True
                    temp_results: dict[int, tuple[str, str, str, int]] = {}
                    foreign_ph_re = re.compile(r"\[\[(?:MATH|CODE)_\d+\]\]")

                    # Rule B: Per-item placeholder & length-ratio sanity validation
                    for idx, (bid, src_text, pmap, g_hash) in protected_items.items():
                        raw_tr = parsed_map.get(idx, "")
                        restored, missing = verify_and_restore(raw_tr, pmap)
                        # Check 1: missing own placeholder or foreign placeholder leaked from another paragraph
                        if missing or foreign_ph_re.search(restored):
                            all_sane = False
                            break
                        # Check 2: length ratio sanity (catches heading<->paragraph misalignment immediately)
                        src_len = max(1, len(src_text.strip()))
                        tr_len = len(restored.strip())
                        if tr_len == 0:
                            all_sane = False
                            break
                        if src_len < 80 and tr_len > max(110, int(src_len * 2.4)):
                            all_sane = False
                            break
                        if src_len >= 160 and (tr_len < int(src_len * 0.12) or tr_len > int(src_len * 1.6)):
                            all_sane = False
                            break
                        temp_results[idx] = (bid, restored, g_hash, latency_ms)

                    if all_sane:
                        validated_results = temp_results
                        batch_valid = True

                # Only persist to DB AFTER the entire batch passes strict alignment validation!
                if batch_valid:
                    with db_session() as conn:
                        for idx in sorted(validated_results.keys()):
                            bid, restored, g_hash, lat = validated_results[idx]
                            blk_row = conn.execute("SELECT * FROM blocks WHERE id = ?", (bid,)).fetchone()
                            saved = persist_translation(
                                conn=conn,
                                block=blk_row,
                                translated_text=restored,
                                prompt_profile_id=job.prompt_profile_id,
                                prompt_name=prompt_dict["name"],
                                prompt_version=prompt_dict["version"],
                                model_profile_id=job.model_profile_id,
                                model_name=model_dict["name"],
                                glossary_hash=g_hash,
                                latency_ms=lat,
                            )
                            job.completed += 1
                            await self._publish(job.paper_id, {"type": "block_completed", "block_id": bid, "translation": saved})
                    await self._publish(
                        job.paper_id,
                        {"type": "job_progress", "total": job.total, "completed": job.completed, "reused": job.reused, "errors": job.errors},
                    )
        except Exception as exc:
            err_msg = str(exc)
            await self._publish(
                job.paper_id,
                {"type": "block_error", "block_id": chunk_ids[0], "error": f"批量请求出错，自动降级逐段补译: {err_msg}"},
            )
        finally:
            for bid in chunk_ids:
                self._in_flight.discard(bid)

        # Fallback: if batch failed strict alignment check or errored, translate sequentially (zero concurrency spike!)
        if not batch_valid and not job.cancelled:
            for bid in chunk_ids:
                while job.paused and not job.cancelled:
                    await asyncio.sleep(0.3)
                if job.cancelled:
                    break
                res = await self._process_block(
                    paper_id=job.paper_id,
                    block_id=bid,
                    model_profile_id=job.model_profile_id,
                    prompt_profile_id=job.prompt_profile_id,
                    reuse_policy=job.reuse_policy,
                    reuse_cross_paper_cache=job.reuse_cross_paper_cache,
                )
                job.completed += 1
                if res.get("error"):
                    job.errors += 1
                await self._publish(
                    job.paper_id,
                    {"type": "job_progress", "total": job.total, "completed": job.completed, "reused": job.reused, "errors": job.errors},
                )

    async def _process_block(
        self,
        paper_id: str,
        block_id: str,
        model_profile_id: str,
        prompt_profile_id: str,
        reuse_policy: str,
        reuse_cross_paper_cache: bool,
    ) -> dict[str, Any]:
        # Guard 1: In-flight deduplication lock
        if block_id in self._in_flight:
            return {"status": "in_flight"}
        self._in_flight.add(block_id)

        try:
            with db_session() as conn:
                blk = conn.execute("SELECT * FROM blocks WHERE id = ?", (block_id,)).fetchone()
                paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
                model = conn.execute("SELECT * FROM model_profiles WHERE id = ?", (model_profile_id,)).fetchone()
                prompt = conn.execute("SELECT * FROM prompt_profiles WHERE id = ?", (prompt_profile_id,)).fetchone()
                if not blk or not paper or not model or not prompt:
                    return {"error": "缺少段落、模型或提示词配置"}

                # Determine source text (table uses caption_raw if present)
                meta = json.loads(blk["meta_json"] or "{}")
                source_text = meta.get("caption_raw", blk["content_raw"]) if blk["block_type"] == "table" else blk["content_raw"]
                if not source_text.strip():
                    return {"reused": True}

                glossary_rows = conn.execute(
                    "SELECT source_term, target_term FROM glossary_terms WHERE enabled = 1 AND scope IN ('ai', ?)",
                    (f"paper:{paper_id}",),
                ).fetchall()
                matched_terms, glossary_hash = (
                    match_glossary_terms(source_text, [dict(r) for r in glossary_rows])
                    if prompt["use_glossary"]
                    else ([], "none")
                )

                # Guards 2, 3, 4a, 4b: Check local persistence & cache before calling API
                reason, cached_tr = lookup_local_or_cache(
                    conn=conn,
                    block=blk,
                    model_profile_id=model_profile_id,
                    prompt_profile_id=prompt_profile_id,
                    prompt_version=prompt["version"],
                    glossary_hash=glossary_hash,
                    reuse_policy=reuse_policy,
                    reuse_cross_paper_cache=reuse_cross_paper_cache,
                )
                if reason and cached_tr:
                    await self._publish(
                        paper_id,
                        {
                            "type": "block_reused",
                            "block_id": block_id,
                            "reason": reason,
                            "translation": cached_tr,
                        },
                    )
                    return {"reused": True, "reason": reason, "translation": cached_tr}

                # Fetch previous paragraph for sliding context window
                prev_row = conn.execute(
                    """
                    SELECT b.content_raw, t.translated_text
                    FROM blocks b
                    LEFT JOIN translations t ON b.active_translation_id = t.id
                    WHERE b.paper_id = ? AND b.order_index < ? AND b.block_type = 'paragraph'
                    ORDER BY b.order_index DESC LIMIT 1
                    """,
                    (paper_id, blk["order_index"]),
                ).fetchone()
                prev_src = prev_row["content_raw"] if prev_row else ""
                prev_tr = (prev_row["translated_text"] or "") if prev_row else ""

                model_dict = dict(model)
                prompt_dict = dict(prompt)
                paper_title = paper["title"]
                section_path = blk["section_path"]

            # Protect inline formulas & code
            protected_text, placeholder_map = protect_inline_elements(source_text)
            messages = build_messages(
                paper_title=paper_title,
                section_heading=section_path,
                protected_text=protected_text,
                prompt_row=prompt_dict,
                matched_terms=matched_terms,
                prev_source=prev_src,
                prev_translation=prev_tr,
            )

            await self._publish(paper_id, {"type": "block_started", "block_id": block_id})

            t0 = time.perf_counter()
            acc: list[str] = []
            usage = {"prompt_tokens": 0, "completion_tokens": 0}

            async for delta, final_usage in stream_openai_compat(
                base_url=model_dict["base_url"],
                api_key=model_dict["api_key_secret"],
                model_name=model_dict["model_name"],
                messages=messages,
                temperature=float(model_dict["temperature"]),
                max_tokens=int(model_dict["max_tokens"]),
                extra_headers_json=model_dict["extra_headers_json"],
            ):
                if delta:
                    acc.append(delta)
                    await self._publish(
                        paper_id,
                        {"type": "block_delta", "block_id": block_id, "delta": delta},
                    )
                if final_usage:
                    usage = final_usage

            latency_ms = int((time.perf_counter() - t0) * 1000)
            raw_translated = "".join(acc).strip()
            restored_text, _missing = verify_and_restore(raw_translated, placeholder_map)

            with db_session() as conn:
                blk_fresh = conn.execute("SELECT * FROM blocks WHERE id = ?", (block_id,)).fetchone()
                saved = persist_translation(
                    conn=conn,
                    block=blk_fresh,
                    translated_text=restored_text,
                    prompt_profile_id=prompt_profile_id,
                    prompt_name=prompt_dict["name"],
                    prompt_version=prompt_dict["version"],
                    model_profile_id=model_profile_id,
                    model_name=model_dict["name"],
                    glossary_hash=glossary_hash,
                    prompt_tokens=usage["prompt_tokens"],
                    completion_tokens=usage["completion_tokens"],
                    latency_ms=latency_ms,
                )

            await self._publish(
                paper_id,
                {"type": "block_completed", "block_id": block_id, "translation": saved},
            )
            return {"reused": False, "translation": saved}
        except Exception as exc:
            err_msg = str(exc)
            await self._publish(
                paper_id,
                {"type": "block_error", "block_id": block_id, "error": err_msg},
            )
            return {"error": err_msg}
        finally:
            self._in_flight.discard(block_id)


scheduler = TranslationScheduler()
