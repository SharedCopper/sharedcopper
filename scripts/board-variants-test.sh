#!/usr/bin/env bash
# Design variants on boards end to end (app/test/board-variants.mjs), as scripts/library-editor-test.sh runs
# the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/board-variants-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/board-variants-test/<renderer>/
set -euo pipefail
EDITOR_TEST=board-variants exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
