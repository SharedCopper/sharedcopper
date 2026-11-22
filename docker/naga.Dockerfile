# naga (wgpu's shader translator) for the WebGPU RHI spike: SPIR-V -> WGSL for KiCad's RHI shaders
# (scripts/webgpu/wgsl-spike.sh). Built and tagged by scripts/lib/common.sh.
# rust:1.91-slim-bookworm by digest (resolved on sentinel 2026-11-21); naga-cli 30.0.2 (crates.io).
FROM rust@sha256:8514999d4786ef12efe89239e86b3d0a021b94b9d35108c8efe6c79ca7dc1a65
ARG NAGA_VERSION=30.0.2
RUN cargo install naga-cli --version "${NAGA_VERSION}" --locked && rm -rf /usr/local/cargo/registry
