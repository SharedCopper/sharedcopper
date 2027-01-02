#!/usr/bin/env bash
# The pin planner end to end (app/test/pin-planner.mjs): the chip modules' own checks, then the server and headless
# Chromium pages in the Playwright image on a project with two chips; then the project downloaded for KiCad 10.0 goes
# through a real KiCad 10.0.8 (scripts/compare/sch-v10-check.sh: the sheets re-saved, ERC).
#
#   scripts/pin-planner-test.sh
# Needs the wasm core. Output: build/pin-planner-test/ (results.json, screenshots, kicad10/, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
OUT=$BUILD/pin-planner-test
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -f "$CORE/kicad-web-core.mjs" ] || die "missing $CORE/kicad-web-core.mjs (scripts/core-image.sh)"
log "the chip modules"
(cd "$ROOT/chips" && bun install --frozen-lockfile >/dev/null && node_modules/.bin/tsc --noEmit -p .)
# (in the image: not every Node on a host can load TypeScript)
in_image playwright node --test "$ROOT"/chips/test/*.test.ts
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
chmod +x "$ROOT/app/test/swap-router.mjs"
status=0
log "pin planner test"
in_image playwright node "$ROOT/app/test/pin-planner.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" --app "$ROOT/app/dist" --out "$OUT" || status=1
log "KiCad 10.0.8 round trip of the project"
bash "$ROOT/scripts/compare/sch-v10-check.sh" "$OUT/kicad10" pins.kicad_sch pin-planner || status=1
exit $status
