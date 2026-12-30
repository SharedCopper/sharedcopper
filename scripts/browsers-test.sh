#!/usr/bin/env bash
# The editors in Firefox and in WebKit, Safari's engine, where the other browser tests run in Chromium: the library loop
# (the board, the schematic, and the library editors) and the drawing sheet, both drawn without WebGPU, which neither has
# in the test image.
#
#   [ONLY=<regex of steps>] scripts/browsers-test.sh [firefox|webkit ...]    (default: both)
# Output: build/<test>-test/<browser>-cairo/
set -euo pipefail
export BROWSERS="${*:-firefox webkit}"
status=0
for t in library-loop drawing-sheet; do
  EDITOR_TEST=$t bash "$(dirname "$0")/library-editor-test.sh" cairo || status=1
done
exit $status
