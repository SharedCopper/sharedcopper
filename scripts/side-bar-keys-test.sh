#!/usr/bin/env bash
# The keys of the side bars' controls, in every editor (app/test/side-bar-keys.mjs), as scripts/library-editor-test.sh
# runs the symbol editor's test. (Nothing in it depends on how the canvas is drawn: one renderer is enough.)
#
#   [ONLY=<regex of steps>] scripts/side-bar-keys-test.sh
# Output: build/side-bar-keys-test/cairo/
EDITOR_TEST=side-bar-keys exec bash "$(dirname "$0")/library-editor-test.sh" "$@"
