#!/usr/bin/env bash
# The command search, in every editor (app/test/command-search.mjs), as scripts/library-editor-test.sh runs the symbol
# editor's test. (Nothing in it depends on how the canvas is drawn: one renderer is enough.)
#
#   [ONLY=<regex of steps>] scripts/command-search-test.sh
# Output: build/command-search-test/cairo/
EDITOR_TEST=command-search exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
