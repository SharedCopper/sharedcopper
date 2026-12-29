#!/usr/bin/env bash
# M8 projects end to end (app/test/project.mjs): the document server with a data dir + headless Chromium
# in the Playwright image, Cairo then WebGPU (SwiftShader). Uploads KiCad's complex_hierarchy demo as a
# zip and pic_programmer as a folder, then sheet navigation, item info, net highlight, cross-probing
# both ways, view state across a reload, phone width, the project zip download, a board uploaded
# alone, and deleting boards and projects from the list page and the editor's menu (inline confirm,
# open pages told, files in the trash, still deleted after a server restart). Nothing opens on any screen.
#
#   scripts/project-test.sh [cairo|webgpu ...]    (default: both)
# Output: build/project-test/<renderer>/ (results-<renderer>.json, screenshots, the server's data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo webgpu)
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/complex_hierarchy" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
TEMPLATES=$(bash "$ROOT/scripts/templates/fetch.sh" | tail -1)

status=0
for r in "${renderers[@]}"; do
  log "project test ($r)"
  in_image playwright node "$ROOT/app/test/project.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" --templates "$TEMPLATES" \
    --demos "$DEMOS" --out "$BUILD/project-test/$r" --renderer "$r" || status=1
done
exit $status
