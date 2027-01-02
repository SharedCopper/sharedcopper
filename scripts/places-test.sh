#!/usr/bin/env bash
# Links that open a tool, panel, dialog, or setting (app/test/places.mjs; app/src/places/): every place by its link, for
# an editor and signed out, on KiCad's pic_programmer demo, through the document server (data dir) and headless Chromium
# pages in the Playwright image. Nothing opens on any screen.
#
#   scripts/places-test.sh [--places id,id] [--shots] [--at-once 6]
# Output: build/places-test/ (results.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
log "Places test"
in_image playwright node "$ROOT/app/test/places.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
  --app "$ROOT/app/dist" --demo "$DEMOS/pic_programmer" --out "$BUILD/places-test" "$@"
