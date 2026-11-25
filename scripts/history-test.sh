#!/usr/bin/env bash
# B1 history (plans/parity.md B1; docs/build/b1-results.md):
#  - store level (server/test/history-bench.ts, Node + the wasm core): a board with thousands of op
#    groups written by the server code of the commit before B1 (LEGACY_REV, fetched from GitHub), its
#    open time, memory and old-version rebuilds before and after, the upgrade, checkpoint rebuilds ==
#    replay from the base at many seqs, history paging, named versions across a restart, restore
#  - browser (app/test/history.mjs, server + two headless Chromium pages per renderer): the History
#    panel, preview isolation while the other page keeps editing, restore on both, one Ctrl+Z undoes it;
#    then a project's schematic history (complex_hierarchy from the KiCad demos): API, restore, undo
#
#   scripts/history-test.sh [bench] [cairo] [webgpu]     (default: all three)
#   env: HISTORY_GROUPS (6000), HISTORY_EVERY (200)
# Output: build/history/ (bench/results.json, <renderer>/results.json and screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

# The server code before B1 (the journal format it writes is what live data dirs have)
LEGACY_REV=af316d05da055a6b7f7a834ffb6d2241de4bb03b
board=$BUILD/compare/runs/pic_programmer/oracle/drc/pic_programmer.kicad_pcb
[ -f "$board" ] || die "missing $board (run scripts/compare/m0-suite.sh first)"
steps=("$@")
[ ${#steps[@]} -gt 0 ] || steps=(bench cairo webgpu)
OUT=$BUILD/history
mkdir -p "$OUT"

if [[ " ${steps[*]} " == *" cairo "* || " ${steps[*]} " == *" webgpu "* ]]; then
  log "building the app"
  (cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
fi
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

status=0
for step in "${steps[@]}"; do
  case $step in
    bench)
      legacy=$OUT/legacy-$LEGACY_REV
      if [ ! -f "$legacy/server/src/store.ts" ]; then
        log "fetching the server code of $LEGACY_REV"
        mkdir -p "$legacy"
        curl -fsSL "https://codeload.github.com/cinderblock/SharedCopper/tar.gz/$LEGACY_REV" |
          tar -xz -C "$legacy" --strip-components=1 --wildcards '*/server/src/*'
      fi
      rm -rf "$OUT/bench"
      log "store-level history test and measurements (${HISTORY_GROUPS:-6000} groups)"
      in_image playwright node --expose-gc "$ROOT/server/test/history-bench.ts" --core "$BUILD/wasm/kicad/extra/core-harness" \
        --fonts "$FONTS" --board "$board" --legacy "$legacy/server/src" --out "$OUT/bench" \
        --groups "${HISTORY_GROUPS:-6000}" --every "${HISTORY_EVERY:-200}" || status=1
      ;;
    cairo | webgpu)
      rm -rf "$OUT/$step"
      log "History panel test ($step)"
      in_image playwright node "$ROOT/app/test/history.mjs" --server "$ROOT/server/src/main.ts" \
        --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
        --board "$board" --out "$OUT/$step" --renderer "$step" --demos "$BUILD/src/kicad/demos" || status=1
      ;;
    *) die "unknown step $step (bench, cairo, webgpu)" ;;
  esac
done
exit "$status"
