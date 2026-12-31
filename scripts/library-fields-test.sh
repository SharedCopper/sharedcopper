#!/usr/bin/env bash
# The fields tables of a symbol library and a footprint library end to end (app/test/library-fields.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/library-fields-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/library-fields-test/<renderer>/
set -euo pipefail
EDITOR_TEST=library-fields exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
