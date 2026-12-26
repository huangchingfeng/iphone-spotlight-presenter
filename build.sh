#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC="$SCRIPT_DIR/mac/SpotlightOverlay.swift"
OUT_DIR="$SCRIPT_DIR/build"
OUT="$OUT_DIR/SpotlightOverlay"
TMP_OUT="$OUT_DIR/SpotlightOverlay.tmp"

if ! command -v swiftc >/dev/null 2>&1; then
  echo "❌ 找不到 swiftc，請先在終端機執行：xcode-select --install"
  exit 1
fi

ARCH="$(uname -m)"
if [ "$ARCH" != "arm64" ] && [ "$ARCH" != "x86_64" ]; then
  echo "⚠️ 偵測到非預期架構 ($ARCH)，嘗試使用 arm64"
  ARCH="arm64"
fi

mkdir -p "$OUT_DIR"

echo "🔨 編譯 Mac 原生浮層程式 (${ARCH}-apple-macos14.0)..."
swiftc \
  -O \
  -target "${ARCH}-apple-macos14.0" \
  -framework Cocoa \
  -framework CoreGraphics \
  -framework ApplicationServices \
  -framework ScreenCaptureKit \
  "$SRC" \
  -o "$TMP_OUT"

chmod +x "$TMP_OUT"
mv -f "$TMP_OUT" "$OUT"
echo "✅ 編譯完成：$OUT"

echo "🧪 執行自我測試..."
"$OUT" --self-test
