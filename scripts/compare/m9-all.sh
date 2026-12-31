#!/usr/bin/env bash
# M9 verification in one go on the build host, after the wasm core and the native harness are built
# (scripts/build-kicad-wasm.sh build core-harness kicad-web-core; scripts/build-native.sh harness):
# the M9 tests, then every existing suite, then the service image and its end-to-end test. Steps run
# one after another (the browser tests use fixed ports).
#   scripts/compare/m9-all.sh [step ...]     (default: all; names below)
# Logs: build/logs/m9-all-<step>.log; exit codes in build/logs/m9-all.status ("done" at the end).
# Meant to run detached (setsid nohup), so it survives the caller going away.
set -uo pipefail
. "$(dirname "$0")/../lib/common.sh"

status=$LOGS/m9-all.status
mkdir -p "$LOGS"
: >"$status"
wanted=("$@")
step() { # name command...
  local name=$1 rc
  shift
  if [ ${#wanted[@]} -gt 0 ] && [[ " ${wanted[*]} " != *" $name "* ]]; then return 0; fi
  echo "$name running $(date -u +%TZ)" >>"$status"
  "$@" >"$LOGS/m9-all-$name.log" 2>&1
  rc=$?
  echo "$name $rc $(date -u +%TZ)" >>"$status"
  return 0
}

S=$ROOT/scripts
# M9
step sch-collab-smoke bash "$S/sch-collab/smoke.sh"
step sch-collab bash "$S/sch-collab-test.sh" cairo webgpu
# M8
step project bash "$S/project-test.sh"
step schview bash "$S/sch-view-test.sh"
# M7 schematic engine, M0 corpus
step sch bash "$S/compare/sch-suite.sh"
step m0 bash "$S/compare/m0-suite.sh"
# M1 viewer (needs m0's runs for the plots)
step plotrefs bash "$S/compare/plot-refs.sh"
step app bash "$S/app-test.sh"
step app-webgpu env RENDERER=webgpu VS="$BUILD/viewer/browser" bash "$S/app-test.sh"
# core-level smokes
step collab-smoke bash "$S/collab/smoke.sh"
step router-smoke bash "$S/router/smoke.sh"
step zones-smoke bash "$S/zones/smoke.sh"
step basics-smoke bash "$S/basics/smoke.sh"
step selection-smoke bash "$S/selection/smoke.sh"
step placement-smoke bash "$S/placement/smoke.sh"
# browser suites
step collab bash "$S/collab-test.sh"
step collab-webgpu env RENDERER=webgpu bash "$S/collab-test.sh"
step layout bash "$S/layout-test.sh"
step selection bash "$S/selection-test.sh"
step placement bash "$S/placement-test.sh"
step viewstate bash "$S/viewstate-test.sh"
step zoom bash "$S/zoom-test.sh"
step gpu bash "$S/gpu-test.sh"
step decoupling bash "$S/decoupling-test.sh"
step exchange bash "$S/exchange-test.sh"
# the service image
step image docker build -t sharedcopper:m9 "$ROOT"
step deploy bash "$S/deploy-test.sh" sharedcopper:m9
step image-clean docker image rm sharedcopper:m9
echo "done $(date -u +%TZ)" >>"$status"
