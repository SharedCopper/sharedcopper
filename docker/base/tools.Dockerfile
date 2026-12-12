# Base of the image's fonts and freerouting stages (Dockerfile): Ubuntu 24.04 with the tools they run and Noto Sans
# (fonts-noto-core), from the dated Ubuntu snapshot. CI pushes it as ghcr.io/sharedcopper/sharedcopper:base-tools-<12
# hex of this file's sha256> when that tag is missing (scripts/bases.sh), so building the image needs no apt mirror:
# snapshot.ubuntu.com only matters when this file changes.
#
# The CA bundle apt verifies the snapshot with until ca-certificates is installed: the Ubuntu base has none, and apt
# would otherwise skip the dated snapshot (TLS failure) and install from the live archive. TEMURIN_IMAGE is
# freerouting.lock's (CI checks they match).
ARG TEMURIN_IMAGE=eclipse-temurin:25-jre@sha256:4ed132f6832e9804b123e89a849a7b4502756ae64a4ee08ebab939d9d5d0a9fa
FROM ${TEMURIN_IMAGE} AS jre

FROM ubuntu:24.04@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289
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
