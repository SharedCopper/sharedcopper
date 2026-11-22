#!/usr/bin/env bash
# WebGPU RHI spike, step 1: can KiCad's RHI shaders become WGSL? Takes the optimised SPIR-V the
# wasm build already makes (cmake/RHIShaderCompilation.cmake: glslangValidator -V, spirv-opt -O)
# and runs naga (docker/naga.Dockerfile) on each, SPIR-V -> WGSL, recording what fails and why.
#   scripts/webgpu/wgsl-spike.sh  -> build/webgpu/wgsl/{*.wgsl,*.err,summary.txt}
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
out=$BUILD/webgpu/wgsl
rm -rf "$out"; mkdir -p "$out"
mapfile -t spvs < <(find "$BUILD/wasm/kicad" -name '*.spv' -path '*rhi*' | grep -v '/CMakeFiles/' | sort)
[ ${#spvs[@]} -gt 0 ] || mapfile -t spvs < <(find "$BUILD/wasm/kicad" -name '*.spv' | sort)
echo "${#spvs[@]} SPIR-V files" >&2
printf '%s\n' "${spvs[@]}" >"$out/inputs.txt"
in_image naga bash "$ROOT/scripts/webgpu/naga-all.sh" "$out" "${spvs[@]}"
cat "$out/summary.txt"
