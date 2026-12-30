#!/usr/bin/env bash
# Edit Library Links and Compare with Library, end to end (app/test/library-links.mjs), as scripts/library-editor-test.sh
# runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/library-links-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/library-links-test/<renderer>/
set -euo pipefail
EDITOR_TEST=library-links exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
