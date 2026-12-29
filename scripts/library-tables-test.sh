#!/usr/bin/env bash
# M12 a end to end: the server's side of a user's own libraries (server/test/owned-libs-test.ts), then Manage Symbol and
# Footprint Libraries (app/test/library-tables.mjs) through the document server (data dir) and headless Chromium pages in
# the Playwright image, on KiCad's complex_hierarchy demo: libraries added to the project and to one user's own, two
# people editing one table, what is refused, precedence, a viewer, phone width; then the project downloaded for KiCad
# 10.0 goes through a real KiCad 10.0.8 (scripts/compare/sch-v10-check.sh). Nothing opens on any screen.
#
#   scripts/library-tables-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/library-tables-test/<renderer>/ (results-<renderer>.json, screenshots, kicad10/, the data dir)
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
# The official libraries' footprint info the server serves (as the image makes it)
in_image playwright node "$ROOT/server/scripts/fp-info.mjs" "$CORE" "$FPLIB" >&2
status=0
log "the server's user and organization libraries"
in_image playwright node --test "$ROOT/server/test/owned-libs-test.ts" >&2 || status=1
for r in "${renderers[@]}"; do
  log "Library tables test ($r)"
  in_image playwright node "$ROOT/app/test/library-tables.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/library-tables-test/$r" --renderer "$r" || status=1
  log "KiCad 10.0.8 round trip of the project ($r)"
  bash "$ROOT/scripts/compare/sch-v10-check.sh" "$BUILD/library-tables-test/$r/kicad10" complex_hierarchy.kicad_sch "library-tables-$r" || status=1
done
exit $status
