#!/usr/bin/env bash
# M12 a core-level test: library tables (core-harness/src/lib_tables.h), `core-harness libs` native and wasm.
#  1. The dialogs' rows written as tables; KiCad's demos' tables read, written and read again; what the dialogs refuse.
#  2. What each nickname means with the project's tables and the user's, with an organization's between them, with the
#     project's alone (and no official library fetched yet), and with the user's and no project: precedence, disabled and hidden rows, nested tables,
#     the user's switches on KiCad's own table, and the rows refused because they name something outside the
#     project and the user's libraries (check.py says what each must be); native == wasm.
#  3. KiCad reading the tables the core wrote (oracle.py): the pristine kicad-cli's ERC, with the user's table as its
#     global one, finds for every nickname the library the core found (each library's symbol is drawn
#     differently), and misses the ones the core misses.
#
#   scripts/library-tables/smoke.sh
# Output: build/library-tables/ (fixture/, <case>-<side>.json, oracle/, summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

HERE=$ROOT/scripts/library-tables
OUT=$BUILD/library-tables
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
ORACLE=$BUILD/native/oracle-install
export DEMOS=$BUILD/src/kicad/demos
for f in "$NATIVE" "$WASM" "$DEMOS"; do [ -e "$f" ] || die "missing $f"; done
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
rm -rf "$OUT"
F=$OUT/fixture
mkdir -p "$F"
export LC_ALL=C TZ=UTC

libs() { # case, script, the official libraries' folder, the user's folder, schematic?: both sides at once
  local pids=() side status=0 v
  for side in native wasm; do
    local cfg=$OUT/cfg/$1-$side
    for v in "$cfg" "$cfg/10.99"; do
      mkdir -p "$v"
      printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
      printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
    done
    local vars=("KICAD_CONFIG_HOME=$cfg" "SHAREDCOPPER_USER_LIBS=$4" "SHAREDCOPPER_ORG_LIBS=${ORG_LIBS-}")
    local cmd=(in_image native env "${vars[@]}" "$NATIVE")
    [ "$side" = native ] || cmd=(in_image emsdk env "${vars[@]}" node "$WASM")
    "${cmd[@]}" libs "$2" "$OUT/$1-$side.json" "$3/footprint" "$3/symbol" "${@:5}" >"$OUT/$1-$side.log" 2>&1 &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || status=1; done
  [ "$status" = 0 ] || tail -n 20 "$OUT/$1"-*.log >&2
  return "$status"
}

log "writing the tables"
python3 -I "$HERE/fixture.py" write "$F"
libs write "$F/rows.json" "$F/official" "" || die "write failed"
python3 -I "$HERE/fixture.py" build "$F" "$OUT/write-native.json"
log "reading them"
mkdir -p "$F/none/footprint" "$F/none/symbol"
pids=()
libs all "$F/calls.json" "$F/official" "$F/user" "$F/project/p.kicad_sch" & pids+=($!)
ORG_LIBS=$F/org libs org "$F/calls.json" "$F/official" "$F/user" "$F/project/p.kicad_sch" & pids+=($!)
libs project "$F/calls.json" "$F/none" "" "$F/project/p.kicad_sch" & pids+=($!)
libs user "$F/calls.json" "$F/official" "$F/user" & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid" || die "reading failed"; done
log "writing what was read again, and what the dialogs refuse"
python3 -I "$HERE/check.py" again "$F" "$OUT"
libs again "$OUT/again.json" "$F/official" "" || die "again failed"

status=0
python3 -I "$HERE/check.py" check "$F" "$OUT" | tee "$OUT/summary.txt" || status=1
log "KiCad reading the same tables"
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" python3 -I "$HERE/oracle.py" "$ORACLE/bin/kicad-cli" \
  "$ORACLE/lib" "$F" "$OUT" | tee -a "$OUT/summary.txt" || status=1
exit "$status"
