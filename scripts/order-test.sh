#!/usr/bin/env bash
# Ordering a board end to end (app/test/order.mjs), as scripts/library-editor-test.sh runs
# the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/order-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/order-test/<renderer>/
set -euo pipefail
EDITOR_TEST=order exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
