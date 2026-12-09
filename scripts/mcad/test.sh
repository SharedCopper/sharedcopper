#!/usr/bin/env bash
# ECAD-MCAD sync tests (plans/mcad-sync.md):
#  1. core (core-harness/test/mcad-smoke.mjs, the wasm core in Node): per board, the export, then MCAD changes
#     (place, flip, copper areas, zones, keepouts, the board outline) applied on one copy, sent through a server
#     copy and applied on a third: every step converges; refusals (locked footprints, unknown nets and layers)
#  2. native == wasm: `core-harness mcad export` gives the same model as the wasm core
#  3. idx (server/test/mcad-idx-test.ts, no core): the IDX format against the spec's samples, round trips
#  4. store (server/test/mcad-test.ts, the wasm core on the job worker): a peer's baseline, pulls and answers,
#     the peer's proposal applied as one group, a restart
#
#   scripts/mcad/test.sh [demos/<dir>/<name>.kicad_pcb ...]
# Needs the native harness (scripts/build-native.sh harness) and the wasm core (build-kicad-wasm.sh build
# core-harness). Output: build/mcad/ (per board: report and exports; idx/; store/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/mcad
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
CORE=$BUILD/wasm/kicad/extra/core-harness
for f in "$NATIVE" "$CORE/kicad-web-core.mjs"; do [ -e "$f" ] || die "missing $f"; done
DEMOS=$BUILD/src/kicad/demos
boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=(demos/pic_programmer/pic_programmer.kicad_pcb demos/video/video.kicad_pcb demos/complex_hierarchy/complex_hierarchy.kicad_pcb)
rm -rf "$OUT"
mkdir -p "$OUT"
export LC_ALL=C TZ=UTC
cfg=$OUT/cfg
for v in "$cfg" "$cfg/10.99"; do
  mkdir -p "$v"
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)

status=0
for b in "${boards[@]}"; do
  pcb=$BUILD/src/kicad/$b
  [ -f "$pcb" ] || die "missing $pcb"
  name=$(basename "$b" .kicad_pcb)
  log "core: $name"
  in_image playwright env "OUT=$OUT/$name.json" "EXPORT=$OUT/$name.wasm.json" node "$ROOT/core-harness/test/mcad-smoke.mjs" \
    "$CORE/kicad-web-core.mjs" "$pcb" 2>&1 | tee "$OUT/$name.log" | grep -v '^ok  ' || true
  grep -q '^FAIL' "$OUT/$name.log" && status=1
  log "native: $name"
  in_image native env "KICAD_CONFIG_HOME=$cfg" "$NATIVE" mcad export "$pcb" "$OUT/$name.native.json" >>"$OUT/$name.log" 2>&1 || status=1
  python3 -I - "$OUT/$name.wasm.json" "$OUT/$name.native.json" "$name" <<'EOF' | tee -a "$OUT/summary.txt" || status=1
import json, sys
w = json.load(open(sys.argv[1], encoding="utf-8"))
n = json.load(open(sys.argv[2], encoding="utf-8"))
n.pop("ms", None)
same = w == n
print(f"{sys.argv[3]}: {len(w['components'])} components, {len(w['copper'])} copper, {len(w['holes'])} holes; native == wasm: {'yes' if same else 'NO'}")
if not same:
    for k in w:
        if w.get(k) != n.get(k):
            print(f"  first difference in {k}")
            break
    sys.exit(1)
EOF
done

log "idx"
SAMPLES=$(bash "$ROOT/scripts/mcad/fetch-idx.sh" | tail -1)
in_image playwright node "$ROOT/server/test/mcad-idx-test.ts" --samples "$SAMPLES" --out "$OUT/idx" 2>&1 | tee "$OUT/idx.log" | tail -3 || status=1
grep -q '^FAIL' "$OUT/idx.log" && status=1

log "store"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
in_image playwright node "$ROOT/server/test/mcad-test.ts" --core "$CORE" --fonts "$FONTS" \
  --board "$BUILD/src/kicad/${boards[0]}" --out "$OUT/store" | tee "$OUT/store.log" || status=1
grep -h '^RESULT\|^FAIL' "$OUT"/*.log | tee -a "$OUT/summary.txt"
exit "$status"
