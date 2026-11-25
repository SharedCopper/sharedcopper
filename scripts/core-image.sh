#!/usr/bin/env bash
# The wasm core from the image build's `core` stage, for a checkout without its own KiCad build: the
# Dockerfile builds KiCad's libraries in their own (cached) stage, so a core-harness change rebuilds
# only the harness. The module lands where the tests look for it
# (build/wasm/kicad/extra/core-harness/kicad-web-core.{mjs,wasm}).
#
#   scripts/core-image.sh [tag]     (default tag: sharedcopper-core:local)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

tag=${1:-sharedcopper-core:local}
out=$BUILD/wasm/kicad/extra/core-harness
log "building the image's core stage as $tag"
docker build --target core -t "$tag" "$ROOT" >&2
mkdir -p "$out"
id=$(docker create "$tag" true)
trap 'docker rm "$id" >/dev/null' EXIT
docker cp "$id:/out/core/." "$out/"
ls -l "$out"/kicad-web-core.* >&2
