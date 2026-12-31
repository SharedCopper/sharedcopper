#!/usr/bin/env bash
# Starting a project from a Git repository end to end (app/test/git-start.mjs), as scripts/library-editor-test.sh
# runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/git-start-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/git-start-test/<renderer>/
set -euo pipefail
EDITOR_TEST=git-start exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
