#!/usr/bin/env bash
# B3b verification in one go on the build host, after the wasm core is built (a build, or
# scripts/core-image.sh): the git remote's test (and kicad-cli 10.0 on its clone), the import tests,
# then the suites that drive the documents (boards, projects, history), then the service image, its
# end-to-end test and its git remote. Steps run one after another (the browser tests use fixed ports).
#   scripts/compare/b3b-all.sh [step ...]     (default: all; names below)
# Logs: build/logs/b3b-all-<step>.log; exit codes in build/logs/b3b-all.status ("done" at the end).
# Meant to run detached (setsid nohup), so it survives the caller going away.
set -uo pipefail
. "$(dirname "$0")/../lib/common.sh"

status=$LOGS/b3b-all.status
mkdir -p "$LOGS"
: >"$status"
wanted=("$@")
step() { # name command...
  local name=$1 rc
  shift
  if [ ${#wanted[@]} -gt 0 ] && [[ " ${wanted[*]} " != *" $name "* ]]; then return 0; fi
  echo "$name running $(date -u +%TZ)" >>"$status"
  "$@" >"$LOGS/b3b-all-$name.log" 2>&1
  rc=$?
  echo "$name $rc $(date -u +%TZ)" >>"$status"
  return 0
}

S=$ROOT/scripts
# B3b
step git bash "$S/git-test.sh" git kicad
# B3a, and the suites around the documents
step import bash "$S/import-test.sh" store flow cairo webgpu
step collab bash "$S/collab-test.sh"
step collab-webgpu env RENDERER=webgpu bash "$S/collab-test.sh"
step project bash "$S/project-test.sh"
step history bash "$S/history-test.sh"
# the image, then its end-to-end test and its git remote
step image docker build -t sharedcopper:b3b "$ROOT"
step deploy bash "$S/deploy-test.sh" sharedcopper:b3b
step git-image bash "$S/git-image-test.sh" sharedcopper:b3b
step image-clean docker image rm sharedcopper:b3b
echo "done $(date -u +%TZ)" >>"$status"
cat "$status"
