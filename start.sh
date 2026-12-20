#!/usr/bin/env bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${SELFREAD_DATA_DIR:-${READPAPER_DATA_DIR:-$ROOT_DIR/data}}"
RUNTIME_FILE="$DATA_DIR/runtime.json"
LOG_DIR="$DATA_DIR/logs"
LOG_FILE="$LOG_DIR/app.log"
VENV_PY="$ROOT_DIR/backend/.venv/bin/python"

mkdir -p "$LOG_DIR"

open_browser() {
  local url="$1"
  if [[ "${SELFREAD_NO_OPEN:-${READPAPER_NO_OPEN:-0}}" == "1" ]]; then
    return 0
  fi
  if [[ "$(uname -s)" == "Darwin" ]]; then
    if ! /usr/bin/open "$url" 2>/dev/null; then
      osascript -e "open location \"$url\"" 2>/dev/null || true
    fi
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 &
  fi
  sleep 0.3
}

check_health() {
  local port="$1"
  curl --noproxy '*' -sf --connect-timeout 1 --max-time 2 "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1
}

# 1. Single-instance check: if already running, just open browser immediately
if [[ -f "$RUNTIME_FILE" ]]; then
  PY_BIN="$VENV_PY"
  [[ -x "$PY_BIN" ]] || PY_BIN="python3"
  EXISTING_PORT="$("$PY_BIN" -c "import json; print(json.load(open('$RUNTIME_FILE')).get('port',''))" 2>/dev/null || true)"
  if [[ -n "$EXISTING_PORT" ]] && check_health "$EXISTING_PORT"; then
    echo "SelfRead 已在运行中：http://127.0.0.1:${EXISTING_PORT}"
    open_browser "http://127.0.0.1:${EXISTING_PORT}"
    exit 0
  fi
fi

# 2. First-run bootstrap if needed
if [[ ! -x "$VENV_PY" ]]; then
  echo "首次运行：正在创建 Python 虚拟环境并安装依赖..."
  python3 -m venv "$ROOT_DIR/backend/.venv"
  "$ROOT_DIR/backend/.venv/bin/pip" install -r "$ROOT_DIR/backend/requirements.txt"
fi

if [[ ! -d "$ROOT_DIR/frontend/dist" ]]; then
  echo "首次运行：正在构建前端界面..."
  npm --prefix "$ROOT_DIR/frontend" install
  npm --prefix "$ROOT_DIR/frontend" run build
fi

# 3. Dev mode option
if [[ "${1:-}" == "--dev" ]]; then
  echo "启动开发模式：后端 :8765 + 前端 Vite :5173"
  PYTHONPATH="$ROOT_DIR/backend" "$VENV_PY" -m uvicorn app.main:app --host 127.0.0.1 --port 8765 --reload &
  BACK_PID=$!
  trap "kill $BACK_PID 2>/dev/null || true" EXIT
  npm --prefix "$ROOT_DIR/frontend" run dev
  exit 0
fi

# 4. Find free port starting from 8765
PORT="$("$VENV_PY" - <<'PY'
import socket
for p in range(8765, 8800):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex(("127.0.0.1", p)) != 0:
            print(p)
            break
PY
)"
PORT="${PORT:-8765}"

# 5. Launch single-process backend + static frontend (detach stdin/stdout cleanly)
echo "正在启动 SelfRead (http://127.0.0.1:${PORT})..."
nohup env PYTHONPATH="$ROOT_DIR/backend" SELFREAD_DATA_DIR="$DATA_DIR" \
  "$VENV_PY" -m uvicorn app.main:app --host 127.0.0.1 --port "$PORT" \
  </dev/null >>"$LOG_FILE" 2>&1 &
SERVER_PID=$!

# 6. Wait for health check (up to 20s for cold starts; fail fast if process exits)
READY=0
for _ in $(seq 1 80); do
  if check_health "$PORT"; then
    READY=1
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
done

if [[ "$READY" != "1" ]]; then
  echo "启动失败，请查看日志：$LOG_FILE"
  if command -v osascript >/dev/null 2>&1; then
    osascript -e "display dialog \"SelfRead 启动失败，请查看日志：\n$LOG_FILE\" buttons {\"好的\"} default button 1 with icon stop" 2>/dev/null || true
  fi
  exit 1
fi

"$VENV_PY" -c "import json, time; json.dump({'pid': $SERVER_PID, 'port': $PORT, 'started_at': time.time()}, open('$RUNTIME_FILE', 'w'))"
echo "SelfRead 启动成功：http://127.0.0.1:${PORT} (PID: $SERVER_PID)"
open_browser "http://127.0.0.1:${PORT}"
