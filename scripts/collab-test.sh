#!/usr/bin/env bash
# M2 two-browser live-editing test: builds the app, starts the document server (server/) on one
# board and drives two headless Chromium clients in the Playwright image (app/test/collab.mjs).
# Then checks the final board the server saved with the native kicad-cli (M0 oracle): it must load,
# and re-saving it (`pcb upgrade --force`) must give the same bytes.
#
#   scripts/collab-test.sh [board-stem]     (default pic_programmer, from the M0 comparison runs)
#   env: RENDERER=webgpu draws both clients with KiCad's GPU canvas on WebGPU (default cairo)
# Output: build/collab/e2e/ or build/collab/e2e-<renderer>/ (results.json, screenshots,
#         final.kicad_pcb, journal/)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

stem=${1:-pic_programmer}
board=$BUILD/compare/runs/$stem/oracle/drc/$stem.kicad_pcb
[ -f "$board" ] || die "missing $board (run scripts/compare/m0-suite.sh first)"
OUT=$BUILD/collab/e2e${RENDERER:+-$RENDERER}
rm -rf "$OUT"
mkdir -p "$OUT"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
log "two-browser test"
set +e
in_image playwright node "$ROOT/app/test/collab.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --board "$board" --out "$OUT" --renderer "${RENDERER:-cairo}"
status=$?
set -e

if [ -f "$OUT/final.kicad_pcb" ]; then
  log "kicad-cli: load and re-save the final board"
  ORACLE_PREFIX=$BUILD/native/oracle-install
  chk=$OUT/kicad-cli
  mkdir -p "$chk/cfg/10.99"
  for v in "$chk/cfg" "$chk/cfg/10.99"; do
    printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
    printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
    printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
  done
  cp "$OUT/final.kicad_pcb" "$chk/$stem.kicad_pcb"
  cp "$OUT/doc/$stem.kicad_pro" "$chk/" 2>/dev/null || true
  KICAD_CONFIG_HOME=$chk/cfg LC_ALL=C TZ=UTC in_image native env LD_LIBRARY_PATH="$ORACLE_PREFIX/lib" \
    KICAD_STOCK_DATA_HOME="$ORACLE_PREFIX/share/kicad" FONTCONFIG_FILE="$FONTS/fonts.conf" \
    "$ORACLE_PREFIX/bin/kicad-cli" pcb upgrade --force "$chk/$stem.kicad_pcb" >"$chk/log.txt" 2>&1 || true
  if cmp -s "$OUT/final.kicad_pcb" "$chk/$stem.kicad_pcb"; then
    echo "kicad-cli re-save: identical ($(sha256sum <"$OUT/final.kicad_pcb" | cut -c1-16))" | tee "$chk/result.txt"
  else
    echo "kicad-cli re-save: DIFFERENT" | tee "$chk/result.txt"
    diff "$OUT/final.kicad_pcb" "$chk/$stem.kicad_pcb" | head -40 | tee -a "$chk/result.txt"
    status=1
  fi
fi
exit "$status"
