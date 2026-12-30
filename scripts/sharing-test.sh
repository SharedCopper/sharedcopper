#!/usr/bin/env bash
# P2 end to end: one project shared by handle and by invite links (app/test/sharing.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/sharing-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/sharing-test/<renderer>/
EDITOR_TEST=sharing exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
