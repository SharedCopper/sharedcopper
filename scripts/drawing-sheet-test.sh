#!/usr/bin/env bash
# M16 g end to end: the drawing sheet editor (app/test/drawing-sheet.mjs), as scripts/library-editor-test.sh runs the
# symbol editor's test. (The page is drawn as SVG: one renderer is enough.)
#
#   [ONLY=<regex of steps>] scripts/drawing-sheet-test.sh
# Output: build/drawing-sheet-test/cairo/
EDITOR_TEST=drawing-sheet exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
