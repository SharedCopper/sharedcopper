#!/usr/bin/env bash
# The router's settings, Optimize Tracks, and Spread Tracks end to end (app/test/router-tracks.mjs), as
# scripts/library-editor-test.sh runs the symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/router-tracks-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/router-tracks-test/<renderer>/
set -euo pipefail
EDITOR_TEST=router-tracks exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
