#!/usr/bin/env bash
# Copy the built cores (kicad-web-core and kicad-web-board, .mjs/.wasm) and the pinned fonts (+ index.tsv) into app/public/ so the
# Vite dev server (`cd app && bun run dev`) and `vite build` serve them under /core/ and /fonts/.
#   scripts/app-assets.sh [core-dir]   (default build/wasm/kicad/extra/core-harness)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
core=${1:-$BUILD/wasm/kicad/extra/core-harness}
pub=$ROOT/app/public
mkdir -p "$pub/core" "$pub/fonts"
cp "$core/kicad-web-core.mjs" "$core/kicad-web-core.wasm" "$pub/core/"
# the board module (the full core without the schematic), which a page showing a board alone loads
cp "$core/kicad-web-board.mjs" "$core/kicad-web-board.wasm" "$pub/core/"
# the importer module (other tools' boards), which the list page loads only to convert one
cp "$core/kicad-web-import.mjs" "$core/kicad-web-import.wasm" "$pub/core/"
# gerbview, which the page for Gerber files loads
cp "$core/kicad-web-gerber.mjs" "$core/kicad-web-gerber.wasm" "$pub/core/"
# the core with OpenCASCADE, which Export 3D loads
cp "$core/kicad-web-core-mcad.mjs" "$core/kicad-web-core-mcad.wasm" "$pub/core/"
# the PCB Calculator's formulas (scripts/wasm/calc.sh)
cp "$core/kicad-web-calc.wasm" "$pub/core/"
# the simulator's engine (scripts/wasm/spice.sh)
cp "$BUILD/wasm/spice/ngspice.wasm" "$pub/core/"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
cp "$FONTS"/*.ttf "$pub/fonts/"
# their index, as the server makes it with its core (a page fetches a font's file only when a text uses it)
node "$ROOT/server/scripts/font-index.mjs" "$pub/core" "$pub/fonts" >"$pub/fonts/index.tsv"
ls -la "$pub/core" "$pub/fonts" | head -20
