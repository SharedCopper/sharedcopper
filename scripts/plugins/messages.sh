#!/usr/bin/env bash
# The messages that plugins send (plugins/api/proto), from a KiCad checkout at the pinned commit. Use this after changing
# kicad.lock. The TypeScript for them is made by `bun run messages` in plugins/.
#   scripts/plugins/messages.sh [kicad-checkout]   (default: build/src/kicad)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
src=${1:-$BUILD/src/kicad}/api/proto
[ -d "$src" ] || die "no $src: scripts/fetch-kicad.sh first"
(cd "$src" && find . -name '*.proto') | while read -r file; do
  mkdir -p "$ROOT/plugins/api/proto/$(dirname "$file")"
  cp "$src/$file" "$ROOT/plugins/api/proto/$file"
done
diff -r "$src" "$ROOT/plugins/api/proto"
