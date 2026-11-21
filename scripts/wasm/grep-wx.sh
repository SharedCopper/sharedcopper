#!/usr/bin/env bash
# Debug helper: grep the installed wasm wx headers (and setup.h) for a pattern.
ROOT=${ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}
grep -rn -- "$1" "$ROOT/build/wasm/sysroot/include/wx-3.2" "$ROOT"/build/wasm/sysroot/lib/wx/include | head -${2:-20}
