#!/usr/bin/env bash
# M10 b end to end (app/test/cvpcb.mjs): Assign Footprints through the document server (data dir) and
# headless Chromium pages in the Playwright image, on KiCad's complex_hierarchy demo: CvPcb's lists and
# filters, the footprint preview, Apply as one op group, undo, two pages converging, phone width; then
# the project downloaded for KiCad 10.0 goes through a real KiCad 10.0.8 (scripts/compare/
# sch-v10-check.sh: the sheets re-saved, ERC). Nothing opens on any screen.
#
#   scripts/cvpcb-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/cvpcb-test/<renderer>/ (results-<renderer>.json, kicad10/, the data dir)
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
for r in "${renderers[@]}"; do
  log "Assign Footprints test ($r)"
  in_image playwright node "$ROOT/app/test/cvpcb.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/cvpcb-test/$r" --renderer "$r" || status=1
  log "KiCad 10.0.8 round trip of the project ($r)"
  bash "$ROOT/scripts/compare/sch-v10-check.sh" "$BUILD/cvpcb-test/$r/kicad10" complex_hierarchy.kicad_sch "cvpcb-$r" || status=1
done
exit $status
