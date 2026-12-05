#!/usr/bin/env bash
# Download @ffmpeg/core (UMD), gzip the wasm, and report whether it still fits
# under Cloudflare Pages' 25 MiB per-file cap.
set -euo pipefail

VERSION="${FFMPEG_CORE_VERSION:-0.12.6}"
DEST="${1:-public/ffmpeg}"
LIMIT=$((25 * 1024 * 1024))

mkdir -p "$DEST"
BASE="https://unpkg.com/@ffmpeg/core@${VERSION}/dist/umd"

echo "→ fetching core ${VERSION} into ${DEST}"
curl -fsSL -o "$DEST/ffmpeg-core.js"   "${BASE}/ffmpeg-core.js"
curl -fsSL -o "$DEST/ffmpeg-core.wasm" "${BASE}/ffmpeg-core.wasm"

echo "→ gzipping wasm (level 9)"
gzip -9 -c "$DEST/ffmpeg-core.wasm" > "$DEST/ffmpeg-core.wasm.gz"
rm -f "$DEST/ffmpeg-core.wasm"   # do not ship the raw wasm: it exceeds the cap

RAW=$(curl -sIL "${BASE}/ffmpeg-core.wasm" | awk 'tolower($1)=="content-length:"{print $2}' | tail -1)
GZ=$(wc -c < "$DEST/ffmpeg-core.wasm.gz" | tr -d ' ')

printf '  wasm (not shipped): %s bytes\n' "${RAW:-?}"
printf '  gz   (shipped)    : %s bytes\n' "$GZ"

if [ "$GZ" -ge "$LIMIT" ]; then
  echo "✗ gz is over the 25 MiB cap — try a newer core or a different host" >&2
  exit 1
fi
echo "✓ under the 25 MiB cap — $(awk -v g="$GZ" 'BEGIN{printf "%.2f", g/1048576}') MiB, from ${VERSION}"
echo "  next: serve ${DEST} and load it with load-ffmpeg-core.ts"
