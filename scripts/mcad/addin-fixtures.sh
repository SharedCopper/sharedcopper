#!/usr/bin/env bash
# The server's messages for its MCAD test board (server/test/mcad-fixture.ts), which the SolidWorks add-in's tests
# read: written into mcad/solidworks/tests/fixtures/server/. Run it after a change to what the server writes, then
# run the add-in's tests (mcad/solidworks/README.md) and server/test/mcad-addin-test.ts.
#   scripts/mcad/addin-fixtures.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

samples=$("$ROOT/scripts/mcad/fetch-idx.sh")
out=$ROOT/mcad/solidworks/tests/fixtures/server
mkdir -p "$out"
node "$ROOT/server/test/mcad-idx-test.ts" --samples "$samples" --out "$out" >/dev/null || die "server/test/mcad-idx-test.ts failed: run it to see which check"
log "wrote $(ls "$out" | wc -l) messages to $out"
