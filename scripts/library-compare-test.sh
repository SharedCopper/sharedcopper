#!/usr/bin/env bash
# Comparing a library with a file end to end (app/test/library-compare.mjs), as scripts/library-editor-test.sh runs the
# symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/library-compare-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/library-compare-test/<renderer>/
set -euo pipefail
EDITOR_TEST=library-compare exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
