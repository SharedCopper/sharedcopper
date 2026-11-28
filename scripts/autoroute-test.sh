#!/usr/bin/env bash
# Autoroute end to end (app/test/autoroute.mjs): the server with stock Freerouting, two headless
# Chromium pages (progress for everyone, the routes as one group, one undo, a cancel), and the
# command line (scripts/autoroute/route.ts, --server and --local), in the autoroute image (Playwright
# + the pinned JRE).
#
#   scripts/autoroute-test.sh [board.kicad_pcb] [cli-board.kicad_pcb]
#   (defaults: KiCad's pic_programmer demo with its tracks removed; the ESP-XB2 head test copy)
# Needs the wasm core (build-kicad-wasm.sh build core-harness kicad-web-core). Output:
# build/autoroute/e2e/ (results.json, cli-*.log, the routed files)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
# shellcheck source=../freerouting.lock
. "$ROOT/freerouting.lock"

grep -q "^FROM ${TEMURIN_IMAGE} AS jre$" "$ROOT/docker/autoroute.Dockerfile" \
  || die "docker/autoroute.Dockerfile's JRE is not freerouting.lock's TEMURIN_IMAGE"
OUT=$BUILD/autoroute/e2e
rm -rf "$OUT"
mkdir -p "$OUT/board"

demo=$BUILD/src/kicad/demos/pic_programmer/pic_programmer.kicad_pcb
board=${1:-}
if [ -z "$board" ]; then
  # The demo with no tracks or vias: something quick to route
  board=$OUT/board/pic_programmer.kicad_pcb
  python3 - "$demo" "$board" <<'EOF'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
text = re.sub(r"^\t\((?:segment|via|arc)\b.*?^\t\)\n", "", text, flags=re.S | re.M)
open(sys.argv[2], "w", encoding="utf-8").write(text)
EOF
  cp "${demo%.kicad_pcb}.kicad_pro" "$OUT/board/" 2>/dev/null || true
fi
cli_board=${2:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
for f in "$board" "$cli_board"; do [ -f "$f" ] || die "missing $f"; done

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
JAR=$(bash "$ROOT/scripts/autoroute/fetch-freerouting.sh" | tail -1)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "server + Freerouting, two browsers, the CLI"
set +e
in_image autoroute node "$ROOT/app/test/autoroute.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" --jar "$JAR" \
  --board "$board" --cli-board "$cli_board" --out "$OUT"
status=$?
set -e
exit "$status"
