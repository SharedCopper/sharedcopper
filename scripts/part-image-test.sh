#!/usr/bin/env bash
# Export Image on a library's page end to end (app/test/part-image.mjs), as scripts/library-editor-test.sh runs the
# symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/part-image-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/part-image-test/<renderer>/
set -euo pipefail
EDITOR_TEST=part-image exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
