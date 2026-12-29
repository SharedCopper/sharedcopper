#!/usr/bin/env bash
# M12 f end to end: an organization's libraries (app/test/org-libraries.mjs), as scripts/library-editor-test.sh runs the
# symbol editor's test.
#
#   [ONLY=<regex of steps>] scripts/org-libraries-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/org-libraries-test/<renderer>/
EDITOR_TEST=org-libraries exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
