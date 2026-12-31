#!/usr/bin/env bash
# Sub-grids end to end (app/test/sub-grid.mjs), as scripts/library-editor-test.sh runs
# the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/sub-grid-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/sub-grid-test/<renderer>/
set -euo pipefail
EDITOR_TEST=sub-grid exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
