#!/usr/bin/env bash
# The arrow keys, grids, earlier views, and automatic placement in every editor (app/test/arrow-keys.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test. (Nothing in it depends on how the canvas is drawn: one
# renderer is enough.)
#
#   [ONLY=<regex of steps>] scripts/arrow-keys-test.sh
# Output: build/arrow-keys-test/cairo/
EDITOR_TEST=arrow-keys exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
