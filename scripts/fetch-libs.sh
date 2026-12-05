#!/usr/bin/env bash
# Copy the ffmpeg.wasm UMD runtime next to the demo page.
# The runtime spawns a Worker from a script URL resolved relative to ffmpeg.js,
# and browsers refuse cross-origin workers — so these three files must be
# same-origin with the page, not pulled from a CDN at runtime.
set -euo pipefail
DEST="${1:-example/vendor}"
FFMPEG_VERSION="${FFMPEG_JS_VERSION:-0.12.15}"
UTIL_VERSION="${FFMPEG_UTIL_VERSION:-0.12.2}"

mkdir -p "$DEST"
curl -fsSL -o "$DEST/ffmpeg.js"     "https://unpkg.com/@ffmpeg/ffmpeg@${FFMPEG_VERSION}/dist/umd/ffmpeg.js"
curl -fsSL -o "$DEST/814.ffmpeg.js" "https://unpkg.com/@ffmpeg/ffmpeg@${FFMPEG_VERSION}/dist/umd/814.ffmpeg.js"
curl -fsSL -o "$DEST/util.js"       "https://unpkg.com/@ffmpeg/util@${UTIL_VERSION}/dist/umd/index.js"
echo "✓ runtime in ${DEST} (same-origin required for the worker chunk)"
