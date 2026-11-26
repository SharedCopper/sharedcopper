#!/usr/bin/env bash
# B3a, importing files into a project (plans/parity.md B3; docs/build/b3a-results.md):
#  - store (server/test/import-test.ts, Node + the wasm core): the ESP-XB2 head as live gets a desktop
#    commit's files: the dry run, the import as one group per document with author and source, two
#    clients converging, the board's design rules (DRC, a restart, an old version's rebuild), undo
#    by restoring, 409 on a stale base and force, a board file, a sheet removed and added back
#  - flow (the server + scripts/project/update-pcb.ts, as the ESP-XB2 thread will run them): the
#    import over HTTP, then Update PCB from Schematic (dry run, then one group), Update Footprints on
#    J2 from the project's library, DRC with the new rules; every footprint that was there keeps its
#    place and every track and via is unchanged
#  - cairo / webgpu (app/test/update-files.mjs, server + two headless Chromium pages): the project
#    page's Update Files…: drop, the dry run's summary, confirm, both pages converge, the reload and
#    the prompt to run Update PCB from Schematic, the phone width
#
#   scripts/import-test.sh [store] [flow] [cairo] [webgpu]     (default: all)
# Needs the ESP-XB2 fixture in .cache/testboards/esp-xb2-import (live/ and new/; not in git) and the
# wasm core in build/wasm/kicad/extra/core-harness (a build, or scripts/core-image.sh).
# Output: build/import/ (store/results.json, flow/, <renderer>/results.json and screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

fixture=${IMPORT_FIXTURE:-$ROOT/.cache/testboards/esp-xb2-import}
[ -d "$fixture/live" ] && [ -d "$fixture/new" ] || die "missing the fixture $fixture (live/ and new/)"
core=$BUILD/wasm/kicad/extra/core-harness
[ -f "$core/kicad-web-core.wasm" ] || die "missing the wasm core in $core"
steps=("$@")
[ ${#steps[@]} -gt 0 ] || steps=(store flow cairo webgpu)
OUT=$BUILD/import
mkdir -p "$OUT"

(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
if [[ " ${steps[*]} " == *" cairo "* || " ${steps[*]} " == *" webgpu "* ]]; then
  log "building the app"
  (cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
fi
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)

status=0
for step in "${steps[@]}"; do
  case $step in
    store)
      rm -rf "$OUT/store"
      log "store-level import test"
      in_image playwright node "$ROOT/server/test/import-test.ts" --core "$core" --fonts "$FONTS" \
        --fixture "$fixture" --demos "$BUILD/src/kicad/demos" --out "$OUT/store" || status=1
      ;;
    flow)
      rm -rf "$OUT/flow"
      log "the ESP-XB2 flow: import over HTTP, Update PCB, Update Footprints, DRC"
      in_image playwright node "$ROOT/scripts/project/flow-test.ts" --core "$core" --fonts "$FONTS" --fplib "$FPLIB"         --fixture "$fixture" --out "$OUT/flow" || status=1
      ;;
    cairo | webgpu)
      rm -rf "$OUT/$step"
      log "Update Files… in the project page ($step)"
      in_image playwright node "$ROOT/app/test/update-files.mjs" --server "$ROOT/server/src/main.ts" \
        --core "$core" --fonts "$FONTS" --fplib "$FPLIB" --app "$ROOT/app/dist" --fixture "$fixture" \
        --out "$OUT/$step" --renderer "$step" || status=1
      ;;
    *) die "unknown step $step (store, flow, cairo, webgpu)" ;;
  esac
done
exit "$status"
