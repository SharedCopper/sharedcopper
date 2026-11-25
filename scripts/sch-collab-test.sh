#!/usr/bin/env bash
# M9 collaborative schematic editing end to end (app/test/sch-collab.mjs): the document server with a
# data dir + headless Chromium pages in the Playwright image, on KiCad's complex_hierarchy demo:
# edits, concurrent edits, a conflict, undo/redo, a late joiner, byte-identical sheet files everywhere;
# then the edited project downloaded for KiCad 10.0 goes through a real KiCad 10.0.8
# (scripts/compare/sch-v10-check.sh). Nothing opens on any screen.
#
#   scripts/sch-collab-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/sch-collab-test/<renderer>/ (results-<renderer>.json, final-sheets.json, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/complex_hierarchy" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)

status=0
for r in "${renderers[@]}"; do
  log "schematic collaboration test ($r)"
  in_image playwright node "$ROOT/app/test/sch-collab.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --symlib "$SYMLIB" --app "$ROOT/app/dist" \
    --demos "$DEMOS" --out "$BUILD/sch-collab-test/$r" --renderer "$r" || status=1
  log "KiCad 10.0.8 round trip of the edited schematic ($r)"
  # (E-steps leave an ERC exclusion in the project: KiCad 10 must report it as excluded)
  MIN_ERC_EXCLUDED=1 bash "$ROOT/scripts/compare/sch-v10-check.sh" "$BUILD/sch-collab-test/$r/kicad10" complex_hierarchy.kicad_sch "sch-collab-$r" || status=1
done
exit $status
