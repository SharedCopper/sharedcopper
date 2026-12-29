#!/usr/bin/env bash
# M12 e end to end: design blocks in both editors (app/test/design-blocks.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/design-blocks-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/design-blocks-test/<renderer>/
EDITOR_TEST=design-blocks exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
