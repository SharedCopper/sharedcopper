#!/usr/bin/env bash
# P6 c end to end: Project Files (app/test/project-files.mjs), as scripts/library-editor-test.sh runs the symbol editor's
# test.
#
#   [ONLY=<regex of steps>] scripts/project-files-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/project-files-test/<renderer>/
EDITOR_TEST=project-files exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
