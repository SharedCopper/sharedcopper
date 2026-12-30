#!/usr/bin/env bash
# B8 end to end: areas that somebody reserves (app/test/areas.mjs), as scripts/library-editor-test.sh runs the symbol
# editor's test.
#
#   [ONLY=<regex of steps>] scripts/areas-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/areas-test/<renderer>/
EDITOR_TEST=areas exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
