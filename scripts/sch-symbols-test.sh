#!/usr/bin/env bash
# M10 g end to end (app/test/sch-symbols.mjs): eeschema's symbol edits through the document server (data
# dir) and headless Chromium pages in the Playwright image, on KiCad's complex_hierarchy demo: design
# variants (the project's list, each person's own variant), the selection's actions (DNP for a variant,
# Swap and Alt+S), Change Symbol and Update Symbols from Library, a pin's alternate function, Annotate's
# Reused Sheets choice, phone width; then the project downloaded for KiCad 10.0 goes through a real KiCad
# 10.0.8 (scripts/compare/sch-v10-check.sh: the sheets re-saved, ERC). Nothing opens on any screen.
#
#   scripts/sch-symbols-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/sch-symbols-test/<renderer>/ (results-<renderer>.json, kicad10/, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/complex_hierarchy" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "symbol edits test ($r)"
  in_image playwright node "$ROOT/app/test/sch-symbols.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/sch-symbols-test/$r" --renderer "$r" || status=1
  log "KiCad 10.0.8 round trip of the project ($r)"
  bash "$ROOT/scripts/compare/sch-v10-check.sh" "$BUILD/sch-symbols-test/$r/kicad10" complex_hierarchy.kicad_sch "symbols-$r" || status=1
done
exit $status
