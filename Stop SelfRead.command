#!/usr/bin/env bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ -x "$SCRIPT_DIR/stop.sh" ]]; then
  PROJECT_ROOT="$SCRIPT_DIR"
else
  echo "找不到停止脚本：$SCRIPT_DIR/stop.sh（请保留本文件在项目根目录中运行）"
  read -r -p "按回车键关闭窗口..."
  exit 1
fi

exec "$PROJECT_ROOT/stop.sh"
