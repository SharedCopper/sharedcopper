#!/usr/bin/env bash
# The editor's loading screen (app/test/loading.mjs, plans/loading-page.md): the document server + headless Chromium in
# the Playwright image, KiCad's pic_programmer demo opened over a slowed connection. Nothing opens on any screen.
#
#   scripts/loading-test.sh
# Needs the wasm core in build/wasm/kicad/extra/core-harness (a build, or scripts/core-image.sh).
# Output: build/loading-test/ (results.json, server.log, screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

project=$BUILD/src/kicad/demos/pic_programmer
[ -d "$project" ] || die "missing $project (scripts/fetch-kicad.sh)"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "loading screen test"
in_image playwright node "$ROOT/app/test/loading.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --project "$project" --out "$BUILD/loading-test"
