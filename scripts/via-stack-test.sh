#!/usr/bin/env bash
# Microvia stacks end to end (app/test/via-stack.mjs), as scripts/library-editor-test.sh runs
# the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/via-stack-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/via-stack-test/<renderer>/
set -euo pipefail
EDITOR_TEST=via-stack exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
