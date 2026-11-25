#!/usr/bin/env bash
# M10 schematic <-> board end to end (app/test/project-sync.mjs): the document server with a data dir +
# headless Chromium pages in the Playwright image, on KiCad's complex_hierarchy demo (board and
# schematic): Update PCB from Schematic and Update Schematic from PCB through the pages' sessions, two
# pages converging, undo, phone width; then the edited project downloaded for KiCad 10.0 goes through a
# real KiCad 10.0.8: the schematic (scripts/compare/sch-v10-check.sh: re-save, ERC) and the board
# (scripts/compare/v10-check.sh: re-save, DRC). Nothing opens on any screen.
#
#   scripts/project-sync-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/project-sync-test/<renderer>/ (results-<renderer>.json, kicad10/, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/complex_hierarchy" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "schematic <-> board test ($r)"
  in_image playwright node "$ROOT/app/test/project-sync.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/project-sync-test/$r" --renderer "$r" || status=1
  log "KiCad 10.0.8 round trip of the updated project ($r)"
  bash "$ROOT/scripts/compare/sch-v10-check.sh" "$BUILD/project-sync-test/$r/kicad10" complex_hierarchy.kicad_sch "project-sync-$r" || status=1
  bash "$ROOT/scripts/compare/v10-check.sh" "$BUILD/project-sync-test/$r/kicad10/complex_hierarchy.kicad_pcb" || status=1
done
exit $status
