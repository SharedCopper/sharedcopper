#!/usr/bin/env bash
# An agent's edits over MCP, seen in an open editor page (plans/mcp-agents.md step 7; app/test/mcp-live.mjs): the
# server and a headless Chromium page on a KiCad demo board; MCP's own client makes a live move, a live field change,
# and a proposal Alice accepts in the page's Proposals panel; the page shows each (its board, History, the panel).
#
#   scripts/mcp-live-test.sh [demos/<dir>/<name>.kicad_pcb]      (default: pic_programmer)
# Needs the wasm core (build-kicad-wasm.sh build kicad-web-core). Output: build/mcp-live/ (results.json, *.png)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

OUT=$BUILD/mcp-live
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
log "an agent's edits in an open page"
in_image playwright node "$ROOT/app/test/mcp-live.mjs" --server "$ROOT/server/src/main.ts" --core "$CORE" --fonts "$FONTS" \
  --app "$ROOT/app/dist" --board "$pcb" --out "$OUT"
