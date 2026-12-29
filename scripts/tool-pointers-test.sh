#!/usr/bin/env bash
# Tool pointers end to end (app/test/tool-pointers.mjs) in each browser engine, at the same time.
#
#   scripts/tool-pointers-test.sh [chromium|firefox|webkit ...]    (default: all three)
# Output: build/tool-pointers-test/<engine>/ (results-<engine>.json, screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

engines=("$@")
[ ${#engines[@]} -gt 0 ] || engines=(chromium firefox webkit)
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

pids=()
port=8785
for e in "${engines[@]}"; do
  log "tool pointers test ($e)"
  in_image playwright node "$ROOT/app/test/tool-pointers.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --demos "$DEMOS" --out "$BUILD/tool-pointers-test/$e" --engine "$e" --port $((port++)) &
  pids+=($!)
done
status=0
for p in "${pids[@]}"; do wait "$p" || status=1; done
exit $status
