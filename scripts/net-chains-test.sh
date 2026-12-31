#!/usr/bin/env bash
# Net chains end to end: the panel, the menus, the highlights, and the board (app/test/net-chains.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/net-chains-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/net-chains-test/<renderer>/
EDITOR_TEST=net-chains exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
