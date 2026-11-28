#!/usr/bin/env bash
# Download the Freerouting jar pinned in freerouting.lock into .cache/freerouting/ (once), check its
# sha256, and print its path on the last line.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
# shellcheck source=../../freerouting.lock
. "$ROOT/freerouting.lock"

dir=$CACHE/freerouting
jar=$dir/freerouting-$FREEROUTING_VERSION.jar
if [ ! -f "$jar" ]; then
  mkdir -p "$dir"
  curl -fsSL -o "$jar.part" "$FREEROUTING_URL"
  echo "$FREEROUTING_SHA256  $jar.part" | sha256sum -c - >&2 || { rm -f "$jar.part"; die "freerouting jar checksum mismatch"; }
  mv "$jar.part" "$jar"
fi
echo "$FREEROUTING_SHA256  $jar" | sha256sum -c - >&2 || die "cached freerouting jar checksum mismatch: $jar"
echo "$jar"
