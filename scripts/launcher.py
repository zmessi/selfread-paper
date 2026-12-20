#!/usr/bin/env python3
"""Cross-platform launcher for SelfRead (Windows / macOS / Linux)."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

IS_WINDOWS = sys.platform == "win32"
ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(
    os.environ.get("SELFREAD_DATA_DIR")
    or os.environ.get("READPAPER_DATA_DIR")
    or (ROOT_DIR / "data")
).expanduser().resolve()
RUNTIME_FILE = DATA_DIR / "runtime.json"
LOG_DIR = DATA_DIR / "logs"
LOG_FILE = LOG_DIR / "app.log"
BACKEND_DIR = ROOT_DIR / "backend"
FRONTEND_DIR = ROOT_DIR / "frontend"
VENV_DIR = BACKEND_DIR / ".venv"
VENV_PY = VENV_DIR / ("Scripts/python.exe" if IS_WINDOWS else "bin/python")

# Always bypass system HTTP proxies when talking to 127.0.0.1
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def check_health(port: int, timeout: float = 1.5) -> bool:
    url = f"http://127.0.0.1:{port}/api/health"
    try:
        with _LOCAL_OPENER.open(url, timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def post_shutdown(port: int, timeout: float = 2.5) -> bool:
    url = f"http://127.0.0.1:{port}/api/system/shutdown"
    req = urllib.request.Request(url, data=b"", method="POST")
    try:
        with _LOCAL_OPENER.open(req, timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def read_runtime() -> dict:
    if not RUNTIME_FILE.exists():
        return {}
    try:
        return json.loads(RUNTIME_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def find_free_port(start: int = 8765, end: int = 8800) -> int:
    for port in range(start, end):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    return start


def open_browser(url: str, no_open: bool = False) -> None:
    if no_open or os.environ.get("SELFREAD_NO_OPEN") == "1" or os.environ.get("READPAPER_NO_OPEN") == "1":
        return
    try:
        webbrowser.open(url)
    except Exception:
        pass


def find_npm() -> str | None:
    if IS_WINDOWS:
        return shutil.which("npm.cmd") or shutil.which("npm")
    return shutil.which("npm")


def ensure_environment() -> None:
    LOG_DIR.mkdir(parents=True, exist_ok=True)

    if not VENV_PY.exists():
        print("首次运行：正在创建 Python 虚拟环境并安装后端依赖...")
        subprocess.run([sys.executable, "-m", "venv", str(VENV_DIR)], check=True)
        subprocess.run(
            [str(VENV_PY), "-m", "pip", "install", "-r", str(BACKEND_DIR / "requirements.txt")],
            check=True,
        )

    if not (FRONTEND_DIR / "dist").exists():
        npm_bin = find_npm()
        if not npm_bin:
            raise RuntimeError("未检测到 Node.js / npm，请先安装 Node.js (>=18) 后再运行。")
        print("首次运行：正在安装依赖并构建前端界面...")
        subprocess.run([npm_bin, "install"], cwd=str(FRONTEND_DIR), check=True)
        subprocess.run([npm_bin, "run", "build"], cwd=str(FRONTEND_DIR), check=True)


def run_dev() -> int:
    npm_bin = find_npm()
    if not npm_bin:
        print("未检测到 Node.js / npm，请先安装 Node.js (>=18)。", file=sys.stderr)
        return 1

    print("启动开发模式：后端 :8765 + 前端 Vite :5173")
    env = os.environ.copy()
    env["PYTHONPATH"] = str(BACKEND_DIR)
    env["SELFREAD_DATA_DIR"] = str(DATA_DIR)

    backend_proc = subprocess.Popen(
        [str(VENV_PY), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8765", "--reload"],
        cwd=str(ROOT_DIR),
        env=env,
    )
    try:
        return subprocess.call([npm_bin, "run", "dev"], cwd=str(FRONTEND_DIR))
    except KeyboardInterrupt:
        return 0
    finally:
        if backend_proc.poll() is None:
            backend_proc.terminate()
            try:
                backend_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                backend_proc.kill()


def start_server(dev: bool = False, no_open: bool = False) -> int:
    # 1. Single-instance check (skip for dev mode)
    if not dev:
        rt = read_runtime()
        existing_port = rt.get("port")
        if isinstance(existing_port, int) and check_health(existing_port):
            url = f"http://127.0.0.1:{existing_port}"
            print(f"SelfRead 已在运行中：{url}")
            open_browser(url, no_open=no_open)
            return 0

    # 2. Bootstrap venv & frontend build if needed
    ensure_environment()

    if dev:
        return run_dev()

    # 3. Launch background single-process server
    port = find_free_port()
    url = f"http://127.0.0.1:{port}"
    print(f"正在启动 SelfRead ({url})...")

    env = os.environ.copy()
    env["PYTHONPATH"] = str(BACKEND_DIR)
    env["SELFREAD_DATA_DIR"] = str(DATA_DIR)

    popen_kwargs: dict = {
        "cwd": str(ROOT_DIR),
        "env": env,
        "stdin": subprocess.DEVNULL,
    }
    if IS_WINDOWS:
        creationflags = (
            getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            | getattr(subprocess, "DETACHED_PROCESS", 0)
            | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )
        popen_kwargs["creationflags"] = creationflags
    else:
        popen_kwargs["start_new_session"] = True

    with LOG_FILE.open("ab") as log_fp:
        popen_kwargs["stdout"] = log_fp
        popen_kwargs["stderr"] = subprocess.STDOUT
        proc = subprocess.Popen(
            [str(VENV_PY), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
            **popen_kwargs,
        )

    # 4. Wait for health check
    ready = False
    for _ in range(100):
        if check_health(port):
            ready = True
            break
        if proc.poll() is not None:
            break
        time.sleep(0.25)

    if not ready:
        print(f"启动失败，请查看日志：{LOG_FILE}", file=sys.stderr)
        return 1

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    RUNTIME_FILE.write_text(
        json.dumps({"pid": proc.pid, "port": port, "started_at": time.time()}, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"SelfRead 启动成功：{url} (PID: {proc.pid})")
    open_browser(url, no_open=no_open)
    return 0


def stop_server() -> int:
    rt = read_runtime()
    if not rt:
        print("SelfRead 当前未在运行。")
        return 0

    port = rt.get("port")
    pid = rt.get("pid")

    if isinstance(port, int):
        post_shutdown(port)
        time.sleep(0.5)

    if isinstance(pid, int) and pid > 0:
        if IS_WINDOWS:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
        else:
            try:
                os.kill(pid, signal.SIGTERM)
            except OSError:
                pass

    if RUNTIME_FILE.exists():
        try:
            RUNTIME_FILE.unlink()
        except OSError:
            pass

    print("SelfRead 本地服务已安全关闭。")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="SelfRead cross-platform launcher")
    parser.add_argument("action", choices=["start", "stop"], nargs="?", default="start")
    parser.add_argument("--dev", action="store_true", help="Run in development mode (uvicorn --reload + Vite)")
    parser.add_argument("--no-open", action="store_true", help="Do not open browser automatically")
    args = parser.parse_args()

    try:
        if args.action == "stop":
            return stop_server()
        return start_server(dev=args.dev, no_open=args.no_open)
    except Exception as exc:
        print(f"执行失败：{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
