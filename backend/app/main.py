from __future__ import annotations

import asyncio
import os
import signal
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import APP_VERSION, DATA_DIR, FRONTEND_DIST_DIR, RUNTIME_FILE, ensure_data_dirs
from app.db.session import init_db
from app.routers import papers, settings, translate
from app.translator.scheduler import scheduler


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    ensure_data_dirs()
    init_db()
    yield
    if RUNTIME_FILE.exists():
        try:
            RUNTIME_FILE.unlink()
        except Exception:
            pass


app = FastAPI(title="SelfRead Local API", version=APP_VERSION, lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(papers.router)
app.include_router(translate.router)
app.include_router(settings.router)


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    return {
        "status": "ok",
        "version": APP_VERSION,
        "data_dir": str(DATA_DIR),
        "active_translation_jobs": scheduler.has_active_jobs(),
    }


@app.post("/api/system/shutdown")
async def graceful_shutdown() -> dict[str, Any]:
    async def _terminate() -> None:
        await asyncio.sleep(0.35)
        if RUNTIME_FILE.exists():
            try:
                RUNTIME_FILE.unlink()
            except Exception:
                pass
        if sys.platform == "win32":
            sys.stdout.flush()
            sys.stderr.flush()
            os._exit(0)
        os.kill(os.getpid(), signal.SIGTERM)

    asyncio.create_task(_terminate())
    return {"shutting_down": True}


# Single-process static frontend hosting when frontend/dist exists
if FRONTEND_DIST_DIR.exists():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            from fastapi import HTTPException

            raise HTTPException(status_code=404, detail="Not Found")
        dist_root = FRONTEND_DIST_DIR.resolve()
        candidate = (dist_root / full_path).resolve()
        if full_path and candidate.exists() and candidate.is_file() and candidate.is_relative_to(dist_root):
            return FileResponse(str(candidate))
        return FileResponse(
            str(dist_root / "index.html"),
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )
