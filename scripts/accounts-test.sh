#!/usr/bin/env bash
# The account pages (plans/accounts-phase2.md step 6; app/test/accounts.mjs): the server with a data dir, PUBLIC_URL
# and public repos, headless Chromium contexts in the Playwright image, a passkey on CDP's virtual authenticator.
# Sign-in and passkey sign-up from an invite, the account menu, Settings (passkeys, API tokens, invite links), an
# org's page (invitations by handle, roles), /new into an org, repo settings (visibility, rename, delete); access that
# changes while a document is open (app/test/access-changes.mjs: each trigger on raw WebSockets, and the page's View
# only and closed states). Then the Terms accept page with TERMS_DIR (app/test/terms.mjs: plain and passkey-signed).
# Nothing opens on any screen.
#
#   scripts/accounts-test.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy)
# Output: build/accounts/ (results.json, screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing $board"
OUT=$BUILD/accounts
rm -rf "$OUT"
mkdir -p "$OUT"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "account pages test"
in_image playwright node "$ROOT/app/test/accounts.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --board "$board" --out "$OUT"

log "accept page test (TERMS_DIR)"
in_image playwright node "$ROOT/app/test/terms.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --legal "$ROOT/docs/legal" --out "$OUT/terms"
