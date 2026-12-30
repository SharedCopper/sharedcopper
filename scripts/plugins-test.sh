#!/usr/bin/env bash
# The box that plugins run in (app/test/plugins.mjs), with plugins written to break out of it, in Chromium, Firefox, and
# WebKit, Safari's engine. The server and the pages are the library editor's test's.
#
#   [ONLY=<regex of steps>] scripts/plugins-test.sh [chromium|firefox|webkit ...]    (default: all three)
# Output: build/plugins-test/<browser>/
BROWSERS="${*:-chromium firefox webkit}" EDITOR_TEST=plugins exec bash "$(dirname "$0")/library-editor-test.sh" cairo
