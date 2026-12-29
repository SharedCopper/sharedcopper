#!/usr/bin/env bash
# M14 end to end (app/test/gerbers.mjs): the Gerber viewer in headless Chromium pages in the Playwright image, on the
# Gerber files of KiCad's tiny_tapeout demo, and on its pic_programmer board's through the document server (data dir).
# Nothing opens on any screen.
#
#   scripts/gerbers-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/gerbers-test/<renderer>/ (results-<renderer>.json, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/tiny_tapeout/pcba/gerber" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Gerber viewer test ($r)"
  in_image playwright node "$ROOT/app/test/gerbers.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$DEMOS" \
    --out "$BUILD/gerbers-test/$r" --renderer "$r" || status=1
done
exit $status
