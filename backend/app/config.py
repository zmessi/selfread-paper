from pathlib import Path
import os

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(
    os.environ.get("SELFREAD_DATA_DIR")
    or os.environ.get("READPAPER_DATA_DIR")
    or (PROJECT_ROOT / "data")
).expanduser().resolve()
PAPERS_DIR = DATA_DIR / "papers"
LOGS_DIR = DATA_DIR / "logs"
EXPORTS_DIR = DATA_DIR / "exports"
_DEFAULT_DB_PATH = DATA_DIR / "selfread.db"
_LEGACY_DB_PATH = DATA_DIR / "readpaper.db"
DB_PATH = _LEGACY_DB_PATH if (not _DEFAULT_DB_PATH.exists() and _LEGACY_DB_PATH.exists()) else _DEFAULT_DB_PATH
RUNTIME_FILE = DATA_DIR / "runtime.json"
WORKSPACE_STATE_FILE = DATA_DIR / "workspace_state.json"
FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"
SEEDS_DIR = Path(__file__).resolve().parent / "seeds"

APP_VERSION = "0.1.0"


def ensure_data_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PAPERS_DIR.mkdir(parents=True, exist_ok=True)
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
