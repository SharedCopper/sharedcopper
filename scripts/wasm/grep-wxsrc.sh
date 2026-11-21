#!/usr/bin/env bash
# Debug helper: grep the wx fork's source tree (build/src/wxwidgets) for a pattern.
ROOT=${ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}
grep -rln -- "$1" "$ROOT/build/src/wxwidgets/src" "$ROOT/build/src/wxwidgets/include" "$ROOT/build/src/wxwidgets/build" 2>/dev/null | head -${2:-20}
