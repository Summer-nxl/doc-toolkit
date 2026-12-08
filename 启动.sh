#!/usr/bin/env bash
# 水印工坊 · 本地服务（macOS / Linux）
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found. Install it from https://nodejs.org/ and try again."
  echo "You can still open index.html directly, but folder picking and PDF preview will be limited."
  exit 1
fi

echo "Watermark tool starting. Browser will open at http://127.0.0.1:8899/"
exec node server.js
