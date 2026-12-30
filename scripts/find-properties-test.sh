#!/usr/bin/env bash
# Find by Properties and Match Properties end to end (app/test/find-properties.mjs), as scripts/library-editor-test.sh runs
# the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/find-properties-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/find-properties-test/<renderer>/
set -euo pipefail
EDITOR_TEST=find-properties exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
