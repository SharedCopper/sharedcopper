#!/usr/bin/env bash
# (inside the naga image) naga <spv> <wgsl> for each input; summary.txt lists ok/fail per shader.
out=$1; shift
naga --version >"$out/naga-version.txt" 2>&1 || true
: >"$out/summary.txt"
for spv in "$@"; do
  n=$(basename "$spv" .spv)
  if naga "$spv" "$out/$n.wgsl" >"$out/$n.log" 2>&1; then
    echo "ok    $n ($(wc -l <"$out/$n.wgsl") lines)" >>"$out/summary.txt"
  else
    echo "FAIL  $n: $(grep -v '^\s*$' "$out/$n.log" | head -3 | tr '\n' ' ' | cut -c1-300)" >>"$out/summary.txt"
  fi
done
