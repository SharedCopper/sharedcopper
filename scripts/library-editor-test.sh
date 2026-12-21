#!/usr/bin/env bash
# M12 b end to end: the server's library documents (server/test/library-docs-test.ts, no core), then the symbol editor
# (app/test/library-editor.mjs) through the document server (data dir) and headless Chromium pages in the Playwright
# image: two people editing one library, its file, an upload, git, and a server killed in between; history, a viewer,
# KiCad's own libraries, phone width. Nothing opens on any screen.
#
#   [ONLY=<regex of steps>] scripts/library-editor-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/library-editor-test/<renderer>/ (results-<renderer>.json, screenshots, the clone, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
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
log "library documents"
in_image playwright node --test "$ROOT/server/test/library-docs-test.ts" >&2 || status=1
# The renderers at the same time: each container has a server, a data dir, and a network of its own
pids=()
for r in "${renderers[@]}"; do
  log "Symbol editor test ($r)"
  in_image playwright node "$ROOT/app/test/library-editor.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/library-editor-test/$r" --renderer "$r" --only "${ONLY:-}" & pids+=($!)
done
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
exit $status
