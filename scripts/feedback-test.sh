#!/usr/bin/env bash
# Send feedback (plans/app-feedback.md): the server's unit test (server/test/feedback-test.ts: storage, limits,
# admin routes, the upstream outbox), then the app (app/test/feedback.mjs): the server with a data dir, PUBLIC_URL and
# FEEDBACK_UPSTREAM_URL at a mock receiver, headless Chromium in the Playwright image. The dialog on the home page and
# a board's page, pointing at a link and a pad, screenshots (a black-out box; the board's canvas read back), the file,
# the copy for the developers, and the admins' Feedback received page. Nothing opens on any screen.
#
#   scripts/feedback-test.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy)
# Output: build/feedback/ (results.json, screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing $board"
OUT=$BUILD/feedback
rm -rf "$OUT"
mkdir -p "$OUT"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "server unit test"
in_image playwright node --test "$ROOT/server/test/feedback-test.ts"

log "feedback browser test"
in_image playwright node "$ROOT/app/test/feedback.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --board "$board" --out "$OUT"
