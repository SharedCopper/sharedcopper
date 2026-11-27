#!/usr/bin/env bash
# Hosting phase 1 (plans/hosting-phase1.md; docs/design/seams.md):
#  - migrate (server/test/migrate-test.ts): the server code before phase 1 (LEGACY_REV, fetched from
#    GitHub) writes a data dir using every feature; this server takes its metadata into the database
#    on start, and the API says the same about it; the old files stay; restore by hand; a data dir the
#    database cannot hold stops the server
#  - unload (server/test/unload-test.ts): idle documents close and reopen (leases, clients, jobs), every
#    path that reopens one through the server, and the memory and reopen time on the ESP-XB2 head (the
#    migrate step's data dir: the live project's copy with its history) and vme-wren
#
#   scripts/hosting-test.sh [migrate] [unload]     (default: both; unload uses migrate's data dir)
# Needs the wasm core (a build, or scripts/core-image.sh), the ESP-XB2 fixture in
# .cache/testboards/esp-xb2-import, and, for the live project's copy, .cache/testboards/esp-xb2-live
# (native.zip: GET /api/projects/<id>/download?format=native of the live project; optional).
# Output: build/hosting/<step>/ (results.json, server.log)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

# The server code before hosting phase 1 (its data dirs are what live servers have)
LEGACY_REV=c354219044891028c41e81bd57f4f80716379c43
fixture=${GIT_FIXTURE:-$ROOT/.cache/testboards/esp-xb2-import}
live=$ROOT/.cache/testboards/esp-xb2-live
core=$BUILD/wasm/kicad/extra/core-harness
[ -d "$fixture/live" ] || die "missing the fixture $fixture"
[ -f "$core/kicad-web-core.wasm" ] || die "missing the wasm core in $core"
steps=("$@")
[ ${#steps[@]} -gt 0 ] || steps=(migrate unload)
OUT=$BUILD/hosting
mkdir -p "$OUT"

(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

status=0
for step in "${steps[@]}"; do
  case $step in
    migrate)
      legacy=$OUT/legacy-$LEGACY_REV
      if [ ! -f "$legacy/server/src/main.ts" ]; then
        log "fetching the server code of $LEGACY_REV"
        mkdir -p "$legacy"
        curl -fsSL "https://codeload.github.com/cinderblock/SharedCopper/tar.gz/$LEGACY_REV" |
          tar -xz -C "$legacy" --strip-components=1 --wildcards '*/server/src/*' '*/server/git-hooks/*'
      fi
      # Its packages are this checkout's (ws, fflate)
      ln -sfn "$ROOT/server/node_modules" "$legacy/server/node_modules"
      rm -rf "$OUT/migrate"
      log "migration test"
      in_image playwright node "$ROOT/server/test/migrate-test.ts" --core "$core" --fonts "$FONTS" --legacy "$legacy/server" \
        --fixture "$fixture" $([ -f "$live/native.zip" ] && echo --live "$live") --out "$OUT/migrate" || status=1
      ;;
    unload)
      rm -rf "$OUT/unload"
      log "idle unload test"
      in_image playwright node --expose-gc "$ROOT/server/test/unload-test.ts" --core "$core" --fonts "$FONTS" --fixture "$fixture" \
        $([ -d "$OUT/migrate/data" ] && echo --data "$OUT/migrate/data") --vme "$BUILD/src/kicad/demos/vme-wren/vme-wren.kicad_pcb" \
        --out "$OUT/unload" || status=1
      ;;
    *) die "unknown step $step (migrate, unload)" ;;
  esac
done
exit "$status"
