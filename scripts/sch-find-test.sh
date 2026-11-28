#!/usr/bin/env bash
# M10 e end to end (app/test/sch-find.mjs): eeschema's Find / Find and Replace, the net navigator and the
# hierarchy navigator's Rename and Edit Page Number through the document server (data dir) and headless
# Chromium pages in the Playwright image, on KiCad's complex_hierarchy demo; then the project downloaded for
# KiCad 10.0 goes through a real KiCad 10.0.8 (scripts/compare/sch-v10-check.sh: the sheets re-saved, ERC).
# Nothing opens on any screen.
#
#   scripts/sch-find-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/sch-find-test/<renderer>/ (results-<renderer>.json, kicad10/, the data dir)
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
  log "Find and Replace test ($r)"
  in_image playwright node "$ROOT/app/test/sch-find.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/sch-find-test/$r" --renderer "$r" || status=1
  log "KiCad 10.0.8 round trip of the project ($r)"
  bash "$ROOT/scripts/compare/sch-v10-check.sh" "$BUILD/sch-find-test/$r/kicad10" complex_hierarchy.kicad_sch "find-$r" || status=1
done
exit $status
