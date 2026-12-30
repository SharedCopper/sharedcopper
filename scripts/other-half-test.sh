#!/usr/bin/env bash
# P6 d end to end: a board for a project without one, a schematic for a board alone (app/test/other-half.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/other-half-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/other-half-test/<renderer>/
EDITOR_TEST=other-half exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
