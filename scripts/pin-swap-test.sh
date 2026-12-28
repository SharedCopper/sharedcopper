#!/usr/bin/env bash
# Pin swaps end to end (app/test/pin-swap.mjs): the server, two headless Chromium pages on one project, and a
# stand-in router that trades the nets of every swap the schematic's Swap fields allow; in the autoroute image
# (Playwright + the pinned JRE, for Freerouting).
#
# SHAREDCOPPER_ROUTER=<the sharedcopper-router program>: also with the real router, at the same time. Unset, that
# half is left out (and says so).
#
#   scripts/pin-swap-test.sh
# Needs the wasm core (build-kicad-wasm.sh build kicad-web-core). Output: build/pin-swap-test/{standin,router}/
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
OUT=$BUILD/pin-swap-test
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
mkdir -p "$OUT"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
JAR=$(bash "$ROOT/scripts/autoroute/fetch-freerouting.sh" | tail -1)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
ensure_image autoroute >/dev/null
chmod +x "$ROOT/app/test/swap-router.mjs"

run() { # name, port, more arguments
  local name=$1 port=$2
  shift 2
  in_image autoroute node "$ROOT/app/test/pin-swap.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --fplib "$FPLIB" --app "$ROOT/app/dist" --jar "$JAR" \
    --demos "$DEMOS" --out "$OUT/$name" --port "$port" "$@" 2>&1 | sed -u "s/^/$name: /"
}
run standin 8783 &
pids=($!)
if [ -n "${SHAREDCOPPER_ROUTER:-}" ]; then
  install -m 755 "$SHAREDCOPPER_ROUTER" "$OUT/sharedcopper-router"
  run router 8784 --router-bin "$OUT/sharedcopper-router" &
  pids+=($!)
else
  echo "SKIPPED: SharedCopper Router (SHAREDCOPPER_ROUTER is not set)"
fi
status=0
for p in "${pids[@]}"; do wait "$p" || status=1; done
exit "$status"
