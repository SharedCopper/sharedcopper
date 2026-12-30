#!/usr/bin/env bash
# The schematic's History in a browser (app/test/sch-history.mjs; plans/history-everywhere.md), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/sch-history-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/sch-history-test/<renderer>/
set -euo pipefail
EDITOR_TEST=sch-history exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
