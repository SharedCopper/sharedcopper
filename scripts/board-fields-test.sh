#!/usr/bin/env bash
# The board's Footprint Fields Table end to end (app/test/board-fields.mjs), as scripts/library-editor-test.sh runs the symbol
# editor's test.
#
#   [ONLY=<regex of steps>] scripts/board-fields-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/board-fields-test/<renderer>/
set -euo pipefail
EDITOR_TEST=board-fields exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
