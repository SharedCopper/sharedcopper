#!/usr/bin/env bash
# B3a verification in one go on the build host, after the wasm core is built (a build, or
# scripts/core-image.sh): the import tests, then the browser suites that drive the documents (boards,
# projects, schematics, history, Update PCB, Assign Footprints, Change Footprints), then the service
# image and its end-to-end test. Steps run one after another (the browser tests use fixed ports).
#   scripts/compare/b3a-all.sh [step ...]     (default: all; names below)
# Logs: build/logs/b3a-all-<step>.log; exit codes in build/logs/b3a-all.status ("done" at the end).
# Meant to run detached (setsid nohup), so it survives the caller going away.
set -uo pipefail
. "$(dirname "$0")/../lib/common.sh"

status=$LOGS/b3a-all.status
mkdir -p "$LOGS"
: >"$status"
wanted=("$@")
step() { # name command...
  local name=$1 rc
  shift
  if [ ${#wanted[@]} -gt 0 ] && [[ " ${wanted[*]} " != *" $name "* ]]; then return 0; fi
  echo "$name running $(date -u +%TZ)" >>"$status"
  "$@" >"$LOGS/b3a-all-$name.log" 2>&1
  rc=$?
  echo "$name $rc $(date -u +%TZ)" >>"$status"
  return 0
}

S=$ROOT/scripts
# B3a
step import bash "$S/import-test.sh" store flow cairo webgpu
# the suites around the documents
step collab bash "$S/collab-test.sh"
step collab-webgpu env RENDERER=webgpu bash "$S/collab-test.sh"
step project bash "$S/project-test.sh"
step history bash "$S/history-test.sh"
step sch-collab bash "$S/sch-collab-test.sh" cairo webgpu
step project-sync bash "$S/project-sync-test.sh" cairo webgpu
step cvpcb bash "$S/cvpcb-test.sh" cairo webgpu
step exchange bash "$S/exchange-test.sh"
# the image, then its end-to-end test
step image docker build -t sharedcopper:b3a "$ROOT"
step deploy bash "$S/deploy-test.sh" sharedcopper:b3a
step image-clean docker image rm sharedcopper:b3a
echo "done $(date -u +%TZ)" >>"$status"
cat "$status"
