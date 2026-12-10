#!/usr/bin/env bash
# Screenshots for the public website (app/test/site-shots.mjs): the document server (data dir) and two signed-in
# headless Chromium pages ("Alex" and "Sam") in the Playwright image, staged on KiCad's public pic_programmer demo:
# the hero (live routing, light and dark), the schematic with Update PCB and the Symbol Fields Table, a history
# compare, and Fabrication Outputs. 1440×900 at deviceScaleFactor 2, PNG. Nothing opens on any screen.
#
#   scripts/site-shots-test.sh [webgpu|cairo]    (default: webgpu)
#   env: HERO_ZOOM (the share of the board's width the hero shows; default 0.6)
# Output: build/site-shots/<renderer>/ (the PNGs, results.json with the frame audit, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
r=${1:-webgpu}
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
[ -f "$CORE/kicad-web-core.mjs" ] || die "missing $CORE (scripts/core-image.sh or scripts/build-kicad-wasm.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
log "site screenshots ($r)"
DOCKER_EXTRA_ARGS="${DOCKER_EXTRA_ARGS:-} -e HERO_ZOOM" in_image playwright node "$ROOT/app/test/site-shots.mjs" \
  --server "$ROOT/server/src/main.ts" --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
  --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/site-shots/$r" --renderer "$r"
