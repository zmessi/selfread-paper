from __future__ import annotations

import json
import time
from typing import Any, AsyncIterator

import httpx


def _normalize_base_url(base_url: str) -> str:
    return base_url.strip().rstrip("/")


def _build_headers(api_key: str, extra_headers_json: str = "{}") -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if api_key and api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"
    try:
        extra = json.loads(extra_headers_json or "{}")
        if isinstance(extra, dict):
            for k, v in extra.items():
                headers[str(k)] = str(v)
    except Exception:
        pass
    return headers


async def stream_openai_compat(
    base_url: str,
    api_key: str,
    model_name: str,
    messages: list[dict[str, str]],
    temperature: float = 0.2,
    max_tokens: int = 2048,
    extra_headers_json: str = "{}",
    timeout_s: float = 90.0,
) -> AsyncIterator[tuple[str, dict[str, int] | None]]:
    url = f"{_normalize_base_url(base_url)}/chat/completions"
    headers = _build_headers(api_key, extra_headers_json)
    payload: dict[str, Any] = {
        "model": model_name,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": True,
    }

    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_s, connect=15.0)) as client:
        async with client.stream("POST", url, headers=headers, json=payload) as resp:
            if resp.status_code >= 400:
                body = (await resp.aread()).decode("utf-8", errors="replace")
                raise RuntimeError(f"API 错误 (HTTP {resp.status_code}): {body[:300]}")

            usage: dict[str, int] | None = None
            async for raw_line in resp.aiter_lines():
                line = raw_line.strip()
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                if isinstance(chunk.get("usage"), dict):
                    usage = {
                        "prompt_tokens": int(chunk["usage"].get("prompt_tokens", 0)),
                        "completion_tokens": int(chunk["usage"].get("completion_tokens", 0)),
                    }
                choices = chunk.get("choices") or []
                if choices:
                    delta = choices[0].get("delta") or {}
                    content = delta.get("content")
                    if content:
                        yield content, None
            if usage:
                yield "", usage


async def test_model_connection(
    base_url: str,
    api_key: str,
    model_name: str,
    extra_headers_json: str = "{}",
) -> tuple[bool, int, str]:
    url = f"{_normalize_base_url(base_url)}/chat/completions"
    headers = _build_headers(api_key, extra_headers_json)
    payload = {
        "model": model_name,
        "messages": [{"role": "user", "content": "Reply with OK"}],
        "max_tokens": 8,
        "temperature": 0,
        "stream": False,
    }
    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0, connect=10.0)) as client:
            resp = await client.post(url, headers=headers, json=payload)
        latency_ms = int((time.perf_counter() - t0) * 1000)
        if resp.status_code >= 400:
            return False, latency_ms, f"HTTP {resp.status_code}: {resp.text[:240]}"
        return True, latency_ms, ""
    except Exception as exc:
        latency_ms = int((time.perf_counter() - t0) * 1000)
        return False, latency_ms, str(exc)


async def fetch_remote_models(
    base_url: str,
    api_key: str,
    extra_headers_json: str = "{}",
) -> list[str]:
    url = f"{_normalize_base_url(base_url)}/models"
    headers = _build_headers(api_key, extra_headers_json)
    async with httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=10.0)) as client:
        resp = await client.get(url, headers=headers)
    if resp.status_code >= 400:
        raise RuntimeError(f"拉取模型列表失败 (HTTP {resp.status_code}): {resp.text[:240]}")
    data = resp.json()
    items = data.get("data") if isinstance(data, dict) else data
    if not isinstance(items, list):
        return []
    models = sorted({str(item["id"]) for item in items if isinstance(item, dict) and item.get("id")})
    return models
