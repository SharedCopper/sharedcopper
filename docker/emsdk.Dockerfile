# wasm32 toolchain image on the build host: pinned emsdk plus the host tools the dependency builds need, naga and
# the WebGPU bindings. Built and tagged by scripts/lib/common.sh (tag = hash of this file).
#
# The image's toolchain stage (Dockerfile) builds FROM the same base, so the two are the same toolchain: its
# recipe is docker/base/toolchain.Dockerfile, pulled from our ghcr package (scripts/bases.sh; before CI has pushed
# a changed base: scripts/bases.sh build).
FROM ghcr.io/sharedcopper/sharedcopper:base-toolchain-d6c5e6cb9b31
