# Parity: schematic, the rest of pcbnew, libraries, then a cloud part database

## Goal

User, 2026-11-24: "Keep going. Get to general feature parity. Eventually I think we'll have a full
cloud backend", corrected right after to "*part database": a full cloud part database. SharedCopper should do what KiCad's schematic and PCB editors do, collaboratively,
on KiCad's own code (same approach as M2–M6: GUI-free parts of KiCad in the WASM core, the UI in
TypeScript, every edit a collaboration op). The PCB-side history and build notes are in
`plans/prototype.md` (M0–M6); this plan continues its numbering.

## Environment

As `plans/prototype.md` ("Environment / context"): builds and browser tests on `sentinel` through
`rbuild`, KiCad pinned in `kicad.lock`, patches in `patches/kicad/` authored on branch `web` of
`upstream/kicad`. Each milestone runs in its own worktree with its own sentinel checkout. Push to
`master` and deploy without asking (repo `CLAUDE.md`).

## Decisions already made (don't re-ask)

- PCB first, schematic second: confirmed by the user 2026-11-24 ("Yes. Keep going").
- Order (Claude, 2026-11-24): schematic core → schematic viewer + projects → schematic editing →
  schematic ↔ PCB sync → the rest of pcbnew → library editors → 3D. The cloud part database is a
  separate track that starts once the symbol chooser exists (M9).
- Same approach as the PCB: KiCad's own engine code in the core (eeschema's `SCHEMATIC`, `SCH_IO`
  KiCad s-expression plugin, `CONNECTION_GRAPH`, `ERC_TESTER`, netlist exporters, `SCH_PAINTER`),
  frameless splits of GUI tools as KiCad patches, collaboration ops as the IPC API's protobuf
  (master has `api/proto/schematic/*` and `eeschema/api/api_handler_sch.cpp`).
- A "project" is the unit users open: `.kicad_pro` + the `.kicad_sch` hierarchy + `.kicad_pcb`
  (+ project libraries). Boards opened alone keep working.

## Milestones

### M7: schematic core in WASM  — current
Exit criteria (as M0's): eeschema's model in the same core as pcbnew (one `.wasm`, one native
harness); load → save byte-identical to native `kicad-cli` (pristine pinned commit) on a schematic
corpus (KiCad demos' hierarchies + `qa/data/eeschema`); connectivity (net list), ERC (counts and
markers native == wasm == kicad-cli), netlist export (KiCad s-expr) identical; timings and `.wasm`
size delta.
1. [ ] Link eeschema's engine with pcbnew's (the duplicate `KIFACE_GETTER`, per-face names; a
       `eeschema_core` STATIC like `pcbnew_core`, settings registration in the headless kiface)
2. [ ] Harness commands + Embind: `sch load/save/erc/netlist`, symbol library resolution (embedded
       symbols in the `.kicad_sch` first; pinned kicad-symbols later, as `fplib.lock`)
3. [ ] Corpus comparison script (`scripts/compare/sch-suite.sh`) and results doc
4. [ ] Regression: M0 suite unchanged, image builds, `deploy-test.sh`

### M8: schematic viewer and projects
`SCH_PAINTER` on the same GAL (Cairo + WebGPU), sheet navigation, project upload (zip or folder),
project page listing sheets and board, cross-probing schematic ↔ PCB (select in one, highlight in
the other), per-user view state for schematics.

### M9: collaborative schematic editing
Selection on `EE_SELECTION_TOOL` (as M5), move/drag (wires follow), wires/buses/junctions/labels/
no-connects, symbols from pinned kicad-symbols (chooser), properties/fields, rotate/mirror, copy/paste,
annotate, ERC panel with markers, two-browser test, KiCad 10.0.8 round trip of `.kicad_sch`.

### M10: schematic ↔ PCB
Update PCB from Schematic (`BOARD_NETLIST_UPDATER`) as one op group, Update Schematic from PCB,
footprint assignment, BOM export.

### M11: the rest of pcbnew
M4 follow-ups (diff pairs, length tuning, zone cutouts/rule areas/multi-layer, project and user
libraries, paste preview), drawing tools (lines, arcs, rects, polygons, text, dimensions), Board
Setup (layers, design rules, net classes, custom rules), DRC panel, teardrops, fab outputs as jobs
(Gerber, drill, position, STEP), groups as ops.

### M12: library editors
Symbol editor and footprint editor on the same tools, project libraries stored with the project.

### M13: 3D viewer
### Cloud part database track (after M9, when the symbol chooser exists)
A shared parts store: each part = symbol + footprint + fields (MPN, manufacturer, datasheet,
supplier numbers, value/rating parameters), searchable from the symbol and footprint choosers.
Recommendation: serve it over KiCad's own HTTP library protocol (`.kicad_httplib`, KiCad 8+), so
desktop KiCad can use the same database, with the parts store behind an interface and one real
backend (a SQL database in the SharedCopper server). Later: accounts, project storage, server-side
per-user view state (replaces `BrowserViewStateStore`), remote compute workers (report §3.4b).
Needs the user's choices (where it's hosted, who can edit, seed data source) before infra work.

## Findings / gotchas

## Progress

## Open questions

## Things not to do

- Everything in `plans/prototype.md` "Things not to do" applies.
