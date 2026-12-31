#!/usr/bin/env bash
# The footprint wizard end to end (app/test/footprint-wizard.mjs), as scripts/library-editor-test.sh runs the symbol
# editor's test.
#
#   [ONLY=<regex of steps>] scripts/footprint-wizard-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/footprint-wizard-test/<renderer>/
set -euo pipefail
EDITOR_TEST=footprint-wizard exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
