#!/usr/bin/env bash
# Core-level test of a plugin's commands on a board and a schematic (core-harness/test/plugin-smoke.mjs), with the
# messages that plugins are written with, which must be the pinned KiCad's (scripts/plugins/messages.sh).
# Output: build/plugin-smoke/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/plugin-smoke
mkdir -p "$OUT"
diff -r "$BUILD/src/kicad/api/proto" "$ROOT/plugins/api/proto" >&2 ||
  die "plugins/api/proto isn't the pinned KiCad's: run scripts/plugins/messages.sh"
(cd "$ROOT/plugins" && bun install --frozen-lockfile >/dev/null && bun run messages >&2)
demos=$BUILD/src/kicad/demos
set +e
in_image emsdk node "$ROOT/core-harness/test/plugin-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$demos/pic_programmer/pic_programmer.kicad_pcb" "$demos/complex_hierarchy" complex_hierarchy.kicad_sch \
  >"$OUT/stdout.json" 2>"$OUT/log.txt"
status=$?
set -e
grep -E "^(ok|FAIL|    ) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
