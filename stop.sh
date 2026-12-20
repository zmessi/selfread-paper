#!/usr/bin/env bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${SELFREAD_DATA_DIR:-${READPAPER_DATA_DIR:-$ROOT_DIR/data}}"
RUNTIME_FILE="$DATA_DIR/runtime.json"
VENV_PY="$ROOT_DIR/backend/.venv/bin/python"
PY_BIN="$VENV_PY"
[[ -x "$PY_BIN" ]] || PY_BIN="python3"

if [[ ! -f "$RUNTIME_FILE" ]]; then
  echo "SelfRead 当前未在运行。"
  exit 0
fi

PORT="$("$PY_BIN" -c "import json; print(json.load(open('$RUNTIME_FILE')).get('port',''))" 2>/dev/null || true)"
PID="$("$PY_BIN" -c "import json; print(json.load(open('$RUNTIME_FILE')).get('pid',''))" 2>/dev/null || true)"

if [[ -n "$PORT" ]]; then
  curl --noproxy '*' -sf --connect-timeout 1 --max-time 3 -X POST "http://127.0.0.1:${PORT}/api/system/shutdown" >/dev/null 2>&1 || true
  sleep 0.5
fi

if [[ -n "$PID" ]] && kill -0 "$PID" 2>/dev/null; then
  kill "$PID" 2>/dev/null || true
fi

rm -f "$RUNTIME_FILE"
echo "SelfRead 本地服务已安全关闭。"
