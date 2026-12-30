#!/usr/bin/env bash
# Plugins, in Chromium, Firefox, and WebKit, Safari's engine: the box they run in, with plugins written to break out of it
# (app/test/plugins.mjs), their panels, with the PCB Calculator (plugin-panel.mjs), what they do to the design
# (plugin-design.mjs), installing them and offering them to a project (plugin-list.mjs), those written in Python
# (plugin-python.mjs), and the simulator with KiCad's own demos (simulator.mjs). And the calculator's engine against the values KiCad's tests expect (calculator-engine.mjs). The
# server and the pages are the library editor's test's.
#
#   [ONLY=<regex of steps>] scripts/plugins-test.sh [chromium|firefox|webkit ...]    (default: all three)
# Output: build/plugins-test/<browser>/, build/plugin-panel-test/<browser>/, build/plugin-design-test/<browser>/,
# build/plugin-list-test/<browser>/, build/plugin-python-test/<browser>/, build/simulator-test/<browser>/
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
status=0
in_image playwright node "$ROOT/app/test/calculator-engine.mjs" --wasm "$BUILD/wasm/kicad/extra/core-harness/kicad-web-calc.wasm" || status=1
(cd "$ROOT/plugins" && bun install --frozen-lockfile >/dev/null && bun run messages >&2)
bash "$ROOT/scripts/plugin-assets.sh"
for test in plugins plugin-panel plugin-design plugin-list plugin-python simulator; do
  BROWSERS="${*:-chromium firefox webkit}" EDITOR_TEST=$test bash "$(dirname "$0")/library-editor-test.sh" cairo || status=1
done
exit $status
