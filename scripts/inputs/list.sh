#!/usr/bin/env bash
# Every build input pinned by sha256, one per line: "<sha256> <file name> <url>..." (sorted), for the mirror
# (scripts/inputs/mirror.sh). The pins stay where their fetchers read them: fonts.lock, fplib.lock, symlib.lock,
# templates.lock, freerouting.lock, ngspice.lock, python.lock, scripts/wasm/versions.sh (the wasm dependencies' sources).
#
#   scripts/inputs/list.sh
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
(
  # (the file name: its first URL's, as the fetchers keep it under .cache/downloads)
  line() { # SHA256 URL...
    local sha=$1 file
    shift
    [ -n "$sha" ] || { echo "error: no sha256 for $1" >&2; exit 1; }
    file=$(basename "${1}")
    [ "$file" = download ] && file=$(basename "$(dirname "$1")")
    echo "$sha $file $*"
  }
  . "$ROOT/fonts.lock"
  line "$FREEFONT_SHA256" "$FREEFONT_URL"
  line "$LIBERATION_SHA256" "$LIBERATION_URL"
  . "$ROOT/fplib.lock"
  line "$FPLIB_SHA256" "$FPLIB_URL"
  . "$ROOT/symlib.lock"
  line "$SYMLIB_SHA256" "$SYMLIB_URL"
  . "$ROOT/templates.lock"
  line "$TEMPLATES_SHA256" "$TEMPLATES_URL"
  . "$ROOT/freerouting.lock"
  line "$FREEROUTING_SHA256" "$FREEROUTING_URL"
  . "$ROOT/ngspice.lock"
  line "$NGSPICE_SHA256" $NGSPICE_URL
  grep -v '^#' "$ROOT/python.lock" | while read -r sha url; do line "$sha" "$url"; done
  . "$ROOT/scripts/wasm/versions.sh"
  for v in $(sed -n 's/^\([A-Z0-9_]*\)_SHA256=.*/\1/p' "$ROOT/scripts/wasm/versions.sh"); do
    urls=${v}_URL
    sha=${v}_SHA256
    # (deps.sh names each download <name>-<file>)
    set -- ${!urls}
    file=$(basename "$1")
    [ "$file" = download ] && file=$(basename "$(dirname "$1")")
    echo "${!sha} $(echo "$v" | tr A-Z a-z)-$file ${!urls}"
  done
) | sort
