#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$HOME/Applications/SelfRead.app"

mkdir -p "$HOME/Applications"
rm -rf "$APP_DIR"

# Use native macOS osacompile so Finder/Dock/Spotlight properly handle macOS permissions & GUI feedback
osacompile -o "$APP_DIR" <<EOF
on run
    try
        set outText to do shell script "export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin; bash '${ROOT_DIR}/start.sh' 2>&1"
    on error errMsg
        display dialog "SelfRead 启动遇到问题：" & return & return & errMsg buttons {"好的"} default button 1 with icon stop
    end try
end run
EOF

echo "已生成原生 macOS 应用：$APP_DIR"
echo "首次点击时若 macOS 询问是否允许访问「文稿 (Documents)」文件夹，请点击「允许」。"
echo "您现在可以通过 Spotlight 搜索 'SelfRead' 启动，或将其拖入 Dock 栏一键打开。"
