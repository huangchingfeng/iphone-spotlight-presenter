#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -x "./build/SpotlightOverlay" ]; then
  echo "尚未編譯 Mac 浮層，正在自動編譯..."
  bash ./build.sh
fi

exec node ./server.mjs --tunnel --open-pair
