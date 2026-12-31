#!/usr/bin/env bash
# B3c verification in one go on the build host, after the wasm core is built (a build, or
# scripts/core-image.sh): the mirror test, then what B3c touches of the suites before it (the git
# remote and kicad-cli on its clone, the database migration and idle unload, imports, the project list
# and editor in the browser), then the service image, its end-to-end test and its git remote. Steps
# run one after another (the browser tests use fixed ports).
#   scripts/compare/b3c-all.sh [step ...]     (default: all; names below)
# Logs: build/logs/b3c-all-<step>.log; exit codes in build/logs/b3c-all.status ("done" at the end).
# Meant to run detached (setsid nohup), so it survives the caller going away.
set -uo pipefail
. "$(dirname "$0")/../lib/common.sh"

status=$LOGS/b3c-all.status
mkdir -p "$LOGS"
: >"$status"
wanted=("$@")
step() { # name command...
  local name=$1 rc
  shift
  if [ ${#wanted[@]} -gt 0 ] && [[ " ${wanted[*]} " != *" $name "* ]]; then return 0; fi
  echo "$name running $(date -u +%TZ)" >>"$status"
  "$@" >"$LOGS/b3c-all-$name.log" 2>&1
  rc=$?
  echo "$name $rc $(date -u +%TZ)" >>"$status"
  return 0
}

S=$ROOT/scripts
# B3c
step mirror bash "$S/mirror-test.sh"
# B3b, hosting phase 1, B3a and the project pages
step git bash "$S/git-test.sh" git kicad
step hosting bash "$S/hosting-test.sh" unload
step import bash "$S/import-test.sh" store flow
step project bash "$S/project-test.sh"
# the image, then its end-to-end test and its git remote
step image docker build -t sharedcopper:b3c "$ROOT"
step deploy bash "$S/deploy-test.sh" sharedcopper:b3c
step git-image bash "$S/git-image-test.sh" sharedcopper:b3c
step image-clean docker image rm sharedcopper:b3c
echo "done $(date -u +%TZ)" >>"$status"
cat "$status"
