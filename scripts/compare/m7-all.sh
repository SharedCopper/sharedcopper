#!/usr/bin/env bash
# M7 verification in one go on the build host: rebuild the wasm core, the native harness and the
# determinism oracle (kicad-cli with only the sort-tie fixes, scripts/build-native.sh oracle-det),
# then
#   sch : the schematic suite against stock kicad-cli            -> build/compare-sch
#   det : the same against the determinism oracle (oracle, native) -> build/compare-sch-det
#   m0  : the M0 board suite (scripts/compare/m0-suite.sh)        -> build/compare
# Logs: build/logs/m7-all-<step>.log; exit codes in build/logs/m7-all.status ("done" at the end).
# Meant to run detached (setsid nohup), so it survives the caller going away.
set -uo pipefail
. "$(dirname "$0")/../lib/common.sh"

status=$LOGS/m7-all.status
mkdir -p "$LOGS"
: >"$status"
step() { # name command...
  local name=$1 rc
  shift
  "$@" >"$LOGS/m7-all-$name.log" 2>&1
  rc=$?
  echo "$name $rc" >>"$status"
  return "$rc"
}

bash "$ROOT/scripts/fetch-kicad.sh" >"$LOGS/m7-all-fetch.log" 2>&1
step wasm bash "$ROOT/scripts/build-kicad-wasm.sh" build core-harness kicad-web-core &
step native bash "$ROOT/scripts/build-native.sh" harness &
step oracle-det bash "$ROOT/scripts/build-native.sh" oracle-det &
wait
if grep -q "^wasm 0$" "$status" && grep -q "^native 0$" "$status"; then
  step sch bash "$ROOT/scripts/compare/sch-suite.sh"
  if grep -q "^oracle-det 0$" "$status"; then
    step det env ORACLE_PREFIX="$BUILD/native/det-oracle-install" COMPARE_DIR="$BUILD/compare-sch-det" \
      SIDES="oracle native" bash "$ROOT/scripts/compare/sch-suite.sh"
  fi
  step m0 bash "$ROOT/scripts/compare/m0-suite.sh"
fi
echo "done" >>"$status"
