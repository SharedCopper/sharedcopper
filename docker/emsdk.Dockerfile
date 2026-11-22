# wasm32 toolchain image: pinned emsdk plus the host tools the dependency builds need.
# Built and tagged by scripts/lib/common.sh (tag = hash of this file).
#
# emsdk 6.0.13 (2026-10-19): docs/build/m0-recipe.md §0. The official image is Ubuntu 24.04
# (noble) based. Apt packages come from a dated Ubuntu snapshot so rebuilds are reproducible.
# glslang-tools and spirv-tools are host tools KiCad's RHI shader step requires at configure time.
#
# WebGPU renderer (docs/design/webgpu-rhi.md): naga translates the RHI shaders' SPIR-V to WGSL at
# build time, and Emscripten's WebGPU bindings (emdawnwebgpu) are unpacked here so the link uses a
# local port and never downloads one. Both sit after the apt step, which the service Dockerfile's
# toolchain stage must match line for line (CI checks it); that Dockerfile adds them in its own
# later stage.

# naga-cli 30.0.2 (crates.io) on rust:1.91-slim-bookworm by digest, as docker/naga.Dockerfile
FROM rust@sha256:8514999d4786ef12efe89239e86b3d0a021b94b9d35108c8efe6c79ca7dc1a65 AS naga
ARG NAGA_VERSION=30.0.2
RUN cargo install naga-cli --version "${NAGA_VERSION}" --locked && rm -rf /usr/local/cargo/registry

FROM emscripten/emsdk:6.0.13@sha256:fb7864e398acfda863dfcea78b8bc8adad359fa60c6a0bbeb845931de64aa68a

ARG APT_SNAPSHOT=20261115T000000Z
RUN apt-get update --snapshot "$APT_SNAPSHOT" \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      autoconf automake autotools-dev libtool m4 pkg-config \
      ninja-build meson ccache \
      bzip2 unzip file patch \
      glslang-tools spirv-tools \
 && rm -rf /var/lib/apt/lists/*

COPY --from=naga /usr/local/cargo/bin/naga /usr/local/bin/naga

# The emdawnwebgpu release emsdk 6.0.13's own port file pins (tools/ports/emdawnwebgpu.py: version
# and SHA-512), unpacked as a local port: --use-port=/opt/emdawnwebgpu/emdawnwebgpu_pkg/emdawnwebgpu.port.py
ARG EMDAWNWEBGPU_VERSION=v20260423.175430
ARG EMDAWNWEBGPU_SHA512=42784f70b67197c614322f9fabb0f1dc64228a0de10e88f99941fa9d29bee9ad6683f4651d4eefd5a7a9fbd1f976eb522b190b683219ed1793e9b531c602ffa6
RUN mkdir -p /opt/emdawnwebgpu && cd /opt/emdawnwebgpu \
 && curl -fsSL -o pkg.zip "https://github.com/google/dawn/releases/download/${EMDAWNWEBGPU_VERSION}/emdawnwebgpu_pkg-${EMDAWNWEBGPU_VERSION}.zip" \
 && echo "${EMDAWNWEBGPU_SHA512}  pkg.zip" | sha512sum -c - \
 && unzip -q pkg.zip && rm pkg.zip && chmod -R a+rX /opt/emdawnwebgpu
