# SharedCopper: the document server, the web app and KiCad's core (WebAssembly) in one image.
#
#   docker build -t sharedcopper .
#   docker run -p 127.0.0.1:9083:8080 -v sharedcopper_data:/data -e ALLOWED_HOSTS=example.com sharedcopper
#
# Stages, ordered so a change rebuilds as little as possible (each is a cache layer in CI):
#   toolchain   pinned emsdk + host tools (same as docker/emsdk.Dockerfile; CI checks they match)
#   deps        wasm32 dependencies (scripts/wasm/deps.sh)                 ~7 min at 24 threads
#   naga        naga-cli, which translates the RHI shaders to WGSL (as docker/emsdk.Dockerfile)
#   kicad-libs  KiCad at kicad.lock + patches/kicad, every library, no harness   the long one;
#               adds naga and the WebGPU bindings (emdawnwebgpu) as docker/emsdk.Dockerfile does,
#               after deps so they do not rebuild the dependencies
#   core        + core-harness: kicad-web-core, kicad-web-board and kicad-web-import (.mjs/.wasm), precompressed
#   fonts       the pinned font set (scripts/fonts.sh)
#   web         the web app (Vite), typechecks of app and server
#   server-deps the server's runtime packages (ws, fflate, drizzle-orm, @octokit/auth-app)
#   freerouting the autorouter: the stock Freerouting release jar (freerouting.lock), sha256-checked
#   jre         Eclipse Temurin 25 (LTS), the JRE Freerouting runs on, by digest (freerouting.lock)
#   runtime     Node (slim) running server/src/main.ts as a non-root user
# Configuration and volume: see README.md "Run it" and server/src/main.ts.

# The autorouter's versions, as freerouting.lock has them (CI checks they match)
ARG FREEROUTING_VERSION=2.6.0
ARG TEMURIN_IMAGE=eclipse-temurin:25-jre@sha256:4ed132f6832e9804b123e89a849a7b4502756ae64a4ee08ebab939d9d5d0a9fa

# ---- toolchain (keep the FROM and RUN identical to docker/emsdk.Dockerfile)
FROM emscripten/emsdk:6.0.13@sha256:fb7864e398acfda863dfcea78b8bc8adad359fa60c6a0bbeb845931de64aa68a AS toolchain

ARG APT_SNAPSHOT=20261115T000000Z
RUN apt-get update --snapshot "$APT_SNAPSHOT" \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      autoconf automake autotools-dev libtool m4 pkg-config \
      ninja-build meson ccache \
      bzip2 unzip file patch \
      glslang-tools spirv-tools \
 && rm -rf /var/lib/apt/lists/*

# The scripts' layout (scripts/lib/common.sh): sources and outputs under $ROOT/build
ENV ROOT=/src CCACHE_DISABLE=1
WORKDIR /src

# ---- deps
FROM toolchain AS deps
COPY scripts/lib scripts/lib
COPY scripts/wasm/deps.sh scripts/wasm/versions.sh scripts/wasm/flags.sh scripts/wasm/config-shell.sh scripts/wasm/
COPY web/stubs web/stubs
COPY web/include web/include
RUN bash scripts/wasm/deps.sh \
 && rm -rf build/wasm/obj build/src .cache

# ---- naga: SPIR-V -> WGSL for KiCad's RHI shaders (KiCad patch 0026); naga-cli 30.0.2
FROM rust@sha256:8514999d4786ef12efe89239e86b3d0a021b94b9d35108c8efe6c79ca7dc1a65 AS naga
ARG NAGA_VERSION=30.0.2
RUN cargo install naga-cli --version "${NAGA_VERSION}" --locked && rm -rf /usr/local/cargo/registry

# ---- kicad-libs: everything but the harness, so harness edits keep this layer
FROM deps AS kicad-libs
COPY --from=naga /usr/local/cargo/bin/naga /usr/local/bin/naga
# WebGPU bindings for the RHI's WebGPU device: the release emsdk 6.0.13's own port file pins, by
# SHA-512, as a local port, so the link never downloads one (same as docker/emsdk.Dockerfile)
ARG EMDAWNWEBGPU_VERSION=v20260423.175430
ARG EMDAWNWEBGPU_SHA512=42784f70b67197c614322f9fabb0f1dc64228a0de10e88f99941fa9d29bee9ad6683f4651d4eefd5a7a9fbd1f976eb522b190b683219ed1793e9b531c602ffa6
RUN mkdir -p /opt/emdawnwebgpu && cd /opt/emdawnwebgpu \
 && curl -fsSL -o pkg.zip "https://github.com/google/dawn/releases/download/${EMDAWNWEBGPU_VERSION}/emdawnwebgpu_pkg-${EMDAWNWEBGPU_VERSION}.zip" \
 && echo "${EMDAWNWEBGPU_SHA512}  pkg.zip" | sha512sum -c - \
 && unzip -q pkg.zip && rm pkg.zip && chmod -R a+rX /opt/emdawnwebgpu
COPY kicad.lock kicad.lock
COPY patches/kicad patches/kicad
COPY scripts/fetch-kicad.sh scripts/fetch-kicad.sh
COPY scripts/wasm/kicad.sh scripts/wasm/kicad.sh
COPY web web
RUN bash scripts/fetch-kicad.sh && rm -rf build/src/kicad/.git
RUN KICAD_EXTRA_SUBDIRS= bash scripts/wasm/kicad.sh build \
 && rm -rf build/logs

# ---- core: the harness on top, then the module the browsers and the server load, the board module (it
# without the schematic, for a page that shows a board alone), the importer, the 3D models module (KiCad's
# model loaders and OCCT: the git renders' 3D views, server/src/models.ts), and the core with OCCT
# (kicad-web-core-mcad: the 3D model exports, plans/pcb-3d-export-b3d3.md)
FROM kicad-libs AS core
COPY core-harness core-harness
RUN KICAD_EXTRA_SUBDIRS=/src/core-harness bash scripts/wasm/kicad.sh build kicad-web-core kicad-web-board kicad-web-import kicad-web-models kicad-web-core-mcad \
 && mkdir -p /out/core \
 && for m in kicad-web-core kicad-web-board kicad-web-import kicad-web-models kicad-web-core-mcad; do \
      cp build/wasm/kicad/extra/core-harness/$m.mjs build/wasm/kicad/extra/core-harness/$m.wasm /out/core/ || exit 1; \
    done

# ---- jre: the Java runtime Freerouting runs on (copied into the runtime below). Its CA bundle is also
# what the stages below verify snapshot.ubuntu.com / snapshot.debian.org with until their own
# ca-certificates is installed: their bases have none, and apt would otherwise skip the dated snapshot
# (TLS failure) and install from the live archive.
FROM ${TEMURIN_IMAGE} AS jre

# ---- fonts: GNU FreeFont, Liberation (sha256-pinned downloads) and Noto Sans (dated snapshot)
FROM ubuntu:24.04@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289 AS fonts
ARG APT_SNAPSHOT=20261115T000000Z
COPY --from=jre /etc/ssl/certs/ca-certificates.crt /etc/apt/snapshot-ca.crt
RUN printf 'APT::Snapshot "%s";\nAcquire::Check-Valid-Until "false";\nAcquire::Retries "5";\nAcquire::https::CaInfo "/etc/apt/snapshot-ca.crt";\n' \
      "$APT_SNAPSHOT" >/etc/apt/apt.conf.d/50snapshot \
 && for try in 1 2 3 4 5; do \
      apt-get update \
      && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
           ca-certificates curl unzip fonts-noto-core \
      && break; \
      [ "$try" = 5 ] && exit 1; echo "apt failed, try $try of 5: again in 60 s"; sleep 60; \
    done \
 && rm -rf /var/lib/apt/lists/* && rm /etc/apt/apt.conf.d/50snapshot /etc/apt/snapshot-ca.crt
ENV ROOT=/src
WORKDIR /src
COPY scripts/lib scripts/lib
COPY scripts/fonts.sh scripts/fonts.sh
RUN NOTO_DIR=/usr/share/fonts/truetype/noto bash scripts/fonts.sh \
 && mkdir -p /out/fonts && cp build/fonts/*.ttf /out/fonts/

# ---- fplib: KiCad's official footprint libraries (fplib.lock), one bundle per library plus a search
# index (scripts/fplib/), precompressed here so the layer is cached until the pinned release changes
FROM node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS fplib
ENV ROOT=/src
WORKDIR /src
COPY fplib.lock fplib.lock
COPY scripts/lib scripts/lib
COPY scripts/fplib scripts/fplib
COPY server/scripts/precompress.mjs server/scripts/precompress.mjs
RUN bash scripts/fplib/fetch.sh >/tmp/fplib-dir \
 && mv "$(tail -1 /tmp/fplib-dir)" /out-fplib && rm -rf build .cache /tmp/fplib-dir \
 && node server/scripts/precompress.mjs /out-fplib

# ---- symlib: KiCad's official symbol libraries (symlib.lock), the same way (scripts/symlib/)
FROM node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS symlib
ENV ROOT=/src
WORKDIR /src
COPY symlib.lock symlib.lock
COPY scripts/lib scripts/lib
COPY scripts/fplib/download.mjs scripts/fplib/download.mjs
COPY scripts/symlib scripts/symlib
COPY server/scripts/precompress.mjs server/scripts/precompress.mjs
RUN bash scripts/symlib/fetch.sh >/tmp/symlib-dir  && mv "$(tail -1 /tmp/symlib-dir)" /out-symlib && rm -rf build .cache /tmp/symlib-dir  && node server/scripts/precompress.mjs /out-symlib

# ---- web: build the app; typecheck the app and the server (the server imports the app's types)
FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS web
WORKDIR /src
COPY app/package.json app/bun.lock app/
RUN cd app && bun install --frozen-lockfile
COPY server/package.json server/bun.lock server/
RUN cd server && bun install --frozen-lockfile
COPY app app
COPY docs/guide docs/guide
COPY server server
RUN cd app && bun run build \
 && cd ../server && bun run typecheck

# ---- server-deps: runtime packages only
FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS server-deps
WORKDIR /src/server
COPY server/package.json server/bun.lock ./
RUN bun install --frozen-lockfile --production

# ---- freerouting: the autorouter (plans/autoroute.md), unmodified, run by the server as a separate
# process; GPL-3.0-or-later. Fetched by the same script and lock as the tests use.
FROM ubuntu:24.04@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289 AS freerouting
ARG APT_SNAPSHOT=20261115T000000Z
COPY --from=jre /etc/ssl/certs/ca-certificates.crt /etc/apt/snapshot-ca.crt
RUN printf 'APT::Snapshot "%s";\nAcquire::Check-Valid-Until "false";\nAcquire::Retries "5";\nAcquire::https::CaInfo "/etc/apt/snapshot-ca.crt";\n' \
      "$APT_SNAPSHOT" >/etc/apt/apt.conf.d/50snapshot \
 && for try in 1 2 3 4 5; do \
      apt-get update \
      && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl \
      && break; \
      [ "$try" = 5 ] && exit 1; echo "apt failed, try $try of 5: again in 60 s"; sleep 60; \
    done \
 && rm -rf /var/lib/apt/lists/* && rm /etc/apt/apt.conf.d/50snapshot /etc/apt/snapshot-ca.crt
ENV ROOT=/src
WORKDIR /src
COPY scripts/lib scripts/lib
COPY freerouting.lock freerouting.lock
COPY scripts/autoroute/fetch-freerouting.sh scripts/autoroute/fetch-freerouting.sh
RUN mkdir -p /out/freerouting && cp "$(bash scripts/autoroute/fetch-freerouting.sh | tail -1)" /out/freerouting/

# ---- runtime
FROM node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS runtime
ARG FREEROUTING_VERSION
# git: the projects' git remote (B3b) is git's own http-backend over a bare repository per project
# ca-certificates: git's HTTPS to mirrors (B3c); --no-install-recommends leaves it out, and git then fails
# with "Problem with the SSL CA cert" (Node has its own roots, so the App's token call still works)
ARG APT_SNAPSHOT=20261115T000000Z
COPY --from=jre /etc/ssl/certs/ca-certificates.crt /etc/apt/snapshot-ca.crt
RUN printf 'APT::Snapshot "%s";\nAcquire::Check-Valid-Until "false";\nAcquire::Retries "5";\nAcquire::https::CaInfo "/etc/apt/snapshot-ca.crt";\n' \
      "$APT_SNAPSHOT" >/etc/apt/apt.conf.d/50snapshot \
 && for try in 1 2 3 4 5; do \
      apt-get update \
      && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git ca-certificates \
      && break; \
      [ "$try" = 5 ] && exit 1; echo "apt failed, try $try of 5: again in 60 s"; sleep 60; \
    done \
 && rm -rf /var/lib/apt/lists/* && rm /etc/apt/apt.conf.d/50snapshot /etc/apt/snapshot-ca.crt
WORKDIR /app
COPY --from=core /out/core core
COPY --from=fonts /out/fonts fonts
COPY --from=fplib /out-fplib fplib
COPY --from=symlib /out-symlib symlib
COPY --from=web /src/app/dist web
COPY --from=jre /opt/java/openjdk /opt/java/openjdk
COPY --from=freerouting /out/freerouting freerouting
COPY --from=server-deps /src/server/node_modules server/node_modules
COPY server/package.json server/package.json
# KiCad's 3D model library the git renders fetch models from (server/src/models.ts), kept under /data
COPY models.lock models.lock
COPY server/src server/src
COPY server/drizzle server/drizzle
COPY server/git-hooks server/git-hooks
COPY server/scripts server/scripts
# The server imports the wire protocol's and the account pages' types from the app; Node strips
# type-only imports, those files are here for readers and tools. It runs the conversion code, the
# repo URL rules, the feedback kinds and limits, the thumbnail kinds and view-state keys, how sizes read (quota
# messages), and heading anchors (the terms) it shares with the page.
COPY app/src/collab/protocol.ts app/src/collab/protocol.ts
COPY app/src/account-types.ts app/src/account-types.ts
COPY app/src/convert-formats.ts app/src/convert-formats.ts
COPY app/src/repo-urls.ts app/src/repo-urls.ts
COPY app/src/feedback-types.ts app/src/feedback-types.ts
COPY app/src/thumbnail-kinds.ts app/src/thumbnail-kinds.ts
COPY app/src/viewstate-keys.ts app/src/viewstate-keys.ts
COPY app/src/bytes.ts app/src/bytes.ts
COPY app/src/docs/anchors.ts app/src/docs/anchors.ts
# The hosted service's Terms of Service and Privacy Policy (app.sharedcopper.com sets TERMS_DIR=/app/legal;
# server/src/terms.ts). A server without TERMS_DIR has no terms.
COPY docs/legal legal
# Assign Footprints' list of the official libraries (fp-info.json): KiCad's reader in this core
RUN node server/scripts/fp-info.mjs core fplib \
 && node server/scripts/precompress.mjs core fonts web fplib/fp-info.json \
 && mkdir -p /data && chown node:node /data

# The source offer the pages link to (/source): this commit of this repository
ARG GIT_SHA=""
ARG SOURCE_URL=""
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    CORE_DIR=/app/core \
    FONTS_DIR=/app/fonts \
    APP_DIR=/app/web \
    FPLIB_DIR=/app/fplib \
    SYMLIB_DIR=/app/symlib \
    JAVA=/opt/java/openjdk/bin/java \
    FREEROUTING_JAR=/app/freerouting/freerouting-${FREEROUTING_VERSION}.jar \
    SHAREDCOPPER_REVISION=${GIT_SHA} \
    SHAREDCOPPER_SOURCE=${SOURCE_URL}
LABEL org.opencontainers.image.title="SharedCopper" \
      org.opencontainers.image.description="Browser-based, real-time collaborative PCB and schematic editor running KiCad's C++ engines in WebAssembly" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later AND GPL-3.0-or-later AND GPL-2.0-only WITH Classpath-exception-2.0" \
      org.opencontainers.image.source="https://github.com/sharedcopper/sharedcopper"

USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
STOPSIGNAL SIGTERM
CMD ["node", "server/src/main.ts"]
