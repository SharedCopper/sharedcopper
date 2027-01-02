#!/usr/bin/env bash
# M10 and M11 verification in one go on the build host, after the wasm core and the native harness are built
# (scripts/build-kicad-wasm.sh build core-harness kicad-web-core; scripts/build-native.sh harness):
# the M11 and M10 tests, then every existing suite, then the service image and its end-to-end test. Steps run
# one after another (the browser tests use fixed ports).
#   scripts/compare/m10-all.sh [step ...]     (default: all; names below)
# An increment runs the steps its changes need (the tiered gate, plans/parity.md "Gate"): the list
# scripts/compare/gate-steps.py prints from scripts/compare/gate-map.txt. A new step goes in that map's areas too.
# Logs: build/logs/m10-all-<step>.log; exit codes in build/logs/m10-all.status ("done" at the end).
# Meant to run detached (setsid nohup), so it survives the caller going away.
set -uo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$(dirname "$0")/../images.sh"

status=$LOGS/m10-all.status
mkdir -p "$LOGS"
: >"$status"
wanted=("$@")
known=$(sed -n 's/^step \([^ ]*\) .*/\1/p' "$0")
for w in "${wanted[@]}"; do
  grep -qx -- "$w" <<<"$known" || { echo "m10-all.sh: no step named $w" | tee -a "$status" >&2; exit 2; }
done
# The host's gate lock, one step at a time: the browser tests use fixed ports, so steps never overlap, but builds and
# other runs' waits do. Runs queue first come, first served for each step (a ticket per waiting step in
# $GATE_QUEUE), so a short rerun goes ahead at the next step boundary instead of waiting out a full gate. A run
# started under a wrapper that holds the lock for its whole run (`flock ~/build/.m10-run.lock ...`, the old way) uses
# its wrapper's hold rather than waiting on it.
GATE_LOCK=$HOME/build/.m10-run.lock
GATE_QUEUE=$HOME/build/.m10-run.queue
mkdir -p "$GATE_QUEUE"
exec 8>>"$GATE_LOCK"
lock_held_above() { # is the gate lock held by this run's own wrapper (an ancestor process)?
  local ino holder p
  ino=$(stat -c %i "$GATE_LOCK")
  holder=$(awk -v ino="$ino" '$2 == "FLOCK" { n = split($6, f, ":"); if (f[n] == ino) print $5 }' /proc/locks)
  [ -n "$holder" ] || return 1
  p=$PPID
  while [ "$p" -gt 1 ]; do
    grep -qx "$p" <<<"$holder" && return 0
    p=$(ps -o ppid= -p "$p" | tr -d ' ')
    [ -n "$p" ] || return 1
  done
  return 1
}
gate_acquire() { # name
  local me t first
  lock_held_above && return 0
  me=$GATE_QUEUE/$(date +%s%N)-$$
  : >"$me"
  until
    for t in "$GATE_QUEUE"/*; do grep -qa m10-all.sh "/proc/${t##*-}/cmdline" 2>/dev/null || rm -f "$t"; done
    first=$(ls "$GATE_QUEUE" | sort | head -1)
    [ "$GATE_QUEUE/$first" = "$me" ] && flock -n 8
  do
    [ -n "${waiting:-}" ] || { waiting=1; echo "$1 waiting $(date -u +%TZ)" >>"$status"; }
    sleep 2
  done
  rm -f "$me"
  unset waiting
}
trap 'rm -f "$GATE_QUEUE"/*-$$' EXIT
step() { # name command...
  local name=$1 rc
  shift
  if [ ${#wanted[@]} -gt 0 ] && [[ " ${wanted[*]} " != *" $name "* ]]; then return 0; fi
  gate_acquire "$name"
  echo "$name running $(date -u +%TZ)" >>"$status"
  "$@" >"$LOGS/m10-all-$name.log" 2>&1 8>&-
  rc=$?
  flock -u 8
  echo "$name $rc $(date -u +%TZ)" >>"$status"
  return 0
}

# The service image. Its core is the one the suites ran: scripts/core-image.sh's image (build/wasm/core-image) as the
# Dockerfile's `core` stage, when the tree's module is still that one; otherwise (a core built in the tree, or none
# recorded) the image builds its own core stage, as it says first in the step's log.
image_build() { # tag
  local ref sum
  if read -r ref sum 2>/dev/null <"$BUILD/wasm/core-image" &&
    [ "$(sha256sum "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.wasm" 2>/dev/null | cut -d' ' -f1)" = "$sum" ] &&
    docker image inspect "$ref" >/dev/null 2>&1; then
    echo "image: core stage from $ref (scripts/core-image.sh's, the core the suites ran)"
    docker build --label sentinel.gc=ephemeral --build-context core=docker-image://"$ref" -t "$1" "$ROOT"
  else
    echo "image: no recorded core-image.sh core matches build/wasm/kicad/extra/core-harness: building the core stage"
    docker build --label sentinel.gc=ephemeral -t "$1" "$ROOT"
  fi
}

S=$ROOT/scripts
# the server's job runner (no core)
step jobs in_image playwright node "$ROOT/server/test/jobs-test.ts"
# the router seam (no core, no router)
# What KiCad says of a file it can't read, and that a sheet it can't read isn't taken for an empty one
step load-errors in_image playwright node "$ROOT/server/test/load-errors-test.ts" --core "$BUILD/wasm/kicad/extra/core-harness"
step router in_image playwright node "$ROOT/server/test/router-test.ts"
# the board rules a DSN leaves out, through the wasm core (no router)
step router-rules in_image playwright node "$ROOT/server/test/router-rules-test.ts" --core "$BUILD/wasm/kicad/extra/core-harness" --demos "$BUILD/src/kicad/demos"
# the autoroute runs' metrics (no core, no router)
step metrics in_image playwright node "$ROOT/server/test/metrics-test.ts"
# KiCad's catalog of themes and libraries, and the canvases' color themes
step catalog in_image playwright node --test "$ROOT/server/test/catalog-test.ts"
step themes bash "$ROOT/scripts/themes-test.sh"
# other tools' boards (plans/core-size.md)
step convert bash "$S/convert/suite.sh"
step convert-test bash "$S/convert-test.sh"
# M11
step pcb-drawing-smoke bash "$S/pcb-drawing/smoke.sh"
step import-graphics bash "$S/import-graphics/suite.sh"
step pcb-drawing bash "$S/pcb-drawing-test.sh" cairo webgpu
step item-properties-smoke bash "$S/item-properties/smoke.sh"
step item-properties bash "$S/item-properties-test.sh" cairo webgpu
step track-edit-smoke bash "$S/track-edit/smoke.sh"
step track-via bash "$S/track-via-test.sh" cairo webgpu
step cleanup-edit-smoke bash "$S/cleanup-edit/smoke.sh"
step bulk-edit-smoke bash "$S/bulk-edit/smoke.sh"
step cleanup-teardrops bash "$S/cleanup-teardrops-test.sh" cairo webgpu
step board-commands-smoke bash "$S/board-commands/smoke.sh"
step board-commands bash "$S/board-commands-test.sh" cairo webgpu
step board-moves-smoke bash "$S/board-moves/smoke.sh"
step board-moves bash "$S/board-moves-test.sh" cairo webgpu
step place-vias-smoke bash "$S/place-vias/smoke.sh"
step place-vias bash "$S/place-vias-test.sh" cairo webgpu
step via-stitch-smoke bash "$S/via-stitch/smoke.sh"
step via-stitch bash "$S/via-stitch-test.sh" cairo webgpu
step via-stack-smoke bash "$S/via-stack/smoke.sh"
step via-stack bash "$S/via-stack-test.sh" cairo webgpu
step board-variants bash "$S/board-variants-test.sh" cairo webgpu
step ordering in_image playwright node "$ROOT/server/test/ordering-test.ts" --core-dir "$BUILD/wasm/kicad/extra/core-harness"
step order bash "$S/order-test.sh" cairo webgpu
step board-fields-smoke bash "$S/board-fields/smoke.sh"
step board-fields bash "$S/board-fields-test.sh" cairo webgpu
step sub-grid-smoke bash "$S/sub-grid/smoke.sh"
step sub-grid bash "$S/sub-grid-test.sh" cairo webgpu
step router-tracks-smoke bash "$S/router-tracks/smoke.sh"
step router-tracks bash "$S/router-tracks-test.sh" cairo webgpu
step microwave-smoke bash "$S/microwave/smoke.sh"
step microwave bash "$S/microwave-test.sh" cairo webgpu
step generator-edit-smoke bash "$S/generator-edit/smoke.sh"
step generator-edit bash "$S/generator-edit-test.sh" cairo webgpu
step board-setup-smoke bash "$S/board-setup/smoke.sh"
step board-setup bash "$S/board-setup-test.sh" cairo webgpu
step import-settings bash "$S/import-settings-test.sh" cairo webgpu
step pcb-exports-smoke bash "$S/pcb-exports/smoke.sh"
step pcb-exports bash "$S/pcb-exports-test.sh" cairo webgpu
step drc-smoke bash "$S/drc/smoke.sh"
step drc bash "$S/drc-test.sh" cairo webgpu
step net-find-smoke bash "$S/net-find/smoke.sh"
step net-find bash "$S/net-find-test.sh" cairo webgpu
step find-properties-smoke bash "$S/find-properties/smoke.sh"
step find-properties bash "$S/find-properties-test.sh" cairo webgpu
step compare-file bash "$S/compare-file-test.sh" cairo webgpu
step board-files-smoke bash "$S/board-files/smoke.sh"
step board-files bash "$S/board-files-test.sh" cairo webgpu
step net-chains-smoke bash "$S/net-chains/smoke.sh"
step net-chains bash "$S/net-chains-test.sh" cairo webgpu
step library-links-smoke bash "$S/library-links/smoke.sh"
step library-links bash "$S/library-links-test.sh" cairo webgpu
step inspect-smoke bash "$S/inspect/smoke.sh"
step inspect bash "$S/inspect-test.sh" cairo webgpu
step measure-smoke bash "$S/measure/smoke.sh"
step measure bash "$S/measure-test.sh" cairo webgpu
step pcb-skew-smoke bash "$S/track-skew/smoke.sh"
step track-skew bash "$S/track-skew-test.sh" cairo webgpu
step saved-views-smoke bash "$S/saved-views/smoke.sh"
step saved-views bash "$S/saved-views-test.sh" cairo webgpu
step board-tables-smoke bash "$S/board-tables/smoke.sh"
step board-tables bash "$S/board-tables-test.sh" cairo webgpu
step board-reannotate-smoke bash "$S/board-reannotate/smoke.sh"
step board-reannotate bash "$S/board-reannotate-test.sh" cairo webgpu
step board-append-smoke bash "$S/board-append/smoke.sh"
step board-append bash "$S/board-append-test.sh" cairo webgpu
step repeat-layout-smoke bash "$S/repeat-layout/smoke.sh"
step repeat-layout bash "$S/repeat-layout-test.sh" cairo webgpu
step layer-pairs-smoke bash "$S/layer-pairs/smoke.sh"
step layer-pairs bash "$S/layer-pairs-test.sh" cairo webgpu
step net-colors-smoke bash "$S/net-colors/smoke.sh"
step net-colors bash "$S/net-colors-test.sh" cairo webgpu
step constraints-smoke bash "$S/constraints/smoke.sh"
step constraints bash "$S/constraints-test.sh" cairo webgpu
# M13
step view3d-smoke bash "$S/view3d/smoke.sh"
step view3d bash "$S/view3d-test.sh"
# M14
step gerber-smoke bash "$S/gerber/smoke.sh"
step gerbers bash "$S/gerbers-test.sh" cairo webgpu
# M12
step library-fields-smoke bash "$S/library-fields/smoke.sh"
step library-fields bash "$S/library-fields-test.sh" cairo webgpu
step lib-compare-smoke bash "$S/lib-compare/smoke.sh"
step library-compare bash "$S/library-compare-test.sh" cairo webgpu
step part-image bash "$S/part-image-test.sh" cairo webgpu
step symbol-uses-smoke bash "$S/symbol-uses/smoke.sh"
step find-symbols bash "$S/find-symbols-test.sh" cairo webgpu
step delete-items bash "$S/delete-items-test.sh" cairo webgpu
step git-start bash "$S/git-start-test.sh"
step footprint-wizard bash "$S/footprint-wizard-test.sh" cairo webgpu
step library-tables-smoke bash "$S/library-tables/smoke.sh"
step library-tables bash "$S/library-tables-test.sh" cairo webgpu
step library-editor-smoke bash "$S/library-editor/smoke.sh"
step library-editor bash "$S/library-editor-test.sh" cairo webgpu
step footprint-editor-smoke bash "$S/library-editor/smoke.sh" footprints
step footprint-editor bash "$S/footprint-editor-test.sh" cairo webgpu
step library-loop bash "$S/library-loop-test.sh" cairo webgpu
step org-libraries bash "$S/org-libraries-test.sh" cairo webgpu
step project-files bash "$S/project-files-test.sh" cairo webgpu
step other-half bash "$S/other-half-test.sh" cairo webgpu
step sharing bash "$S/sharing-test.sh" cairo webgpu
step touch bash "$S/touch-test.sh" cairo webgpu
step follow bash "$S/follow-test.sh" cairo
step checks bash "$S/checks-test.sh" cairo
step remote-fill bash "$S/remote-fill-test.sh" cairo
step sch-history bash "$S/sch-history-test.sh" cairo
# (a shorter history than the measurements in docs/build/b1-results.md)
step history env HISTORY_GROUPS=1000 bash "$ROOT/scripts/history-test.sh" bench ops cairo
step merge-copy bash "$S/merge-copy-test.sh" cairo
step areas bash "$S/areas-test.sh" cairo
step offline bash "$S/offline-test.sh" cairo
step plugin-smoke bash "$S/plugins/smoke.sh"
step plugins bash "$S/plugins-test.sh"
step simulator-smoke bash "$S/simulator/smoke.sh"
step browsers bash "$S/browsers-test.sh"
step design-blocks bash "$S/design-blocks-test.sh" cairo webgpu
step sch-groups-smoke bash "$S/sch-groups/smoke.sh"
step sch-shapes-smoke bash "$S/sch-shapes/smoke.sh"
step sch-commands-smoke bash "$S/sch-commands/smoke.sh"
step sheet-drawing bash "$S/sheet-drawing-test.sh" cairo webgpu
step design-blocks-smoke bash "$S/design-blocks/smoke.sh"
# M10
step project-sync-smoke bash "$S/project-sync/smoke.sh"
step project-sync-oracle bash "$S/project-sync/oracle.sh" "$BUILD/project-sync/fplib"
step project-sync bash "$S/project-sync-test.sh" cairo webgpu
# pin swaps: the core, and two browsers with a stand-in router
step pin-swap-smoke env STEPS="$S/project-sync/swap" OUT="$BUILD/project-swap" bash "$S/project-sync/smoke.sh"
step pin-swap bash "$S/pin-swap-test.sh"
step cvpcb-smoke bash "$S/cvpcb/smoke.sh"
step cvpcb bash "$S/cvpcb-test.sh" cairo webgpu
step sch-decoupling-smoke bash "$S/sch-decoupling/smoke.sh"
step sch-decoupling bash "$S/sch-decoupling-test.sh" cairo webgpu
# the pin planner: the chip modules, and two browsers
step pin-planner bash "$S/pin-planner-test.sh"
step fields-table-smoke bash "$S/fields-table/smoke.sh"
step fields-table bash "$S/fields-table-test.sh" cairo webgpu
step sch-symbols-smoke bash "$S/sch-symbols/smoke.sh"
step sch-symbols bash "$S/sch-symbols-test.sh" cairo webgpu
step sch-setup-smoke bash "$S/sch-setup/smoke.sh"
step sch-setup bash "$S/sch-setup-test.sh" cairo webgpu
step page-settings bash "$S/page-settings-test.sh" cairo webgpu
step drawing-sheet-smoke bash "$S/drawing-sheet/smoke.sh"
step drawing-sheet bash "$S/drawing-sheet-test.sh"
step side-bar-keys bash "$S/side-bar-keys-test.sh"
step command-search bash "$S/command-search-test.sh"
step arrow-keys bash "$S/arrow-keys-test.sh"
step guide bash "$S/guide-test.sh"
step places bash "$S/places-test.sh"
step tool-pointers bash "$S/tool-pointers-test.sh" chromium
step sch-find-smoke bash "$S/sch-find/smoke.sh"
step sch-find bash "$S/sch-find-test.sh" cairo webgpu
step sch-exports-smoke bash "$S/sch-exports/smoke.sh"
step sch-exports bash "$S/sch-exports-test.sh" cairo webgpu
step jobsets-smoke bash "$S/jobsets/smoke.sh"
step jobsets bash "$S/jobsets-test.sh" cairo
# M9
step sch-collab-smoke bash "$S/sch-collab/smoke.sh"
step sch-collab bash "$S/sch-collab-test.sh" cairo webgpu
# M8
step project bash "$S/project-test.sh"
step loading bash "$S/loading-test.sh"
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
step zone-edits bash "$S/zones/edits.sh"
step basics-smoke bash "$S/basics/smoke.sh"
step board-module-smoke bash "$S/board-module/smoke.sh"
step asserts-smoke bash "$S/asserts/smoke.sh"
step selection-smoke bash "$S/selection/smoke.sh"
step placement-smoke bash "$S/placement/smoke.sh"
# browser suites
step collab bash "$S/collab-test.sh"
step collab-webgpu env RENDERER=webgpu bash "$S/collab-test.sh"
step layout bash "$S/layout-test.sh"
step zone-manager bash "$S/zone-manager-test.sh" cairo webgpu
step selection bash "$S/selection-test.sh"
step placement bash "$S/placement-test.sh"
step viewstate bash "$S/viewstate-test.sh"
step zoom bash "$S/zoom-test.sh"
step gpu bash "$S/gpu-test.sh"
step decoupling bash "$S/decoupling-test.sh"
step exchange bash "$S/exchange-test.sh"
# the service image
# per checkout: another run's steps may come between image and deploy
IMAGE=sharedcopper:gate-$(basename "$ROOT" | tr '[:upper:]' '[:lower:]')
step image image_build "$IMAGE"
step deploy bash "$S/deploy-test.sh" "$IMAGE"
echo "done $(date -u +%TZ)" >>"$status"
