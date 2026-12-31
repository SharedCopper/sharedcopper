#!/usr/bin/env bash
# Finding the symbols that can use a footprint end to end (app/test/find-symbols.mjs), as scripts/library-editor-test.sh
# runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/find-symbols-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/find-symbols-test/<renderer>/
set -euo pipefail
EDITOR_TEST=find-symbols exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
