#!/usr/bin/env bash
# B8 end to end: following what somebody else looks at (app/test/follow.mjs), as scripts/library-editor-test.sh runs the
# symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/follow-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/follow-test/<renderer>/
EDITOR_TEST=follow exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
