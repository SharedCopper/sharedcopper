#!/usr/bin/env bash
# B9 end to end: zones whose refill takes long are filled by the server, with the edit out at once
# (app/test/remote-fill.mjs), as scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/remote-fill-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/remote-fill-test/<renderer>/
set -euo pipefail
EDITOR_TEST=remote-fill exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
