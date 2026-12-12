#!/usr/bin/env bash
# Download the Freerouting jar pinned in freerouting.lock into .cache/freerouting/ (once; our build-input mirror
# first, scripts/inputs/fetch.sh), check its sha256, and print its path on the last line.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/scripts/inputs/fetch.sh"
# shellcheck source=../../freerouting.lock
. "$ROOT/freerouting.lock"

dir=$CACHE/freerouting
jar=$dir/freerouting-$FREEROUTING_VERSION.jar
fetch_input "$FREEROUTING_SHA256" "$jar" "$FREEROUTING_URL"
echo "$jar"
