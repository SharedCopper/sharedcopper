#!/usr/bin/env bash
# Another tool's design from the list page, converted in the browser and on the server (app/test/convert.mjs):
# headless Chromium in the Playwright image against the document server, on KiCad's own importer test data;
# then each pair of boards compared but for their UUIDs (scripts/convert/canon.py). Nothing opens on any screen.
#
#   scripts/convert-test.sh
# Needs the wasm core and the importer module (build-kicad-wasm.sh build kicad-web-core kicad-web-import).
# Output: build/convert-test/ (results.json, the downloaded boards, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
DATA=$BUILD/src/kicad/qa/data
CORE=$BUILD/wasm/kicad/extra/core-harness
OUT=$BUILD/convert-test
[ -d "$DATA" ] || die "missing $DATA (scripts/fetch-kicad.sh)"
[ -f "$CORE/kicad-web-import.mjs" ] || die "missing the importer module in $CORE"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
log "conversion test"
in_image playwright node "$ROOT/app/test/convert.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --data "$DATA" --out "$OUT"
log "browser and server conversions, but for their UUIDs"
for name in altium eagle pads altium-project eagle-project eagle-zip easyedapro; do
  for where in browser server; do
    python3 -I "$ROOT/scripts/convert/canon.py" "$OUT/$name-$where.kicad_pcb" "$OUT/$name-$where.canon"
  done
  cmp "$OUT/$name-browser.canon" "$OUT/$name-server.canon" || die "$name: the browser's and the server's boards differ"
  echo "$name: same board"
done
