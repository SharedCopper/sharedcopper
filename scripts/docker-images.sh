#!/usr/bin/env bash
# Build (or reuse) the toolchain images on the build host and print their tags and versions.
#   scripts/docker-images.sh [emsdk] [native]   (default: both)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

names=("$@")
[ ${#names[@]} -gt 0 ] || names=(emsdk native)
for n in "${names[@]}"; do
  tag=$(timed "image-$n" ensure_image "$n")
  echo "$n: $tag"
  case $n in
    emsdk) docker run --rm "$tag" bash -c 'emcc --version | head -1; cmake --version | head -1; meson --version; ninja --version' ;;
    native) docker run --rm "$tag" bash -c 'gcc --version | head -1; cmake --version | head -1; wx-config --version; pkg-config --modversion freetype2 harfbuzz libzstd protobuf' ;;
  esac
done
