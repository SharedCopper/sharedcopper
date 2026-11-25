#!/usr/bin/env bash
# M10 h end to end (app/test/sch-decoupling.mjs): decoupling links on the schematic through the
# document server (data dir) and headless Chromium pages in the Playwright image, on KiCad's
# pic_programmer demo: the panel and its overlay switch, the pick tool (capacitor, then part or pin) as
# one op group, undo, a claim's problem and its go-to, Update PCB carrying the fields to the board,
# phone width; then the project downloaded for KiCad 10.0 goes through a real KiCad 10.0.8
# (scripts/compare/sch-v10-check.sh: the sheets re-saved, ERC). Nothing opens on any screen.
#
#   scripts/sch-decoupling-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/sch-decoupling-test/<renderer>/ (results-<renderer>.json, kicad10/, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "schematic decoupling links test ($r)"
  in_image playwright node "$ROOT/app/test/sch-decoupling.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/sch-decoupling-test/$r" --renderer "$r" || status=1
  log "KiCad 10.0.8 round trip of the project ($r)"
  bash "$ROOT/scripts/compare/sch-v10-check.sh" "$BUILD/sch-decoupling-test/$r/kicad10" pic_programmer.kicad_sch "sch-decoupling-$r" || status=1
done
exit $status
