# wasm32 toolchain image: pinned emsdk plus the host tools the dependency builds need.
# Built and tagged by scripts/lib/common.sh (tag = hash of this file).
#
# emsdk 6.0.13 (2026-10-19): docs/build/m0-recipe.md §0. The official image is Ubuntu 24.04
# (noble) based. Apt packages come from a dated Ubuntu snapshot so rebuilds are reproducible.
# glslang-tools and spirv-tools are host tools KiCad's RHI shader step requires at configure time.
FROM emscripten/emsdk:6.0.13@sha256:fb7864e398acfda863dfcea78b8bc8adad359fa60c6a0bbeb845931de64aa68a

ARG APT_SNAPSHOT=20261115T000000Z
RUN apt-get update --snapshot "$APT_SNAPSHOT" \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      autoconf automake autotools-dev libtool m4 pkg-config \
      ninja-build meson ccache \
      bzip2 unzip file patch \
      glslang-tools spirv-tools \
 && rm -rf /var/lib/apt/lists/*
