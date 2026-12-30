#!/usr/bin/env bash
# M11 f1 end to end (app/test/drc.mjs): the Design Rules Checker through the
# document server (data dir) and headless Chromium pages in the Playwright image, on KiCad's complex_hierarchy board.
# Nothing opens on any screen.
#
#   scripts/drc-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/drc-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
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
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "DRC test ($r)"
  in_image playwright node "$ROOT/app/test/drc.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$DEMOS" --fplib "$FPLIB" \
    --out "$BUILD/drc-test/$r" --renderer "$r" || status=1
done
log "DRC job: a project's footprints against its libraries"
in_image playwright node "$ROOT/server/test/drc-libraries-test.ts" "$CORE" "$FPLIB" "$DEMOS/pic_programmer" || status=1
log "ERC job: a schematic's symbols and footprints against theirs"
in_image playwright node "$ROOT/server/test/erc-libraries-test.ts" "$CORE" "$SYMLIB" "$FPLIB" "$DEMOS/complex_hierarchy" || status=1
exit $status
