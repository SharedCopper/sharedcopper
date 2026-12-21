#!/usr/bin/env bash
# Every library in <dir>/in as a KiCad writes it, in <dir>/out (scripts/library-editor/smoke.sh, in the KiCad's image).
#   upgrade.sh <dir> <kicad-cli>
set -uo pipefail
dir=$1 cli=$2
status=0
mkdir -p "$dir/out"
for lib in "$dir"/in/*; do
  name=$(basename "$lib")
  cp -r "$lib" "$dir/out/$name"
  "$cli" sym upgrade --force "$dir/out/$name" >"$dir/$name.log" 2>&1 || {
    status=1
    echo "$name: kicad-cli failed" >&2
    tail -n 5 "$dir/$name.log" >&2
  }
done
exit "$status"
