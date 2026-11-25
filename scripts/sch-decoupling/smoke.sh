#!/usr/bin/env bash
# M10 h core-level test: decoupling links on the schematic (core-harness/src/sch_decoupling.h).
# scripts/project-sync/smoke.sh with scripts/project-sync/steps-decoupling.json on three copies of each
# project (two clients and the server), the native and the wasm harness: capacitor symbols' "Decouples"
# fields set as the page's pick tool sets them (one op group each: a part, a part and its supply pin,
# a pin the part does not have, cleared), a footprint-only claim on the board, an undo, and Update PCB
# carrying the symbols' fields to the footprints; after each, every copy lists the same links (the
# board's matching of pins where it has the part, the schematic's own otherwise) and native == wasm.
#
#   scripts/sch-decoupling/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/sch-decoupling/ (the project-sync smoke's files, summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/sch-decoupling STEPS=$ROOT/scripts/project-sync/steps-decoupling.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "$@"
