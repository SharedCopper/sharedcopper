#!/usr/bin/env bash
# The Delete Items tool in every editor end to end (app/test/delete-items.mjs), as scripts/library-editor-test.sh
# runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/delete-items-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/delete-items-test/<renderer>/
set -euo pipefail
EDITOR_TEST=delete-items exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
