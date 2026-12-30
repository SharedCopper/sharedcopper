#!/usr/bin/env bash
# Import Netlist, Import Specctra Session, and the exports that go with them, end to end (app/test/board-files.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/board-files-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/board-files-test/<renderer>/
set -euo pipefail
EDITOR_TEST=board-files exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
