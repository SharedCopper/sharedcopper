#!/usr/bin/env bash
# Whole wasm pipeline: images, dependencies, then KiCad (fetch + patch + configure/build).
#   scripts/build-wasm.sh [configure | build [target...] | status]   (default: build)
set -euo pipefail
here=$(dirname "$0")
bash "$here/docker-images.sh" emsdk >/dev/null
bash "$here/build-deps-wasm.sh"
bash "$here/build-kicad-wasm.sh" "$@"
