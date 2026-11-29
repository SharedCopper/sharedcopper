#!/usr/bin/env bash
# Copy the built core (kicad-web-core.mjs/.wasm) and the pinned fonts into app/public/ so the
# Vite dev server (`cd app && bun run dev`) and `vite build` serve them under /core/ and /fonts/.
#   scripts/app-assets.sh [core-dir]   (default build/wasm/kicad/extra/core-harness)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
core=${1:-$BUILD/wasm/kicad/extra/core-harness}
pub=$ROOT/app/public
mkdir -p "$pub/core" "$pub/fonts"
cp "$core/kicad-web-core.mjs" "$core/kicad-web-core.wasm" "$pub/core/"
# the importer module (other tools' boards), which the list page loads only to convert one
cp "$core/kicad-web-import.mjs" "$core/kicad-web-import.wasm" "$pub/core/"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
cp "$FONTS"/*.ttf "$pub/fonts/" 2>/dev/null || true
( cd "$pub/fonts" && find . -maxdepth 1 \( -name '*.ttf' -o -name '*.otf' \) -printf '%f\n' | sort |
    awk 'BEGIN{printf "["} {printf "%s\"%s\"", (NR>1?",":""), $0} END{print "]"}' ) >"$pub/fonts/manifest.json"
ls -la "$pub/core" "$pub/fonts" | head -20
