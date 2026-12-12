#!/usr/bin/env bash
# Our mirror of the pinned build inputs (scripts/inputs/fetch.sh): every file scripts/inputs/list.sh names, as one
# OCI artifact ghcr.io/sharedcopper/sharedcopper:inputs-<12 hex of the list's sha256>, a blob per file (its digest
# is the file's sha256). Nothing to do when that tag is there. Files are fetched as the builds fetch them, the
# mirror first, so a file already mirrored stays mirrored when its upstream is down or gone. Needs `oras`, logged in
# to ghcr.io with write access to the package (CI: .github/workflows/build.yml).
#
#   scripts/inputs/mirror.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/scripts/inputs/fetch.sh"

list=$(bash "$ROOT/scripts/inputs/list.sh")
ref=ghcr.io/$INPUTS_REPO:inputs-$(printf '%s\n' "$list" | sha256sum | cut -c1-12)
if oras manifest fetch "$ref" >/dev/null 2>&1; then
  log "$ref is there"
  exit 0
fi
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
files=()
while read -r sha name urls; do
  # shellcheck disable=SC2086 # (urls: one or more, space-separated)
  fetch_input "$sha" "$dir/$name" $urls
  files+=("$name:application/octet-stream")
done <<<"$list"
log "pushing ${#files[@]} files as $ref"
(cd "$dir" && oras push --artifact-type application/vnd.sharedcopper.build-inputs.v1 \
  --annotation "org.opencontainers.image.source=https://github.com/$INPUTS_REPO" "$ref" "${files[@]}")
# Every file now comes from the mirror alone (no upstream URL given)
while read -r sha name _; do
  rm -f "$dir/$name"
  fetch_input "$sha" "$dir/$name"
done <<<"$list"
log "every input is in the mirror"
