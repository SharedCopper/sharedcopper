#!/usr/bin/env bash
# KiCad's jobsets end to end (app/test/jobsets.mjs), as scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/jobsets-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/jobsets-test/<renderer>/
set -euo pipefail
EDITOR_TEST=jobsets exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
