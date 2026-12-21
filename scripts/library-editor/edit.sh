#!/usr/bin/env bash
# One side of scripts/library-editor/smoke.sh, in its image: every library's edits, and its files as they were read.
#   edit.sh <out> <side> <core-harness command...>
set -uo pipefail
out=$1 side=$2
shift 2
status=0
fail() { # library, what, log
  status=1
  echo "$side $1: $2 failed" >&2
  tail -n 5 "$3" >&2
}
for lib in "$out"/libs/*; do
  name=$(basename "$lib")
  d=$out/$side/$name
  mkdir -p "$d"
  "$@" lib edit "$lib" "$out/scripts/$name.json" "$d/result.json" >"$d/edit.log" 2>&1 || fail "$name" edit "$d/edit.log"
  "$@" lib export "$lib" "" "$d/now" >"$d/now.log" 2>&1 || fail "$name" "the export in this format" "$d/now.log"
  "$@" lib export "$lib" "10.0" "$d/v10" >"$d/v10.log" 2>&1 || fail "$name" "the export for KiCad 10.0" "$d/v10.log"
done
exit "$status"
