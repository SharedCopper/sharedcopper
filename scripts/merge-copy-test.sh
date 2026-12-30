#!/usr/bin/env bash
# Changes between a copy and its original, in a browser (app/test/merge-copy.mjs; plans/history-everywhere.md), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/merge-copy-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/merge-copy-test/<renderer>/
set -euo pipefail
EDITOR_TEST=merge-copy exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
