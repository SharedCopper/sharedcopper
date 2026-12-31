#!/usr/bin/env bash
# The wasm core from the image build's `core` stage, for a checkout without its own KiCad build: the
# Dockerfile builds KiCad's libraries in their own (cached) stage, so a core-harness change rebuilds
# only the harness. The module lands where the tests look for it
# (build/wasm/kicad/extra/core-harness/kicad-web-core.{mjs,wasm}).
#
# It records the core it copied out (build/wasm/core-image: a tag naming the image by its content, and the module's
# sha256), so the gate's image step (scripts/compare/m10-all.sh) puts this very core in the service image instead of
# building the stage again. Images it builds carry sentinel's GC label (pruned 5 days after they were built).
# It then removes older cores and toolchain images, keeping one of each besides the current one (scripts/images.sh).
#
# With WITH_CLI=1 it also builds the command-line harness (core-harness.{js,wasm}) in that stage's build tree, for
# the comparisons that run it (scripts/compare/run.sh, scripts/project-sync/smoke.sh).
#
#   [WITH_CLI=1] scripts/core-image.sh [tag]     (default tag: sharedcopper-core:local)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
. "$(dirname "$0")/images.sh"

tag=${1:-sharedcopper-core:local}
out=$BUILD/wasm/kicad/extra/core-harness
log "building the image's core stage as $tag"
# (the build host's cleanup removes images with this label once they are old)
docker build --target core -t "$tag" --label sentinel.gc=ephemeral "$ROOT" >&2
mkdir -p "$out"
id=$(docker create "$tag" true)
trap 'docker rm "$id" >/dev/null' EXIT
docker cp "$id:/out/core/." "$out/"
image_id=$(docker image inspect -f '{{.Id}}' "$tag")
ref=sharedcopper-core:id-$(printf '%s' "${image_id#sha256:}" | cut -c1-12)
docker tag "$tag" "$ref"
previous=
[ ! -f "$BUILD/wasm/core-image" ] || read -r previous _ <"$BUILD/wasm/core-image"
printf '%s %s\n' "$ref" "$(sha256sum "$out/kicad-web-core.wasm" | cut -d' ' -f1)" >"$BUILD/wasm/core-image"
if [ "${WITH_CLI-}" = 1 ]; then
  log "building the command-line harness in $tag"
  docker run --rm -v "$out:/out-host" "$tag" bash -c \
    'KICAD_EXTRA_SUBDIRS=/src/core-harness bash scripts/wasm/kicad.sh build core-harness >&2 &&
     cp build/wasm/kicad/extra/core-harness/core-harness.js build/wasm/kicad/extra/core-harness/core-harness.wasm /out-host/ &&
     chown '"$(id -u):$(id -g)"' /out-host/core-harness.js /out-host/core-harness.wasm'
  ls -l "$out"/core-harness.* >&2
fi
ls -l "$out"/kicad-web-core.* >&2

# What later builds won't use. The core recorded before this one stays, for a gate that is still on it.
remove_older 'sharedcopper-core:id-*' 0 "$ref" "$previous"
for f in "$ROOT"/docker/*.Dockerfile; do
  name=$(basename "$f" .Dockerfile)
  remove_older "sharedcopper-$name:*" 1 "$(image_tag "$name")"
done
