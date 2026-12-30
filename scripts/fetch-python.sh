#!/usr/bin/env bash
# Python for plugins, as pinned in python.lock: build/python has Pyodide's files (the interpreter and its standard
# library) and the packages' wheels, as the app serves them under /core/python/ (scripts/app-assets.sh, Dockerfile).
#   scripts/fetch-python.sh
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
. "$ROOT/scripts/inputs/fetch.sh"

DEST=$BUILD/python
stamp=$(sha256sum "$ROOT/python.lock" | cut -c1-12)
[ "$(cat "$DEST/.lock" 2>/dev/null || true)" = "$stamp" ] && exit 0
mkdir -p "$DEST"
rm -f "$DEST"/*.whl "$DEST/.lock"
grep -v '^#' "$ROOT/python.lock" | while read -r sha url; do
  file=$CACHE/downloads/$(basename "$url")
  fetch_input "$sha" "$file" "$url"
  case $file in
  *.tgz)
    tar xzf "$file" -C "$DEST" --strip-components=1 \
      package/pyodide.mjs package/pyodide.asm.mjs package/pyodide.asm.wasm package/python_stdlib.zip package/pyodide-lock.json
    ;;
  *) cp "$file" "$DEST/" ;;
  esac
done
echo "$stamp" >"$DEST/.lock"
