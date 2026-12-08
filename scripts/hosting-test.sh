#!/usr/bin/env bash
# Hosting phase 1 (plans/hosting-phase1.md; docs/design/seams.md):
#  - unload (server/test/unload-test.ts): idle documents close and reopen (leases, clients, jobs), every
#    path that reopens one through the server, and the memory and reopen time on the ESP-XB2 head and
#    vme-wren
# (The migrate step, a data dir from before phase 1 taken in, went with the repo model's clean slate:
# accounts phase 2, plans/repo-model.md.)
#
#   scripts/hosting-test.sh [unload]     (default: unload)
# Needs the wasm core (a build, or scripts/core-image.sh) and the ESP-XB2 fixture in
# .cache/testboards/esp-xb2-import.
# Output: build/hosting/<step>/ (results.json, server.log)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

fixture=${GIT_FIXTURE:-$ROOT/.cache/testboards/esp-xb2-import}
core=$BUILD/wasm/kicad/extra/core-harness
[ -d "$fixture/live" ] || die "missing the fixture $fixture"
[ -f "$core/kicad-web-core.wasm" ] || die "missing the wasm core in $core"
steps=("$@")
[ ${#steps[@]} -gt 0 ] || steps=(unload)
OUT=$BUILD/hosting
mkdir -p "$OUT"

(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

status=0
for step in "${steps[@]}"; do
  case $step in
    unload)
      rm -rf "$OUT/unload"
      log "idle unload test"
      in_image playwright node --expose-gc "$ROOT/server/test/unload-test.ts" --core "$core" --fonts "$FONTS" --fixture "$fixture" \
        --vme "$BUILD/src/kicad/demos/vme-wren/vme-wren.kicad_pcb" \
        --out "$OUT/unload" || status=1
      ;;
    *) die "unknown step $step (unload)" ;;
  esac
done
exit "$status"
