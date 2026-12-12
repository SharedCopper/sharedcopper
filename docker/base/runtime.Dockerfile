# Base of the image's runtime stage (Dockerfile): Node (slim) with git and ca-certificates from the dated Debian
# snapshot. CI pushes it as ghcr.io/sharedcopper/sharedcopper:base-runtime-<12 hex of this file's sha256> when that
# tag is missing (scripts/bases.sh), so building the image needs no apt mirror: snapshot.debian.org only matters
# when this file changes.
#
# git: the projects' git remote (B3b) is git's own http-backend over a bare repository per project.
# ca-certificates: git's HTTPS to mirrors (B3c); --no-install-recommends leaves it out, and git then fails with
# "Problem with the SSL CA cert" (Node has its own roots, so the App's token call still works).
# The CA bundle apt verifies the snapshot with until ca-certificates is installed: see tools.Dockerfile.
ARG TEMURIN_IMAGE=eclipse-temurin:25-jre@sha256:4ed132f6832e9804b123e89a849a7b4502756ae64a4ee08ebab939d9d5d0a9fa
FROM ${TEMURIN_IMAGE} AS jre

FROM node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0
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
