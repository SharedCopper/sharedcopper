# SharedCopper: the document server, the web app and KiCad's core (WebAssembly) in one image.
#
#   docker build -t sharedcopper .
#   docker run -p 127.0.0.1:9083:8080 -v sharedcopper_data:/data -e ALLOWED_HOSTS=example.com sharedcopper
#
# Stages, ordered so a change rebuilds as little as possible (each is a cache layer in CI):
#   toolchain   pinned emsdk + host tools, naga and the WebGPU bindings (base image, as docker/emsdk.Dockerfile)
#   deps        wasm32 dependencies (scripts/wasm/deps.sh)                 ~7 min at 24 threads
#   kicad-libs  KiCad at kicad.lock + patches/kicad, every library, no harness   the long one
#   core        + core-harness: kicad-web-core, -board, -import, -gerber, -models and -core-mcad (.mjs/.wasm), and the
#               calculators' formulas (kicad-web-calc.wasm)
#   spice       the simulator's engine: ngspice at ngspice.lock (scripts/wasm/spice.sh)                      ~2 min
#   python      Python for plugins: Pyodide and the packages at python.lock (scripts/fetch-python.sh)
#   fonts       the pinned font set (scripts/fonts.sh)
#   web         the web app (Vite), typechecks of app and server
#   server-deps the server's runtime packages (ws, fflate, drizzle-orm, @octokit/auth-app)
#   freerouting the autorouter: the stock Freerouting release jar (freerouting.lock), sha256-checked
#   jre         Eclipse Temurin 25 (LTS), the JRE Freerouting runs on, by digest (freerouting.lock)
#   runtime     Node (slim) running server/src/main.ts as a non-root user
# The toolchain, fonts, freerouting and runtime stages build FROM base images with their apt packages and tools
# (docker/base/, pushed to ghcr.io by CI: scripts/bases.sh), and every sha256-pinned download comes from our
# build-input mirror first (scripts/inputs/fetch.sh), so a build needs neither the apt snapshots nor those
# downloads' upstream hosts.
# Configuration and volume: see README.md "Run it" and server/src/main.ts.

# The autorouter's versions, as freerouting.lock has them (CI checks they match)
ARG FREEROUTING_VERSION=2.6.0
ARG TEMURIN_IMAGE=eclipse-temurin:25-jre@sha256:4ed132f6832e9804b123e89a849a7b4502756ae64a4ee08ebab939d9d5d0a9fa

# ---- toolchain: emsdk, the host tools, naga and emdawnwebgpu (docker/base/toolchain.Dockerfile; the build host's
# docker/emsdk.Dockerfile builds FROM it too)
FROM ghcr.io/sharedcopper/sharedcopper:base-toolchain-d6c5e6cb9b31 AS toolchain

# The scripts' layout (scripts/lib/common.sh): sources and outputs under $ROOT/build
ENV ROOT=/src CCACHE_DISABLE=1
WORKDIR /src

# ---- deps
FROM toolchain AS deps
COPY scripts/lib scripts/lib
COPY scripts/inputs/fetch.sh scripts/inputs/fetch.sh
COPY scripts/wasm/deps.sh scripts/wasm/versions.sh scripts/wasm/flags.sh scripts/wasm/config-shell.sh scripts/wasm/
COPY web/stubs web/stubs
COPY web/include web/include
RUN bash scripts/wasm/deps.sh \
 && rm -rf build/wasm/obj build/src .cache

# ---- kicad-libs: everything but the harness, so harness edits keep this layer
FROM deps AS kicad-libs
COPY kicad.lock kicad.lock
COPY patches/kicad patches/kicad
COPY scripts/fetch-kicad.sh scripts/fetch-kicad.sh
COPY scripts/wasm/kicad.sh scripts/wasm/kicad.sh
COPY web web
RUN bash scripts/fetch-kicad.sh && rm -rf build/src/kicad/.git
# The KiCad stages compile through ccache in a BuildKit cache mount (kept by the build host's BuildKit; by CI in
# its Actions cache, .github/workflows/build.yml), so a patches/kicad or harness change recompiles only what it
# touched. Everything else in the build keeps ccache off (CCACHE_DISABLE above: meson would use it on its own).
RUN --mount=type=cache,id=sharedcopper-ccache-wasm,target=/ccache \
    env -u CCACHE_DISABLE CCACHE_DIR=/ccache CCACHE_MAXSIZE=6G \
      CCACHE_SLOPPINESS=pch_defines,time_macros,include_file_mtime,include_file_ctime \
      KICAD_EXTRA_SUBDIRS= bash scripts/wasm/kicad.sh build \
 && rm -rf build/logs

# ---- core: the harness on top, then the module the browsers and the server load, the board module (it
# without the schematic, for a page that shows a board alone), the importer, the Gerber viewer's module
# (gerbview, for the page for Gerber files), the 3D models module (KiCad's model loaders and OCCT: the git
# renders' 3D views, server/src/models.ts), and the core with OCCT (kicad-web-core-mcad: the 3D model
# exports, plans/pcb-3d-export-b3d3.md)
FROM kicad-libs AS core
COPY core-harness core-harness
RUN --mount=type=cache,id=sharedcopper-ccache-wasm,target=/ccache \
    env -u CCACHE_DISABLE CCACHE_DIR=/ccache CCACHE_MAXSIZE=6G \
      CCACHE_SLOPPINESS=pch_defines,time_macros,include_file_mtime,include_file_ctime \
      KICAD_EXTRA_SUBDIRS=/src/core-harness bash scripts/wasm/kicad.sh build kicad-web-core kicad-web-board kicad-web-import kicad-web-gerber kicad-web-models kicad-web-core-mcad \
 && mkdir -p /out/core \
 && for m in kicad-web-core kicad-web-board kicad-web-import kicad-web-gerber kicad-web-models kicad-web-core-mcad; do \
      cp build/wasm/kicad/extra/core-harness/$m.mjs build/wasm/kicad/extra/core-harness/$m.wasm /out/core/ || exit 1; \
    done
# The PCB Calculator's formulas (plugins/calculator): some seconds, and none of the libraries
COPY scripts/wasm/calc.sh scripts/wasm/calc.sh
RUN bash scripts/wasm/calc.sh /out/core/kicad-web-calc.wasm

# ---- spice: ngspice, for the simulator (plugins/simulator)
FROM toolchain AS spice
COPY scripts/lib scripts/lib
COPY scripts/inputs/fetch.sh scripts/inputs/fetch.sh
COPY ngspice.lock ngspice.lock
COPY patches/ngspice patches/ngspice
COPY scripts/fetch-ngspice.sh scripts/fetch-ngspice.sh
COPY scripts/wasm/spice.sh scripts/wasm/spice.sh
COPY core-harness/spice core-harness/spice
RUN bash scripts/fetch-ngspice.sh \
 && bash scripts/wasm/spice.sh /out/spice/ngspice.mjs \
 && rm -rf build .cache

# ---- python: the interpreter and the packages of plugins written in Python (plugins/python)
FROM ghcr.io/sharedcopper/sharedcopper:base-tools-39cfba98d105 AS python
ENV ROOT=/src
WORKDIR /src
COPY scripts/lib scripts/lib
COPY scripts/inputs/fetch.sh scripts/inputs/fetch.sh
COPY python.lock python.lock
COPY scripts/fetch-python.sh scripts/fetch-python.sh
RUN bash scripts/fetch-python.sh \
 && mkdir -p /out/served \
 && mv build/python /out/python \
 && cp /out/python/pyodide.asm.wasm /out/python/python_stdlib.zip /out/python/*.whl /out/served/

# ---- jre: the Java runtime Freerouting runs on (copied into the runtime below)
FROM ${TEMURIN_IMAGE} AS jre

# ---- fonts: GNU FreeFont and Liberation (fonts.lock: sha256-pinned, from our build-input mirror first,
# scripts/inputs/fetch.sh) and Noto Sans (the base's, from the dated snapshot: docker/base/tools.Dockerfile)
FROM ghcr.io/sharedcopper/sharedcopper:base-tools-39cfba98d105 AS fonts
ENV ROOT=/src
WORKDIR /src
COPY scripts/lib scripts/lib
COPY scripts/inputs/fetch.sh scripts/inputs/fetch.sh
COPY fonts.lock fonts.lock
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
COPY scripts/inputs scripts/inputs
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
COPY scripts/inputs scripts/inputs
COPY scripts/symlib scripts/symlib
COPY server/scripts/precompress.mjs server/scripts/precompress.mjs
RUN bash scripts/symlib/fetch.sh >/tmp/symlib-dir  && mv "$(tail -1 /tmp/symlib-dir)" /out-symlib && rm -rf build .cache /tmp/symlib-dir  && node server/scripts/precompress.mjs /out-symlib

# ---- templates: KiCad's official project templates (templates.lock), the same way (scripts/templates/)
FROM node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS templates
ENV ROOT=/src
WORKDIR /src
COPY templates.lock templates.lock
COPY scripts/lib scripts/lib
COPY scripts/inputs scripts/inputs
COPY scripts/templates scripts/templates
RUN bash scripts/templates/fetch.sh >/tmp/templates-dir && mv "$(tail -1 /tmp/templates-dir)" /out-templates && rm -rf build .cache /tmp/templates-dir

# ---- web: build the app; typecheck the app and the server (the server imports the app's types)
FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS web
WORKDIR /src
COPY app/package.json app/bun.lock app/
RUN cd app && bun install --frozen-lockfile
COPY server/package.json server/bun.lock server/
RUN cd server && bun install --frozen-lockfile
COPY plugins/package.json plugins/bun.lock plugins/
RUN cd plugins && bun install --frozen-lockfile
# (The page plans pins with the chip modules)
COPY chips chips
COPY app app
COPY plugins plugins
COPY docs/guide docs/guide
COPY --from=spice /out/spice/ngspice.mjs build/wasm/spice/ngspice.mjs
COPY python.lock python.lock
COPY --from=python /out/python build/python
COPY server server
RUN cd app && bun run build \
 && cd ../server && bun run typecheck

# ---- server-deps: runtime packages only
FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS server-deps
WORKDIR /src/server
COPY server/package.json server/bun.lock ./
RUN bun install --frozen-lockfile --production

# ---- freerouting: the autorouter (plans/autoroute.md), unmodified, run by the server as a separate
# process; GPL-3.0-or-later. Fetched by the same script and lock as the tests use (our build-input mirror first).
FROM ghcr.io/sharedcopper/sharedcopper:base-tools-39cfba98d105 AS freerouting
ENV ROOT=/src
WORKDIR /src
COPY scripts/lib scripts/lib
COPY scripts/inputs/fetch.sh scripts/inputs/fetch.sh
COPY freerouting.lock freerouting.lock
COPY scripts/autoroute/fetch-freerouting.sh scripts/autoroute/fetch-freerouting.sh
RUN mkdir -p /out/freerouting && cp "$(bash scripts/autoroute/fetch-freerouting.sh | tail -1)" /out/freerouting/

# ---- runtime: Node (slim) with git and ca-certificates (the base's, from the dated snapshot:
# docker/base/runtime.Dockerfile)
FROM ghcr.io/sharedcopper/sharedcopper:base-runtime-024a52dfd54b AS runtime
ARG FREEROUTING_VERSION
WORKDIR /app
COPY --from=core /out/core core
COPY --from=spice /out/spice/ngspice.wasm core/
COPY --from=python /out/served core/python
COPY --from=fonts /out/fonts fonts
COPY --from=fplib /out-fplib fplib
COPY --from=symlib /out-symlib symlib
COPY --from=templates /out-templates templates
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
# What a chip's pins can do, for the pin map (server/src/pin-map.ts)
COPY chips/*.ts chips/
COPY chips/modules chips/modules
COPY chips/licenses chips/licenses
# The server imports the wire protocol's and the account pages' types from the app; Node strips
# type-only imports, those files are here for readers and tools. It runs the conversion code, what KiCad's code threw
# as errors with their text, the repo URL rules, the feedback kinds and limits, the thumbnail kinds and view-state keys, how sizes read (quota
# messages), and heading anchors (the terms) it shares with the page.
COPY app/src/collab/protocol.ts app/src/collab/protocol.ts
COPY app/src/account-types.ts app/src/account-types.ts
COPY app/src/convert-formats.ts app/src/convert-formats.ts
COPY app/src/core-errors.ts app/src/core-errors.ts
COPY app/src/repo-urls.ts app/src/repo-urls.ts
COPY app/src/places/places.ts app/src/places/places.ts
COPY app/src/keys/commands.ts app/src/keys/commands.ts
COPY app/src/feedback-types.ts app/src/feedback-types.ts
COPY app/src/thumbnail-kinds.ts app/src/thumbnail-kinds.ts
COPY app/src/viewstate-keys.ts app/src/viewstate-keys.ts
COPY app/src/bytes.ts app/src/bytes.ts
COPY app/src/jobsets/paths.ts app/src/jobsets/paths.ts
COPY app/src/color-theme.ts app/src/color-theme.ts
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
    TEMPLATES_DIR=/app/templates \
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
