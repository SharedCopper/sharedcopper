#!/usr/bin/env bash
# The image's base images (docker/base/<name>.Dockerfile): each is ghcr.io/sharedcopper/sharedcopper:base-<name>-<12
# hex of its file's sha256>, the tag the Dockerfile's stages build FROM. They hold what the stages would otherwise
# install from the dated Ubuntu and Debian snapshots, so an image build needs no apt mirror; a base is built (from
# the snapshot) only when its file changes.
#
#   scripts/bases.sh check     the Dockerfile builds FROM every base's current tag, and docker/*.Dockerfile names no
#                              other tag of one (CI)
#   scripts/bases.sh push      build and push each base whose tag isn't in ghcr.io (CI, logged in with write access)
#   scripts/bases.sh build     build each missing base locally under its tag (a changed base, before CI has pushed it)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

REPO=ghcr.io/sharedcopper/sharedcopper
tag_of() { # docker/base/<name>.Dockerfile -> the image reference
  local f=$1 name
  name=$(basename "$f" .Dockerfile)
  printf '%s:base-%s-%s' "$REPO" "$name" "$(tr -d '\r' <"$f" | sha256sum | cut -c1-12)"
}
in_registry() { docker buildx imagetools inspect "$1" >/dev/null 2>&1; }

action=${1:-}
status=0
for f in "$ROOT"/docker/base/*.Dockerfile; do
  ref=$(tag_of "$f")
  case $action in
    check)
      if grep -q "^FROM $ref AS " "$ROOT/Dockerfile" || grep -q "^FROM $ref\$" "$ROOT/Dockerfile"; then
        echo "ok: $ref"
        for other in $(grep -l "^FROM $REPO:base-$(basename "$f" .Dockerfile)-" "$ROOT"/docker/*.Dockerfile || true); do
          tr -d '\r' <"$other" | grep -q "^FROM $ref\( \|\$\)" ||
            { echo "error: $(basename "$other") doesn't build FROM $ref (update the tag there)" >&2; status=1; }
        done
      else
        echo "error: the Dockerfile doesn't build FROM $ref ($(basename "$f") changed: update the tag there)" >&2
        status=1
      fi
      ;;
    push | build)
      if in_registry "$ref" || { [ "$action" = build ] && docker image inspect "$ref" >/dev/null 2>&1; }; then
        echo "have $ref"
        continue
      fi
      log "building $ref"
      if [ "$action" = push ]; then
        docker buildx build --push -t "$ref" -f "$f" \
          --label "org.opencontainers.image.source=https://github.com/sharedcopper/sharedcopper" "$ROOT/docker/base"
      else
        docker build -t "$ref" -f "$f" "$ROOT/docker/base"
      fi
      ;;
    *) die "usage: scripts/bases.sh check|push|build" ;;
  esac
done
exit "$status"
