#!/usr/bin/env bash
# B3c, mirrors on GitHub or another git host (plans/git-sync-b3c.md; docs/build/b3c-results.md):
# server/test/mirror-test.ts, a server of this checkout, a local git host (server/test/mirror-host.ts:
# git http-backend behind token auth and a fake GitHub API for the App), and the git command line as
# the mirror's users: a token mirror, the GitHub App, commits coming back, named versions as tags,
# divergence, a blocked import, tag conflicts, a restart without the App, the schedule.
#
#   scripts/mirror-test.sh
# Needs the ESP-XB2 fixture in .cache/testboards/esp-xb2-import (live/; not in git) and the wasm core in
# build/wasm/kicad/extra/core-harness (a build, or scripts/core-image.sh).
# Output: build/mirror-test/ (results.json, git.log, server.log, host.jsonl, the repositories)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

fixture=${GIT_FIXTURE:-$ROOT/.cache/testboards/esp-xb2-import}
[ -d "$fixture/live" ] || die "missing the fixture $fixture (live/)"
core=$BUILD/wasm/kicad/extra/core-harness
[ -f "$core/kicad-web-core.wasm" ] || die "missing the wasm core in $core"
OUT=$BUILD/mirror-test
rm -rf "$OUT"
mkdir -p "$OUT"

(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "mirror test"
in_image playwright node "$ROOT/server/test/mirror-test.ts" --core "$core" --fonts "$FONTS" --fixture "$fixture" --out "$OUT"
