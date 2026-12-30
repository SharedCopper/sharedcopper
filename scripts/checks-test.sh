#!/usr/bin/env bash
# B6 end to end: the server's own DRC and ERC while people work, and a named version's fabrication files
# (app/test/checks.mjs), as scripts/library-editor-test.sh runs the symbol editor's test; first when the checks run
# (server/test/checks-test.ts, no core).
#
#   [ONLY=<regex of steps>] scripts/checks-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/checks-test/<renderer>/
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
in_image playwright node "$ROOT/server/test/checks-test.ts"
EDITOR_TEST=checks exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
