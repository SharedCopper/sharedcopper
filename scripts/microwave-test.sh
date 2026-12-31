#!/usr/bin/env bash
# The microwave shapes end to end (app/test/microwave.mjs), as scripts/library-editor-test.sh runs
# the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/microwave-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/microwave-test/<renderer>/
set -euo pipefail
EDITOR_TEST=microwave exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
