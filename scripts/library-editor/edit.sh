#!/usr/bin/env bash
# One side of scripts/library-editor/smoke.sh, in its image: every library's edits, and its files as they were read.
#   edit.sh <symbols | footprints> <out> <side> <core-harness command...>
set -uo pipefail
[ "$1" = symbols ] && verb=lib || verb=fplib
out=$2 side=$3
shift 3
fail() { # library, what, log
  touch "$out/$side.failed"
  { echo "$side $1: $2 failed"; tail -n 5 "$3"; } >&2
}
library() {
  local lib=$1 name d
  shift
  name=$(basename "$lib")
  d=$out/$side/$name
  mkdir -p "$d"
  timeout 900 "$@" "$verb" edit "$lib" "$out/scripts/$name.json" "$d/result.json" >"$d/edit.log" 2>&1 || fail "$name" edit "$d/edit.log"
  "$@" "$verb" export "$lib" "" "$d/now" >"$d/now.log" 2>&1 || fail "$name" "the export in this format" "$d/now.log"
  "$@" "$verb" export "$lib" "10.0" "$d/v10" >"$d/v10.log" 2>&1 || fail "$name" "the export for KiCad 10.0" "$d/v10.log"
}
# Four at a time, the big ones first (a hung edit fails after 15 minutes)
for lib in $(du -s "$out"/libs/* | sort -rn | cut -f2); do
  while [ "$(jobs -rp | wc -l)" -ge 4 ]; do wait -n; done
  library "$lib" "$@" &
done
wait
[ ! -e "$out/$side.failed" ]
