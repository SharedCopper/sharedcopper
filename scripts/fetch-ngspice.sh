#!/usr/bin/env bash
# Fetch the ngspice release pinned in ngspice.lock, with patches/ngspice/ applied, for scripts/wasm/spice.sh: a directory
# for each release and set of patches in build/src/ngspice, whose `current` names the one to build. What differs in a
# browser is in core-harness/spice.
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
. "$ROOT/scripts/inputs/fetch.sh"
# shellcheck source=../ngspice.lock
. "$ROOT/ngspice.lock"

stamp=$(cat "$ROOT/ngspice.lock" "$ROOT"/patches/ngspice/*.patch | sha256sum | cut -c1-12)
name=$NGSPICE_VERSION-$stamp
DEST=$BUILD/src/ngspice/$name
tarball=$CACHE/downloads/ngspice-$NGSPICE_VERSION.tar.gz
if [ -e "$DEST/.patched" ]; then
  echo "$name" >"$BUILD/src/ngspice/current"
  exit 0
fi
# shellcheck disable=SC2086
fetch_input "$NGSPICE_SHA256" "$tarball" $NGSPICE_URL
mkdir -p "$DEST"
# (Over what a fetch that was cut short left)
tar xzf "$tarball" -C "$DEST" --strip-components=1
for patch in "$ROOT"/patches/ngspice/*.patch; do patch -d "$DEST" -p1 --no-backup-if-mismatch <"$patch"; done
touch "$DEST/.patched"
echo "$name" >"$BUILD/src/ngspice/current"
