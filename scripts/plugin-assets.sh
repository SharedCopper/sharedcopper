#!/usr/bin/env bash
# Copy what our plugins load from the server into app/public/core/, where the dev server and `vite build` find it: the
# simulator's engine (scripts/spice-engine.sh) and Python with its packages (scripts/fetch-python.sh).
#   scripts/plugin-assets.sh
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
bash "$ROOT/scripts/fetch-python.sh"
core=$ROOT/app/public/core
mkdir -p "$core/python"
bash "$ROOT/scripts/spice-engine.sh"
cp "$BUILD/wasm/spice/ngspice.wasm" "$core/"
# (No version but the one that python.lock names)
rm -f "$core"/python/*.whl
cp "$BUILD/python/pyodide.asm.wasm" "$BUILD/python/python_stdlib.zip" "$BUILD"/python/*.whl "$core/python/"
