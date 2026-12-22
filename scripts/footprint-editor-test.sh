#!/usr/bin/env bash
# M12 c end to end: the footprint editor (app/test/footprint-editor.mjs), as scripts/library-editor-test.sh runs the
# symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/footprint-editor-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/footprint-editor-test/<renderer>/
EDITOR_TEST=footprint-editor exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
