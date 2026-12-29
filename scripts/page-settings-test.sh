#!/usr/bin/env bash
# M16 f end to end (app/test/page-settings.mjs): Page Settings and drawing sheets, through the document server (data
# dir) and headless Chromium pages in the Playwright image, on KiCad's interf_u and complex_hierarchy demo projects.
# Nothing opens on any screen.
#
#   scripts/page-settings-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/page-settings-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/interf_u" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
TEMPLATES=$(bash "$ROOT/scripts/templates/fetch.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Page Settings test ($r)"
  in_image playwright node "$ROOT/app/test/page-settings.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --templates "$TEMPLATES" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/page-settings-test/$r" --renderer "$r" || status=1
done
exit $status
