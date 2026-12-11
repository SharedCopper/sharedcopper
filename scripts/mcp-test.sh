#!/usr/bin/env bash
# B5, agents over MCP (plans/mcp-agents.md; server/test/mcp-test.ts): a server of this checkout with a data dir,
# a board uploaded into the org "test", and MCP's own client signed in with API tokens: who may reach /api/mcp,
# the tools listed, and what each read tool answers (an owner's agent; another org's agent).
#
#   scripts/mcp-test.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy; the project: KiCad's pic_programmer demo)
# Needs the wasm core in build/wasm/kicad/extra/core-harness (a build, or scripts/core-image.sh).
# Output: build/mcp-test/ (results.json, server.log)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing $board"
project=$BUILD/src/kicad/demos/pic_programmer
[ -d "$project" ] || die "missing $project (scripts/fetch-kicad.sh)"
core=$BUILD/wasm/kicad/extra/core-harness
[ -f "$core/kicad-web-core.wasm" ] || die "missing the wasm core in $core"
OUT=$BUILD/mcp-test
rm -rf "$OUT"
mkdir -p "$OUT"

(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "MCP test (agents)"
in_image playwright node "$ROOT/server/test/mcp-test.ts" --core "$core" --fonts "$FONTS" --board "$board" --project "$project" --out "$OUT"
