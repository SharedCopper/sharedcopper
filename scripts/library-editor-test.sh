#!/usr/bin/env bash
# M12 b end to end: the server's library documents (server/test/library-docs-test.ts, no core), then the symbol editor
# (app/test/library-editor.mjs) through the document server (data dir) and headless Chromium pages in the Playwright
# image: two people editing one library, its file, an upload, git, and a server killed in between; history, a viewer,
# KiCad's own libraries, phone width. Nothing opens on any screen.
#
#   [ONLY=<regex of steps>] scripts/library-editor-test.sh [cairo|webgpu ...]    (default: cairo)
# BROWSERS="firefox webkit" runs it in those instead of Chromium (browsers-test.sh).
# Output: build/library-editor-test/<renderer>/, <browser>-<renderer>/ for another browser (results-<renderer>.json, screenshots, the clone, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
EDITOR_TEST=${EDITOR_TEST:-library-editor} # (footprint-editor-test.sh, library-loop-test.sh, org-libraries-test.sh, and drawing-sheet-test.sh run theirs)
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/complex_hierarchy" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
status=0
if [ "$EDITOR_TEST" = library-editor ]; then
  log "library documents"
  in_image playwright node --test "$ROOT/server/test/library-docs-test.ts" >&2 || status=1
fi
if [ "$EDITOR_TEST" = merge-copy ]; then
  log "merging, on the server"
  for t in merge merge-files; do
    data=$BUILD/merge-copy-test/server-$t
    rm -rf "$data"
    in_image playwright node "$ROOT/server/test/$t-test.ts" --core "$CORE" --fonts "$FONTS" --demo "$DEMOS/complex_hierarchy" --out "$data" >&2 || status=1
  done
fi
# All at the same time: each container has a server, a data dir, and a network of its own
pids=()
for b in ${BROWSERS:-chromium}; do for r in "${renderers[@]}"; do
  o=$r
  [ "$b" = chromium ] || o=$b-$r
  log "$EDITOR_TEST test ($o)"
  in_image playwright node "$ROOT/app/test/$EDITOR_TEST.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/$EDITOR_TEST-test/$o" --renderer "$r" --browser "$b" --only "${ONLY:-}" & pids+=($!)
done; done
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
exit $status
