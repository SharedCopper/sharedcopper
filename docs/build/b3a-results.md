# B3a results: import files into a project

Plan: [plans/parity.md](../../plans/parity.md) (B3, B3a). Design: "Project settings" and "Imports" in
[collab-protocol.md](../design/collab-protocol.md). API, storage and the command-line client:
[deploy.md](../deploy.md), "Importing files into a project". Everything below ran on `sentinel` (24
threads, Docker), rbuild checkout `~/build/KiCadWeb-9a0753f6` (its `build/` seeded from B1's
`~/build/KiCadWeb-3aae0330`; the wasm core from the image build's `core` stage, `scripts/core-image.sh`,
since B3a changes only `core-harness/`, no KiCad patch), on 2026-11-25.

![The dry run's summary in Update Files (Cairo)](img/b3a-summary.png)

## What was built

- **`POST /api/projects/<id>/files`** (`server/src/projects.ts` `importFiles`, `server/src/import.ts`):
  changed files in, a dry run or an import out. Sheets become one schematic op group, a `.kicad_pcb` one
  board op group (each one version, labelled with `author` and `source`: "Update files
  (ESP-XB2@9e93807): ..."), libraries, library tables and settings replace the project's files.
  `base`/`409`/`force` as specified; `422` for files that can't be expressed as edits. Every file version
  is kept (`blobs/<sha256>`), the import log (`imports.jsonl`, `GET .../imports`) says which import put
  which version in and which document versions it made.
- **The `.kicad_pro` as an op** (`core-harness/src/project_file.h`): a pseudo item `project-file` in both
  documents; setting it is KiCad's own project load (`PROJECT_FILE::LoadFromFile`, every nested settings
  object, then `SynchronizeNetsAndNetClasses`). The board's project file after each such group is kept by
  seq (`ProjectFileStore`, `project-files/<seq>.kicad_pro`) so rebuilds use the rules of their time, and
  DRC, fills, exports and joiners use the current one.
- **The command-line client** (`scripts/project/update-pcb.ts`): joins a live project's schematic and board
  as a collaborator (the app's session and core Worker code in Node, as `scripts/exchange/`), runs Update
  PCB from Schematic (dry run, then one group naming the schematic's seq), Update Footprints from library
  (the project's own libraries first), DRC on the server, and checks that the board's footprints kept
  their places and its tracks and vias are unchanged.
- **Update Files…** in the project page's ⋯ menu (`app/src/collab/update-files.ts`): drop files or a
  folder (or choose them), the dry run's summary, the confirm, then Update PCB from Schematic. Pages reload
  the project's files when an import replaced libraries (`files` message), the importing page coming back
  on the last step. Copy reviewed by Gemini 4 Neon (all eleven suggestions taken).
- **Core fixes found on the way** (each tested below):
  - a modify may change an item's type (the ESP-XB2 generator reuses a UUID for another kind of item):
    the item is replaced;
  - a schematic group may not leave two items or pins of one sheet file with the same id: eeschema's
    connectivity throws on that screen *after* the commit ("Duplicate connectivity source identity"), with
    the items in; the group's end state is checked first and refused, and C++ exceptions in an apply come
    back as a refused group instead of unwinding into the session;
  - a board's project made active unloaded a schematic's project opened before it (the next call into
    the schematic trapped, "function signature mismatch", in `SCHEMATIC::Settings()`; found with a
    `--profiling-funcs` build): the likely cause of production's broken schematic saves (ISSUES.md);
  - Change/Update Footprints looked only in the official libraries: they now search the project's
    footprint library table first when its schematic is open (the page's Update Footprint too).
- **Import comparisons by `fp`** (KiCad's s-expression of an item), not by state: a board item's protobuf
  state carries a per-load board id (ISSUES.md). Items a file leaves without a UUID are matched by kind and
  place, so importing the same files twice changes nothing.

## The ESP-XB2 flow on a copy

The copy: the project's files as uploaded to the live server and its board as live there at seq 99 (read
with `GET .../files/<path>` and `GET /api/boards/d805329c64/download?format=native`; nothing written there),
in a server of this checkout. The import: ESP-XB2 `9e93807`'s `hardware/pcb/head/esp-xb2-head.kicad_sch`,
`hardware/pcb/lib/ESP-XB2.kicad_sym` and `Castellated_1x1.kicad_mod` (J2's footprint, which changed in
`deab977`), and the ESP-XB2 working tree's `.kicad_pro` (the 0.09 mm minimums; not yet committed there).
`scripts/project/flow-test.ts` (`scripts/import-test.sh flow`):

| Step | Result |
|---|---|
| HTTP dry run | 200: schematic "Edited 105 symbols, drew 96 wires, and 265 other edits" (adds C33–C36, D9, R45, U8), PCB "Changed the project settings", `lib/ESP-XB2.kicad_sym` and `Castellated_1x1.kicad_mod` replaced; nothing changed |
| HTTP import | 200: schematic version 1, PCB version 1; again on the old base: 409 |
| Update PCB without re-linking | refused by the client: KiCad would add all 66 footprints again (the generated board's footprint paths are `/<root sheet>/<symbol>`, which KiCad 10 does not match), nothing sent |
| Update PCB, `relink: true` | one group, 73 ops: 7 footprints added (U8, R45, D9, C33–C36), 66 re-linked and updated; U1 pins 16 and 18 on IMU_INT1 and IMU_INT2 |
| Update Footprints J2 | one group; J2's pad 1 is the library's new 2.1 × 2.6 mm, 1.3 mm drill |
| DRC on the server | seq 3: 149 violations, 166 unconnected (the new parts are unrouted and spread below the board; 73 `lib_footprint_issues`) |
| Every footprint of the live board | 66 of 66 where they were (position, rotation, side) |
| Every track, arc and via of the live board | 46 of 46 unchanged (their file text but the net number) |
| The project download | `.kicad_pro` with `min_clearance` and `min_track_width` 0.09 |

## Store level (`server/test/import-test.ts`)

All checks pass: a schematic opened before the first board still saves (the production trap); the dry run
(new parts named, exact, the PCB's one op, the libraries, nothing changed); the import (one version each,
author and source in the history, the same files again change nothing, the board's rules are the
imported ones); two clients of each document converge on the broadcast, with the new rules, and are told
to reload the files; the import log and its blobs; DRC with the board's current project file; after a
restart the board keeps the new rules and its version before the import rebuilds with the old ones; undo
by restoring version 0 (466 schematic ops, 1 board op) gives back the sheets byte for byte and the old
rules; a stale base is a 409 listing the version in between, nothing changed, and `force` takes it; a
board file is one modify of one footprint, exact, and a stale base on it a 409; KiCad's
complex_hierarchy demo: a root sheet without one of its sheets removes it, the hierarchy again adds it
back with its file, exact.

## In the browser (`app/test/update-files.mjs`, Cairo and WebGPU)

Two pages (Alice and Bob) on a copy of the ESP-XB2 project, every step passing on both renderers:
Alice's ⋯ > Update Files… with the four files chosen one by one (the libraries by their names alone,
which the server places in `lib/`, saying so): the summary names the new parts, the project file with the
PCB's rules, and the replaced libraries, and warns that the page will reload; nothing changes until
Update Files. Then one schematic and one PCB version by Alice, both pages reload the project's files
(Bob's on his own), Alice's comes back on the last step ("Files updated: schematic version 1 and PCB
version 1. The page reloaded for library changes." and Update PCB from Schematic…), the two pages'
sheets and boards equal the server's, and Update PCB from Schematic… opens pcbnew's panel with KiCad's
report. At 390 px wide the dialog fits and the same files again have nothing to update. Restoring
version 0 of each document from Alice's page (B1) gives back the sheets and the 0.15 mm rules.

![The last step after the reload](img/b3a-done.png)

## Everything else

`scripts/compare/b3a-all.sh` in a copy of the checkout (`~/build/KiCadWeb-b3a-reg`), on the branch merged
with master (B1b, M10 h), 2026-11-25 4:45–5:08 PM PST (00:45–01:08Z): the import tests above, `collab-test.sh`
(Cairo and WebGPU), `project-test.sh` (P20 updated for the menu's new first entry), `history-test.sh` (with
B1b's), `sch-collab-test.sh`, `project-sync-test.sh` and
`cvpcb-test.sh` (Cairo and WebGPU), `exchange-test.sh`, the image (`docker build`) and `deploy-test.sh` on it:
all pass. The core-level smokes that compare the native harness with the wasm core were not run (this
checkout has no native build); the apply-path changes are covered by the store test and the browser
suites above.

## Notes

- DRC's counts on the board before Update PCB are the same with the 0.15 and the 0.09 minimums (78
  violations, 142 unconnected): the Default net class's 0.1 mm clearance and 0.15 mm width govern there.
  The rules reach DRC (the job loads the board with its project file now), they just don't change what it
  finds on this board.
- What an import does not do yet: move an item to another sheet file (a renamed sheet file: 422), add a
  board to a project without one, or merge: a conflict is refused or forced, never merged (B3b's
  fast-forward-only remote needs no merge).
