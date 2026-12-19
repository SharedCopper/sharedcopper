#!/usr/bin/env bash
# The Assistant panel test (plans/ai-allowance.md step 4; app/test/assistant-panel.mjs): the server with AI on and a
# headless Chromium page on a KiCad demo board, against a stand-in Messages API (no paid calls): the section and the
# allowance, a question that runs DRC on the board and streams its answer, what was sent, the allowance refusing a
# follow-up, New conversation, phone width.
#
#   scripts/assistant-panel-test.sh [demos/<dir>/<name>.kicad_pcb]      (default: pic_programmer)
# Needs the wasm core (build-kicad-wasm.sh build kicad-web-core, or scripts/core-image.sh).
# Output: build/assistant-panel/ (results.json, *.png)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

OUT=$BUILD/assistant-panel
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
log "assistant panel test"
in_image playwright node "$ROOT/app/test/assistant-panel.mjs" --server "$ROOT/server/src/main.ts" --core "$CORE" --fonts "$FONTS" \
  --app "$ROOT/app/dist" --legal "$ROOT/docs/legal" --board "$pcb" --out "$OUT"
