#!/usr/bin/env bash
# M12 d end to end: what goes between a design and its libraries (app/test/library-loop.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/library-loop-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/library-loop-test/<renderer>/
EDITOR_TEST=library-loop exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
