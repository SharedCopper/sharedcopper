#!/usr/bin/env bash
# WebGPU RHI spike, step 2: the shaders naga rejected all use combined image samplers. Split them
# (split-samplers.py), compile GLSL -> SPIR-V as KiCad's build does (glslangValidator -V,
# spirv-opt -O, in the emsdk image), then naga SPIR-V -> WGSL again.
#   -> build/webgpu/wgsl-split/{*.spv,*.wgsl,summary.txt}
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
bash "$ROOT/scripts/fetch-kicad.sh" >/dev/null
out=$BUILD/webgpu/wgsl-split
rm -rf "$out"; mkdir -p "$out/glsl"
python3 -I "$ROOT/scripts/webgpu/split-samplers.py" "$BUILD/src/kicad/common/rhi/shaders" "$out/glsl"
cat >"$out/compile.sh" <<'IN'
set -e
cd "$1/glsl"
for f in *.vert *.frag; do
  n=${f%.*}_${f##*.}
  glslangValidator -V -o "../$n.spv" "$f" >"../$n.glslang.log" 2>&1 || { echo "glslang FAIL $f"; continue; }
  spirv-opt -O "../$n.spv" -o "../${n}_opt.spv"
done
IN
in_image emsdk bash "$out/compile.sh" "$out"
in_image naga bash "$ROOT/scripts/webgpu/naga-all.sh" "$out" "$out"/*_opt.spv
cat "$out/summary.txt"
