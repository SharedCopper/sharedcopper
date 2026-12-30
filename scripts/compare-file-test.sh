#!/usr/bin/env bash
# Compare with File end to end (app/test/compare-file.mjs), as scripts/library-editor-test.sh runs
# the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/compare-file-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/compare-file-test/<renderer>/
set -euo pipefail
EDITOR_TEST=compare-file exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
