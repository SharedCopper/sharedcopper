# Native Ubuntu 24.04 image for the oracle build (kicad-cli from the same upstream commit) and the
# native core-harness. Package set: upstream/kicad/install-deps.sh minus docs/packaging tools,
# plus ninja and ccache. Noble's FreeType 2.13.2, HarfBuzz 8.3.0, zstd 1.5.5 and protobuf
# 3.21.12 match the wasm pins (docs/build/m0-recipe.md §5.4).
#
# Every apt call uses the dated snapshot (APT::Snapshot), verified with the CA bundle of the Temurin image the
# image's bases copy it from (docker/base/tools.Dockerfile): the Ubuntu base has none, and apt would otherwise skip
# the snapshot (TLS failure) and install from the live archive.
FROM eclipse-temurin:25-jre@sha256:4ed132f6832e9804b123e89a849a7b4502756ae64a4ee08ebab939d9d5d0a9fa AS jre

FROM ubuntu:24.04@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289

ARG APT_SNAPSHOT=20261115T000000Z
COPY --from=jre /etc/ssl/certs/ca-certificates.crt /etc/apt/snapshot-ca.crt
RUN printf 'APT::Snapshot "%s";\nAcquire::Check-Valid-Until "false";\nAcquire::Retries "5";\nAcquire::https::CaInfo "/etc/apt/snapshot-ca.crt";\n' \
      "$APT_SNAPSHOT" >/etc/apt/apt.conf.d/50snapshot \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build ccache pkg-config git ca-certificates curl file \
      gettext python3 python3-dev \
      libcairo2-dev libpng-dev libglu1-mesa-dev libgl1-mesa-dev libx11-dev mesa-common-dev \
      libgtk-3-dev libglm-dev libwxgtk3.2-dev libwxgtk-webview3.2-dev \
      libbz2-dev libssl-dev libzstd-dev zlib1g-dev \
      libocct-modeling-algorithms-dev libocct-modeling-data-dev libocct-data-exchange-dev \
      libocct-visualization-dev libocct-foundation-dev libocct-ocaf-dev \
      libgit2-dev libsecret-1-dev libboost-all-dev libcurl4-openssl-dev libngspice0-dev \
      unixodbc-dev libsqlite3-dev libspnav-dev libnng-dev libprotobuf-dev protobuf-compiler \
      shared-mime-info libzint-dev libpoppler-dev libpoppler-glib-dev \
      libfreetype-dev libharfbuzz-dev libfontconfig-dev \
      fonts-noto-core \
      glslang-tools spirv-tools \
      lld clang \
 && rm -rf /var/lib/apt/lists/* && rm /etc/apt/apt.conf.d/50snapshot /etc/apt/snapshot-ca.crt
