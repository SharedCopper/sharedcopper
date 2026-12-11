#!/usr/bin/env bash
# The agent proposals panel test (plans/mcp-agents.md step 5d; app/test/proposals-panel.mjs): the server and two
# headless Chromium pages on a KiCad demo board; an agent's proposals over /api/mcp, the badge and card on both
# pages, Preview, Accept (one version, moved everywhere), Reject with a reason the agent reads, phone width.
#
#   scripts/proposals-panel-test.sh [demos/<dir>/<name>.kicad_pcb]      (default: pic_programmer)
# Needs the wasm core (build-kicad-wasm.sh build kicad-web-core). Output: build/proposals-panel/ (results.json, *.png)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

OUT=$BUILD/proposals-panel
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -e "$CORE/kicad-web-core.mjs" ] || die "missing $CORE/kicad-web-core.mjs"
pcb=$BUILD/src/kicad/${1:-demos/pic_programmer/pic_programmer.kicad_pcb}
[ -f "$pcb" ] || die "missing $pcb"

log "building the app"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
rm -rf "$OUT"
mkdir -p "$OUT"
log "agent proposals panel test"
in_image playwright node "$ROOT/app/test/proposals-panel.mjs" --server "$ROOT/server/src/main.ts" --core "$CORE" --fonts "$FONTS" \
  --app "$ROOT/app/dist" --board "$pcb" --out "$OUT"
