#!/usr/bin/env bash
# B8 b end to end: edits made offline outlive their tab (app/test/offline.mjs), as scripts/library-editor-test.sh runs the
# symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/offline-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/offline-test/<renderer>/
EDITOR_TEST=offline exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
