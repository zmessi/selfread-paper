#!/usr/bin/env bash
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ -x "$SCRIPT_DIR/start.sh" ]]; then
  PROJECT_ROOT="$SCRIPT_DIR"
else
  echo "找不到启动脚本：$SCRIPT_DIR/start.sh（请保留本文件在项目根目录中运行）"
  read -r -p "按回车键关闭窗口..."
  exit 1
fi

"$PROJECT_ROOT/start.sh"
STATUS=$?
if [[ $STATUS -ne 0 ]]; then
  echo ""
  echo "启动失败 (退出码: $STATUS)。请检查上方输出或 data/logs/app.log。"
  read -r -p "按回车键关闭窗口..."
  exit $STATUS
fi
