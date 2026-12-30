#!/usr/bin/env bash
# P5 a end to end: fingers on the board, the schematic, and the drawing sheet (app/test/touch.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/touch-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/touch-test/<renderer>/
EDITOR_TEST=touch exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
