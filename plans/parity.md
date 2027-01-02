# Parity: schematic, the rest of pcbnew, libraries, then a cloud part database

## Goal

User, 2026-11-24: "Keep going. Get to general feature parity. Eventually I think we'll have a full
cloud backend", corrected right after to "*part database": a full cloud part database. SharedCopper should do what KiCad's schematic and PCB editors do, collaboratively,
on KiCad's own code (same approach as M2–M6: GUI-free parts of KiCad in the WASM core, the UI in
TypeScript, every edit a collaboration op). The PCB-side history and build notes are in
`plans/prototype.md` (M0–M6); this plan continues its numbering.
Core download size (wx GUI code, other tools' importers): [core-size.md](core-size.md).

## Environment

As `plans/prototype.md` ("Environment / context"): builds and browser tests on `sentinel` through
`rbuild`, KiCad pinned in `kicad.lock`, patches in `patches/kicad/` authored on branch `web` of
`upstream/kicad`. Each milestone runs in its own worktree with its own sentinel checkout. Push to
`master` and deploy without asking (repo `CLAUDE.md`).

### Gate: how an increment is checked (since 2026-12-17, [gate-speed.md](gate-speed.md))

- **Each increment: the tiered gate.** Build the native harness and the wasm core (`scripts/build-native.sh
  harness`, `WITH_CLI=1 scripts/core-image.sh`), then run the steps its changes need:
  `bash scripts/compare/m10-all.sh $(python3 scripts/compare/gate-steps.py)`. Pick the steps in the worktree (it
  needs `origin/master`) and pass them to the gate script on sentinel; `--explain` says why each runs. Every smoke,
  `jobs`, `app`, `image` and `deploy` always run; a change runs the suites `scripts/compare/gate-map.txt` maps it to,
  and a path the map doesn't know runs everything. An increment that adds a step adds it to an `area` in the map (the
  script refuses a step in none) and, for its own code, a line naming its steps.
- **The full `m10-all.sh`** (no arguments): once when a milestone finishes, before merging any change to shared
  infrastructure (the map sends those paths to `all`: the gate scripts, `scripts/lib`, the Dockerfile, the wasm and
  native build scripts, `web/`, the locks), and whenever the tiered list comes out full anyway.
- Write which it was in the increment's "Every suite" line (tiered: the step count and `gate-steps.py`'s base).
- **The lock is per step** (since 2026-12-18): `m10-all.sh` queues for `~/build/.m10-run.lock` before each step, first
  come, first served, so a rerun goes ahead at the next step boundary. A gate script takes only its tree's rbuild lock
  (`~/build/.locks/<tree>`), checks out its snapshot, builds, and runs `m10-all.sh`: don't wrap it in
  `flock ~/build/.m10-run.lock` (that still works, but holds every other run off for the whole gate).
- Fresh trees start warm: one ccache per host (`~/.cache/sharedcopper/ccache`) and a ccache mount in the image's
  KiCad stages (docs/build/README.md "Compiler cache"); the gate's `image` step reuses `core-image.sh`'s core.

## Decisions already made (don't re-ask)

- PCB first, schematic second: confirmed by the user 2026-11-24 ("Yes. Keep going").
- Order (Claude, 2026-11-24): schematic core → schematic viewer + projects → schematic editing →
  schematic ↔ PCB sync → the rest of pcbnew → library editors → 3D. The cloud part database is B4
  below (and `plans/accounts-hosting-parts.md`), after the symbol chooser exists (M9).
- Same approach as the PCB: KiCad's own engine code in the core (eeschema's `SCHEMATIC`, `SCH_IO`
  KiCad s-expression plugin, `CONNECTION_GRAPH`, `ERC_TESTER`, netlist exporters, `SCH_PAINTER`),
  frameless splits of GUI tools as KiCad patches, collaboration ops as the IPC API's protobuf
  (master has `api/proto/schematic/*` and `eeschema/api/api_handler_sch.cpp`).
- A "project" is the unit users open: `.kicad_pro` + the `.kicad_sch` hierarchy + `.kicad_pcb`
  (+ project libraries). Boards opened alone keep working.
- **Roadmap scope** (user, 2026-11-24: "let's add everything we need to get to parity (and beyond) to
  the roadmap so other threads can keep building"): parity = desktop KiCad 10's eeschema, pcbnew,
  library editors, 3D viewer, GerbView, simulator and utilities, **plus** PCBJam's hosted product
  (pcbjam.com, checked 2026-11-24; comparison in
  [prior-art §1.1](../docs/research/prior-art-and-platform.md)). Tags: `[PCBJam: has]`,
  `[PCBJam: roadmap]`, `[PCBJam: no]`. "Beyond" items are the B track below.
- **Approval**: every parity item (M10–M18, P2, P5, P6) is approved by that request; build it
  without asking. Items marked **needs yes** add infra, cost money or need a choice only the user
  can make (hostnames, pricing, supplier accounts, a new kind of page beyond KiCad's own): ask
  first, with the exact proposal.
- **Claiming work**: a thread claims a milestone or a lettered increment by appending
  `— in progress, <thread link>` to its line and committing that before starting (as ISSUES.md);
  each milestone gets its own worktree and sentinel checkout (as M7–M9). Unclaimed items whose
  dependencies are merged can run in parallel.
- **A project's one `.kicad_pro`** (2026-11-28, M11 e2; the user's thread gave the decision): a project download
  (and git commit) takes the schematic document's project file with the `board` section, and the other board-owned
  sections (`pcbnew`, `tuning_profiles`, `component_class_settings`), from the board document's copy. Board-only
  settings are not sent to the schematic's copy.
- **KiCad 11's geometric constraints** (2026-11-30; the lead thread's decision on M11 c1's open point, recorded with
  c3's port 2026-12-13): the rest of them (the Constraints panel, the constraint tools, the solver when items move) go
  with M11 h, as proposed. c1 carries the auto constraints the drawing tools make and c2 the point editor's
  constraint drags.
- **Recommended order** (Claude, 2026-11-24): finish M9 → M10 → M11 (its increments in parallel)
  with P1/P2 alongside → M12 → M13 → M14 → the rest. B1 (history) is the cheapest big
  differentiator: the op log already holds it.

## Milestones

### M7: schematic core in WASM  — done 2026-11-24 ~6:15 AM PST (14:15Z) (started ~1:40 AM PST (09:40Z)); results: [docs/build/m7-results.md](../docs/build/m7-results.md)
Exit criteria (as M0's): eeschema's model in the same core as pcbnew (one `.wasm`, one native
harness); load → save byte-identical to native `kicad-cli` (pristine pinned commit) on a schematic
corpus (KiCad demos' hierarchies + `qa/data/eeschema`); connectivity (net list), ERC (counts and
markers native == wasm == kicad-cli), netlist export (KiCad s-expr) identical; timings and `.wasm`
size delta.
Worktree `.claude/worktrees/agent-a3f919676289b3254` (branch `worktree-agent-a3f919676289b3254`),
sentinel checkout `0760c2a5` (`.cache/` seeded from `…-1680d4fb`; deps, oracle,
wasm and native harness built cold there). KiCad clone in the worktree's `upstream/kicad` (branch
`web` rebuilt from `patches/kicad/` with `git am`: the main checkout's clone lacked 0034–0035).

Design (Claude, from the source at the pinned commit):
- Patch 0036: eeschema configured under `KICAD_WEB_CORE`; `eeschema_core` STATIC from
  `eeschema_kiface_objects`, the source set filtered like pcbnew's (dialogs, widgets, printing,
  menus/toolbars, simulator frames, sheet-pin sync, diff/merge, job and API handlers out). Importers
  that need libraries the core does not build are left out of `SCH_IO_MGR::FindPlugin`: OrCAD and
  PADS Logic (OLE images through libwmf/libemf2svg, which need JPEG), database libraries
  (ODBC/SQLite, already out per 0007).
- The duplicate `KIFACE_GETTER` never meets: neither `pcbnew.cpp` nor `eeschema.cpp` is linked. The
  real clash is `Kiface()`, which each face's code calls for its own KIFACE: eeschema's objects are
  compiled with `-DKiface=KifaceSch` (no source edit); the harness defines both.
- Patch 0037: cvpcb's two KIFACE services that ERC and the netlist exporters call
  (`testFootprintLink`, `getFootprintPadNumbers`) move unchanged to `cvpcb/cvpcb_services.cpp`; the
  harness's cvpcb face serves them, so ERC runs the footprint-link and pin-map tests as kicad-cli does.
- Patch 0038: five classes defined at namespace scope in both an eeschema and a pcbnew `.cpp` with
  different bodies (`RECTANGLE_POINT_EDIT_BEHAVIOR`, `TEXTBOX_POINT_EDIT_BEHAVIOR`,
  `LOCK_CONTEXT_MENU`, `FOOTPRINT_INFO_GENERATOR`, `TEXT_DOWNGRADE_PLAN`): inline members and vtables
  are COMDAT, so one link image keeps one of each pair silently (ODR). eeschema's copies go into
  anonymous namespaces. Found by listing class names defined in both trees.
- Harness: `core-harness/src/schematic.{h,cpp}` (compiled against eeschema's headers only; the
  headless eeschema and cvpcb kifaces; `SchLoad` = `EESCHEMA_HELPERS::LoadSchematic` as
  `getSchematic()`; `SchUpgradeSave` = `JobUpgrade`; `SchErc` = `JobSchErc`; `SchNetlist` =
  `JobExportNetlist`), CLI `core-harness sch load|save|erc|netlist|nets`, Embind `schLoad/schSave/
  schErc/schNetlist/schNets/schStats/schFree`.
- Corpus comparison: `scripts/compare/sch-suite.sh` + `sch-summarize.py`, Embind check
  `core-harness/test/sch-embind-smoke.mjs`. `sch upgrade` saves only the file it is given, so every
  sheet file of each project is upgraded on its own, in a fresh copy.
1. [x] Link eeschema's engine with pcbnew's (the duplicate `KIFACE_GETTER`, per-face names; a
       `eeschema_core` STATIC like `pcbnew_core`, settings registration in the headless kiface):
       patches 0036–0041, zero undefined symbols in the wasm link (`3b8a73e`)
2. [x] Harness commands + Embind: `sch load/save/erc/netlist`, symbol library resolution (embedded
       symbols in the `.kicad_sch` first; pinned kicad-symbols later, as `fplib.lock`) (`3b8a73e`)
3. [x] Corpus comparison script (`scripts/compare/sch-suite.sh`) and results doc
       ([docs/build/m7-results.md](../docs/build/m7-results.md), `df39717`): native == wasm on
       everything (79/79 saves, 21/21 ERC, 21/21 netlists, nets, Embind 4/4); == stock kicad-cli on
       saves and ERC, 16/21 netlists (5 differ only in unit/pin order, from 0043/0044); == kicad-cli
       with the determinism patches (`oracle-det`) on 21/21. wasm +11.2 MiB raw / +1.7 MiB brotli.
4. [x] Regression: M0 suite verdicts identical to M5's; `docker build` of the service image passes
       and `scripts/deploy-test.sh sharedcopper:m7` passes (2026-11-24 6:10 AM PST (14:10Z))

### M8: schematic viewer and projects  — started 2026-11-24 ~6:50 AM PST (14:50Z)
`SCH_PAINTER` on the same GAL (Cairo + WebGPU), sheet navigation, project upload (zip or folder),
project page listing sheets and board, cross-probing schematic ↔ PCB (select in one, highlight in
the other), per-user view state for schematics.
Worktree `.claude/worktrees/agent-a29927a1157a3febc` (branch `worktree-agent-a29927a1157a3febc`, off
`7829943`), sentinel checkout `05301382` (`.cache/` copied from `…-0760c2a5`; deps,
wasm, native harness and oracle built there). KiCad clone in the worktree's `upstream/kicad` (cloned
from the main checkout's, branch `web` rebuilt from `patches/kicad/` with `git am`).

Decisions (Claude, 2026-11-24, from the source at the pinned commit):
- **Core viewer** `core-harness/src/sch_viewer.{h,cpp}` (compiled with eeschema's headers, as
  schematic.cpp): KiCad's `SCH_VIEW` (no frame) + `SCH_PAINTER` on the same two GALs as the board:
  the Cairo buffer GAL moved out of viewer.cpp into `buffer_gal.{h,cpp}`, and `GPU_CANVAS` takes a
  schematic flag (the SCH_WIRES line pipeline and outline glyphs, as `DetermineLinePipelineKind` gives
  an eeschema frame). Both now live in a `core_harness_view` library that the board and schematic
  libraries share. KiCad patch 0045 moves `SCH_DRAW_PANEL`'s layer order and targets into free
  functions of `sch_view.cpp` (as 0021 did for pcbnew). Sheet display = `DisplayCurrentSheet` + the
  plotter's per-sheet set-up (`SetCurrentSheet`, `UpdateAllScreenReferences`,
  `SetSheetNumberAndCount`), the title block filled as `syncDrawingSheetToCurrentSheet`; render
  settings as `SCH_EDIT_FRAME::LoadSettings`/`ApplyProjectFileSettings`, or kicad-cli's
  `InitRenderSettings` in print mode (the comparison). Net highlight = `UpdateNetHighlighting`
  (`NAVIGATION_QUERY::CollectNetItems`); hit test = `CollectHits` + `GuessSelectionCandidates`
  (shortened: no selection filter or disambiguation) and `GetNode` for the net. The selection tool
  itself is M9's (frameless patch, as M5).
- **One handle space** for viewers: schematic viewer handles start at 2^20 and Embind's `viewer*`
  calls dispatch on it, so the Worker's camera and frame path is the board's. The Worker now has two
  **surfaces** ("board", "sch"), each with its own viewer, canvas, camera ops and frames; requests
  and frames carry `surface` (default board). World units on the API are nm for both (the schematic's
  100 nm IU converted), so `BoardView` serves both canvases.
- **Projects** (`server/src/projects.ts`): upload a zip or a folder (multipart files + paths); the
  shallowest `.kicad_pro` is the project, its directory's KiCad files are kept (schematics, board of the
  same name, project libraries, lib tables, settings, drawing sheets; backups and outputs skipped and
  listed), the core must load the schematic (and the board) or the upload is refused. Stored as
  `projects/<id>/{meta.json, files/...}`; the board becomes an ordinary board document with
  `project: <id>` in its meta, so every board tool and the board's journal work unchanged and a board
  alone is the same thing without a project. Download: `/api/projects/<id>/download` zips the files
  as uploaded with the board as the live document saves it (KiCad 10 export by default, as boards).
  Zip handling: `fflate` 0.8.3 (server only; the browser sends folders as files).
- **Storage for M9: one collaborative schematic document per project**, not per sheet: eeschema's
  edits span sheets (annotation renumbers symbols everywhere, a hierarchical label and its sheet pin
  are one change, a shared sheet's file serves several instances, Update from PCB touches many
  sheets), and the connection graph, ERC and the netlist are the whole hierarchy's. One seq and one
  journal for the hierarchy keep those atomic; ops address (sheet file, KIID). The board stays its own
  document (Update PCB from Schematic in M10 is an op group on the board's journal, pinned to the
  schematic's seq).
- **Page**: `/p/<id>` (and `/b/<id>` of a project's board) shows the schematic next to the board's
  live session: a Board / Schematic / Split switch (segmented control; Split from 900 px up), the
  hidden canvas kept at full size under the shown one (no resize churn), the Sheets panel (tree),
  breadcrumbs with Leave Sheet, eeschema's keys (Alt+Backspace, Page Up/Down, Alt+Left/Right, Home,
  Esc), double click enters a sheet, an item card. Cross-probing with KiCad's defaults (on selection,
  centre and zoom, nets highlighted): symbol ↔ footprint by reference, net ↔ net by name. The list page
  (`/`) lists projects with their sheet hierarchy (links to each sheet) above the boards alone.
- **View state**: the same `ViewStateStore`, keyed `project:<id>`: view mode, sheet shown, each sheet's
  viewport (`ViewState.schematic`).

1. [x] Core: patch 0045, `buffer_gal`, `sch_viewer`, Embind (`schViewer*`, `schSheets`,
       `schFindSymbols`, `schNetSheets`, dispatching `viewer*`); wasm links with zero undefined
2. [x] Drawing verified against `kicad-cli sch export png` per sheet, Cairo and WebGPU
       (`scripts/sch-view-test.sh`; references `scripts/compare/sch-plot-refs.sh`): 124 sheets, all colour
       classes 2.25% (Cairo) / 2.37% (WebGPU) pooled beyond 1 px, WebGPU vs Cairo 0.84%; residual
       explained in [m8-results.md](../docs/build/m8-results.md)
3. [x] Server projects (upload zip/folder, list, files, download zip)
4. [x] App: worker surfaces, schematic pane, project page, list page, cross-probing, view state
5. [x] Tests: `scripts/project-test.sh` P1–P13 green on Cairo and WebGPU; every existing suite, the
       image and `deploy-test.sh` green through `scripts/compare/m8-all.sh` (2026-11-24 8:16–9:46 AM PST
       (16:16–17:46Z); M0 and M7 tables as before, collab hash `dd5bd7735b4d43b4` as M6); the final tree
       (master merged, reviewed copy) again: project, schematic comparison, app test, image + deploy test
       (9:50–10:07 AM PST (17:50–18:07Z))
6. [x] Docs: `docs/build/m8-results.md`, build README, deploy usage; README status and the new UI copy
       after a Gemini 4 Neon review (took its tighter README wording, Title Case buttons, "Zip (KiCad 10)" /
       "Zip (Nightly)", the Oxford comma, singular/plural counts, "Failed to load project"; kept "Show on
       Board" and the rest it called fine)

7. [x] Merged into master (see Progress)

### M9: collaborative schematic editing  — done 2026-11-25 ~4:00 AM PST (12:00Z) (started 2026-11-24 ~11:00 AM PST (19:00Z)); results: [docs/build/m9-results.md](../docs/build/m9-results.md)
Exit summary: a project's schematic is a live shared document edited with eeschema's own tools in the
browser (selection, move/drag, rotate, mirror, delete, wires, buses, labels, junctions, no-connects,
bus entries, text, symbols and power symbols from the pinned libraries with units and De Morgan bodies,
the Properties panel, cut/copy/paste/duplicate in KiCad's clipboard format, Annotate, hierarchical
sheets, Sync Sheet Pins, ERC in the page or as a server job with shared exclusions), each edit one op
group through the server's sequenced log, native == wasm on the core, three copies converging, two
browsers on Cairo and WebGPU (61 steps), and a KiCad 10.0.8 round trip of the download (ERC exit 0,
exclusions kept). Core 46.01 → 47.93 MiB raw, 8.93 → 9.29 MiB brotli over M9. Left for M10: a
multi-selection in the Properties panel, editing fields' position, font and justification.
User, 2026-11-24: "Get to general feature parity". Collaborative schematic editing on KiCad's own code,
the way M2–M6 did it for the board: ops through the server's sequenced log, selection on
`SCH_SELECTION_TOOL` (as M5), move/drag (wires follow), wires/buses/junctions/labels/no-connects,
symbols from pinned kicad-symbols (chooser), properties/fields, rotate/mirror, copy/paste, annotate,
sheets, ERC panel with markers, two-browser test, KiCad 10.0.8 round trip of `.kicad_sch`.
Increments, each merged before the next: (1) ops + fidelity → (2) selection + move/drag/rotate/delete
→ (3) wires/labels/junctions/no-connects → (4) symbols from libraries + properties → (5) copy/paste,
annotate, sheets → (6) ERC panel.
Worktree `.claude/worktrees/agent-ade4092a36c5fae92` (branch `worktree-agent-ade4092a36c5fae92`, off
`f64cdd5`), sentinel checkout `563fe3c3` (`.cache/` copied from `…-05301382`; images,
deps, wasm, native harness and oracle built there). KiCad clone in the worktree's `upstream/kicad`
(cloned from the main checkout's, whose `web` had only 0001–0033; `web` rebuilt from `patches/kicad/`).
Sentinel disk at the start: 1.8T, 117G free (94%). Increment 2 builds in a second checkout,
sentinel tree `m9inc2` (`.cache/` copied from `…-563fe3c3`), while the first ran the regression;
at 49G free (98%) the build outputs of two merged milestones were removed, as the task allows
(each named): `build` and `.cache` in sentinel tree `0760c2a5` (M7, 45G + 8.8G) and
`build` in sentinel tree `05301382` (M8, 31G; its `.cache/` kept as a seed): 133G free (93%) after.

Decisions (Claude, 2026-11-24, from the source at the pinned commit):
- **Ops** (`core-harness/src/sch_collab.{h,cpp}`): the board's model (collab.cpp) for eeschema: a
  capturing `SCH_COMMIT` (`SCH_CAPTURE_COMMIT`) records one op per top-level item of a sheet file;
  a symbol's field or pin, a sheet's pin, a label's field are edits of their parent (as `SCH_COMMIT`'s
  own undo level). The commit's clean-up (`SCHEMATIC::CleanUpConnections`: wires merged/broken,
  junctions added/removed) stages into the same commit during `Push`, so it is captured with the edit
  and travels as ops. Remote ops apply like the IPC API's schematic handlers (adds `Append`, modifies
  `SwapItemData`, removes) with `SKIP_UNDO | SKIP_CONNECTIVITY` and then
  `RecalculateConnections(NO_CLEANUP, cleanup done)`: no copy runs its own clean-up on someone else's
  ops (its new junctions would get random KIIDs), the sender's clean-up is in the ops.
- Every op names its **sheet file** (`parent`, the path in the project) besides the KIID: where an add
  goes. KIIDs are unique in a hierarchy (KiCad resolves them across sheets). The protocol's ops got an
  optional `parent` (boards have none).
- **States**: protobuf (`SCH_ITEM::Serialize`) where the round trip is lossless, KiCad's s-expression
  item format (`SCH_IO_KICAD_SEXPR::Format` of a one-item selection, the clipboard's, with the
  symbol's library definition; parsed back with `LoadContent` into a scratch sheet as eeschema's
  paste) for symbols and sheets: `SchematicSymbolInstance` and `SheetSymbol` describe **one
  placement** (`SCH_SYMBOL::Serialize` writes no instances at all, and the definition without pins),
  while the item in a shared sheet file carries every placement's reference, unit and page. A state's
  first byte tells the encodings apart ('(' vs a protobuf Any's 0x0a). Fidelity numbers: Findings.
- **Document**: the server's `DocSession` now takes a `DocModel` (`server/src/model.ts`: board or
  schematic: load a canonical save, save, apply, free); seq, journal, merge, broadcast, presence and
  snapshots are the board's. A project's schematic is the document `sch:<project id>`
  (`projects/<id>/sch/{base.json, journal.jsonl, snapshot-*.json}`); its save is every sheet file
  `{"<path>": text}` (`SchCollabSave`, `SCH_API_SAVE`'s per-screen save into the core's copy of the
  project). Projects from before M9 get their seq-0 base on first open. Downloads take the sheets from
  the document; `GET /api/projects/<id>/schematic[?seq=]` returns them.
- **KiCad 10 download**: master has eeschema's downgrade (`kicad-cli sch downgrade`); its job lived in
  `EESCHEMA_JOBS_HANDLER`, which the core leaves out. KiCad patch 0046 moves `JobDowngrade` unchanged
  into `eeschema/downgrade/sch_downgrade_job.cpp` (`RunSchDowngradeJob`); `SchExportOlder` writes the
  project as it is now into a scratch folder and runs it. The project zip defaults to KiCad 10 for the
  schematic too (`?format=native` for master's format).
- Client: `CollabSession` takes a document kind (core requests `sharedcopper.collab.v1.*` or
  `sharedcopper.schcollab.v1.*`); the project page opens the schematic from the session's welcome (inside
  the session's queue, so the ops after it apply after the load).
- **Selection and editing tools** (increment 2): eeschema's own `SCH_SELECTION_TOOL`, `SCH_MOVE_TOOL`,
  `SCH_EDIT_TOOL` and `SCH_LINE_WIRE_BUS_TOOL` registered in the schematic's tool manager (no
  `InitTools()`: no menus, no transitions, nothing in a coroutine), driven one UI event per call
  (`core-harness/src/sch_selection.h`), as M5 did for pcbnew. KiCad patch 0047 lets the selection tool
  run without a frame and splits `Main()`'s click, long click, double click, drag start and selection
  area out (clarification menu and filter flash as hooks); 0048 gives `SCH_TOOL_BASE` frameless
  helpers (screen, sheet, schematic, settings, item updates, add/remove from the screen, trim wire,
  delete junction: the frame's methods moved into free functions the frame calls), lets the move
  tool's loop run one pointer event at a time (`HostBegin/HostMove/HostEnd/HostCancel` around its
  existing step functions) and lets Delete take the caller's commit (as Rotate and Mirror already do).
  The old core-only drag and delete (inc. 1) and the viewer's own cross-probe selection are gone: the
  selection tool is the selection. 0049 leaves the tools' dialog handlers out of the core (properties,
  fields and the symbol chooser come back as the app's own panels in increment 4); 0050 and 0051 make
  a drag's result independent of addresses and of the standard library's sort.

Steps (increment 1):
1. [x] Fidelity check of both encodings on the M7 corpus; decision (protobuf except symbols and sheets)
2. [x] Core: capturing `SCH_COMMIT`, remote apply, states, save, fingerprints, KiCad 10 export (patch
       0046), three-copy edit script; native == wasm
3. [x] Server: `DocModel`, schematic documents, `/schematic`, live sheets in downloads
4. [x] App: `CollabSession` per kind, the project page loads from the session
5. [x] Tests: `scripts/sch-collab/smoke.sh`, `scripts/sch-collab-test.sh` (+ KiCad 10.0.8 round trip)
6. [x] Every existing suite (`scripts/compare/m9-all.sh`: all 27 green, 2026-11-24 12:31 PM–2:22 PM
       PST (20:31–22:22Z)), docs, merge

Steps (increment 2: selection + move/drag/rotate/delete):
1. [x] Patches 0047 (frameless `SCH_SELECTION_TOOL`, `Main()`'s steps split out) and 0048 (frameless
       editing steps of the move, edit and wire tools; move loop one event at a time); syntax-checked
       against the inc. 1 build tree
2. [x] Core `sch_selection.{h,cpp}` (tools registered when the viewer attaches, selection steps,
       clarification hook, filter, move/drag, rotate/mirror/delete on a capturing commit), Embind;
       viewer grid (50 mil, snapping on); the old core-only drag/delete and the viewer's own selection
       removed; edit script drives the tools (+ a click grid, native == wasm)
3. [x] App: `schematic/tools.ts` (click, long press menu, double click, drag start decision, box, M/G
       moves, R/Shift+R, X/Y, Delete, Ctrl+Z/Y, Esc), selection filter chips, presence (cursor, selection,
       move in progress) on the sheet shown, test hooks through the tools
4. [x] Build (patches 0049 link, 0050 drag order, 0051 clean-up sort), smoke (native == wasm, all
       converged), e2e C1–C10 + T1–T9 on both renderers (38/38), docs
5. [x] Every suite on the increment's tree (all 27 green, 3:19–4:55 PM PST (23:19–00:55Z)) (`m9-all.sh` in sentinel tree `563fe3c3`, which has the
       oracle; the second checkout has none: `error: missing .../native/oracle-install/bin/kicad-cli`),
       started 2026-11-24 3:19 PM PST (23:19Z); README (Gemini 4 Neon review: took "place" for labels
       and symbols, "the project link", "drag with connected wires", the downloads sentence; kept the
       filter chips in eeschema's own order, which its suggestion misremembered); merge
   The first full run on the second checkout also caught two M8 regressions, fixed: P6 (a click on
   R202's centre now gets eeschema's clarification menu, symbol and value field: the test picks the
   symbol) and P10 (the viewport saved before it was restored: view changes during the pane's attach
   now wait for the restore; before, they hit `saveViewport` before its declaration, the phone page's
   `Cannot access 'te' before initialization`).

Left for later increments (not in increment 2): R / X / Y while a move is in progress (eeschema
rotates the moving items; here the keys are ignored until the drop: done in increment 3), a click on a
pin or wire end starting a wire (increment 3), the properties dialogs (0049 leaves them out; increment
4's inspector replaces them).

Increments 3–6 run in worktree `.claude/worktrees/agent-a867adce7abacbe97` (branch
`worktree-agent-a867adce7abacbe97`, off `6276d49`), KiCad clone in its `upstream/kicad` (cloned from the
main checkout's, `web` rebuilt from `patches/kicad/`), built and tested in the reused sentinel checkout
sentinel tree `563fe3c3` (the snapshot rbuild sends is checked out there, so its build, caches and
oracle carry on). Sentinel disk at the start: 1.8T, 115G free (94%).

Decisions (increment 3, Claude, 2026-11-24, from the source at the pinned commit):
- **Drawing tools** (`core-harness/src/sch_drawing.{h,cpp}`): eeschema's `SCH_LINE_WIRE_BUS_TOOL` and
  `SCH_DRAWING_TOOLS` registered with the other tools and driven one UI event per call, as increment 2.
  KiCad patch 0052 splits the wire tool's loop into steps (cursor/grid per event, line mode change,
  click, motion, take back a segment, posture, clean-up) that the loop and new `HostDraw*` calls share,
  and `SingleClickPlace()`/`TwoClickPlace()` into the item and the click (`HostSingle*`, `HostTwoClick*`);
  `createNewLabel()`/`createNewText()` lose their dialogs to a host callback that fills the label as the
  dialog would (escaping, shape, net class field: `DIALOG_LABEL_PROPERTIES::TransferDataFromWindow()`).
  Under `KICAD_WEB_CORE` the drawing tools register no handlers (they open the editor's dialogs), so
  none of them links. What a wire chain stages (lines, junctions, broken and merged wires) is one
  capturing commit, pushed when eeschema's loop would push it.
- One tool is active at a time (the page's toolbar and eeschema's keys W, B, I, Z, Q, J, L, Ctrl+L, H,
  T; Esc drops what is in progress, then the tool). Hotkeys act where the pointer is, as eeschema's
  immediate actions: W starts a wire there, Q places a flag there, L opens the label dialog. A wire chain
  or a label following the pointer holds back others' edits (the session's drag) until it is placed or
  dropped: the items in progress are not in the sheet.
- The label dialog is the app's (text, the shape for global/hierarchical labels and directives, the net
  class of a directive); the rest of a label's properties belong to increment 4's inspector. eeschema's
  multi-line entry (one label per line) is not offered.
- **Power symbols move to increment 4**: eeschema's P is the symbol chooser filtered to power symbols,
  which needs the pinned symbol libraries (increment 4's `symlib.lock`).
- R / X / Y during a move run the edit tool on the move's commit (the moving items stage nothing) and
  the move carries on (`SCH_MOVE_TOOL::HostAfterEdit`, 0052), as eeschema's move loop does.

Steps (increment 3: wires, buses, junctions, labels, no-connects):
1. [x] Patch 0052 (wire tool's loop in steps + `HostDraw*`; `SingleClickPlace`/`TwoClickPlace` split +
       `HostSingle*`/`HostTwoClick*`; label/text dialogs split from the new item; `toolClearSelection`;
       `SCH_MOVE_TOOL::HostAfterEdit`; no drawing-tool handlers under `KICAD_WEB_CORE`)
2. [x] Core `sch_drawing.{h,cpp}`, Embind `schDraw*`, R/X/Y during a move, autostart's source line;
       edit script "draw" steps (17 more steps) and "rotate" during a move
3. [x] App: `schematic/drawing.ts` (tools, keys, label dialog, session drag around a chain or label),
       `drawing-bar.ts` (toolbar, hint line with Finish / Undo Segment / Cancel and the line mode, own
       tooltips), autostart from a click on a free end
4. [x] Smoke (native == wasm, all converged), e2e D1–D14 on Cairo and WebGPU (33/33 each), KiCad 10.0.8
       round trip (ERC 83, exit 0), docs
5. [x] Every suite (`m9-all.sh` in sentinel tree `563fe3c3`, 2026-11-24 6:03–7:51 PM PST
       (02:03–03:51Z)): 26 of 27 green, the exchange test failed on a master regression (Findings),
       fixed (`c0dc31a`), then exchange and the M9 two-browser test again on the final tree (master
       merged, copy reviewed): green (7:52–7:54 PM PST (03:52–03:54Z)); README + UI copy after a Gemini
       4 Neon review; merged
   Gemini 4 Neon review: took its hint wording (the finishing actions as a parallel list, "Click to add
   a label" before the dialog, "Click to place (R rotates)" while placing), "cannot" in the page's own
   dialog errors, its README clause (lines and net class directives listed, "hotkeys"), and Cmd for
   Ctrl in tooltips on a Mac. Kept "Line mode" with Free, 90°, 45° (KiCad's names and order; it
   proposed "Angle" and 90°/45°/Free) and KiCad's own messages verbatim in the core ("Label can not be
   empty."); no net class required for a directive (KiCad allows an empty one).

Decisions (increment 4, Claude, 2026-11-24, from the source at the pinned commit):
- **Symbol libraries**: `symlib.lock` pins kicad-symbols 10.0.8 (223 libraries as `.kicad_symdir`, one
  file per symbol: KiCad 10's form; 22,911 symbols); `scripts/symlib/{fetch.sh,bundle.mjs}` bundle one
  JSON per library plus a search index (library, name, description, keywords, units, power, value,
  footprint) and KiCad's `sym-lib-table`, reading the archive in place (no unpacked tree to delete);
  Dockerfile stage `symlib`, served at `/symlib/` (`SYMLIB_DIR`/`--symlib`) as `/fplib/` is. The
  Worker writes a library once into the core's filesystem as a `.kicad_symdir`; KiCad's s-expression
  plugin loads the symbol (`core-harness/src/sch_symbols.h`), flattened as eeschema loads it to place.
  Per library, as the footprints (the largest, MCU_ST_STM32H7, is 20 MB raw, 1.1 MB gzip).
- **Chooser** (`app/src/schematic/symbol-chooser.ts`): search over the index (every word in
  library:name, description or keywords, best first), a custom listbox, the preview as eeschema's own
  SVG plot of the unit (`PlotSymbolToSVG`, the symbol editor's Export SVG) shown as an image, units as
  a segmented control, Keep Symbol and Place All Units (off, as `PICKED_SYMBOL`'s defaults), the
  licence line. P is the same chooser filtered by the power flag, as eeschema's.
- **Placement**: patch 0053 gives `SCH_DRAWING_TOOLS` `HostSymbol*`, `PlaceSymbol()`'s steps after the
  chooser (power-symbol preference, annotation of every instance of the sheet, autoplaced fields,
  the connectable grid, wires trimmed and junctions added at the click, the next unit or another copy
  in hand). Each click is one commit; while units follow, each click's group goes out at once and the
  session holds others' edits again for the next. R/X/Y before the click are the edit tool's on the
  item in hand (re-selected first: others' edits re-select by KIID, which an item in hand does not
  survive).
- **Properties panel** (`core-harness/src/sch_properties.h`, `app/src/schematic/inspector.ts`):
  KiCad's property system for the item's type, as KiCad's Properties panel lists them (available,
  not hidden, KiCad's group and display order: the raw list comes from a hash map whose order differs
  native vs wasm), and a symbol's or sheet's fields (text, shown, add a field); a field, pin or sheet
  pin shows its symbol or sheet. Writes are `SchEditSetProps` (by KiCad's property names) and
  `SchEditSetField` (the Reference field per sheet path, as the symbol dialog), one op group each.
  Booleans are switches, up to five choices a segmented control, more a menu button, lengths in mm.
  It stands in for the symbol, field, label and sheet properties dialogs patch 0049 leaves out.

Steps (increment 4: symbols from libraries + properties):
1. [x] `symlib.lock`, `scripts/symlib/{fetch.sh,bundle.mjs}`, Dockerfile stage, server `/symlib/`
2. [x] Patch 0053 (`HostSymbol*`); core `sch_symbols.{h,cpp}` (load, SVG preview, library writer),
       `sch_properties.{h,cpp}` (list in KiCad's order, set field), the "symbol"/"power" tools in
       `sch_drawing.cpp`; edit script: place and field steps (9 more steps)
3. [x] App: `symbol-chooser.ts` (index search, listbox, SVG preview, units, Keep Symbol, Place All
       Units, licence line), A/P and the toolbar, `inspector.ts` (Properties panel)
4. [x] Smoke (native == wasm, 48/45/48/48 converged), e2e S1–S7 on Cairo and WebGPU (40/40 each), KiCad
       10.0.8 round trip (ERC 114, exit 0), docs
5. [x] Gemini 4 Neon review of the new copy, every suite (`m9-all.sh` in sentinel tree `563fe3c3`,
       all 27 green, 2026-11-24 8:03–9:41 PM PST (04:03–05:41Z); the image now has the `symlib` stage,
       323 MB in `/app/symlib`, image 1.12 GB), merge
   Gemini 4 Neon review: took "auto-annotate" vs "batch annotation" in the README (the two read as a
   contradiction), "a symbol chooser" (ours, not eeschema's dialog), "the Properties panel", a power
   symbols placeholder with power examples, "or" in the placeholders, "Choose a symbol first",
   "22,911", "Change not applied: <reason>", "Show" for a field's visibility (KiCad's column name),
   "Field name". Kept "Click to choose a symbol" (it offered it as the alternative).
Increments 5 and 6 — done (merged), branch `worktree-agent-af6883f5e959b755a` (worktree
`.claude/worktrees/agent-af6883f5e959b755a`, off `eff172e`; KiCad clone in its `upstream/kicad`, `web`
rebuilt from `patches/kicad/`; built and tested in the reused sentinel checkout `563fe3c3`,
each snapshot rbuild sends checked out there; increment 6 builds and tests in the second checkout
sentinel tree `m9inc2` meanwhile, a plain copy that each snapshot is rsynced into by content). Sentinel
disk at the start: 1.8T, 79G free (96%). Removed: sentinel tree `aee40103` (78 MB, the rbuild checkout of
a throwaway worktree used once to typecheck increment 5's merge; `git worktree remove` on the bare
repo). 63G free (97%) on 2026-11-25 2:15 AM PST; sentinel tree `m9inc2` (23G) is this thread's and
can go once M9 is merged.

Decisions (increment 5, Claude, 2026-11-24, from the source at the pinned commit):
- **Frameless splits** (patches 0054–0056, as M6's `*_ops`): annotation's three frame methods become
  `AnnotateSchematicSymbols()` / `DeleteSchematicAnnotation()` / `CheckSchematicAnnotation()`
  (`annotate_ops.h`) taking the schematic (its current sheet) and the selection tool; the clipboard is
  `SCH_PASTE_OPS` (`tools/sch_paste_ops.{h,cpp}`): `doCopy()`'s text and `Paste()`'s work before the
  move, the frame's part a `SCH_PASTE_HOST` of callbacks (add to screen, load / init a sheet file,
  annotate, errors, confirm, select, Paste Special); Draw Sheet gets `HostSheetBegin/Motion/Place/Cancel`
  and `InitSheet()`'s body is `InitSheetScreen()`. `SCH_EDITOR_CONTROL` is not registered in the core
  (simulator, frame): the core is the paste's host.
- The paste now **stages what it changes in existing sheet files** (a shared sheet's new instances, the
  instances it prunes) and hands out **new KIIDs in KIID order**, with or without a frame: otherwise the
  pasting copy diverged and native/wasm got different KIIDs (Findings).
- **Sheet files are op payload**: an `add` of a sheet carries `files` (path → base64 of the file as KiCad
  saves it) for every file under it the hierarchy did not have before the edit (the capturing commit
  notes the hierarchy's files when it is made), a `remove` the files that left with it; ops of items in
  those files are dropped from the group. Apply parses a carried file into the new screen (its
  sub-sheets resolved the same way: hierarchy, carried files, else an empty file). StateOf of a sheet
  carries its whole subtree for a catch-up. Chosen over keeping orphaned screens around: a late joiner
  or a server restart would not have them.
- **Clipboard in the browser**: Ctrl+C / Ctrl+X write KiCad's text with `navigator.clipboard.write` of a
  `ClipboardItem` whose blob is a promise (inside the key's activation, as Safari needs), else
  `writeText`; Ctrl+V is the browser's `paste` event (no permission prompt; the page's keydown only stops
  the board's handlers); the toolbar's Paste reads `navigator.clipboard.readText()`, else this page's
  last copy. A copied sheet's files are remembered with the copy, so cut and paste of a sheet keeps its
  contents (eeschema's undo buffer keeps the screen alive; ours frees it).
- **Paste and Duplicate** start the move tool on the paste's commit (`SchMoveBeginCommit`): the items
  follow the pointer before the click as eeschema's; the session holds others' edits as for a move.
- **Annotate**: an inline panel in the dock with the Annotate dialog's choices and defaults (scope,
  sub-sheets, X/Y order, first free / sheet × 100 / × 1000 and the start number, keep or reset,
  regroup units) and eeschema's messages; repair timestamps on, as the dialog's Annotate. The choices
  are not written back to the project (of the `.kicad_pro`, only ERC exclusions are document state).
- **Sheets**: S or the toolbar draws a sheet; the second click opens the sheet dialog (name, file, page;
  the project's sheet files as chips); a file the hierarchy has needs eeschema's "Link to this file?"
  (an inline Link button). Files outside the project folder are refused (the document's files are the
  project's). Files on disk are never read: the document is the truth.
- **Sync Sheet Pins**: the dialog's lists (`PANEL_SYNC_SHEET_PINS::UpdateForms()`: labels de-duplicated
  by name, matched by name and shape; labels taken in KIID order before the de-duplication) and actions:
  Use Label Name / Use Pin Name, Remove Label / Remove Pin, Add Sheet Pin (eeschema's
  `AutoPlaceSheetPins()` for the label) and Add Label (the hierarchical label tool on the sheet, the pin
  as its template, as the dialog starts it).

Steps (increment 5: copy/paste, annotate, sheets):
1. [x] Patches 0054 (annotate), 0055 (paste ops), 0056 (draw sheet); core `sch_clipboard`, `sch_hierarchy`,
       the sheet tool, sheet files on sheet ops; edit script +26 steps (native == wasm, all converged)
2. [x] App: clipboard keys and paste event, edit actions (Cut, Copy, Paste, Duplicate, Annotate, Sync),
       the Annotate and Sync Sheet Pins panels, the sheet tool and dialog, the Sheets panel following the
       hierarchy; e2e K1–K6, N1–N2, H1–H4 (52/52 on Cairo and WebGPU), KiCad 10.0.8 round trip (ERC exit 0)
3. [x] Every suite (`m9-all.sh` in sentinel tree `563fe3c3` on `98dcd52`, 2026-11-25 12:05–2:04 AM
       PST (08:05–10:04Z)): 26 of 27 green at once; the selection test's S3 (`"shiftAdds":false`, the
       board's Shift+box, nothing this increment touches) failed on Cairo and passed on its rerun alone
       (ISSUES.md's flaky selection test, seen on WebGPU before). Docs, merge
   Gemini 4 Neon review: took "cut, copy, paste, and duplicate" (the toolbar's order), "Click to place
   the first corner" / "the opposite corner" for the sheet tool, "a sheet file from this project", "The
   sheet file must be inside the project folder.", "No items changed", "Could not annotate: <reason>",
   "Remove Sheet Pin" (not a symbol's pin), "Copied within this page only: the browser blocked clipboard
   access".
Notes for whoever picks them up, from reading the pinned source:
- Annotate: `SCH_EDIT_FRAME::AnnotateSymbols()` (`eeschema/annotate.cpp`) needs the frame only for its
  current sheet, the selection tool's selection, `SetSheetNumberAndCount()` (forwards to `SCHEMATIC`),
  `CheckAnnotate()` (schematic + current sheet) and the UI refresh at the end: a free function with
  those passed in, the frame method calling it, is a small patch. The dialog's defaults are
  `EESCHEMA_SETTINGS::m_AnnotatePanel` (scope 0 = whole schematic, sort by X, incremental, recursive,
  keep existing annotation, repair timestamps); `DIALOG_ANNOTATE::OnAnnotateClick()` shows the call.
- Copy is `SCH_EDITOR_CONTROL::doCopy()` (the clipboard format is the s-expression the ops already
  use); Paste (`SCH_EDITOR_CONTROL::Paste()`) is large and frame-bound (new KIIDs, annotation, pasted
  sheets loading their screens, then the move tool): the frameless split is the bulk of increment 5.
  Duplicate is `SCH_EDIT_TOOL::Duplicate()` followed by a move: the move tool's host calls exist.
- Sheets: `SCH_DRAWING_TOOLS::DrawSheet()` (two clicks + the sheet dialog) and `doSyncSheetsPins()`
  (`sync_sheet_pin/`, left out of the core by 0036) need their own host steps.
- ERC: `SchErc` (M7) already runs eeschema's ERC on a copy; the server job can follow the board's DRC
  job (`server/src/jobs.ts`), markers as the board's overlay does.
Left open: the Properties panel shows one item (eeschema's shows what a multi-selection has in common);
fields' positions, fonts and justification are not editable yet. (M/G's clarification menu and De Morgan
body styles in the chooser were done with increment 6.)

Decisions (increment 6, Claude, 2026-11-25):
- **ERC runs in the browser and on the server**, both eeschema's `ERC_TESTER` with the project's
  settings and severities (`SchErcRun`, the same tests and order as M7's `SchErc`). The server's run is
  a job like the board's DRC (`erc` in `server/src/jobs.ts`, a worker loading the live save at the
  session's seq) and its result is kept as `lastErc` for joiners. Running in the browser is instant and
  sees only this copy; the server's run is the shared one.
- **Markers**: a local run leaves eeschema's `SCH_MARKER`s on the sheets (drawn by `SCH_PAINTER`, as in
  KiCad). A server report carries each marker as its protobuf (`ErcMarker`, base64); the client rebuilds
  them with `SCH_MARKER::FromProto()` and restores the description from the report (the protobuf has no
  message). Markers are view state, never ops: they are not saved and not sent.
- **Exclusions are document state, stored as KiCad stores them**: the `.kicad_pro`'s
  `erc.erc_exclusions` (sort key + comment) is one pseudo item, KIID `erc-exclusions`, type
  `ERC_EXCLUSIONS`, parent `<name>.kicad_pro`, its state the base64 of that JSON. Excluding or
  restoring a violation is a `modify` of it (undo, redo, journal, catch-up as any op). The document's
  save now includes the `.kicad_pro`, written by KiCad's `PROJECT_FILE`, and the KiCad 10 download
  downgrades it. The panel keys a violation by the base64 of `ERC_EXCLUSION::GetSortKey()` (binary).
- **Stale**: a result remembers its seq; once the session's seq passes it the panel says "outdated" and
  the markers stay until the next run (the board's DRC does the same).
- **The ERC panel** sits in the dock: Run ERC (in the browser) / Run on Server, severity chips (Errors,
  Warnings, Excluded), violations grouped by severity, a click goes to the marker (switching sheet,
  selecting its items), Exclude with an optional comment inline, Remove Exclusion.
- **Two of increment 5's open items** went in with it: M/G over an ambiguous spot opens eeschema's
  clarification menu and moves the item picked (`SchMoveChoose()`: the move begun again with the choice
  its RequestSelection() asked for; before, nothing moved), and the chooser offers a symbol's body styles
  (De Morgan's Standard / Alternate, KiCad's `GetBodyStyleDescription()` names) beside its units. Not
  done: a multi-selection in the Properties panel and editing fields' position, font and justification
  (each needs its own core work; left for M10).

Steps (increment 6: ERC):
1. [x] Core `sch_erc` (run, report, show a server report, exclude), the exclusions item in ops and the
       save, `.kicad_pro` downgrade; edit script +10 steps (native == wasm, all converged)
2. [x] Server job and `lastErc`; app ERC panel, markers, go-to; e2e E1–E7; KiCad 10.0.8 round trip sees
       the exclusion (`excluded=1`)
3. [x] M/G clarification menu, De Morgan in the chooser: edit script `moveChoose` (found an ambiguous
       spot on 2 of 4 projects, skipped on the others) and a 74LS00 placed Alternate; e2e M1, S8 (61/61
       on Cairo and WebGPU)
4. [x] Every suite (`m9-all.sh` in sentinel tree `563fe3c3` on `3bc5f2f`, 2026-11-25 2:15–3:51 AM
       PST (10:15–11:51Z)): all 27 green at once, image and deploy test included. Docs, merge
   Gemini 4 Neon review (two rounds): the ERC panel's "revision" for seq, "outdated" for stale, "in the
   browser", "No violations match these filters.", "Server ERC failed", "Could not run ERC on the
   server: not connected", "That violation is no longer in the schematic. Run ERC again."; the README's
   "(saved in the project, as in KiCad)" and the usage paragraph split into sentences. "Body style" with
   Standard / Alternate (KiCad's names) and M/G needing no new wording: fine as they were.


## Roadmap after M9

Same approach throughout: KiCad's own code in the core (frameless splits as KiCad patches), the UI in
TypeScript, every edit a collaboration op, native == wasm, and a suite per increment. Lettered
increments inside a milestone can be claimed separately. Already done and not repeated here: per-user
undo/redo (client inverse ops, `app/src/collab/session.ts`), self-hosted container, decoupling links.

### M10: schematic ↔ PCB and the rest of eeschema  [PCBJam: has]  (needs M9) — in progress: a merged (branch `worktree-agent-a8110184424c9cb60`); b merged (branch `worktree-agent-a3cd405b88e9fe785`); h merged (branch `worktree-agent-a8733a52f5d736a33`, 2026-11-25); c merged (branch `worktree-agent-ac2e3f20f5cfe7c5f`, 2026-11-27); g merged (branch `worktree-agent-a4d46b42f76103ae6`, 2026-11-27); d1 merged (branch `worktree-agent-a53e50e3b432b4d53`, 2026-11-27); d2 merged (branch `worktree-agent-a2a94634ac6fecd08`, 2026-11-27); e merged (same branch, 2026-11-27); f merged (branch `m10f`, same worktree, 2026-11-28). **M10 done 2026-11-28**; results: [docs/build/m10-results.md](../docs/build/m10-results.md); left out of M10 (Page Settings and the drawing sheet choice, the plot color theme, HPGL) is under f's decisions
- a. Update PCB from Schematic (`BOARD_NETLIST_UPDATER`) as one op group on the board's journal,
  pinned to the schematic's seq; its report as KiCad's dialog shows it; Update Schematic from PCB
  (back-annotation of references, values, footprints, nets).
- b. Footprint assignment (cvpcb's model: symbol → footprint with filters and the footprint viewer).
- c. Symbol Fields Table (bulk field edit as one op group) and BOM export (KiCad's BOM presets and
  the legacy generator formats), as server jobs and downloads.
- d. Schematic Setup: formatting, field name templates, pin map and ERC severities, net classes and
  patterns, bus aliases, text variables; all as project-settings ops (`.kicad_pro`).
- e. Find / Find and Replace, net navigator, the hierarchy navigator's rename/edit actions.
- f. Plots and exports as jobs: PDF, SVG, DXF, HPGL, PostScript; netlists (SPICE, Cadstar, OrCAD,
  Allegro, PADS, XML); page settings and drawing sheet choice.
- g. Annotation options (by sheet, by X/Y, reset), "Edit Symbol Fields", "Change Symbols", "Update
  Symbols from Library", symbol unit swap, alternate pin functions, DNP/exclude flags, variants if
  KiCad 10 has them at the pinned commit.
- h. Decoupling links on the schematic (user asked, 2026-11-24): the board's dashed cap → IC pin links
  (`Decouples` field, `core-harness/src/decoupling.{h,cpp}`) drawn as a toggleable overlay on the
  schematic too, and set from it (pick the cap, then the pin). Spec and decisions:
  `plans/decoupling-links.md`.

Worktree `.claude/worktrees/agent-a8110184424c9cb60` (branch `worktree-agent-a8110184424c9cb60`, off
`5aef273`), KiCad clone in its `upstream/kicad` (cloned from the main checkout's, `web` rebuilt from
`patches/kicad/` with `git am`), built and tested in the reused sentinel checkout
sentinel tree `563fe3c3` (M9's; each rbuild snapshot checked out there by `~/build/m10-run.sh <sha>
[command]`, which builds the wasm core and the native harness first; status in
`build/logs/m10-run.status`). Sentinel disk at the start: 1.8T, 61G free (97%); removed, as the task
allows: `build` in sentinel tree `m9inc2` (9.3G) and `.cache` in sentinel tree `m9inc2` (14G), M9's merged
second checkout: 84G free (96%) after. Order of the increments (task): a → b → h → c → g → d → e → f.

Decisions (increment a, Claude, 2026-11-25, from the source at the pinned commit):
- **Update PCB from Schematic** is pcbnew's own `BOARD_NETLIST_UPDATER` fed eeschema's own netlist, as
  the desktop's two frames do over KIWAY mail: `SchNetlistForPcb()` (`core-harness/src/sch_netlist.h`,
  eeschema's headers) is `MAIL_SCH_GET_NETLIST` (`ReadyToNetlist()`'s annotation and duplicate sheet
  name checks, then `NETLIST_EXPORTER_KICAD` with `GNL_ALL | GNL_OPT_KICAD`), read back by
  `KICAD_NETLIST_READER` in `ProjectUpdatePcb()` (`core-harness/src/project_sync.h`, pcbnew's headers),
  sorted by reference and run through the updater with the dialog's options (`DIALOG_UPDATE_PCB`'s
  checkboxes and defaults). KiCad patch 0057 lets the updater stage into the caller's commit (a
  capturing one: the whole update is one op group, one undo step), load footprints through the
  caller (`SetFootprintLoader`: the project's `fp-lib-table` rows first, then the official libraries the
  page fetched into `/fplib/<nick>.pretty`) and take the flip direction from pcbnew's settings when it
  has no frame (it dereferenced the frame when replacing a footprint). Then `OnNetlistChanged()`'s
  headless part (`HEADLESS_PCB_CONTEXT::OnNetlistChanged`: nets and net classes, component classes,
  the new footprints spread by `SpreadFootprints()`, patch 0060 builds it in), the spread in a second
  capturing commit merged into the same group. pcbnew then starts a move of the new footprints; the
  page selects them instead (no move in progress across a dialog), so they are not marked
  `FP_JUST_ADDED` (`SetWillDrag(false)`, as the IPC API's `ImportNetlist`).
- eeschema's `PrepareForNetlist()` runs a global connection clean-up as a schematic edit of its own
  before sending the netlist; here every schematic edit is cleaned up by its own commit as it is made,
  so the netlist is taken as the document stands (no hidden schematic edit with random KIIDs).
- **Pinned to the schematic's seq**: the board's op group carries `source: {doc: "sch:<project>", seq,
  what}`. The page computes it only when its own schematic edits are all on the server
  (`settled()`), inside the schematic session's queue (no one else's group applies while the netlist
  is taken), so the schematic state is exactly the server's at `seq`. The server rejects a source seq the
  schematic has not reached, journals `source` with the group and broadcasts it.
- **Update Schematic from PCB** is eeschema's `BACK_ANNOTATE` without its frame (patch 0058: the
  schematic, tool manager and the caller's commit given; the frame's annotation question becomes "not
  annotated: re-linking cancelled", as when the user declines), on the board's netlist as pcbnew formats
  it for `MAIL_PCB_GET_NETLIST` (patch 0059 moves that formatting into `FormatBoardNetlist()`). One op
  group on the schematic; with "Re-link footprints", the board's `MAIL_PCB_UPDATE_LINKS` step
  (`ProjectRelinkFootprints()`) is a second group on the board.
- **The dialogs** are dock panels (`app/src/schematic/update-panel.ts`), opened from the schematic's
  edit actions or F8: KiCad's options as switches with KiCad's labels, the report panel's lines with
  severity chips (Errors, Warnings, Actions, Infos: `WX_HTML_REPORT_PANEL`'s), a dry run on opening and
  on every option change ("Changes to Be Applied"), then "Update PCB" / "Update Schematic" ("Changes
  Applied to PCB"). The schematic not annotated: KiCad's message and an Annotate button (the Annotate
  panel); duplicate sheet names: KiCad's question with a Continue button.
- **Oracle**: kicad-cli has no Update PCB; the pristine pinned kicad-cli has `api-server` (the IPC API
  headless), whose `ImportNetlist` is KiCad's own headless Update PCB (`HEADLESS_PCB_CONTEXT`).
  `scripts/project-sync/oracle.sh` drives it with a stdlib NNG client (`api_client.py`, messages encoded
  by `protoc` from KiCad's `.proto` files) on the same inputs and compares the boards footprint by
  footprint (`compare.py`).

- Found on the way, fixed in KiCad patches (Findings): 0061 (exchanged footprints' items took UUIDs in
  address order), 0062 (Update PCB unlinked a footprint outside its commit), 0063 (teardrop zones are
  saved without UUIDs, so every copy named them differently: collaborative saves now include them).

Steps (increment a):
1. [x] Patches 0057–0063; core `sch_netlist`, `project_sync`, `project_sync_script` (`core-harness project
       sync`), Embind; wasm and native link
2. [x] Smoke (`scripts/project-sync/smoke.sh`: 14 steps on pic_programmer, video, complex_hierarchy and
       kit-dev-coldfire, all converged, native == wasm) and the oracle comparison
       (`scripts/project-sync/oracle.sh`: KiCad's own headless Update PCB on the same inputs, boards
       identical footprint by footprint and the report's counts equal on pic_programmer, video and
       complex_hierarchy)
3. [x] App: protocol, worker, the two panels, F8, `source` on op groups (client, server, journal); e2e
       U1–U8 on Cairo and WebGPU (`scripts/project-sync-test.sh`, 9/9 each), KiCad 10.0.8 round trip
       (schematic re-saved at 20260306, ERC exit 0; board re-saved at 20260206, DRC exit 0)
4. [x] Every suite (`scripts/compare/m10-all.sh` in sentinel tree `563fe3c3` on `0474997`, 2026-11-25
       6:30–8:21 AM PST (14:30–16:21Z)): 29 of 30 green at once, image and deploy test included; the board
       selection test failed S3 (`"windowOk":false`), then S17 alone on a rerun (`"drawn":15` of 281
       sampled), then passed: ISSUES.md's flaky selection test. Docs, merge
   Gemini 4 Neon review: took its usage paragraph (pending changes, "newly added footprints are spread
   out", "reference designators", "other fields"), the README's two sentences, "PCB updated: N changes
   applied." (it covers additions and removals), "PCB" throughout the Update PCB panel, "Annotate…" (it
   opens the panel) and "Continue Anyway", and "haven't synced yet". Kept "Infos" (KiCad's report panel's
   own chip) and KiCad's messages verbatim.

Increments b → h → c → g → d → e → f run in worktree `.claude/worktrees/agent-a3cd405b88e9fe785` (branch
`worktree-agent-a3cd405b88e9fe785`, off `6699a68`), KiCad clone in its `upstream/kicad` (cloned from the main
checkout's, `web` rebuilt from `patches/kicad/`), built and tested in the same sentinel checkout through
`~/build/m10-run.sh <sha> [command]` (the sha `rbuild -- 'git rev-parse HEAD'` prints). Sentinel disk at the
start: 1.8T, 74G free (96%).

Decisions (increment b, Claude, 2026-11-25, from the source at the pinned commit):
- **CvPcb's model** in the core (`core-harness/src/cvpcb.h`), no frame: the symbols are what eeschema sends
  CvPcb (`sendNetlistToCvpcb()`: `NETLIST_EXPORTER_KICAD`, `GNL_ALL | GNL_OPT_KICAD`, after
  `ReadyToNetlist()` with CvPcb's own "Assigning footprints requires a fully annotated schematic.") read
  by `KICAD_NETLIST_READER` as `readSchematicNetlist()` does ("$noname" cleared, sorted by reference), each
  with its footprint filters and pin count (the libpart's pins). `project_libs.h` now holds what Update
  PCB and Assign Footprints share (`ReadSchematicNetlist()`, `LIBRARY_SOURCE`).
- **Filters**: KiCad's `FOOTPRINT_FILTER` set up by `SetUpCvpcbFootprintFilter()`, the part of
  `FOOTPRINTS_LISTBOX::SetFootprints()` that turns CvPcb's toggles into criteria, split out of the list
  box (patch 0064, `cvpcb/cvpcb_filter.cpp`, built into the core). The toggles keep CvPcb's labels and
  start off (`filter_footprint` = 0 in `cvpcb_settings.cpp`); the page remembers them (localStorage),
  as CvPcb keeps them in its settings.
- **The footprint list** is a `FOOTPRINT_LIST` of `FOOTPRINT_INFO`s with what `FOOTPRINT_INFO_IMPL::load()`
  fills (description, keywords, `GetNumberedPadCount()`), sorted by KiCad's `operator<`. KiCad 10 loads
  every library footprint to get them (it dropped the fp-info-cache file); a page cannot fetch ~150
  libraries for that, and the bundle index's pad count is not KiCad's (numbered pads only, no NPTH,
  "A1_B12" counts twice). So the official libraries' info is computed once by KiCad's reader:
  `FootprintInfoRows()` in the wasm core run by `server/scripts/fp-info.mjs` in the image's runtime
  stage (after the core; `fplib/fp-info.json`, precompressed), the page loads it into the core once
  (`sharedcopper.cvpcb.v1.Load`). The project's own libraries (its `fp-lib-table`) are read in place each time
  the symbol list is read; a project library hides an official one of the same name. Libraries are
  listed as `BuildLibrariesList()` does (pinned first, `StrNumCmp` order).
- **Assignments** stay in the page until Apply (CvPcb's list until "Apply, Save Schematic & Continue";
  no save here, the server keeps the document): Apply formats CvPcb's netlist
  (`NETLIST::FormatCvpcbNetlist()`) and gives it to `SCH_EDITOR_CONTROL::AssignFootprints()` split from
  the frame (patch 0065), one capturing commit, one op group. Patch 0066 stages hiding the field.
- **The footprint viewer** is the chooser's `FootprintPreview()` (polygons per layer class), from the
  project's library folder or the official one the page fetches.
- Left out: CvPcb's automatic association (`.equ` files; needs the project's equivalence files and a
  frameless split of `AutomaticFootprintMatching()`), the legacy footprint id conversion and the `.cmp`
  conflict dialog (pre-KiCad-5 files), "Save to Schematic and File".

Steps (increment b):
1. [x] Patches 0064–0066; core `cvpcb`, `project_libs.h`, `core-harness fplib info`, script steps, Embind;
       `server/scripts/fp-info.mjs`, the image's runtime stage
2. [x] Smoke (`scripts/cvpcb/smoke.sh`: fp-info native == wasm, 15,468 footprints; steps-cvpcb.json on 4
       projects, 15/15 converged each, native == wasm)
3. [x] App: protocol, worker, `app/src/schematic/footprints-panel.ts`, the edit action; e2e C1–C7
       (`scripts/cvpcb-test.sh`, 8/8 on Cairo and WebGPU), KiCad 10.0.8 round trip (sheets 20260306, ERC 0)
4. [x] Every suite (`scripts/compare/m10-all.sh`, now 32) on the merge with master (2026-11-25 10:22 AM–
       12:12 PM PST (18:22–20:12Z)): 31 of 32 green; exchange failed on master's `e165d85`
       (`ERR_MODULE_NOT_FOUND .../app/src/collab/delete-doc` in the Node-run CLI), fixed in `1ab9215`, then
       exchange, project, collab and cvpcb green. Docs; Gemini 4 Neon review (took its README and usage
       rewrites, "Could not apply footprint changes", "Applied footprint changes to N symbols."); merged

Increments h → c → g → d → e → f run in worktree `.claude/worktrees/agent-a8733a52f5d736a33` (branch
`worktree-agent-a8733a52f5d736a33`, off `93a2612`), KiCad clone in its `upstream/kicad` (cloned from the main
checkout's, `web` rebuilt from `patches/kicad/` with `git am`), built and tested in the same sentinel
checkout through `~/build/m10-run.sh <sha> [command]`. Sentinel disk at the start: 1.8T, 65G free (97%); 31G
free (99%) after h's runs (other threads' too), so the merged M3 and M4 checkouts' outputs were removed, as
the task allows: `build` in sentinel tree `89b3d45e` (9G) and `.cache` (2G), `build` in sentinel tree `4988b3cc`
(9G) and `.cache` (3G): 51G free (98%) after.

Decisions (increment h, Claude, 2026-11-25, as the design recommended; no KiCad patch):
- **Two halves** across the two header sets: `core-harness/src/sch_decoupling.{h,cpp}` in
  `core_harness_sch` (eeschema's headers: the view item, the links list) and the board's side in
  `decoupling.cpp` (pcbnew's). What both use moved to `decoupling_common.{h,cpp}` (built with the
  schematic's harness, common headers only): the claim parser, ground names, capacitance, the dashes, and
  the plain-data hand-over (`SCH_DECOUPLING_BOARD_LINK`, `SchDecouplingSetBoard()`).
- **Claims**: the capacitor symbol's own field first (the seam's second backend,
  `REFERENCE_DECOUPLING_SOURCE`: claims by reference, the footprint field as fallback), else the
  footprint's. The board resolves the schematic's claims as its own (`ProjectDecouplingAttach()`, which the
  worker calls whenever a project's schematic and board are both open), so a claim without a pin ends where
  the board's link ends (one-to-one matching of small caps included); where the board lacks the part or the
  pin, the schematic's own resolution: the named pin (on the unit that has it, the capacitor's sheet
  first), else the part's pin on the capacitor's non-ground net nearest the capacitor (eeschema's
  connection graph). Units in hierarchy order, by KIID within a sheet (no R-tree order).
- **The overlay** is `SCH_DECOUPLING_VIEW_ITEM` on `DECOUPLING_LAYER` (`LAYER_UI_START + 3`, the board's),
  `TARGET_OVERLAY` and display-only in the schematic viewer, re-added in `displaySheet()`; the links are
  cached and worked out again after edits, item removals, tool steps (`SchViewerRefresh`) and board
  commits (`ViewerAfterCommit` → `SchDecouplingBoardChanged`). On by default (as the board's); the page's
  switch sets `SchViewerConfigure({"decoupling"})` and remembers it (localStorage).
- **The panel** (`app/src/schematic/decoupling-panel.ts`, the edit actions' Decoupling Links): the switch,
  every link (cap → part pin, net, how the pin was chosen, the problem in red, where the claim is
  written), a row shows the capacitor's sheet with both ends in view and selects the capacitor; Remove
  clears a symbol's claim. **The pick tool** (`SchematicTools.picker`: clicks go to it, Esc cancels, no
  selection meanwhile): a capacitor, then a pin (`U1:7`) or the part (`U1`), set as the symbol's field
  through `SchEditSetField` (one op group). The board gets it with Update PCB, KiCad's own direction.

Steps (increment h):
1. [x] Core: `sch_decoupling`, `decoupling_common`, the reference backend, the viewer's item and switch,
       Embind (`schDecouplingLinks`, `projectDecouplingAttach`), script steps (`decouplingLinks`,
       `decouplingSet`, `boardFields`)
2. [x] Smoke (`scripts/sch-decoupling/smoke.sh`, steps-decoupling.json on 4 projects): 15/15 converged each,
       every copy lists the same links, native == wasm
3. [x] App: protocol, worker, panel, pick tool; e2e L1–L8 (`scripts/sch-decoupling-test.sh`, 9/9 on Cairo
       and WebGPU); KiCad 10.0.8 round trip (sheets 20260306, ERC exit 0)
4. [x] Every suite (`m10-all.sh`, now 34, on `64bb9c1`, 2026-11-25 1:38–3:32 PM PST (21:38–23:32Z)): 33 of 34
       green at once; sch-collab's T3 box drag on WebGPU (`"selected":0`), green on the rerun (ISSUES.md's
       flake). Docs, merge. **Not done: the Gemini 4 Neon review** of the README sentence, the
       docs/deploy.md paragraph and the panel's strings: the `public-facing-review` skill is not installed
       in this session (`Unknown skill: public-facing-review`); the copy is merged as written, for review.

Increments c → g → d → e → f continue in worktree `.claude/worktrees/agent-ac2e3f20f5cfe7c5f` (branch
`worktree-agent-ac2e3f20f5cfe7c5f`, off `fc5a3fb`), KiCad clone in its `upstream/kicad` (cloned from the main
checkout's, `web` rebuilt from `patches/kicad/` with `git am`), the same sentinel checkout and `m10-run.sh`.
Sentinel disk at the start: 1.8T, 36G free (98%).

Decisions (increment c, Claude, 2026-11-25, from the source at the pinned commit):
- **The table** is `SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL` in the page's core (`core-harness/src/sch_fields_table.h`),
  set up as `DIALOG_SYMBOL_FIELDS_TABLE` does: `LoadFieldNames()`'s columns, then the view as a BOM preset
  (`ApplyBomPreset()`; an empty one is "Default Editing"), the scope (Entire Project, Current Sheet Only,
  Current Sheet and Down). It opens with this browser's last view, else the project's stored `bom_settings`, as
  KiCad's dialog opens. Edits stay in the model's data store until Apply: `ApplyData()` into one capturing
  commit, one op group. Rows are named by their items' KIID paths (`keys`), not their index: rows move while
  others edit.
- **Following the schematic**: the table is a `SCHEMATIC_LISTENER`, as the dialog: every commit (anyone's ops,
  undo, its own Apply) reaches the model's `AddReferences` / `UpdateReferences` / `RemoveSymbol` /
  `RemoveReferences` with the references KiCad patch 0068 finds (the dialog's two helpers moved next to the
  model; the per-item loops are the harness's, mirroring the dialog's, since they also add columns to the
  dialog's view-controls grid). Pending edits survive collaborators' edits; KiCad's model refreshes the
  baselines of fields nobody edited. `SchFree()` drops the table first (it listens to the schematic).
- **Presets**: KiCad's built-ins plus the project's own (`SCHEMATIC_SETTINGS`' `bom_presets` / `bom_fmt_presets`,
  in the `.kicad_pro`): saving or deleting one is an op on a project item `bom-presets` (type `BOM_PRESETS`),
  the second piece of the `.kicad_pro` in the document after the ERC exclusions. Both are now entries of one
  registry, `sch_project_items.h` (KIID, type, state getter, setter), which `SchCollabApply` and `StateOf`
  use: Schematic Setup (increment d) adds its settings there. The schematic's save now also writes the
  BOM presets into the project file (only those keys: see Findings). The view
  itself (last preset applied and changes since) is per browser (localStorage), not an op: two people looking
  at different views must not fight over the project's `bom_settings`, which stays as uploaded.
- **BOM export**: the panel's Export tab is the dialog's (`PreviewRefresh()`: the model's `Export()` with a
  format preset, symbols excluded from the BOM left out), downloaded as the project's BOM file name, with
  KiCad's "Changes have not yet been saved. Export unsaved data?" asked inline. The server's export is
  kicad-cli's: patch 0067 moves `JobExportBom()` and `JobExportPythonBom()` unchanged into
  `eeschema/sch_export_jobs.cpp` (as 0046 did for the downgrade job); `SchBomJob()` fills `JOB_EXPORT_BOM` as
  `CLI::EXPORT_BOM_COMMAND::doPerform()` does (kicad-cli's option names and defaults). `GET
  /api/projects/<id>/export/bom?<kicad-cli options>` and `/export/bom-xml` run them as a job on a snapshot at
  the current seq (`X-SharedCopper-Seq`), answering only the caller. Increment f's plots and netlists go to the
  same file and endpoint family.
- **Legacy BOM generators** (`bom_plugins.cpp`: xsltproc / Python scripts on the XML netlist) are left to the
  user: the panel and the server export that XML (`sch export python-bom`), as KiCad hands the scripts.
- Left out: the field case conflict resolver dialog (the conflicts are reported; KiCad keeps such names as
  separate columns anyway), the Selection scope, variants (increment g), the column width memory, "Apply, Save
  Schematic & Continue" (the server keeps the document).
- Merged with master's B3a, which made the whole `.kicad_pro` a document item too (`project-file`,
  `core-harness/src/project_file.h`): a group applies the whole file first, then the pieces
  (`sch_project_items.h`), so a piece's op in the same group wins, as B3a already did for the exclusions.

Steps (increment c):
1. [x] Patches 0067–0069; core `sch_fields_table`, the project item registry, script steps (`fieldsTable`,
       `bom`, `bomXml`, `bomPreset`), Embind; wasm and native link (first try)
2. [x] Smoke (`scripts/fields-table/smoke.sh`: 23/23 converged on 4 projects, native == wasm) and kicad-cli's
       exports on the same inputs (equal but for 0043's unit order and 0069's ties)
3. [x] App: protocol, worker, `app/src/fields/panel.ts`, the edit action, the server's export
       endpoints and job; e2e F1–F8 (`scripts/fields-table-test.sh`, 10/10 on Cairo and WebGPU); KiCad 10.0.8
       round trip (sheets 20260306, ERC exit 0)
4. [x] Every suite (`m10-all.sh`, now 36) on the merge with master (`5585624`, 2026-11-27 2:02–3:53 AM PST
       (10:02–11:53Z)): 35 of 36 green at once, the image and its deploy test included; the board selection
       test failed S3, then S16, then S3 again, then passed (ISSUES.md's flake). Gemini 4 Neon review (run
       directly; the `public-facing-review` skill is not in this session): took its rewrites of the README
       sentences, the usage paragraph, the preset prompts and messages, "View presets" / "Format presets",
       "Filter symbols…", "unapplied changes", and no ellipsis on buttons that only confirm; kept KiCad's own
       "Are you sure you want to remove the field '%s'?". Sentinel disk: 7.4G free (100%) before the run;
       removed, as the task allows, the merged prototype checkouts' outputs `build` in sentinel tree `623d4898`
       and `.cache` (zoom-stutter fix) and `build` in sentinel tree `2b22dacf` and `.cache` (Change/Update
       Footprints): 28G free after. Merged.

Increments g → d → e → f continue in worktree `.claude/worktrees/agent-a4d46b42f76103ae6` (branch
`worktree-agent-a4d46b42f76103ae6`, off `9edb214`), KiCad clone in its `upstream/kicad` (cloned from the main
checkout's, `web` rebuilt from `patches/kicad/` with `git am`), the same sentinel checkout and `m10-run.sh`.
Sentinel disk at the start: 1.8T, 32G free (99%), after the main thread removed (2026-11-27, merged M6 and M8)
`build` in sentinel tree `1680d4fb`, `.cache` in sentinel tree `1680d4fb` and `.cache` in sentinel tree `05301382`.

Decisions (increment g, Claude, 2026-11-27, from the source at the pinned commit):
- **Annotation options**: the Annotate panel had all of the dialog's options but one, **Reused Sheets** ("Number
  each sheet instance separately" / "Number each file once and add the sheet's reference suffix"): KiCad 10's
  `SCHEMATIC_SETTINGS::m_AnnotateReusedSheetSuffixes`, a project setting (`.kicad_pro`
  `schematic.annotation.reused_sheet_suffixes`) that every copy draws references and runs ERC with, so it is a
  shared op: a project item `annotation` (sch_project_items.h). Annotate sets it first, as
  `storeReusedSheetMode()` does, and its op joins the annotation's group. The panel's other options stay
  per browser (c's decision).
- **Change Symbols / Update Symbols from Library**: KiCad patch 0070 moves `DIALOG_CHANGE_SYMBOLS`' matching,
  field list, `processMatchingSymbols()`, `processSymbols()` and report text unchanged into `CHANGE_SYMBOLS`
  (`eeschema/change_symbols.cpp`; the dialog fills its settings and runs it). The core
  (`core-harness/src/sch_symbol_edits.h`) gives it library symbols from the project's `sym-lib-table` first,
  then the official libraries the page fetched (`/symlib/<nick>.kicad_symdir`, the chooser's); the page asks
  which libraries a change needs first (`SchChangeSymbolsInfo`) and fetches the official ones. One capturing
  commit, one op group, KiCad's report lines. The dialog's Reference/Value checkboxes stay per browser (KiCad
  keeps them in eeschema's settings).
- **Swaps and attributes**: patch 0071 lets `SCH_EDIT_TOOL::Swap()`, `SwapPins()`, `SwapPinLabels()`,
  `SwapUnitLabels()` and `SetAttribute()` run without a frame and take the caller's commit (as 0048 did for
  rotate); their info-bar refusals come back as the reply's `message`. "Allow unconstrained pin swaps" is
  eeschema's preference, per browser (off, as KiCad's default). `SchSelectionActions` reports the context menus'
  conditions (which swaps, the Attributes submenu and its check marks) for the page's selection actions.
- **Alternate pin functions**: `SCH_EDIT_FRAME::SetAltPinFunction()` on a capturing commit; KiCad's property
  system has no pin-function property, so the Properties panel shows a pin's functions (the pin's context
  menu's list) when a pin is selected.
- **DNP / exclude flags**: per symbol they are already properties (Exclude From Simulation / Bill of
  Materials / Board / Position Files, Do not Populate: the Properties panel, M9); for a selection, the
  Attributes menu's toggles (`SetAttribute()`, the other units of a symbol kept in step).
- **Variants**: the variant set and descriptions are the project's: a project item `variants` whose state is
  SCHEMATIC_SETTINGS' `variants` JSON (every variant, its description); a symbol's per-variant values are in
  the symbol's own state. Add / delete / rename / copy / describe are SCHEMATIC's own calls with the IPC API's
  checks and messages (`api_handler_sch.cpp`): one op group, the symbols they change plus the project item.
  **Which variant a person views and edits is theirs**, not an op: eeschema keeps it per frame, and two people
  must be able to work in different variants at once; the page remembers it per project (localStorage). Edits
  made while a variant is current go into that variant (KiCad's property and attribute code reads the
  current variant). The Symbol Fields Table follows the current variant; kicad-cli's `--variant` joins the
  BOM export options (the job runs in the default variant, as kicad-cli loads it, and this copy's variant is
  put back).

Steps (increment g):
1. [x] Patches 0070 (Change/Update Symbols without the dialog), 0071 (swaps and attributes without a frame),
       0072 (Change Symbols in reference order, not by address);
       core `sch_symbol_edits`, swaps/attributes/actions in `sch_selection`, the pin's functions in
       `sch_properties`, the `variants` and `annotation` project items, script steps, Embind
2. [x] Smoke (`scripts/sch-symbols/smoke.sh`: 35 schematic and 4 project steps on 4 projects, every step
       converged, native == wasm); kicad-cli's BOM (`--variant` among them) on the final files equal (12/12)
3. [x] App: protocol, worker, the Update Symbols / Change Symbols panel, the selection's actions (swaps,
       attributes, the pin swap preference), a pin's functions, the Design Variants panel, Annotate's Reused
       Sheets, Alt+S; e2e G1–G8 (`scripts/sch-symbols-test.sh`, 9/9 on Cairo and WebGPU); KiCad 10.0.8 round
       trip (sheets 20260306, ERC exit 0)
   Left out of g: "Edit Symbol Fields" beyond the Properties panel (the symbol dialog's field grid: order,
   show name, font) and Set / Clear Variant Symbol (a variant's own library symbol: needs the chooser's
   compatibility check, `ValidateVariantSymbolCompatibility()`); neither was in the task's list for g.
4. [x] Every suite (`m10-all.sh`, now 38) on the merge with master (`bb923d2`, 2026-11-27 5:53–7:42 AM PST
       (13:53–15:42Z)): 37 of 38 green at once, image and deploy test included; sch-collab found two "Do not
       Populate" switches for one selected symbol (the Selection group's beside the property's): the Attributes
       switches now show for several items only, then sch-collab 61/61, sch-symbols 9/9 and its smoke green.
       Gemini 4 Neon review (the `tsl:public-facing-review` skill): took KiCad's names ("Change Symbols", the
       Reused Sheets choices word for word, the attribute names), the variant panel's prompts and messages,
       its Swap Unit Labels correction; kept the usage text as one block. Sentinel disk: 26G free before the
       run, 23G after (nothing removed). Docs, merged (`ae881ee`); CI "Build image" run 46028122646: success.

d is split by settings page (task: "split it into d1/d2 by settings page"): **d1** = Setup's General and
Electrical Rules pages (Formatting, Annotation, Field Name Templates, Violation Severity, Compare Symbol
with Library, Pin Conflicts Map; BOM Presets is c's), **d2** = its Project and Schematic Data pages (Net
Classes, Bus Alias Definitions, Net Chains, Text Variables, Embedded Files). d1 runs in worktree
`.claude/worktrees/agent-a53e50e3b432b4d53` (branch `worktree-agent-a53e50e3b432b4d53`, off `78db44e`), KiCad
clone in its `upstream/kicad` (cloned from the main checkout's, `web` rebuilt from `patches/kicad/` with `git
am`), the same sentinel checkout and `m10-run.sh`. Sentinel disk at the start: 1.8T, 23G free (99%).

Decisions (increment d1, Claude, 2026-11-27, from the source at the pinned commit; no KiCad patch):
- **Each page is one project item** (`core-harness/src/sch_setup.h`, registered in `sch_project_items.h`):
  `sch-formatting`, `annotation` (g's item, extended to the whole Annotation page), `field-templates`,
  `erc-severities`, `symbol-parity`, `erc-pin-map`. The state is base64 of KiCad's JSON for the page's
  parameters, nested as their owner (`SCHEMATIC_SETTINGS`, `ERC_SETTINGS`, `PROJECT_FILE`) stores them, read
  and set through KiCad's own `PARAM` objects one by one (each parameter's `Store()` / `Load()`, as the file
  load and save do): a state is exactly what KiCad writes, and nothing else in those settings objects is
  touched (their local state, the reference designator tracker's list, stays out). A pointer to member
  through a derived class reads `JSON_SETTINGS::m_params` (protected) without a KiCad patch.
- **Per-value merge**: a page's Apply is one `modify` with `props` = the JSON pointers of the values that
  changed (objects descended into, arrays and values whole) and `complete`; a `props` op on a mergeable
  project item takes only those pointers from its state (`SchProjectItemMergeState()`). So the server's
  existing per-property merge and per-user undo work on settings unchanged: two people changing different
  values of one page both keep theirs, undo puts back only the op's values. Pages as items (not one item
  per value) keep a page's Apply one op and its state KiCad's JSON; the pointers give the merge anyway.
- **Shared vs per person (the question the task asked to settle)**: everything on Setup's pages is the
  project's (eeschema keeps it in the `.kicad_pro` and every copy draws, annotates and checks with it), so
  each is a shared op. Annotate's order, numbering method and first number are Setup's Annotation values:
  they now join the annotation's group when Annotate changes them, as `~DIALOG_ANNOTATE()` stores them into
  the project (this replaces c's "the panel's other options stay per browser" for these three). Per
  person, as in eeschema: Annotate's scope, recursion, regrouping and reset (eeschema's own settings), which
  page the panel shows and its unapplied changes. (d2's Net Classes are also the board's: see "Where to
  resume".)
- **The save** writes the schematic settings' pieces into the project file as KiCad does: each key the
  file has, or one whose value is not KiCad's default (defaults from `SCHEMATIC_SETTINGS( nullptr, "" )` +
  `ResetToDefaults()`, so a lambda's default runs as a load of a file without the key does). The ERC
  settings save whole (as before), the project file's own parameters with it. This replaces g's one-key
  rule for `reused_sheet_suffixes`.
- **After a set** every copy does what eeschema does after the dialog: the viewers take the drawing
  settings again and redraw every item (`SchViewerSettingsChanged()`, also after a whole `project-file`
  op); unit notation and reused-sheet changes `RefreshRefSuffixes()`; an inter-sheet reference change runs
  `RecomputeIntersheetRefs()` on **every** sheet in turn (KiCad's only touches the current sheet's labels,
  and each copy shows its own sheet: they would end differently).
- **Checks** are the panels': the connection grid binder (25–10000 mils, KiCad's "Connection grid must be at
  least 25 mils."), `PANEL_TEMPLATE_FIELDNAMES` (mandatory and repeated names with KiCad's messages; the
  white-space question is the page's, inline, KiCad's text and buttons), severities error / warning /
  ignore, a 12×12 pin map of 0–2; the parameters' own ranges after the set (a value KiCad's `PARAM` would
  load as its default is refused, `invalid` names the pointer).
- **The panel** (`app/src/schematic/setup-panel.ts`, the edit row's Schematic Setup): KiCad's pages as chips,
  KiCad's labels and units (mils, as KiCad's Formatting page), unapplied changes per page until Apply
  (Revert, Reset to Defaults); someone else's change while a page has unapplied changes is taken in under
  them and said. The Pin Conflicts Map is KiCad's lower triangle with numbered rows and columns and a
  legend (fits 390 px). Fixed KiCad's typo "exlucde" in "Compare exclude from bill of materials flags".
- Left out of d1: "Import Settings from Another Project…" (it reads another project's file from disk; a
  SharedCopper project picker would be a new surface), the Global field name templates (eeschema's own
  settings, per person: not Setup's project page).

Steps (increment d1):
1. [x] Core: `sch_setup`, the registry's six Setup items, props merge in `SchCollabApply`, the save, the
       viewers' refresh, Annotate storing its options, Embind (`schSetup`, `schSetupSet`), script steps
       (`setup`, `setupState`, `setupConcurrent`); wasm and native link (second try: Findings)
2. [x] Smoke (`scripts/sch-setup/smoke.sh`, steps.json on 4 projects): 23/23 converged each, native == wasm;
       the final project files hold all 101 values as the last state, and the pristine kicad-cli's ERC on the
       final files equals our core's on all 4 (and differs from the originals': pic_programmer 64 → 275
       violations, video 184 → 2491, complex_hierarchy 70 → 187, coldfire 59 → 975)
3. [x] App: protocol, worker, the Setup panel, the edit action; e2e D1–D9 (`scripts/sch-setup-test.sh`, 10/10
       on Cairo and WebGPU), KiCad 10.0.8 round trip (sheets 20260306, ERC exit 0)
4. [x] Every suite (`m10-all.sh`, now 40, on `75e01bc`, 2026-11-27 9:07–10:56 AM PST (17:07–18:56Z)): 40 of 40
       green at once, the image and its deploy test included (the board selection flake did not show).
       Gemini 4 Neon review (the `tsl:public-facing-review` skill): took its README sentence (KiCad's page
       names), the usage paragraph's rewrite (Oxford comma, "matching", "without saving them", "desktop
       KiCad"), "and" for the pin map cells (the map is symmetric), "Start after", "Applied changes to
       <page>.", the error and status lines, "no conflict" in the map's note, Move Up / Move Down; kept "Format"
       (it sits in the Inter-sheet References group). Then merged master's B3c; the Setup smoke and browser
       test and the project test re-run green on the merge. Sentinel disk: 23G free before the suite, 13G after
       (the image builds; nothing removed, Docker pruning is the user's)

d2 → e → f run in worktree `.claude/worktrees/agent-a2a94634ac6fecd08` (branch `worktree-agent-a2a94634ac6fecd08`, off
`63ec466`), KiCad clone in its `upstream/kicad` (cloned from the main checkout's, `web` rebuilt from `patches/kicad/`
with `git am`), the same sentinel checkout and `m10-run.sh`. Sentinel disk at the start: 1.8T, 36G free (98%).

Decisions (increment d2, Claude, 2026-11-27, from the source at the pinned commit; no KiCad patch):
- **Five more project items** (`sch_setup.h`): `net-settings` (Net Classes: NET_SETTINGS' `classes`,
  `netclass_patterns` and the Net Chains page's `net_chain_classes`), `bus-aliases` (PROJECT_FILE's
  `schematic.bus_aliases`), `net-chains` (the committed chains the root sheet file keeps), `text-variables`
  (PROJECT_FILE's `text_variables`), `embedded-files` (the schematic's files and "embed fonts", root sheet file).
  Same d1 machinery: KiCad's JSON through its PARAMs (`project_pieces.h` now holds the parameter helpers both use),
  `props`/`complete` ops, the per-value merge, null inside a parameter removes a key (a class, a variable, a file).
  The net classes are **keyed by name** in the state (KiCad's list, Default first then by name, back on set), so
  two people changing different classes both keep theirs; the priority (the grid's row order) is a value of each.
- **Shared with the board** (`core-harness/src/project_pieces.{h,cpp}`, common headers only): `net-settings` and
  `text-variables` are pseudo items of the board's document too (KiCad's two frames share one PROJECT; here each
  document holds a copy of the `.kicad_pro`). The page sends the same change to the board's session
  (`BoardProjectPieceSet`, one board group), the board applies them after a whole `project-file` op, then
  `SynchronizeNetsAndNetClasses()` and every item drawn again; the server keeps the board's project file after
  such a group (`changesProject`). Board Setup (M11 e) reuses them. Bus aliases, net chains and embedded files
  are the schematic's only.
- **Net chains**: state `{"chains": {name: {from: [ref, pin], to, net_class?, color?, nets?}}}` as
  `SCH_IO_KICAD_SEXPR` writes `(net_chain ...)`. Setting a state does what a load does: chains gone (or whose
  terminals or nets differ) deleted (`DeleteCommittedNetChain`), the four override maps set as the parser sets
  them, the existing chains' class and colour set, and a connectivity rebuild without clean-up
  (`RefreshProjectSettings( true )`'s) recreates the new ones from their terminals. A rename is the old name
  removed and the new one added with the same terminals (every copy runs the same set), plus the class
  assignment moved in `net-settings`: one Apply is one group of two ops, chains first (deleting a chain clears its
  class assignment, as KiCad's does). Create Net Chain (Tools menu, `DIALOG_CREATE_NET_CHAIN`) is not a Setup page:
  the core can commit a potential chain (`SchNetChainCreate`, a test hook `createNetChain`), the page has no tool
  for it yet.
- **Embedded files**: state per file `{type, checksum, data}` (KiCad's compressed base64), the page's view gives
  the size instead of the data. Add is at once (one edit per file: `EMBEDDED_FILES::AddFile()` on the uploaded
  bytes); Remove and "Embed fonts" wait for Apply; Download is the file's bytes. "Embed fonts" is the flag only:
  embedding the fonts used happens in desktop KiCad's save (`EmbedFonts()`), not in the collaborative save.
- **After a set** (as `RefreshProjectSettings()`): net settings: caches cleared, the netclasses ticker, the
  chain-derived assignments again; text variables: the text vars ticker and the adapter's
  `InvalidateProjectScoped()`; bus aliases: `ReloadProjectBusAliases()` and the rebuild; every viewer redraws.
- **Checks**: PANEL_SETUP_NETCLASSES' ("Netclass must have a name.", "Netclass name already in use." case aside,
  "The default net class is required.", the 500 mm clearance), PANEL_TEXT_VARIABLES' ("Variable name cannot be
  empty."), PANEL_SETUP_BUSES' ("Member net/alias name cannot be empty."; names are keys), PANEL_SETUP_NET_CHAINS'
  (`SCH_NETCHAIN::IsValidName()`: "Net chain name '%s' contains invalid characters.").
- **The panel**: five more pages. Net Classes shows eeschema's columns (name, wire and bus thickness in mils, colour,
  line style; empty = unset, as the grid's optional cells), Move Up / Move Down (priority), the assignments (pattern
  and class); Net Chains: name, member count, chain class, net class override, colour, Delete. Colours are entered
  as `#rrggbb` or `rgb()` and stored as KiCad writes them (`COLOR4D::ToCSSString()`). Reset to Defaults is off for
  the two schematic-data pages.
- Left out of d2: Create Net Chain in the page (above), the netclass panel's "Nets matching" preview and its board
  columns (Board Setup, M11 e), Import Settings from Another Project (d1's reason).

Steps (increment d2):
1. [x] Core: `project_pieces`, the five items, the board's pieces in `CollabApply`/`CollabStateOf`, Embind, script
       steps (`embedFile`, `netChain`, `renameChain`/`ifChain`; project level `projectSetup`, `piecesState`); wasm
       and native link on the first try
2. [x] Smoke (`scripts/sch-setup/smoke.sh`, steps.json extended) and its oracle (the root sheet's chains and files,
       kicad-cli's XML netlist: every net's class equals ours): all green on the third run (Findings)
3. [x] App: protocol, worker, the five pages; e2e D10–D16 (17/17 on Cairo and WebGPU), KiCad 10.0.8 round trip
4. [x] Every suite (`m10-all.sh` on `52f024c1`, 2026-11-27 2:48–4:56 PM PST (22:48Z–00:56Z)): 39 of 40 green at
       once, project-sync's WebGPU U4/U5 green on the rerun (ISSUES.md's flake). The run before, on `6ccacd0d`
       (stopped after `schview`), had found the sch-collab smoke's native/wasm project files differ (Findings): fixed in
       `05d3134`. Gemini 4 Neon review (the `tsl:public-facing-review` skill): took the colour error, "Saved to the
       schematic, but updating the board failed: …", the notes' rewrites, the usage rewrite, "schematic and project
       settings" in the README, the net chains' empty state and plurals, quoted file names; kept KiCad's "Member
       net/alias name cannot be empty.". Sentinel disk: 350G free before, 343G after (someone pruned in between; nothing
       removed by this thread). Merged

Decisions (increment e, Claude, 2026-11-27, from the source at the pinned commit):
- **Find / Find and Replace** (`core-harness/src/sch_find.h`): SCH_FIND_REPLACE_TOOL's model without the frame. The
  candidates of a sheet are nextMatch()'s (each item; a symbol's fields and pins, a sheet's fields and pins, a
  label's fields; by position, then KIID), the sheets in page order (FindNext()'s client sheet paths,
  `SortByPageNumbers()`), each tested with KiCad's own `Matches()` on SCH_SEARCH_DATA set as
  DIALOG_SCH_FIND::updateFlags() sets it (whole words over regex; selected only implies current sheet). The core
  returns **every match at once** (sheet, top-level item KIID, which field or pin, KiCad's description, box); the
  page steps through them as FindNext() does (from the sheet shown, wrapping with KiCad's "Reached end of
  schematic." / "Reached end of sheet.", "No matches found."), showing each on its sheet, centred and selected.
  A match is named by its top item's KIID plus a field index or a pin's KIID, so it survives others' edits.
  Replace is ReplaceAndFindNext() (the match's item modified, KiCad's `Replace()`, references updated), Replace All
  is ReplaceAll() (the first instance of each screen, references per instance, shared references once), each one
  capturing commit: one op group. `searchAndReplace` stays false, as KiCad's dialog leaves it. Backward is not
  offered (KiCad's dialog has the radio but does not use it). The options are per browser (eeschema's settings).
- **Net navigator**: `RefreshNetNavigator()`'s data: the net names (NAVIGATION_QUERY, shown unescaped, sorted), a
  wildcard filter as KiCad's (`*x*`, case aside); a net's items by sheet (`NetItems()`, lines, junctions and bus
  entries left out) with the tree's own text: KiCad patch 0076 makes `GetNetNavigatorItemText()` a function of its
  own. Selecting a net highlights it (the pane's net highlight), selecting an item shows its sheet, centres and
  selects it (`onNetNavigatorSelection()`).
- **The hierarchy navigator's Rename and Edit Page Number** (HIERARCHY_PANE): on a sub-sheet, the sheet symbol in
  its parent's file modified (`SetName()`, `SCH_SHEET_PATH::SetPageNumber()`), one op group each; the page number
  letters and digits only (`wxFILTER_ALPHANUMERIC`). The root has no sheet symbol to change (KiCad's Rename is not on
  the root either). In the page they are actions of the item card when a sheet symbol is picked, inline (no
  dialog). New / Delete Top-Level Sheet are left out (KiCad 10's virtual root is not an item of the document).

Steps (increment e):
1. [x] Patch 0076 (the net navigator's item text as a function); core `sch_find` (Find, Replace, Replace All, the
       navigator's nets and a net's items, sheet rename and page number), Embind, script steps (`find`, `netNav`,
       `replace`, `replaceAll`, `sheetRename`, `sheetPage`); wasm and native link on the first try
2. [x] Smoke (`scripts/sch-find/smoke.sh`: 28 steps on 4 projects, all converged, native == wasm; kicad-cli's XML
       netlist of the final files has our nets) after two fixes (Findings: field ties, references of reused sheets)
3. [x] App: `find-panel.ts` (Find and Replace, Net Navigator), the item card's Rename / Edit Page Number, Ctrl+F, F3;
       e2e E1–E8 (`scripts/sch-find-test.sh`, 9/9 on Cairo and WebGPU), KiCad 10.0.8 round trip
4. [x] Every suite (`m10-all.sh`, now 42, on `01ba6682`; the board suites rerun green once the test boards were
       back), Gemini 4 Neon review (done), merge with master's autoroute (its KiCad patches take 0073–0075, ours
       move to 0076)

Decisions (increment f, Claude, 2026-11-27, from the source at the pinned commit):
- **Plots and netlists are kicad-cli's jobs on the server**, as c's BOM: KiCad patch 0077 moves `JobExportPlot()`,
  `JobExportNetlist()` and `InitRenderSettings()` unchanged into `eeschema/sch_export_jobs.cpp` (`RunSchPlotJob()`,
  `RunSchNetlistJob()`, `InitSchJobRenderSettings()`; the handler calls them once it has the schematic). The core
  (`core-harness/src/sch_exports.h`) fills the jobs as `SCH_EXPORT_PLOT_COMMAND::doPerform()` and
  `SCH_EXPORT_NETLIST_COMMAND::doPerform()` do, kicad-cli's option names and defaults, into scratch files that come
  back as data. `GET /api/projects/<id>/export/plot?format=pdf|svg|dxf|ps|png&<options>` (one file as itself, a
  file per sheet as a zip, as kicad-cli writes a folder) and `/export/netlist?format=<kicad-cli's>` run on a snapshot
  at the current seq (`X-SharedCopper-Seq`), answering only the caller; HPGL is refused as kicad-cli refuses it.
- **The panels** (`app/src/schematic/export-panel.ts`): Plot (DIALOG_PLOT_SCHEMATIC's format, drawing sheet, output
  mode, background, PDF and PNG options; Plot All Pages / Plot Current Page) and Export Netlist (the eight
  formats), each waiting for this page's edits to reach the server before it asks. Options per browser.
- Left out of f: page settings and the drawing sheet choice (since built: M16 f in `plans/roadmap-push.md`), the color theme choice (the
  server has KiCad's default theme only), the minimum line width (kicad-cli has no option for it), plotting to a
  folder on the server.

Steps (increment f):
1. [x] Patch 0077 (the plot and netlist jobs out of the jobs handler); core `sch_exports` (kicad-cli's
       `doPerform()`s), `core-harness sch export`, Embind; wasm and native link
2. [x] Smoke (`scripts/sch-exports/smoke.sh`: 60 exports on 4 projects, native == wasm == kicad-cli) after patches
       0078–0080 and the oracle's canonical forms (Findings)
3. [x] Server routes (`/export/plot`, `/export/netlist`), app panels, e2e X1–X6 (`scripts/sch-exports-test.sh`, 6/6 on
       Cairo and WebGPU), Gemini 4 Neon review (the panels' copy, README, deploy.md)
4. [x] Every suite (`m10-all.sh`, now 44, on `faad0f2e`), merge

Where M10 started from (kept for the decisions it records; d2, e and f are done). From the source at the pinned
commit (Claude, 2026-11-27, after d1):
- **d2, Setup's Project and Schematic Data pages** (`eeschema/dialogs/dialog_schematic_setup.cpp`:117–160): Net
  Classes (`PANEL_SETUP_NETCLASSES` on `Prj().GetProjectFile().NetSettings()`, the `net_settings` nested settings),
  Bus Alias Definitions (`PANEL_SETUP_BUSES`: `PROJECT_FILE::m_BusAliases`, `schematic.bus_aliases`; after a change
  `SCHEMATIC::ReloadProjectBusAliases()` and a connectivity rebuild without clean-up, as
  `RefreshProjectSettings( true )`), Net Chains (`PANEL_SETUP_NET_CHAINS`: `SCHEMATIC::NetChains()` plus
  `NetSettings()->GetNetChainClasses()`; read what the chains store before deciding), Text Variables
  (`PANEL_TEXT_VARIABLES`: `text_variables`, then `IncrementTextVarsTicker()` and the text var adapter's
  `InvalidateProjectScoped()`), Embedded Files (`PANEL_EMBEDDED_FILES` on `SCHEMATIC::GetEmbeddedFiles()`: in the
  root `.kicad_sch`, so it is an item edit, not a project item). The text variables and bus aliases fit d1's
  generic pieces as they are: add a `PIECE` with `OWNER::PROJECT_FILE` and its hook in `setPiece()`
  (`core-harness/src/sch_setup.cpp`), a page in `setup-panel.ts`, steps in `scripts/sch-setup/steps.json` (the
  kicad-cli oracle there covers them: ERC's unresolved-variable and bus checks). **Net classes are the board's
  too**: in KiCad both frames share one `PROJECT`; here the schematic and the board each hold a copy of the
  `.kicad_pro` (B3a's `project-file` item on both documents). Recommended: a `net-settings` piece (state
  `net_settings` as `NET_SETTINGS` stores it, `props` per class) on **both** documents, the page sending the
  same change to the board session too when the project has one (as Update PCB sends the board its group),
  the board side applying it the way B3a's project-file op does (`SynchronizeNetsAndNetClasses()`), so Board
  Setup (M11 e) can reuse it.
- **e, Find / Replace and the net navigator**: eeschema's `SCH_FIND_REPLACE_TOOL` (`tools/sch_find_replace_tool.cpp`)
  on `EDA_SEARCH_DATA`; Replace edits are commits. Net navigator: `SCH_EDIT_FRAME::RefreshNetNavigator()` data.
- **f, plots and netlists as jobs**: as c's BOM jobs (`eeschema/sch_export_jobs.cpp`, the server's
  `/api/projects/<id>/export/...` family, kicad-cli's options): `JobExportPlot()` (PDF, SVG, DXF, HPGL, PS),
  `JobExportNetlist()` (KiCad, OrCAD, Allegro, PADS, Cadstar, SPICE, XML); move them out of the jobs handler as
  0046/0067 did, compare with the pinned kicad-cli.
Keep using `~/build/m10-run.sh <sha> [command]` (sha from `rbuild -- 'git rev-parse HEAD'`; start it with
`setsid -f`) and `scripts/compare/m10-all.sh` (40 suites). Sentinel disk: check `df -h ~` first (23G free
before d1's suite run; the other sentinel checkouts of this repo with outputs belong to other threads' plans: B1/B1b/B3a/B3b,
hosting, the GPU and collab-reconnect work).

### M11: the rest of pcbnew  [PCBJam: has]  (M4 follow-ups in `plans/prototype.md` M4 item 5 move here) — **done 2026-12-18**: g merged (branch `worktree-agent-acd19ca375da85ce0`, 2026-11-28), e1 merged (branch `worktree-agent-aca59240318f872fb`, 2026-11-28), e2a merged (branch `worktree-agent-a64c97fc7cfee07f8`, 2026-11-28), e2b merged (branch `m11-e2b`, same worktree); e3a, e3b and d1 merged (worktree `.claude/worktrees/agent-a8edb80e1c9e2aef2`, branches `m11-e3a`, `m11-e3b`, `worktree-agent-a8edb80e1c9e2aef2`, 2026-11-29); d2 merged (worktree `.claude/worktrees/agent-a22c65f4393d4b15e`, branch `m11-d2`, 2026-11-29); d3 merged (worktree `.claude/worktrees/agent-a65910b1cea4fa03c`, branch `worktree-agent-a65910b1cea4fa03c`, 2026-11-29); c1 and c2 merged (worktree `.claude/worktrees/agent-a733be578796e67d5`, branch `worktree-agent-a733be578796e67d5`, 2026-11-30); c3 merged (worktree `.t3/worktrees/SharedCopper/m11-c3-28c8f0a745774017`, branch `m11-c3`, 2026-12-14); a1, a2 and a3 merged (worktree `.t3/worktrees/SharedCopper/m11-a-fc25f34cd807d1f3`, branch `m11-a`, 2026-12-14); a4 and a5 merged (same worktree and branch, 2026-12-15): **M11a done 2026-12-15**; f1-f6 merged (worktree `.t3/worktrees/SharedCopper/m11-f-8ea0591a85ad1567`, branch `m11-f`, 2026-12-15 and 16): **M11f done 2026-12-16**; c4 and c5 merged (worktree `.t3/worktrees/SharedCopper/m11-c4-9dd43a3f1bff47d2`, branches `m11-c4`, `m11-c5`, 2026-12-16): **M11c done 2026-12-16**; b1 and b2 merged (worktree `.t3/worktrees/SharedCopper/m11-b-1ebe0c09b6b26314`, branch `m11-b`, 2026-12-17): **M11b done 2026-12-17**; h1 and h2 merged (worktree `.t3/worktrees/SharedCopper/m11-h-116e365e196b474a`, branch `m11-h`, 2026-12-18): **M11h done 2026-12-18, and with it M11**; results: [docs/build/m11-results.md](../docs/build/m11-results.md)

Where to resume (Claude, 2026-12-14, after M11 c3):
- **c3 is done**: texts, text boxes and tables with their properties dialogs (KiCad patch 0113,
  `core-harness/src/text_properties.h`, `app/src/collab/text-dialog.ts`). Left of c3: the table cell dialog, table
  cell selection and its point editor (column and row sizes), Properties while a text follows the pointer, the
  text's context menu while placing.
- c4 and c5 merged 2026-12-16: **c is done** (see the c4/c5 section below).
- One gate step is red on master: `convert-test` C6 (ISSUES.md). Judge a gate run against it. (project-sync-oracle,
  exchange X2 and placement P1, red when this was written, are green since 2026-12-18 or before.)

Earlier note (Claude, 2026-11-30, after M11 c2; each increment's decisions and steps are below the list):
- **c2 is done**: PCB_POINT_EDITOR on graphic shapes one event per call (KiCad patch 0096,
  `core-harness/src/point_edit.h`, `app/src/collab/point-edit.ts`, requests `sharedcopper.pointedit.v1.*`); the select
  tool hands a press on a hovered handle to it; constraint drags work (a chained line's shared end drags the other).
  Left of c2: Add / Remove / Chamfer Corner (the editor's actions, its context menu), the arc edit mode menu,
  zones on KiCad's editor (the page's ZoneEditor until b).
- **Next: c3** (text, text boxes, tables): DRAWING_TOOL::PlaceText() (line ~1869 of the patched file) is one loop:
  the first click makes the text and opens DIALOG_TEXT_PROPERTIES, the text follows the pointer, the next click
  places it. Split it as 0094 did (a TEXT run) with the dialog's values from the host, as sch_drawing.h's labels do
  (`needProps` then the properties); text boxes are RECT_RUN with ShowTextBoxPropertiesDialog() (HostStart()
  refuses them frameless today), tables DrawTable(). The properties dialogs' requests may reuse
  `item_properties.h`. Then c4 (DrawDimension()), c5; then f → a → b → h.
- The splitting scripts used for 0094 and 0096 (a loop body to a per-event function) must leave inner `switch`,
  `for` and `while` statements' `break` / `continue` alone (c2's finding).
- CI runs 46400579128 (c1's push) and 46445065217 (c2's) failed in the image's apt steps: snapshot.ubuntu.com
  answered 503 for minutes at a time (2026-11-30 3:20-7:40 AM PST, 11:20Z-15:40Z), and apt's own retries
  (`c97b826`) were not enough. The three apt steps now try the whole update and install five times, a minute
  apart (the commit after `279aaef`); the build stays dated, and a sixth failure still fails the build.

Earlier note (after M11 c1):
- **c1 is done**: pcbnew's DRAWING_TOOL for lines, arcs (five modes), rectangles, circles, ellipses, elliptical
  arcs, Béziers and graphic polygons, one event per call (KiCad patch 0094; 0095 keeps auto constraints off
  footprint items), `core-harness/src/pcb_drawing.h`, `app/src/collab/drawing.ts` / `drawing-bar.ts`, requests
  `sharedcopper.pcbdraw.v1.*`. Auto constraints (PCB_CONSTRAINT) travel as board items.
- **Next: c2** (PCB_POINT_EDITOR on graphic shapes, the same split as 0094: OnSelectionChange()'s loop into a
  set-up, a step per event and an end; the select tool hands a press on a hovered handle to it), then c3 (text,
  text boxes, tables), c4 (dimensions), c5 (reference images, Import Graphics, outline from courtyards); then
  f → a → b → h.
- **A gap the list did not have**: KiCad's geometric constraints (KiCad 11's PCB_CONSTRAINT: the Constraints panel,
  the constraint tools, the solver when items move). c1 carries the auto constraints the drawing tools make; the
  point editor's constraint drag comes with c2; the rest needs a place in M11 (proposed: with h).
- Gate as below: `~/build/m10-run.sh <sha> bash scripts/compare/m10-all.sh` (55 steps since c1). Note: `m11-run.sh`
  uses the same checkout as `m10-run.sh` (sentinel tree `563fe3c3`): never run one while the other runs.

Earlier note (after M11 d3):
- **d3 is done, and with it d** (but the footprint properties' 3D model list, which waits for M13): Pad Properties
  (`core-harness/src/pad_properties.h`, `app/src/collab/pad-dialog.ts`, requests `sharedcopper.edit.v1.PadProperties` /
  `SetPadProperties` / `PadSettings`), the pad's Copy, Paste and Push Pad Properties, generator children left out of
  the Properties panel. KiCad patches 0091-0093 (PAD_TOOL::PushPadProperties; the API carries a padstack's custom
  shape zone mode and per-layer zone settings; the parser's padstack layer spoke angle). The sch-symbols G6 flake was
  the test (fixed; ISSUES.md).
- **Next: c (drawing)**, in pieces as d was. Proposed: **c1** pcbnew's DRAWING_TOOL for graphic shapes (line, arc,
  rectangle, circle, Bézier, and graphic polygons through DrawZone's GRAPHIC_POLYGON mode) driven one UI event per
  call, as eeschema's tools are (KiCad patch 0052's pattern: split `drawShape()`, `drawArc()`, `DrawBezier()`'s loops
  into host steps on a commit the host pushes; the frame calls they make are listed by
  `grep -o "m_frame->[A-Za-z]*" pcbnew/tools/drawing_tool.cpp`: SetMsgPanel, GetCanvas, GetActiveLayer,
  GetAppearancePanel, GetDesignSettings, GetMagneticItemsSettings, ...), a `core-harness/src/pcb_drawing.h` like
  `sch_drawing.h`, the page's tools in the toolbar and keys (Ctrl+Shift+L line, ... as pcbnew); **c2** PCB_POINT_EDITOR
  for those shapes (handles dragged as the selection tool's drags are); **c3** text, text boxes and tables with their
  properties dialogs' requests; **c4** dimensions (aligned, orthogonal, radial, leader, center); **c5** reference
  images, Import Graphics (DXF/SVG: `pcbnew/import_gfx` is cut from the core, plans/core-size.md; it belongs with the
  converter module or needs a recorded reason to come back) and board outline from footprint courtyards. Then f → a
  → b → h.
- Gate and flakes as below (d3 ran it under `~/build/m10-run.sh`; no other agent held `.m10-run.lock`).

Earlier note (after M11 d2):
- **d2 is done**: the Properties panel adds, renames and removes footprint fields and custom properties
  (`item_properties.cpp` `BoardItemPropertyKey`, request `sharedcopper.edit.v1.PropertyKey`), and Edit Text and
  Graphics Properties is a dialog from the ⋯ menu (`core-harness/src/global_edit.h`,
  `app/src/collab/text-graphics-dialog.ts`). KiCad patch 0090 (connected pads and vias in id order). The image's
  fonts, freerouting and runtime stages now install from the dated apt snapshot (ISSUES.md keeps the toolchain
  stage's part: it waits for the next change that rebuilds the dependency stage anyway).
- **Next: d3**, pad properties and padstacks beyond the property system (`DIALOG_PAD_PROPERTIES`: padstack mode and
  per-layer shapes, custom pad primitives, offsets, chamfers, trapezoid deltas, mask/paste margins, the pad's
  teardrop settings, Push Pad Properties), the footprint properties' 3D model list (with M13), generator children's
  read-only filter; then c → f → a → b → h. The global edit dialogs' home is `global_edit.h` (Edit Track & Via
  Properties joins it in a).
- Gate and flakes as below (d2 ran it under `~/build/m10-run.sh`: no other agent held `.m10-run.lock`).

Earlier note (after M11 e3 and d1):
- **e3 is done** (e3a: Board Editor Layers, Physical Stackup, Board Finish, Drill Chart, Solder Mask/Paste, dashed
  lines, hatch offsets as board-file pieces, `core-harness/src/board_file_setup.h`; e3b: Microvia Stacks, Tuning
  Profiles, Component Classes, Embedded Files). Left of Board Setup: Design Rules' rule-family pages (KiCad's
  structured editor of the `.kicad_dru`), Tuning Profiles' width and delay calculators, Import Settings from
  Another Board.
- **d1 is done**: the inspector's "Properties" disclosure is pcbnew's Properties panel over one or many items
  (`core-harness/src/item_properties.h`, `app/src/collab/item-properties.ts`, requests `sharedcopper.edit.v1.Properties`
  / `SetProperties`). **Next: d2**: footprint fields (add, remove, rename: the panel's dynamic properties and
  `PCB_PROPERTIES_PANEL::addBlankField()`), Edit Text and Graphics Properties (`DIALOG_GLOBAL_EDIT_TEXT_AND_GRAPHICS`,
  bulk with filters), then pad properties and padstacks beyond the property system; then c → f → a → b → h.
- Gate as below, through `~/build/m11-run.sh` (m10-run.sh with its own lock, `~/build/.m11-run.lock`, so a build or
  core smoke runs while the core-size agent's gate holds `.m10-run.lock`); `image` and `deploy` (port 19083, tag
  `sharedcopper:m10`) only under `.m10-run.lock`. Known flakes: selection S3/S17, sch-symbols G6, project-sync
  U4/U5 on WebGPU (ISSUES.md).
Earlier note (after M11 e2):
- **g, e1, e2a and e2b are merged.** g: kicad-cli's `pcb export` commands in the core and Fabrication Outputs…
  (left of g: `.kicad_jobset` runs, IDF and the 3D formats (M13), Specctra). e1/e2: Board Setup… (⋯ menu, a card at
  the top of the left panel, `app/src/collab/board-setup.ts` on `app/src/setup/panel.ts`) with Net Classes, Text
  Variables, Defaults, Formatting, Constraints, Pre-defined Sizes, Zones, Teardrops, Length-tuning Patterns, Custom
  Rules and Violation Severity; the pages are pieces of the board's project file (`core-harness/src/board_setup.h`,
  requests `sharedcopper.boardsetup.v1.Get` / `Set` / `CheckRules`); custom rules travel in the project file
  (`design_rules.h`, `server/src/rules.ts`); downloads and git commits merge the board's sections into one
  `.kicad_pro` (`project_file.h`). Smoke `scripts/board-setup/smoke.sh`, e2e `app/test/board-setup.mjs` (B1-B16).
- **Next: e3**, Board Setup's board-file pages and the rest: Board Editor Layers, Physical Stackup, Board Finish,
  Drill Chart, Solder Mask/Paste (board file `(setup ...)`; `solder_mask_to_copper_clearance` is project), the
  dashed line ratios of Formatting (plot settings), Zones' hatch offsets; then Tuning Profiles (and Net Classes'
  Tuning Profile column), Microvia Stacks (`via_stack_presets`), Component Classes and Embedded Files. Board-file
  state is not a PARAM: a piece of the board document with its own JSON (decide its op shape; a layer count change
  is a commit that removes the items on dropped layers, as `PANEL_SETUP_LAYERS::TransferDataFromWindow()`).
- **Then d → c → f → a → b → h.** f starts with e1's finding: DRC on a live board of the project-sync script reports
  nothing (the server's DRC job, on a fresh load, is right). a: the generators (`pcbnew/generators/`) are board
  items with their own commits; the router already runs in the core (M4); autoroute owns patches 0073-0075.
- Gate: `scripts/compare/m10-all.sh` (49 suites) through `~/build/m10-run.sh <sha> [command]` on
  sentinel tree `563fe3c3` (~2.5 h); the board suites need its `.cache/testboards`. Download or editor-menu
  changes also show in sch-collab (C9) and project (P20). The project-sync script's board and schematic share one
  PROJECT: a step that writes one copy's project must do it on all three.
- a. Routing: ~~differential pairs, length and skew tuning (tuning patterns as generators), route
  selected, continue from end, auto-pan, the router on the WebGPU canvas (verified on Cairo only),
  footprint drag with the router~~ (done 2026-12-12 in [m4-followups.md](m4-followups.md) items 2, 3, 6-8, 12-13;
  KiCad patches 0108-0110; live at 93778cd), track width / via size from net class and the presets, via
  stitching and via fence, teardrops, Cleanup Tracks & Vias, Edit Track & Via Properties (bulk),
  interactive width change, dragging a placed tuning pattern's ends (m4-followups' "Not done"). — done 2026-12-15, [M11a: routing](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:a585f7d5-7778-46b5-b3ea-e3fc9dff94f2)
- b. Zones: ~~cutouts~~ and holes, ~~rule areas (keepouts~~, placement rule areas), ~~multi-layer zones,
  automatic refill after edits that touch pours~~ (done 2026-12-12 in [m4-followups.md](m4-followups.md) items 1,
  9, 10), zone manager (priorities), copper thieving if master
  has it. — done 2026-12-17, [M11b: zone manager, zone holes, placement rule areas, thieving](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:f16ef53b-e24e-4ab7-9c0c-c79abaac7711)
- c. Drawing: lines, arcs, rects, circles, polygons, Béziers, text, text boxes, tables, dimensions
  (aligned, orthogonal, radial, leader, centre), reference images, Import Graphics (DXF/SVG), board
  outline from footprint courtyard, point editors for each. (c1 and c2 merged 2026-11-30; c3, text, text boxes and
  tables, merged 2026-12-14 as `0dd2ef8`.) c4 (dimensions, `f9f7797`) and c5 (reference images, Import Graphics, Copy
  Courtyard to Edge.Cuts, `d62c7b0`) merged 2026-12-16, [M11c4+: dimensions, reference images, Import Graphics](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:0f869edb-75bb-4611-9f8d-539341cdd540). **c done**;
  left for later: bitmap tracing in Import Graphics, a user-defined origin, others seeing graphics being placed, SVG
  text in the browser (ISSUES.md).
- d. Properties: footprint properties (fields, pads, 3D model list, clearances), pad properties and
  padstacks, text/graphic properties, the property panel for multi-selection (KiCad's
  `PROPERTIES_PANEL` model), "Edit Text and Graphics Properties" (bulk).
- e. Board Setup: stackup (physical, dielectric, finishes), layers (count, names, user layers),
  constraints, pre-defined sizes, net classes and patterns, custom DRC rules (editor with KiCad's
  syntax check), teardrop and tuning defaults, severities, text variables, embedded files.
- f. Inspection: DRC panel (markers, exclusions with comments, severities, rerun; schematic parity
  needs M10), net inspector, board statistics, clearance/constraint resolution reports, find,
  measure tool, layer pair presets, show ratsnest per net/net class. — done 2026-12-16 (f1-f6 merged), [M11f: inspection](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:913513ae-1f9c-4ddd-91b9-b27e7ef3ab3a)
- g. Fab outputs as server jobs, downloadable as a zip: Gerber (X2/X3), drill (Excellon, Gerber X2,
  drill map), footprint positions, IPC-2581, ODB++, IPC-D-356, STEP/VRML/GLB/STL, PDF/SVG/DXF plots,
  footprint report, BOM; KiCad jobsets (`.kicad_jobset`) run as server jobs ([jobsets.md](jobsets.md), built 2026-12-31).
- h. ~~Groups~~ and locking as ops, ~~generators~~, Position Relative To / Array already done (M6); ~~paste
  preview follows the pointer, rotation angle setting, M/D keys~~ (done 2026-12-12 in
  [m4-followups.md](m4-followups.md) items 3-5, 12a; KiCad patch 0108); KiCad 11's geometric constraints (the
  Constraints panel, the constraint tools, the solver when items move). — done 2026-12-18, [M11h: KiCad 11 geometric
  constraints, and locking as ops](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:6d17b7aa-df62-4cb4-bd2c-a4288c32afd0)

Increment c3 (text, text boxes and tables with their properties dialogs) — merged 2026-12-14 (`0dd2ef8`),
[M11c3](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:0cbaaad4-d535-4813-a427-ed01b4aec8ca); results in
[m11-results.md](../docs/build/m11-results.md). Worktree
`.t3/worktrees/SharedCopper/m11-c3-28c8f0a745774017` (branch `m11-c3`), KiCad series on its `upstream/kicad` branch
`m11-c3-web2` (pin + `patches/kicad/` applied; c3 adds 0113: 0112 became Tab select's while c3 ran), built and tested in sentinel tree
`~/build/SharedCopper-de435a0a` (rbuild; `.cache/downloads`, `testboards` and the oracle's install copied from
`…-80de24ec`). Sentinel disk at the start: 97G free.

Started 2026-11-30 by a subagent that stopped before committing; its work was kept on local branch `m11-c3-wip`
(`78f7990`, parent `34c5b6f` with these decisions) and ported onto master 2026-12-13: that branch shares no history
with master after the rename, so each file was merged three ways with the old base and the WIP renamed
(`kicadweb`→`sharedcopper`), the KiCad patch the same way on the 111-patch series (it was 0097 then; 0097 is now
the 3D render job). The WIP was never built.

Decisions (increment c3, Claude, 2026-11-30; numbers and names updated 2026-12-13):
- **PlaceText() and DrawTable() as runs** (KiCad patch 0113): TEXT_RUN and TABLE_RUN, the loops' bodies one event at
  a time, as 0094's shape runs, so pcbnew's event loop and a host drive them alike. Where pcbnew opens a new
  item's dialog (the text's first click, the text box's rectangle, the table's second click) a frameless run
  waits: HostDialogItem() is the item, HostDialogDone() goes on as OK or Cancel. Text boxes are no longer refused
  frameless. The point editor's host mode takes text boxes (a rectangle's handles).
- **The dialogs' transfers in the core** (`core-harness/src/text_properties.h`): DIALOG_TEXT_PROPERTIES (board
  texts, footprint texts and fields), DIALOG_TEXTBOX_PROPERTIES and DIALOG_TABLE_PROPERTIES: what
  TransferDataToWindow() shows, TransferDataFromWindow() onto the item; their windows are not in the core (wx GUI
  cut, plans/core-size.md). Used by the drawing tool's wait (`sharedcopper.pcbdraw.v1.Dialog`) and by Properties… (E)
  on such an item (`sharedcopper.edit.v1.TextProperties` / `SetTextProperties`, one commit), as pcbnew's
  OnEditItemRequest() opens them. A refused value (a text size out of range) leaves the item unchanged and the
  dialog open; the thickness clamp is a warning, as KiCad's message.
- **Page**: one dialog component for the three (`app/src/collab/text-dialog.ts`); the Draw menu gets Draw Text
  (Ctrl+Shift+T), Draw Text Boxes and Draw Tables. While a dialog is open others' edits do not wait (nothing is on
  the board yet); a text following the pointer is presence, as a shape.
- Left for later: the table cell dialog (DIALOG_TABLECELL_PROPERTIES), table cell selection and its point editor
  (column and row sizes), Properties while a text follows the pointer, the text's context menu while placing.

Steps (increment c3):
1. [x] Port the WIP onto master (core, page, docs, patch 0113); both cores build with no error (wasm from
       the image's `core` stage, native harness); smoke `scripts/pcb-drawing/smoke.sh` (steps.json: 10 more) green on
       the first run 2026-12-13: 40/40 converge on three projects, native == wasm, kicad-cli's re-save is ours
2. [x] e2e `app/test/pcb-drawing.mjs` D11-D14 (D10 is the length tuning test now): 14/14 on Cairo and WebGPU
       2026-12-13 (after three test fixes: see Findings)
3. [x] Gemini 4 Neon review of the new copy, docs (took the hints naming the dialog that opens, the guide's split of
       what each dialog sets, "Text width"/"Text height" in a text box, "Show border", "Border width" / "Separator
       width", "Could not save changes."; rejected "the menu's Draw Text waits for a click": with pcbnew's immediate
       actions, the default, it opens the dialog at once)
4. [x] Every suite (`m10-all.sh`, 2026-12-14 07:30Z-11:46Z): green but for three steps red on master too
       (project-sync-oracle, exchange X2, placement P1 on vme-wren; ISSUES.md) and the selection S3 flake; after the
       rebase onto `1845aca` (0112 became Tab select's, c3's patch is 0113) both cores, the drawing smoke, D1-D14 and
       the selection smoke green again; merged as `0dd2ef8`, CI run 49294739729 success

Findings (increment c3):
- Browsers keep Ctrl+Shift+T (reopen a closed tab): pcbnew's Draw Text key never reaches the page, so Alt+Shift+T
  starts it too (by `e.code`), as Create Array's Alt+T; the e2e presses Alt+Shift+T.
- The WIP's D14 (never run) failed three ways, all in the test: Esc after D13's text box ends the tool and the page
  goes back to selecting a moment later, after D14 had started the table tool (wait for `tool === ""`); the page
  holds a click until it can't be a double click, so a move right after it goes first (wait for `inProgress`); and
  pcbnew sizes a table in cells of 15 by 3 of the layer's text size, 2 mm on complex_hierarchy's copper, so 50 by
  9 mm was one cell (D14 draws on F.Silkscreen, 1 mm).
- A fresh sentinel tree needs both test boards: `…-80de24ec`'s `.cache/testboards` has only `esp-xb2-import`, and
  12 suites (router, zones, basics, selection, placement smokes; layout, selection, placement, viewstate, zoom, gpu,
  exchange, deploy) stop at once on a missing `esp-xb2-head` (copy it from `…-603bc109`).
- `project-sync-oracle` failed from patch 0111 (stock kicad-cli marks swapped footprints DNP) until that was counted as
  known ([placement-p1-undo.md](placement-p1-undo.md)).
- sentinel's saved ghcr.io login is still refused (ISSUES.md): `scripts/core-image.sh` runs with `DOCKER_CONFIG`
  pointing at an empty config in the tree (`build/docker-anon`, links to `~/.docker/cli-plugins` and `buildx`).
- Merging files across the rename: Windows checkouts are CRLF, `git show` is LF; merge all three sides as LF
  (`git merge-file` on extracted copies) or every line conflicts.

Increments c4 (dimensions) and c5 (reference images, Import Graphics, outline from courtyards) — merged 2026-12-16,
[M11c4+: dimensions, reference images, Import Graphics](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:0f869edb-75bb-4611-9f8d-539341cdd540).
Worktree `C:\Users\camer\.t3\worktrees\SharedCopper\m11-c4-9dd43a3f1bff47d2` (branch `m11-c4`), KiCad clone in its
`upstream/kicad` (branch `m11-c4-web`: the pin and `patches/kicad/` applied, then c4's patch), sentinel tree
`~/build/SharedCopper-df2b7d74` (cold: f's tree `…-05442b0f` and the others were gone, GC'd; sentinel had 148G free).
Checked against master `76e1dc4` (2026-12-16): no dimension tool, dialog or point editing on the board page; the
Properties panel (d1) lists a dimension's properties; the point editor's host mode refused dimensions.

Decisions (increment c4, Claude, 2026-12-16):
- **DrawDimension() as a run** (KiCad patch 0129): DIMENSION_RUN, the loop body one event at a time as 0094's runs.
  pcbnew opens a new leader's dialog right after the leader's commit (OnEditItemRequest()): a frameless run waits
  (HostDialogItem() is the committed leader) and the host's OK is a commit of its own, so drawing a leader is two op
  groups, as pcbnew's two undo steps. A double click's posted second click runs at once without an event loop.
- **E while drawing a dimension** isn't offered frameless: pcbnew's loop opens the dialog on the dimension being
  drawn and then `break`s out of the loop, which ends the tool and drops that dimension (a `break` meant for a switch,
  it seems; an upstream candidate to report, not to copy).
- **The dialog's transfers in the core** (`core-harness/src/dimension_properties.h`): DIALOG_DIMENSION_PROPERTIES'
  TransferDataToWindow(), TransferDataFromWindow() and updatePreviewText(), with KiCad 11's value modes (Driven,
  Driving where both ends are bound, Arbitrary): a driving length stages its constraint and the solve is folded into
  the same op group (pcbnew's APPEND_UNDO). Requests `sharedcopper.edit.v1.DimensionProperties` /
  `SetDimensionProperties` (`preview: true` is the dialog's Preview, nothing changes). The text dialogs' shared
  controls moved behind `text_controls.h`.
- **Point editing**: the point editor's host mode takes dimensions (pcbnew's own edit behaviours; same patch).
- **Page**: the Draw menu gets pcbnew's five dimension tools after the text tools (Draw Orthogonal Dimensions is
  Ctrl+Shift+H, and Alt+Shift+H: Firefox keeps Ctrl+Shift+H for its history); the context menu while one runs is
  pcbnew's (Cancel, Switch Dimension Arrows), the hint card gets a Switch Arrows button; Properties… and E on a
  dimension open `app/src/collab/dimension-dialog.ts`, showing the groups pcbnew's constructor shows per type.

Steps (increment c4):
1. [x] KiCad patch 0129 (DIMENSION_RUN, the point editor taking dimensions), `dimension_properties.cpp`, the drawing
       tool's five tools and `changeDimensionArrows`, the leader's dialog; smoke steps (`scripts/pcb-drawing/steps.json`,
       `dimProps`) — written
2. [x] Both cores build; the drawing smoke green (56/56 on three boards), native == wasm, kicad-cli's re-save ours
3. [x] The page (Draw menu, hint card, context menu, dialog, E, point editing); e2e `app/test/pcb-drawing.mjs`
       D1-D18 18/18 on Cairo and WebGPU
4. [x] Gemini 4 Neon review of the new copy (applied: the leader's hints, the driving note "Lengths without a unit
       are in …", the guide section rewritten imperative); docs: guide, shortcuts, upstream list, m11-results
5. [x] Every suite (`m10-all.sh`, 2026-12-16; m11-results' "Every existing suite": three flaky suites, green or flaky
       again on a rerun, none c4's), merged

Plan (increment c5, Claude, 2026-12-16; decided while c4's gate waits on the lock):
- **c5a reference images.** KiCad patch (next free number at commit): PlaceReferenceImage() as a run (IMAGE_RUN,
  as 0113's TEXT_RUN). Where pcbnew opens its file dialog on the first click, a run without a frame waits for the
  host's image (a `HostImage(bytes)`-style call through a memory buffer; `REFERENCE_IMAGE::ReadImageFile` from a
  buffer, wx's builtin PNG/JPEG in wasm, `scripts/wasm/deps.sh`); the image then follows the pointer and a click
  commits it ("Place Image"), selected. The bitmap lives in the board file as KiCad stores it (embedded); its op is
  KiCad's own Serialize (PCB_REFERENCE_IMAGE has one, `api_pcb_utils.cpp` creates it). Both canvases draw bitmaps
  (CAIRO_GAL_BASE, GAL_MODERN::DrawBitmap). Then Reference Image Properties (scale, position, layer, lock) in the
  core as c3's dialogs, and the point editor's corner scaling on images (check PCB_POINT_EDITOR's image behavior
  without a frame). Page: Draw menu "Add Image" (pcbnew's label; check), a file picker, the dialog.
  - c5a progress (2026-12-16, uncommitted in the c4 worktree until c4 merges): KiCad patch 0131 (IMAGE_RUN, the point
    editor takes images), `reference_image_properties.cpp`, the `image` draw event, smoke steps 57-59, the page
    (picker, hints, `image-dialog.ts`, Properties…/E, `session.edit` generic for the dialog's `confirm`), e2e D19-D20,
    guide "### Reference images", Gemini review applied (hint "Click the board to …", queued edits as "Will …",
    "apply it", the unreadable-file error names the formats; rejected: PPI as a size control, it is read-only).
    Not built yet: sentinel's tree is held by c4's gate.
- **c5b Import Graphics.** pcbnew's DIALOG_IMPORT_GRAPHICS + GRAPHICS_IMPORTER_PCBNEW (`pcbnew/import_gfx`, cut
  from the main core, plans/core-size.md) belong in the importer module (`kicad-web-import.mjs`,
  `core-harness/src/import_board.cpp`), which the page already runs in a worker (`app/src/convert.worker.ts`) and
  the server in `server/src/convert-worker.ts`. The file goes up through B3a (`POST /api/projects/<id>/files`) as
  the parent asked; to check first: whether B3a keeps a non-KiCad file (DXF/SVG) as a project file, and the
  importer reads it back (`GET /api/projects/<id>/files/<path>`). The imported shapes come to the main core as
  serialized items and are placed as pcbnew places them (interactive move, or at the dialog's position).
  - Checked 2026-12-16: B3a keeps only KiCad's own files (`server/src/projects.ts` `kindOf()`; anything else is
    "skipped …: not a file KiCad opens with the project"), and pcbnew never keeps the graphics file either. So the
    file is not uploaded: the page reads it and hands it to the importer module in the browser worker it already runs
    for "In this browser" conversions (`app/src/convert.worker.ts`), as B3a's own in-browser path does. Report this
    change from the parent's "upload through B3a" in the c5 summary.
  - Design: in the importer module, pcbnew's `GRAPHICS_IMPORTER_PCBNEW` with `common/import_gfx`'s DXF, SVG and
    bitmap plugins (DIALOG_IMPORT_GRAPHICS::TransferDataFromWindow()'s settings: scale, DXF units and default line
    width, threshold / invert for bitmaps, place-at offset and origin, layer: current / single / DXF map) makes the
    items on a scratch board; ConnectBoardShapes() when Fix discontinuities; the items go out as pcbnew's clipboard
    text (the format `EditPaste()` reads). In the main core, an IMPORT_RUN (KiCad patch: PlaceImportedGraphics()'s
    loop as a run; the host gives the items as `HostImport()`): group if asked, preview follows the pointer from the
    top-left item, a click commits "Import Graphics"; "Place at" commits at once. DXF layer mapping: the page's
    DIALOG_MAP_LAYERS after a first pass lists the source layers.
  - Written (unbuilt): DXF/SVG only (bitmap tracing left for later), no user-defined origin (the view's, not the
    board's), items being placed not shown to others. Gemini reviewed the copy: took the guide's file sentence (read in
    the browser, only the shapes added), the length error naming units, the Place at note, the no-layers note, the
    guide's control names and Esc, the shortcut row "Open Import Graphics dialog", the heading "Importing graphics".
- **c5c board outline from courtyards.** pcbnew has no command of that name: select the courtyard shapes and
  Create Lines / Create Polygon from Selection (CONVERT_TOOL) with Edge.Cuts. The page has no CONVERT_TOOL yet; check
  PCBJam's feature (docs/research/prior-art-and-platform.md) before choosing between CONVERT_TOOL's actions and a
  named command.
  - Checked 2026-12-16: pcbnew has no route at all. On the board a footprint's shapes are not selectable
    (PCB_SELECTION_TOOL::Selectable(): "Most footprint children can only be selected in the footprint editor"), and
    CONVERT_TOOL's makePolysFromClosedGraphics() takes shapes, zones, texts, barcodes and pads, not footprints. The
    prior-art notes say nothing of PCBJam here; the private checklist's "Has: KC" is wrong for this checkout. So a
    named command on the footprint menu, **Copy Courtyard to Edge.Cuts** (Gemini's name; first "Create Board Outline from
    Courtyard"): the selected footprints' courtyard
    shapes (F.Courtyard for a front footprint, B.Courtyard for a back one) copied onto Edge.Cuts as board shapes
    (arcs and circles kept, KiCad's footprint shapes are in board coordinates), with the board's Edge.Cuts line
    width, one commit; a footprint without a courtyard is an error. Harness code (no KiCad patch).
  - Written (unbuilt): footprints.h BoardOutlineFromCourtyards, the sync step "courtyardOutline" (steps.json: two
    footprints, one undone, and none), the footprint and selection menus' items, e2e D23, guide section "Board outline
    from a courtyard". Gemini reviewed the copy (shorter labels, plural by count, the errors, the guide); applied.

Steps (increment c5, branch `m11-c5` in the same worktree, off c4's `830ff1f`):
1. [x] KiCad patches 0131 (IMAGE_RUN) and 0132 (IMPORT_RUN; pcbnew's dialog branch and appearance panel behind
       `KICAD_WEB_CORE`), the harness, the page; both cores build
2. [x] Drawing smoke 66/66 on three boards, native == wasm; Import Graphics suite 6/6 (native == wasm == module);
       e2e D1-D23 23/23 on Cairo and WebGPU (2026-12-17)
3. [x] Gemini 4 Neon reviews of the new copy (c5a, c5b, c5c, and the browser's SVG-text warning: "SVG text was
       skipped because it isn't supported in the browser. Convert text to paths or outlines and import again.")
4. [x] Every suite (`m10-all.sh` on `d62c7b0`, 2026-12-16 5:27-8:34 PM PST (01:27Z-04:34Z): 78/78 green), merged

Findings (increment c5):
- The drawing smoke's grouped Import Graphics steps threw `basic_string::_M_create` in the native save of the copy
  that ran the tool (wasm passed by luck). The imported shapes kept pointers to the clipboard board's nets, which
  `RemoveAll()` frees: `PCB_SHAPE::IsConnected()` is true only on copper, so `if( item->IsConnected() ) SetNetCode()`
  skipped them. Fixed by casting to BOARD_CONNECTED_ITEM. The group only changed the heap layout enough to show it.
- A footprint's PCB_SHAPE keeps a second, footprint-relative copy of its geometry (`m_libStart` …,
  `syncLibCoords()`), and the save writes that one. A `Duplicate()` re-parented to the board kept the footprint's, so
  the copy that ran Copy Courtyard to Edge.Cuts saved footprint-local coordinates (`(start -2.45 -1.12)`) while the
  others, parsing the op, had board ones. `Move( { 0, 0 } )` after `SetParent( board )` resyncs it.
- `SELECTION::Add()` keeps items in pointer order, so `CLIPBOARD_IO::SaveSelection()` writes them in an order that
  differs from build to build (native and wasm swapped two items). The importer saves its scratch board with
  `SaveBoard()` (the file's order: geometry, then UUID).
- Seeding KIIDs before the import gave the module three UUIDs more than the CLI (what a long-lived process makes on
  first use): the importer seeds right before it gives the items their UUIDs, in the importer's order.
- A DXF with no `$INSUNITS` reads in pcbnew's dialog default, Inches (`GetDxfImportUnitChoices()` index 0), so the
  e2e's 10 x 8 file shows 254 x 203.2 mm until Millimeters is chosen.
- The browser has no Fontconfig: nanosvg asks the stand-in (`web/stubs/fontconfig_stub.c`) for the font of an SVG's
  `<text>`, which finds one as KiCad's own texts do (since 2026-12-30; before that the text was left out).

Findings (increment c4):
- KiCad's working tree on Windows is CRLF (`core.autocrlf`): scripted edits of its files read and write with
  universal newlines and write `\r\n`, or every replacement misses.
- pcbnew's E mid-dimension deletes it: the `PCB_ACTIONS::properties` branch of DrawDimension() opens the dialog,
  then `break`s the loop, and the cleanup `if( step != SET_ORIGIN ) delete dimension;` drops it and the tool ends.
  Listed in `docs/upstream/README.md` section 1 (not yet a patch).
- First smoke (2026-12-16): steps 0-48 converge native and wasm; step 49 (an arbitrary value, manual position,
  orientation 15) didn't: `boards differ (a vs s) ... (at -58.5076 53.4134 15)" vs "(at -58.5076 53.4134 0)`.
  PCB_DIMENSION_BASE::Deserialize() had 0022's bug (the angle set straight into the attributes, not through
  SetTextAngle()): patch 0130, its own commit (it applies to desktop KiCad's API too).
- Patch 0129's first build: `no viable conversion from ... unique_ptr<DRAWING_TOOL::DIMENSION_RUN>` in makeRun():
  a run's class must be declared above makeRun() (its methods may stay below).

**Increment b (zones)**, started 2026-12-17, Claude. Worktree
`C:\Users\camer\.t3\worktrees\SharedCopper\m11-b-1ebe0c09b6b26314` (branch `m11-b`), KiCad clone in its `upstream/kicad`
(branch `m11b-web`), sentinel tree `~/build/SharedCopper-432d498c`. Checked against master 2026-12-17: cutouts, keepout rule
areas, multi-layer zones and automatic refill are there (2026-12-12, `plans/m4-followups.md` items 1, 9 and 10). Missing:
the zone manager and priorities beyond the number field; a hole's corners (the page's own corner handles edited only the
outline); most of the zone dialog's settings; Merge, Duplicate and Add a Similar Zone; placement rule areas; copper
thieving, which the pinned KiCad has (`ZONE_FILL_MODE::COPPER_THIEVING`), so it is in.

Sub-increments (Claude, 2026-12-17):
- **b1 Zone manager, holes, and the zone dialog**: the manager, the Zone Priority menu, pcbnew's point editor on zones
  (outline and holes) with Create, Remove and Chamfer Corner, every setting of Copper Zone Properties, Merge Zones,
  Duplicate Zone onto Layer, Add a Similar Zone, fill and unfill the selected zones, unique names and automatic priorities.
- **b2 Placement rule areas and copper thieving**: the rule area dialog's placement source, Generate Placement Rule
  Areas, the thieving tool and its settings. (The core functions and the KiCad patches for it are in b1.)

Decisions (Claude, 2026-12-17):
- The Zone Manager is a card beside the board, not a modal draft: each action is one op group, refilled with it, and one
  undo step. A draft held by one person while others edit would overwrite their changes on OK.
- Its moves keep KiCad's rule: every copper zone is numbered afresh, the last 0. The Zone Priority menu's moves are
  relative to the zones it overlaps, as pcbnew's.
- The page's own zone corner editor (`ZoneEditor`) is gone: pcbnew's point editor draws and drags the handles, as it does
  for graphic shapes since c2. An edge's handle now moves the edge, as in pcbnew; Insert (or the menu) adds a corner.
  Delete on a hovered corner stays (the web's own).
- A new zone with Priority blank gets the lowest priority no other zone has, as pcbnew's.

- b1 and b2 share one `m10-all.sh` run: a full run takes about 3 hours of sentinel's shared test lock, which M11 h needs
  too, and b2 is page code only. They merge together, as a core commit and a page commit.
- The thermal relief gap and spoke width stay editable whatever the zone's pad connection, as in KiCad (a pad or footprint
  can ask for reliefs the zone doesn't).

Steps (b1):
- [x] KiCad patches 0133 to 0138 (renumber if another thread takes 0133 first)
- [x] Core (`zones.h`, `point_edit.h`), protocol, page (`zone-manager.ts`, `zone-dialog.ts`)
- [x] `scripts/zones/edits.sh`: three copies, native == wasm, kicad-cli's save is ours (65/65)
- [x] `scripts/zone-manager-test.sh` (two browsers, Cairo and WebGPU, 12/12); layout Z1 to Z8
- [x] Gemini 4 Neon review of the new UI text and the guide
- [x] Every suite (`m10-all.sh`, 2026-12-17 6:19-9:56 PM PST (02:19-05:56Z on 12-18)): 77/80. project P20 was the
  test's menu list (also red on master: the UX overhaul's two entries), fixed; placement failed when the ops deploy
  restarted dockerd (05:29Z), and both pass alone (06:03-06:13Z); convert-test C6 is master's header at phone width
  (ISSUES.md, red in M11 h's gate too). Merge, CI

Steps (b2):
- [x] The rule area dialog's placement; Generate Placement Rule Areas; Draw Copper Thieving Zone and its settings
- [x] Gemini 4 Neon review
- [x] Two-browser steps for them (M11, M12)
- [x] Every suite, merge, CI (with b1)

Findings (b, 2026-12-17; details in `docs/build/m11-results.md`):
- KiCad's Auto-assign swaps zones that nothing ranks on every run; kept as KiCad's (`docs/upstream/README.md`).
- Generated placement areas were on all 32 copper layers until a reload: listed so, and kicad-cli's re-save sorted the
  zones differently (`scripts/zones/edits.sh`: "kicad-cli's save DIFFERS", zones CH2/CH3 swapped). Fixed in 0136.
- The Copper Zones card took a layer chip clicked before the selected zone's settings arrived as the next zone's (layout
  Z1m: the zone ended on F.Cu only). The card is the selected zone's once they are in.
- native != wasm in `edits.sh` (step 19, after the second Auto-assign: "s19/result/refilled 5 | 4", then other KIIDs
  from step 46): the board's zone bounding-box cache is keyed by address, and the before-states `StaleZones` builds are
  freed and made again at one address, so later ones read the first one's box. 0138 drops the entry when a zone is made.
- The Zone Manager's rows had the net lists' `.net-row { display: flex }`, so the table's columns didn't line up.

Left for later (not in b): Multi-Channel Repeat Layout and linked layouts; pcbnew's graphic zones on non-copper layers;
Create Zone from Selection and Create Rule Area from Selection. Upstream candidates (`docs/upstream/README.md`): 0134,
0138, Duplicate Zone onto Layer keeping the UUID, and Auto-assign never settling.

**M11b done 2026-12-17.**

Increment f (inspection) — done 2026-12-16 (f1-f6 merged), [M11f: inspection](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:913513ae-1f9c-4ddd-91b9-b27e7ef3ab3a);
worktree `C:\Users\camer\.t3\worktrees\SharedCopper\m11-f-8ea0591a85ad1567` (branch `m11-f`), KiCad clone in its
`upstream/kicad` (branch `m11f-web`: the pin and `patches/kicad/` applied), sentinel tree `~/build/SharedCopper-05442b0f`
(c3's finished tree `…-de435a0a` moved there: sentinel's disk had 11G free). Checked against master 2026-12-14: DRC is
a server job only (kicad-cli's JSON report; the toolbar's DRC button runs it, the overlay draws its markers, the
health card counts them); no list, no exclusions, nothing in the page's core. The schematic's ERC panel (M9) is the
model: `core-harness/src/sch_erc.h`, `app/src/schematic/erc-panel.ts`. No net inspector, statistics dialog, clearance
or constraint report, board find, measure tool, layer pairs or per-net ratsnest on the board page (M11 g has the
statistics *export*; M10 has the schematic's Find).

Sub-increments (Claude, 2026-12-14):
- **f1 DRC panel**: pcbnew's DIALOG_DRC as a dock panel (below).
- **f2 Find and the net inspector**: pcbnew's DIALOG_FIND (Ctrl+F: references, values, texts, markers, nets; Find
  Next) and PCB_NET_INSPECTOR_PANEL (nets with pad and via counts and lengths, grouped by net class; highlight,
  select, rename and delete nets as ops).
- **f3 Board statistics and the inspection reports**: DIALOG_BOARD_STATISTICS, BOARD_INSPECTION_TOOL's Clearance
  Resolution and Constraints Resolution reports (and the DRC panel's Inspect entry for a violation).
- **f4 Measure**: the Measure tool (Ctrl+Shift+M). (f4 was all three below; split 2026-12-15, Claude: each needs
  its own core piece and test.)
- **f5 Layer pairs**: Layer Pair presets (the router's layer pair, `.kicad_pro` `board.layer_pairs`).
- **f6 Ratsnest per net and net class**: the ratsnest shown or hidden per net and net class, with net colors.

Decisions (increment f1, Claude, 2026-12-14):
- **DRC in the page's core** (`core-harness/src/pcb_drc.h`), DRC_TOOL::RunTests' sequence on the live board: the
  exclusions kept, the markers deleted, InitEngine (a custom rules error is reported, with Board Setup's Custom Rules
  one click away), DRC_ENGINE::RunTests (Report all errors for each track as an option; schematic parity with the
  project's schematic netlist when the page has it), markers added to the board outside collaboration (markers are
  never ops) and drawn by pcbnew's painter, exclusions resolved without dropping any from the document's set.
  Refill all zones before DRC is the page's fill-all (an edit everyone gets) before the run.
- **Run on Server** stays: the job's result carries the core's report too (markers as KiCad's protobuf), and every
  page shows the newest server report as markers in its own core, as ERC's. The server runs without parity. The
  overlay's DRC markers go (the core draws them); the history panel's ringed markers stay.
- **The panel**: the toolbar's DRC button opens it. Violations, Unconnected Items, Schematic Parity and Ignored Tests
  as tabs; Errors / Warnings / Exclusions chips; a row centres the view on its marker and selects its items
  (pcbnew's cross-probe); stale results marked as ERC's; Delete All Markers (page only: exclusions stay); Save
  Report (KiCad's DRC_REPORT, text or JSON).
- **Exclusions are the document's**: a board piece `board-drc-exclusions` (the project file's
  `board.design_settings.drc_exclusions`, KiCad's DRC_EXCLUSION JSON), its state keyed by the exclusion's sort key
  (base64url) so two people excluding different violations both keep theirs. Exclude, Exclude with comment, Edit
  comment, Remove exclusion, and all of a custom rule's violations: one op group each, undoable.
- **Severities** from a row's menu (Change severity to Error / Warning for all 'X' violations, Ignore all 'X'
  violations, Edit violation severities…) are ops of Board Setup's `board-severities` piece; an ignored test is
  set back from the Ignored Tests tab.
- Left for later: Inspect (with f3) and Fix entries of a violation's menu; parity on the server.

Steps (increment f1):
1. [x] Core `pcb_drc.cpp` (run, report, show, exclude, clear; the exclusions piece), smoke steps (`scripts/drc/`):
   live board == fresh load, exclusions converge on three copies, a server report shown, native == wasm; e1's
   finding (DRC on a live board reports nothing) first
2. [x] Server job carries the report; page panel; e2e (9/9 Cairo and WebGPU)
3. [x] Gemini 4 Neon review, docs
4. [x] Every suite, merge (59 of 63; the four known failures, ISSUES.md)

Findings (increment f1):
- e1's finding (DRC on a live board reports nothing) does not reproduce with `pcb_drc.cpp`: the live board's run
  finds per check what the job finds on the saved copy (`compareJob`), native and wasm.
- KiCad stops each check at 199 violations (`ERROR_LIMIT` in `drc_engine.cpp`), and which 199 depends on thread
  timing: a rule matching thousands of tracks gives a different set on every run, so its exclusions can't match
  between runs (the smoke saw 199 excluded live and 0 in the job). The smoke's custom rule matches a few
  footprints (`disallow footprint` on `C*`) instead.
- `BOARD::RecordDRCExclusions()` (the job's RunDrc, kicad-cli) rebuilds the set from the markers there are; the
  panel keeps the document's set instead: a violation not found this run keeps its exclusion.
- Board Setup's pieces never carried the drc_exclusions; the board piece is new, and its keyed state is base64url
  of DRC_EXCLUSION's sort key (a protobuf string, not text).

Decisions (increment f2, Claude, 2026-12-15; checked against master `03571ec`: the board page has net highlighting
(one net, `ViewerHighlightNet`), a name list (`ListNets`), and nothing for find, net lengths, select-all-of-a-net,
rename or delete; the schematic's Find, `sch_find.h` and `schematic/find-panel.ts`, is the model):
- **Find in the page's core** (`core-harness/src/pcb_find.h`): DIALOG_FIND's `search()` on the live board, its
  options (Match case, Words, Wildcards; Search footprint reference designators, values, other text items, DRC
  markers, net names; hidden fields with "all fields") as EDA_SEARCH_DATA, and its hit order (footprints, board
  texts, zones, markers, nets), each through the item's own `Matches()`. A hit is shown as
  PCB_SELECTION_TOOL::FindItem does: a net selects all its items (`SelectAllItemsOnNet`), anything else is selected;
  both centre the view. Find is the page's own (selection is local): no ops.
- **The Find panel**: a card as the schematic's, Ctrl+F opening it with the find text from a single selected
  footprint or text (ShowFindDialog), F3 / Shift+F3 Find Next / Previous, KiCad's status texts ("Hit(s): 1 / 4").
- **Net inspector in the page's core** (`core-harness/src/pcb_net_inspector.h`): PCB_NET_INSPECTOR_PANEL's
  `calculateNets()` sequence copied out of the wx panel (it is a private member): LENGTH_DELAY_CALCULATION's
  `CalculateLengthDetails` per net (pads, vias, via length, track length, pad-to-die, total) and the ratsnest's
  unrouted length. Nets listed are the ones board items use (master's board file has no net list, so that is what a
  fresh load of the same board has, on every copy).
- **The panel**: a card from the board's Inspect menu with the panel's options and defaults (project local
  settings: not grouped, Group by net class as an option; nets with no pads and `unconnected-(…)` nets hidden unless
  shown; the filter on net name and net class), sortable columns; a row highlights its net (one at a time, the
  page's existing `ViewerHighlightNet`; KiCad's several-rows highlight is left for later), and its menu selects all
  its items, renames or deletes the net. Lengths in mm, the unit shown in each cell.
- **Rename and Delete net are ops**: nets are carried by name in each item's state, so a rename is one op group
  changing every item on the net (KiCad's `onRenameSelectedNet` sequence through a BOARD_COMMIT, so it can be
  undone where KiCad's cannot), refused for a name in use as KiCad's; Delete Net sets its items to no net in one
  group. Confirmation is inline.
- Left for later: Add Net (a net with no items is not kept by the board file), net chains' rows, the panel's
  per-layer columns and its custom group rules.

Steps (increment f2):
1. [x] Core `pcb_find.cpp` and `pcb_net_inspector.cpp`, smoke steps (`scripts/net-find/`): find per option, the
   find and nets results == a fresh load of the saved board, the inspector's nets, pad and via counts and routed
   lengths == `oracle.py`'s count over the saved `.kicad_pcb` (kicad-cli has no net length report), rename and
   delete converge on three copies and undo, native == wasm: 25/25 on all three, oracle passes (third run)
2. [x] Find panel and net inspector panel; e2e (`app/test/net-find.mjs`, Cairo and WebGPU): 10/10 on both
3. [x] Gemini 4 Neon review (units in the length cells, guide wording, accessible names, empty state; "No hits" kept
   as KiCad's status), docs (`docs/guide/board-editor.md` Find and Net Inspector)
4. [x] Every suite, merge (one gate with f3; merged 2026-12-15)

Findings (increment f2):
- KiCad's own rename (`NETINFO_ITEM::SetNetname` on the live net) captures no ops: the commit's clones share the
  NETINFO, so before and after states are equal. The rename moves the items to a new NETINFO and removes the old one
  (kept alive for undo), as the panel's sequence does in effect.
- Nets an op group or an undo creates (`UnpackNet`) take the Default class until
  `SynchronizeNetsAndNetClasses()`: the fresh-load compare failed on video and pic_programmer. `collabApply` now
  syncs after a group that adds nets, and rename after its edit.
- The inspector's routed length is not the raw segment-plus-arc sum (CalculateLengthDetails walks the track chain; cause not traced)
  (video's `+3.3V`: 167.59 mm vs 167.38 mm raw). The oracle allows max(1%, 0.5 mm).
- Picking a net by pad count picked GND on pic_programmer, so "rename to GND" (meant to fail) renamed. The pick
  skips GND.

Decisions (increment f3, Claude, 2026-12-15; checked against master `f0e0284`: the board page has no statistics
card (Fabrication Outputs has the statistics *file*, a server job), and nothing for clearance or constraint
resolution; the DRC panel's row menu has no Inspect entry):
- **Board Statistics in the page's core** (`core-harness/src/pcb_inspect.h`): `ComputeBoardStatistics()` (KiCad's
  `board_statistics_report.h`, which the dialog and kicad-cli's `pcb export stats` share) on the live board with the
  dialog's three options, the dialog's rows and labels, and KiCad's text report for Generate Report File... (a
  download, `<board>_report.txt`). Figures in mm. Options remembered by the browser, as the dialog's static state.
- **The reports through a KiCad patch** (0123): BOARD_INSPECTION_TOOL's Clearance Resolution, Constraints
  Resolution and InspectDRCError move to `tools/board_inspection_reports.cpp`, taking the board, a units provider and
  the active layer and adding pages through a callback; the tool keeps the picking, info bar messages and dialogs.
  The clearance report's layer chooser (items sharing several copper layers) comes back as per-layer reports; the
  card shows it as a segmented control. The page shows the HTML lines with their markup kept to the tags KiCad uses;
  the "Show design rules." link opens Board Setup's Custom Rules.
- **Entries**: the toolbar's `⋯` menu has Board Statistics, Clearance Resolution and Constraints Resolution (pcbnew's
  Inspect menu); they work on the selection, and with too few items selected the next items selected are the picks,
  with KiCad's prompts ("Select first item for clearance resolution..."). The DRC row menu's Inspect entry is
  InspectDRCErrorMenuText's (Clearance Resolution or Constraints Resolution by violation), left out for starved
  thermals, which KiCad offers but has no report for. Nothing here is an op.
- Left for later: Compare Footprint with Library (the DRC entry for library mismatches, and pcbnew's diff dialog),
  the picker's item type filter (any item selected is a pick).

Steps (increment f3):
1. [x] Core `pcb_inspect.cpp`, patch 0123, smoke (`scripts/inspect/`): statistics with each option == a fresh
   load == the pristine kicad-cli's `pcb export stats` on the final board; clearance (pads, tracks), constraints
   (track, pad, a custom rule named), a DRC violation's report; native == wasm (12/12, oracle PASS)
2. [x] Board Statistics card, report card, DRC Inspect entry; e2e (`app/test/inspect.mjs`, Cairo and WebGPU; 7/7 each)
3. [x] Gemini 4 Neon review, docs
4. [x] Every suite (66/67 over `f0e0284`: project P20 was the test's menu list, fixed), rebased on `2fa22b2`
   (patches 0123-0125; the f2/f3 suites and project again, green), merge (2026-12-15)

Findings (increment f3):
- Native statistics wrote every area as "": `FormatBoardStatisticsJson()` puts wxStrings in an
  `nlohmann::ordered_json`, which converts through the C locale (the smoke runs under `LC_ALL=C`), dropping "mm²".
  The pristine kicad-cli does the same under `LC_ALL=C`, so the first oracle run agreed on the empty strings.
  Patch 0124 converts as UTF-8; the oracle runs kicad-cli under `C.UTF-8` and fails on empty values.
- The clearance report's layer chooser offered all 32 copper layers on a 2-layer board: `layerIntersection &
  LSET::AllCuMask()` without the board's enabled layers (desktop does the same). Patch 0125 masks with
  `GetEnabledLayers()`.
- e2e picks: `SelectAllItemsOnNet` selects tracks and vias, not pads, and `selectedItems` is published after
  `tool.select` returns. The test lists pads with `board.v1.List {class:"PAD"}` and ItemInfo nets instead.
- A report card that redraws on a click loses keyboard focus (the layer chooser, the drill table's sort headings):
  both refocus the control after the redraw (Gemini review).

Decisions (increment f4, Claude, 2026-12-15; checked against master `f0e0284`: no measure tool, ruler or two-point
distance; Ctrl+Shift+M unbound; the status bar's dx/dy/dist from the local origin is the nearest piece):
- **pcbnew's own Measure tool through a KiCad patch**: PCB_VIEWER_TOOLS::MeasureTool's loop split into a run with a
  step per event (set the origin, follow the pointer, end, cancel), as patch 0094 did for DRAWING_TOOL, with
  HostStart/HostEvent/HostStop for a host without a frame: PCB_GRID_HELPER snapping (Shift: none and 45° steps),
  the grid, KiCad's RULER_ITEM in the board's view (its ticks and labels drawn by the core on both renderers), units
  from the host. The event loop runs the same steps (no behaviour change with a frame).
- **Local to each person**: nothing is an op and nobody else sees the ruler, as in pcbnew.
- **Entries**: Ctrl+Shift+M, and Measure Tool in the toolbar's `⋯` menu (pcbnew's Inspect menu). Esc clears the
  ruler, then ends the tool. Ctrl+C copies the ruler's figures (RULER_ITEM::GetDimensionStrings) to the clipboard.
- Left for later: the ruler in the footprint editor (M8's page has no measure either).

Steps (increment f4):
1. [x] KiCad patch 0126 (MeasureTool's steps), core `pcb_measure.cpp`, smoke (`scripts/measure/`): the ruler's
   figures for scripted points, snapping to a pad, Shift's 45° step; native == wasm (4/4 on all three)
2. [x] The page's Measure tool, Ctrl+Shift+M, the `⋯` entry; e2e (`app/test/measure.mjs`, 5/5 on Cairo and WebGPU)
3. [x] Gemini 4 Neon review, docs (guide, shortcuts)
4. [x] Every suite (73/73 over `283255f`), merge (2026-12-15)

Findings (increment f4):
- With pcbnew's default magnetic settings the Measure tool does not snap to pad centres: `editing.magnetic_pads`
  defaults to CAPTURE_CURSOR_IN_TRACK_TOOL and `PCB_GRID_HELPER::computeAnchors` skips pads unless CAPTURE_ALWAYS.
  A footprint's origin is always an anchor (the smoke snaps to one that sits on pad 1).
- pcbnew's Esc with a finished measurement ends the tool at once (only a measurement in progress is cleared first);
  kept as KiCad's.
- A touch has no hover between taps, so the second tap ended a measurement at the first point: the page sends the
  tap as a motion first (Gemini review). Browsers may keep Ctrl+Shift+M (Firefox's responsive design mode):
  Alt+Shift+M too, as Alt+Shift+T for text.
- The tool changes nothing, so watchers (view only) can measure.
- The smoke's pad on complex_hierarchy (C104) has a teardrop corner 1 µm off its centre, nearer the click than the
  footprint origin: pcbnew rightly snapped to the corner. The step picks a pad with no track end or zone corner within
  0.2 mm.
- On WebGPU the ruler came out black: RULER_ITEM puts its drop shadows on LAYER_GP_OVERLAY on any GAL but Cairo (an
  OpenGL assumption, both at one depth), and GAL_MODERN draws in painter's order. Patch 0127 puts them on
  LAYER_SELECT_OVERLAY, a depth step behind the lines (desktop KiCad on GAL_MODERN has the same bug).
- At fit zoom pcbnew's snap distance (screen pixels) is millimetres: the e2e zooms to 40 mm across an empty spot.

Decisions (increment f5, Claude, 2026-12-15; checked against master `283255f`: no presets, no Set Layer Pair, no
Shift+V; the router's pair is settable (`RouterConfigure` `layerPair`, `RouterInfo` returns it) but nothing sends it,
so it is always F.Cu/B.Cu; Place Vias without a frame (patch 0116) takes F.Cu/B.Cu for blind and micro vias):
- **The presets are the project's**: `.kicad_pro` `board.layer_pairs` (PROJECT_FILE::m_LayerPairInfos, KiCad's
  PARAM_LAYER_PAIRS), a shared project-file piece `board-layer-pairs` like `board-tuning-profiles`: every edit (add,
  delete, enable, name) is an op, everyone sees it, it is saved in the project file, and KiCad's rules hold
  (LAYER_PAIR_SETTINGS: copper layers, no duplicate pair, either order the same pair).
- **The current pair is each person's**, as pcbnew's (the frame's PCB_SCREEN `m_Route_Layer_TOP/BOTTOM`, not saved
  there): kept in the page's view state by canonical layer names, sent to the router (`layerPair`) and to Place Vias.
- **Place Vias takes the host's pair**: a KiCad patch gives DRAWING_TOOL a host layer pair for blind and micro vias
  without a frame (the frame's screen pair stays as it is with a frame).
- **Entries**: Set Layer Pair... (the route card, next to the layer chooser, and the route tool's context menu as
  pcbnew's) opens SELECT_COPPER_LAYERS_PAIR_DIALOG as a card: the top and bottom layer lists (the current pair), the
  presets grid (enabled, pair, name; Add the current pair, Delete), OK/Cancel. Shift+V (pcbnew's Cycle Layer Pair
  Presets, global) steps through the enabled presets when there are two or more, with LayerPresetFeedback's status
  message. The route card's Layer pair button shows the pair and opens Set Layer Pair.
- Left for later: pcbnew's toolbar pair indicator icon (the route card's text says it), the preset popup that
  LayerPresetFeedback shows (a status message here).

Steps (increment f5):
1. [x] KiCad patch 0128 (DRAWING_TOOL's host layer pair), core piece `board-layer-pairs` (pairs read from and written to
   the project file through PARAM_LAYER_PAIRS), Place Vias' pair from the host; smoke: presets added, renamed,
   disabled and deleted as ops on every copy, a duplicate and a non-copper pair refused with KiCad's rules, the
   saved `.kicad_pro` read back by KiCad's PROJECT_FILE, a blind via between the host's pair; native == wasm (22/22, `scripts/layer-pairs/`)
2. [x] The page: the current pair in view state and the router, Set Layer Pair card, Shift+V; e2e (Cairo, WebGPU; 6/6 each)
3. [x] Gemini 4 Neon review, docs (guide, shortcuts)
4. [x] Every suite (74/75 over `63c5694`; board-setup-smoke's oracle lacked the piece, fixed), merge (2026-12-15)

Findings (increment f5):
- pcbnew's Place Vias only places through vias: `BOARD_DESIGN_SETTINGS::m_CurrentViaType` is set in its constructor
  (`m_CurrentViaType = VIATYPE::THROUGH;`) and nothing changes it, so VIA_PLACER's layer pair branch is dead code on
  desktop too. Patch 0128 gives it the host's pair anyway (the smoke reaches it with a test-only `viaType`); the pair
  shows in the router's vias (`V`, `Ctrl+V`, `Alt+Shift+V`).
- KiCad enforces neither distinct layers nor unique presets: its dialog adds a one-layer pair with "Warning: top and
  bottom layers are same.", and `AddLayerPair` drops a duplicate silently. The piece refuses both with a message.
- `PARAM_LAYER_PAIRS::jsonToLayerPairs` returns early on an empty list (`if( aJson.empty() || !aJson.is_array() )
  return;`), so deleting the last preset can't go through the parameter's load: the piece clears `m_LayerPairInfos`
  itself. A whole project file loaded live with `[]` would keep a copy's old presets (an upstream patch candidate).
- The server saves the project file only for ops on the pieces it lists (`server/src/model.ts` PROJECT_PIECE_KIIDS):
  `board-layer-pairs` is one, or the presets would be lost on reload and download.
- Set Layer Pair sends each preset's change on its own (`/pairs/<key>`, its name or Enabled), not the list, so a
  preset someone else changed while the dialog was open keeps their change (Gemini review).

Decisions (increment f6, Claude, 2026-12-15; checked against master `63c5694`: Hide Net in Ratsnest exists (an item's
menu; the Display panel's chips; view state `hiddenNets`, the viewer's `hiddenNets`); no net class hiding, no net or
net class colors on the canvas (the viewer sets no net color map, so Board Setup's net class PCB Color shows nowhere),
no net color mode):
- **pcbnew's Appearance Nets tab, in the panels we have**: the Net Inspector's rows get a ratsnest visibility toggle
  and a color swatch per net, and its net class group rows (Group by net class) the same per class; its row menu gets
  Set Net Color…, Clear Net Color, Hide Other Nets in Ratsnest and Show All Nets in Ratsnest (APPEARANCE_CONTROLS'
  net menu). The Display panel gets Net colors: All, Ratsnest, None (NET_COLOR_MODE). No new panel.
- **Shared or each person's, as KiCad's files split them**: net colors are the project's (`.kicad_pro`
  `net_settings.net_colors`: added to the shared `net-settings` piece; each color set or cleared is an op) and net
  class colors already are (Board Setup's net class PCB Color). Hidden nets, hidden net classes and the net color mode
  are each person's (`.kicad_prl` `board.hidden_nets`, `hidden_netclasses`, `net_color_mode`): view state.
- **Hiding a net class is showNetclass's**: every net in the class hidden or shown in the ratsnest, and the class
  remembered as hidden (a net added to the class later is not hidden, as in pcbnew).
- **The viewer draws KiCad's way**: PCB_RENDER_SETTINGS' net color map, net class color map and net color mode from
  the board's net settings and the person's mode, refreshed when the project's net settings change, on both renderers.

Steps (increment f6):
1. [x] Core: `net_colors` in the `net-settings` piece, the viewer's net color mode and color maps (ViewerConfigure);
   smoke: a net color set and cleared as ops on every copy, saved in `.kicad_pro` and read back by KiCad, the viewer's
   render changing with each mode (copper and ratsnest in the net's color with All, ratsnest only with Ratsnest);
   native == wasm (17/17, `scripts/net-colors/`)
2. [x] The page: Net Inspector toggles, swatches and menu, net class rows, Display's Net colors; e2e (Cairo, WebGPU; 6/6 each)
3. [x] Gemini 4 Neon review, docs
4. [x] Every suite (76/77 over `15500f3`; selection S3, the known flake, also on master's app), merge (2026-12-16)

Findings (increment f6):
- KiCad writes a net color back as `COLOR4D::ToCSSString()` (`"#0dfa61"` reads back as `"rgb(13, 250, 97)"`), so the
  schematic's set-and-check refused a `#rrggbb` color as "out of range". `ProjectPieceNormalize()` puts the shared
  pieces' colors in KiCad's form before the check, on the board and the schematic.
- `COLOR4D::SetFromWxString()` also takes a color's name (`"red"`) through wxWidgets' colour database; the piece takes
  only `#rrggbb`, `rgb()` and `rgba()`, the forms KiCad writes and the page sends.
- `for( … : f().items() )` on a returned `json` dangles (the range-for keeps the iteration proxy, not the json it
  points at; C++23's P2718 fixes it): it crashed native with SIGSEGV in `iter_impl::operator++` and wasm with
  "memory access out of bounds". Bind the json to a name first.
- `scripts/core-image.sh` builds only the wasm harness; the native one is `scripts/build-native.sh harness`.

Increment a (routing; what plans/m4-followups.md left) — in progress; worktree
`C:\Users\camer\.t3\worktrees\SharedCopper\m11-a-fc25f34cd807d1f3` (branch `m11-a`), KiCad clone in its `upstream/kicad`
(branch `m11a-web`: the pin and `patches/kicad/` applied). Done before it, in m4-followups (2026-12-12): differential
pairs, D/M drag with the router, continue from end, route selected, auto-pan, length / diff pair / skew tuning
(patches 0108-0110), the router on WebGPU. Checked against master 2026-12-13: the router already has the board's
track width and via size lists (index 0: the net class's), W / Shift+W cycling the width while routing, and the
diff pair sizes; there is no Use Starting Track Width, no custom sizes, no via size keys, W in diff pair mode cycles
the track width (KiCad: the pair's size), and nothing changes the size of selected tracks or vias.

Sub-increments (Claude, 2026-12-13):
- **a1 track and via sizes**: pcbnew's Select Track/Via Width menu (Use Starting Track Width, Use Net Class Values,
  Use Custom Values..., the lists) and Custom Track/Via Size (Q); W / Shift+W, ' and \ while routing as
  BOARD_EDITOR_CONTROL's (the pair's size in diff pair mode; `GetNext*Index()`), and on selected tracks and vias
  (one commit); Edit Track & Via Properties (bulk).
- **a2 cleanup and teardrops**: Cleanup Tracks & Vias (TRACKS_CLEANER with the dialog's options; its list of
  changes before Apply) and Edit Teardrops (DIALOG_GLOBAL_EDIT_TEARDROPS: add, remove, set, with its filters).
- **a3 Place Vias** (free vias: DrawVia's VIA_PLACER).
- **a4 via stitching and via fence** (KiCad master's PCB_VIA_STITCH generator in STITCH and GUARD mode: DrawZone's
  STITCH mode with the properties dialog's values from the host; Exclude From Stitching, Clear Via Stitching
  Exclusions; its properties dialog on a placed one). Split from a3 (2026-12-14): two KiCad patches, two merges.
- **a5 generator edit handles**: the point editor on generators (a placed tuning pattern's ends, a via stitch
  area's outline).

Decisions (increment a1, Claude, 2026-12-13):
- **The width menu as ROUTER_TOOL's TRACK_WIDTH_MENU** in the core (router.h `RouterConfigure`'s "sizes":
  "connected" | "netclass", "custom": {track, via, drill}, "autoWidth" for the toolbar toggle, and the existing
  indices), its state in RouterInfo; on the page a Select Track/Via Width submenu in the route tool's right-click
  menu, Auto width and Custom… (Q) in the Routing card; the custom sizes checked by `PCB_VIA::ValidateViaParameters()` and the 0.01 mm minimum as
  DIALOG_TRACK_VIA_SIZE. These are the editing client's preferences (`BOARD_DESIGN_SETTINGS`' current sizes): not ops.
- **Size keys** (W / Shift+W, ' / \): one core call (`"step"`) running BOARD_EDITOR_CONTROL's logic; with tracks or
  vias selected and no tool running, the selection's step is KiCad's own loop, made a static function without a frame
  (KiCad patch), as one commit.
- **Edit Track & Via Properties** in a core file of its own (`core-harness/src/track_edit.h`, beside `global_edit.h`,
  which the c3 thread also edits): DIALOG_GLOBAL_EDIT_TRACKS_AND_VIAS's TransferDataFromWindow(), visitItem() and
  processItem() with its controls as a request; `PCB_EDIT_FRAME::SetTrackSegmentWidth()` without a frame (the same
  patch); the page's dialog from the ⋯ menu, as Edit Text and Graphics Properties.

Steps (increment a1):
1. [x] KiCad patch 0114 (0112 and 0113 taken on master by then), core (`track_edit.cpp`, router sizes), smoke steps: track-edit 19/19 on three boards,
   native == wasm, kicad-cli's re-save; router smoke's size checks
2. [x] Page (width menu, custom sizes dialog, keys, Edit Track & Via Properties dialog), e2e: track-via T1-T8,
   Cairo and WebGPU
3. [x] Gemini 4 Neon review (2026-12-13: "Net class" spelled out, plainer messages, guide sections reworded;
   its `title=` tooltips declined, house rule), docs
4. [x] Every suite: with a2 (below); `docs/build/m11-results.md`. Merged into master.

Findings (increment a1):
- pcbnew's Use Custom Values leaves Use Starting Track Width on, and ROUTER_TOOL clears the temporary override at
  each route's start (`m_TempOverrideTrackWidth = false` before ImportSizes): a route started on a track takes the
  track's width even with custom sizes chosen. The core does the same; the router smoke picks net class values
  first.
- Undo is each user's own (inverse ops of the client's groups): a test's undo must come from the user who edited.
- complex_hierarchy's segments are 0.4, 0.4318, 0.6 and 0.6096 mm (its 0.1 and 0.12 mm widths are graphics).

Decisions (increment a2, Claude, 2026-12-13):
- **One KiCad patch, for determinism (0115)**: TRACKS_CLEANER and TEARDROP_MANAGER are in the web core already, but
  picked by address and sorted unstably (Findings); the dialogs' own logic
  (DIALOG_CLEANUP_TRACKS_AND_VIAS::doCleanup's filter and options, DIALOG_GLOBAL_EDIT_TEARDROPS'
  visitItem/processItem/TransferDataFromWindow) is copied into a core file of its own
  (`core-harness/src/cleanup_edit.h`), as a1 did for its dialog.
- **Cleanup**: one call with the dialog's options and filters; a dry run returns the list of changes (each
  CLEANUP_ITEM's text and items), Apply runs it for real as one op group. Refill zones after cleanup is the page's
  fill-all, after the group.
- **Edit Teardrops**: the target choices (vias, PTH, SMD, track to track, round shapes only) are design settings
  in the board file (`teardrop_options`, with `legacy_teardrops`), as in pcbnew: the edit's ops carry Board
  Setup's "board-teardrops" piece op (its paths now include both) beside the items' (one group, one undo). The no-filter case pushes, force-updates and appends as pcbnew does; the pushes
  merge into one op group.
- Both dialogs from the ⋯ menu, beside Edit Track & Via Properties.

Findings (increment a2):
- TRACKS_CLEANER's co-linear merge kept the segment with the lower address (`if( candidate < segment )`), took the
  candidates in connectivity order and removed in a `std::set<BOARD_ITEM*>`'s order: native and wasm (and two copies
  in one process) kept different segments' UUIDs. The track-to-track teardrops sorted a net's tracks by width with
  `std::sort`: libc++ and libstdc++ leave ties in different orders, so the zones went out in a different order.
  Patch 0115 orders and picks by UUID (`scripts/cleanup-edit/smoke.sh`: "native == wasm: NO" on all three boards
  before it).
- KiCad saves a teardrop zone's `(attr (teardrop (type …)))` over several lines: a test counting them matches
  whitespace, not single spaces.

Steps (increment a2):
1. [x] KiCad patch 0115, core (`cleanup_edit.cpp`), smoke steps: cleanup-edit 19 steps on three boards, native ==
   wasm, kicad-cli's re-save (2026-12-14 5:09 AM PST (13:09Z)); board-setup smoke and e2e still green with the
   "board-teardrops" piece's new paths
2. [x] Page (Cleanup Tracks & Vias with its list of changes, Edit Teardrops), e2e: cleanup-teardrops C1-C2, D1-D4,
   P1, 7/7 on Cairo and WebGPU (13:15Z)
3. [x] Gemini 4 Neon review, docs (guide: Edit Teardrops, Cleanup Tracks and Vias). Taken: "Set teardrops to …",
   "Remove matching teardrops", Update PCB off with nothing to clean up, a filter switched on with no choice refused,
   a note when Track to track turns the filters off, Remove all turning the filters off (not Selected items only:
   pcbnew's visitItem() keeps it), plainer statuses and errors
4. [x] Every suite: m10-all (59 steps) on `c876007`, 2026-12-14 5:35-8:32 AM PST (13:35Z-16:32Z), 54 green;
   project-sync-oracle, placement P1 and exchange X2 red on master too (ISSUES.md), selection S3 and board-setup
   B10 (Cairo) green on their reruns. Merged into master.

Decisions (increment a3, Claude, 2026-12-14):
- **Place Vias as a drawing tool run** (KiCad patch): DrawVia's VIA_PLACER moves out of DrawVia, and a VIA_RUN runs
  doInteractiveItemPlacement()'s loop (IPO_REPEAT | IPO_SINGLE_CLICK) one event at a time beside the other runs;
  with a frame DrawVia runs as before. The placement helpers (ComputeWorstViaClearance, CheckItemDRCViolation,
  ViaSnapRange, FindSnap*) take the board and view, not the frame (pcb_via_stack.cpp passes its frame's). Without
  a frame: the active layer, magnetic settings and high contrast mode are the tool's (the viewer's), "Via location
  violates DRC." is the host's message (HostTakeMessage()), and a via that violates DRC is always refused (VIA_PLACER
  reads Allow DRC violations from ROUTER_TOOL, which the drawing tool's manager doesn't have; the core router has no
  such setting to share).
- **The net choice**: where pcbnew pops "Select Net:" (a via on several nets' zone fills), the run waits:
  HostChoices() lists the nets, HostChoose() answers (none: the menu's cancel, the via stays unplaced), as the
  dialogs wait in c3. The page shows it as a menu at the pointer.
- **Core and page**: pcb_drawing.h's tool "via" (Ctrl+Shift+X); "preview" draws the via being placed, its ops are
  the placement (one group: the via, and the track it splits). The page's Place Vias button beside the router's.
  Vias are through vias (pcbnew's `m_CurrentViaType` is never changed by a user action).

Steps (increment a3):
1. [x] KiCad patch 0116 (VIA_RUN, helpers without a frame), core (pcb_drawing "via", "choose"), smoke steps
   (`scripts/place-vias/steps.json`): a track (split) and a pad, a DRC violation refused, the net choice answered and
   cancelled, Ctrl+Shift+X at the pointer, undo; 5/5 native and wasm, native == wasm, kicad-cli's re-save
   (2026-12-14 9:33 AM PST (17:33Z))
2. [x] Page (Draw menu entry, Ctrl+Shift+X, "Select Net:" menu, ' and \ for the via size, hint card status), e2e
   place-vias V1-V5, 5/5 on Cairo and WebGPU
3. [x] Gemini 4 Neon review, docs (guide: Placing vias). Taken: the hint's "takes the net of any track, pad, or zone",
   Shift and Ctrl stated exactly (item snapping, grid), copper shapes only, no net in empty space, 1-9 in the menu,
   the card's diameter and drill. Kept KiCad's "Select Net:" header
4. [x] Every suite: m10-all (61 steps) on a3 over `07dd12a`, 2026-12-14 9:37 AM-12:32 PM PST (17:37Z-20:32Z), 58
   green; project-sync-oracle, placement P1 and exchange X2 red on master too (ISSUES.md); `docs/build/m11-results.md`.
   Merged into master.

Findings (increment a3):
- The video demo's +5V fill (In2.Cu) doesn't reach the board's top-left corner, so a via there lands on GND alone
  and no net choice comes up: the steps use (232, 64), (234, 64) and (46, 64) mm from the outline's corner, inside
  both fills.
- PopupMenu's Esc closed the menu and then reached the page's shortcuts, which ended the running tool:
  `app/src/collab/menu.ts` now stops a key the menu handled (`defaultPrevented`) from propagating.

Decisions (increment a4, Claude, 2026-12-14):
- **Draw Via Stitch area as the drawing tool's zone run** (KiCad patch 0119): the core's "viaStitch" tool is
  pcbnew's drawViaStitchArea on ZONE_RUN (the polygon tool's outline). Without a frame the closed outline makes the
  stitch (detached, as pcbnew does before its dialog) and the run waits for the host's Via Stitching Properties
  dialog (HostDialogItem(), as c3's text dialogs); OK creates it through makeCommit() (one op group), Cancel drops
  it, and the tool ends either way, as pcbnew's.
- **The dialog's logic in a core file of its own** (`core-harness/src/via_stitch.h`): DIALOG_VIA_STITCH_PROPERTIES'
  TransferDataToWindow()/TransferDataFromWindow() with its controls as JSON, its preview tile (buildStitchPreview(),
  buildGuardPreview()) as points the page draws, and PCB_VIA_STITCH::ShowPropertiesDialog()'s commit on a placed
  stitch. Configure... (DIALOG_TRACK_VIA_PROPERTIES on the stitch's via) is its diameter and hole only: the rest of
  the via (type, layers, tenting) stays the stitch's own.
- **Exclude From Stitching and Clear Via Stitching Exclusions**: VIA_STITCH_TOOL's loops become static functions on
  a commit the caller pushes (the same patch), regenerating in UUID order; the page's right-click menu has them on a
  stitch's via and on a stitch with exclusions (ItemInfo's "stitch"); Properties (E) on either opens the dialog.
- Via fence is the same tool in Guard mode (the dialog's Mode), as in pcbnew: no tool of its own.

Steps (increment a4):
1. [x] KiCad patches 0119 and 0120, core (`via_stitch.cpp`, pcb_drawing "viaStitch"), smoke steps
   (`scripts/via-stitch/steps.json`): an area and its dialog, its properties, exclude, clear, a Guard fence, a
   cancelled dialog, undo; native == wasm, kicad-cli's re-save: 7/7 native and wasm, native == wasm, re-save ours
2. [x] Page (Draw menu entry, Via Stitching Properties with its preview, the right-click entries, E), e2e S1-S5
   Cairo and WebGPU: 5/5 on both
3. [x] Gemini 4 Neon review, docs (guide: Via stitching). Taken: the guide's clearance, Pitch and preview wording,
   the hint, the preview's label, the error texts. Kept "Draw Via Stitch Area" in the Draw menu's title case.
4. [x] Every suite (58 of 63 before the rebase, then one gate with a5); `docs/build/m11-results.md`. Merged into
   master.

Findings (increment a4):
- **A stitch via must join two layers of the net's copper** (buildPlacementCells(): "Is there even enough layers left
  to stitch?" needs same-net fills on at least two of the via's layers). The video demo's GND is one In1.Cu zone, so
  an area there makes a stitch with no vias. The smoke and the e2e use kit-dev-coldfire-xilinx_5213 (GND on B.Cu and
  In1.Cu): (136, 12)-(146, 18) gets 10 vias at 2 mm; the Guard fence runs along +3.3V's F.Cu track at y 44.45.
- **No frame casts in the web core**: a `dynamic_cast<PCB_BASE_EDIT_FRAME*>` outside `#ifndef KICAD_WEB_CORE` links
  (the native harness is built without the editor frames) but the binary will not load: `symbol lookup error: ...
  undefined symbol: _ZTI19PCB_BASE_EDIT_FRAME`. `getEditFrame<>()` (a static_cast in the web core) instead.
- **Members in UUID order** (KiCad patch 0120): native != wasm on the stitch's own op, only in the order of its
  members: PCB_GROUP and the generators serialize GetItems(), an unordered set of pointers. Sorted by UUID now, as
  the file format writes them. Its via template is saved inside the generator block (a `(via (at 0 0) (net ""))`):
  the e2e reads the board's vias with the generator blocks left out.
- HostStart() refused every zone run but the graphic polygon without a frame ("the tool did not start"): STITCH is let
  through, its settings being the host's dialog.
- The native harness prints its call stack on a crash now (cli_main.cpp's signal handler; `addr2line -Cfie` on the
  offsets): the first one was the script's own `aStep.value( "controls", ... ).items()` on a temporary.

Decisions (increment a5, Claude, 2026-12-14):
- **c2's point editor on generators** (KiCad patch 0121): PCB_POINT_EDITOR::HostBegin() takes PCB_GENERATOR_T beside
  the shapes and text boxes; KiCad's own GENERATOR_POINT_EDIT_BEHAVIOR (a tuning pattern's ends, amplitude and spacing
  handles) and GENERATOR_POLY_POINT_EDIT_BEHAVIOR (a via stitch area's outline) run unchanged, one op group per drag
  through the host's commit; the generator's EditStart() / Update() / EditFinish() / EditCancel() are called
  directly instead of through GENERATOR_TOOL's actions (see Findings). The tuning status
  popup is the frame's: none without one (the page shows no length while dragging).
- The page asks the core for handles on a selected generator as on a shape (tools.ts); nothing else changes.

Steps (increment a5):
1. [x] KiCad patches 0121 and 0122, the pointEdit step's "generator" and handle-relative points, the draw step's "tuning" event;
   smoke (`scripts/generator-edit/steps.json`): a tuning pattern's end and amplitude dragged, a drag cancelled, a via
   stitch's corner dragged, undo; native == wasm, kicad-cli's re-save: 7/7 native and wasm, native == wasm, re-save
   ours (2026-12-14 11:58 PM PST (07:58Z))
2. [x] Page (handles on a selected generator), e2e G1-G4 Cairo and WebGPU: 4/4 on both (2026-12-15 12:41 AM PST
   (08:41Z))
3. [x] Gemini 4 Neon review of the guide's two paragraphs (took its split sentences, the spacing handle's place
   beside the amplitude one, "move that end", `Esc`, and the edge midpoint moving the edge, which KiCad's polygon
   behavior does, unlike the page's own zone handles)
4. [x] Every suite (63 of 65 with a4: selection and placement red, ISSUES.md; the shared steps again after the
   rebase onto f1); `docs/build/m11-results.md`. Merged into master; M11a done

Findings (increment a5):
- A client that only received the pattern (ops) crashed dragging its handle: PCB_POINT_EDITOR::updateItem() asks
  GENERATOR_TOOL for the preview, and that client had never registered one (`GetPreviewItems()` on a null tool;
  native call stack). The harness registers the generator tool with the point editor (point_edit.cpp).
- **Generator edit actions reached nothing**: the first e2e passed G4 and the smoke converged, yet a drag changed
  only the generator (one op): the vias of a shrunk stitch area stayed, the meanders never moved. The point editor
  ran EditStart() / Update() / EditFinish() as GENERATOR_TOOL's actions, and the harness's tool manager runs no
  transitions (its tools are called directly). 0121 calls them directly, as KiCad's move tool does. The smoke's
  stitch drag and G1 now shrink the area (an outward drag over no stitchable copper changed no via either).
- **The router's commit in UUID-stable order** (KiCad patch 0122): native != wasm from the first step, the tuning
  pattern's: the same set of UUIDs on different meander tracks. NODE::GetUpdatedItems() walks two address-hashed
  sets, and the commit makes the board items (each taking the next UUID) in that order; GENERATOR_TOOL's router
  changes were `std::set<BOARD_ITEM*>` too. The items come out sorted by kind, layers, anchors, arc midpoint and
  width (then the parent's UUID), and the generator's changes are UUID-ordered sets, as are the vias a stitch
  area's edit retires (EditFinish() removed them in address order: native != wasm on the shrink's op group). No earlier smoke compared a
  tuning pattern native to wasm (a1's routes happened to agree).
- The a4 gate before the rebase stands for a4; one gate after a5 covers both (M11f's gate held the lock).

Increment c2 (pcbnew's point editor on graphic shapes) — merged; same worktree and KiCad clone (c2 adds 0096),
off `76997b4`. Sentinel disk at the start: 394G free.

Decisions (increment c2, Claude, 2026-11-30):
- **KiCad's PCB_POINT_EDITOR itself, one event per call** (KiCad patch 0096): OnSelectionChange() split as 0094
  split the drawing tool (editCanBegin(), editBegin(), editEvent(), editEnd(); the loop's locals in EDIT_LOOP) and
  HostBegin() / HostEvent() / HostEnd(). Frameless: graphic shapes only (the other items' edits run generator
  actions or dialogs), the anchor point (block) handles off as without a frame, no undo block or reselect action.
  A host's drag events carry no origin (only TOOL_DISPATCHER sets it): the editor takes the last press as it.
- **Core** `core-harness/src/point_edit.h` (requests `sharedcopper.pointedit.v1.Begin` / `Event` / `End`): the handles
  follow every commit (ViewerAfterCommit() begins again, as pcbnew's editor restarts on the reselected item).
- **Page**: the select tool asks the point editor first: a press on a hovered handle drags it (others' edits wait,
  as during a move), Esc during the drag reverts it. The core draws the handles (the editor's view items).
- Left for later: Add Corner / Remove Corner / Chamfer Corner (the context menu), the arc edit mode menu, zones
  (the page's own ZoneEditor until b), text boxes and tables (c3), dimensions (c4).

Steps (increment c2):
1. [x] KiCad patch 0096, core (`point_edit.cpp`), smoke steps (scripts/pcb-drawing/steps.json: 12 more, 30/30
       converge on three projects, native == wasm, kicad-cli's re-save is ours)
2. [x] Page (select tool, `app/src/collab/point-edit.ts`), e2e D8-D9 (9/9 on Cairo and WebGPU)
3. [x] Gemini 4 Neon review (took "edit handles", the Ctrl and constraint wording, collaborators' edits waiting,
       the README's split sentence; elliptical arcs do get handles, so they are named), docs
4. [x] Every suite (on `4dba31b`: 53/55; sch-collab and selection S3 failed on c2's page code, fixed in
       `248fb75` and green on it), merge

Findings (increment c2):
- The board's select tool must publish a selection before anything slow: the schematic's cross-probe guard
  (`toBoardDepth`) ends when its `board.select()` returns, and a later callback is taken as the user's selection.
- A core call that draws a frame on every selection change delays the next box selection on a large board.
- The point editor's loop has inner `switch` and `for` statements: splitting a loop into a per-event function must
  turn only the loop's own `break` / `continue` into returns (a first build ended the editing on the first drag
  event: a `switch`'s `break` had become `return false`).
- A host's drag events carry no origin (`TOOL_EVENT::setMouseDragOrigin()` is private, for TOOL_DISPATCHER), and
  updateEditedPoint() finds the dragged handle at the drag's origin: patch 0096 takes the host's last press.
- The smoke selects with a click where it draws left of the board outline: board text and hidden layers (F.Fab
  on video) took clicks on the board.

Increment c1 (pcbnew's drawing tools for graphic shapes) — merged; worktree
`.claude/worktrees/agent-a733be578796e67d5` (branch `worktree-agent-a733be578796e67d5`, off `0c5a3dc`), KiCad clone in
its `upstream/kicad` (`web` rebuilt from `patches/kicad/`, 93 patches; c1 adds 0094), built and tested in
sentinel tree `563fe3c3` through `~/build/m11-run.sh` (refs `refs/rbuild/a733be57/*`). Sentinel disk at the start:
398G free.

Decisions (increment c1, Claude, 2026-11-29):
- **KiCad's DRAWING_TOOL itself, one event per call** (KiCad patch 0094): drawShape(), drawManagedShape() and
  DrawZone()'s loops split into a set-up, a step per TOOL_EVENT and an end; the Draw*() loops' bodies into "runs"
  (one class per tool: lines, rectangles, circles/ellipses, arcs, elliptical arcs, Béziers, DrawZone's outlines)
  that the tool's own event loop drives through runShapes(), and a host through HostStart() / HostEvent() /
  HostStop(). The host hands the tool KiCad's own events (motion, click, double click with the modifiers, and the
  tool's actions), so what each event does stays KiCad's code; PrimeTool()'s click is the host's. Frameless: the
  view's active layer, pcbnew's settings, the selection tool called directly, commits from the host's factory;
  under KICAD_WEB_CORE no transitions (the other handlers open dialogs) and no dialog or appearance panel calls.
  Text boxes, zones, rule areas and via stitching are refused frameless (their settings come from dialogs: c3, b).
- **Core** `core-harness/src/pcb_drawing.h` (requests `sharedcopper.pcbdraw.v1.Tool` / `Event` / `Layer` / `State`):
  each call's pushes are merged into one op group; the line tool's Backspace after a pushed line (KiCad pops that
  undo entry) is the inverse of that group applied in the core, sent as a "retract" group that takes the line's
  group off the page's undo stack.
- **Geometric constraints**: pcbnew's auto constraints are on by default (`editing.auto_constraints`), so a chained
  line gets coincident and horizontal/vertical constraints (PCB_CONSTRAINT items, solved after the push on an
  appended commit). They are board items like any other: they travel in the op groups and the whole-board diff
  lists them. Editing constraints and the solver on moves are not in c1 (logged below as a gap of M11).
- **Page**: a Draw menu in the toolbar (pcbnew's tools and keys), pcbnew's Ctrl+Shift keys starting the tool at the
  pointer, and a hint card over the canvas (what a click does, the layer menu, the line width with − and +, the arc
  mode menu, Delete Last Point, Close Outline, Finish, Cancel/Done). While a shape is in progress others' edits wait
  (the session's drag); the shape being drawn is presence (`shape`).

Steps (increment c1):
1. [x] KiCad patches 0094-0095, core (`pcb_drawing.cpp`), smoke `scripts/pcb-drawing/smoke.sh` (18 project-sync
       "draw" steps on three projects: 18/18 converge, native == wasm, kicad-cli's re-save is ours)
2. [x] Page (Draw menu, hint card, keys), e2e `app/test/pcb-drawing.mjs` D1-D7 (7/7 on Cairo and WebGPU)
3. [x] Gemini 4 Neon review (took the docs' rewrite, the hints' wording, "/ switches direction" while drawing an
       arc, the full aria-label, the status line's Ctrl rule; kept KiCad's action names), docs
4. [x] Every suite (55/55 on the first run, on `92c8e57`), merge

Findings (increment c1):
- An auto constraint could bind a footprint's graphic (a board line ending on a silkscreen outline): the board
  parser drops a member in another footprint scope, so kicad-cli's re-save lost it (`(member "<fp_line>" end)`).
  KiCad patch 0095 leaves such constraints out when they are made.
- Ctrl is pcbnew's grid override too (`TOOL_EVENT::DisableGridSnapping()`), Shift its item snapping
  (`PCB_GRID_HELPER::SetSnap()`); the smoke and the e2e hold Shift so each board draws the same shapes (on the
  demos a point snaps to their items, and a line ending on another graphic's end closes the path: pcbnew commits
  and selects it and the chain ends).
- A Bézier's second control point is where the pointer was before the last click (pcbnew applies the geometry on
  motion): the smoke sends a motion before each click, as the page does.

Increment d3 (Pad Properties; copy, paste and push pad properties) — merged; worktree
`.claude/worktrees/agent-a65910b1cea4fa03c` (branch `worktree-agent-a65910b1cea4fa03c`, off `3e4e4bc`), KiCad clone in
its `upstream/kicad` (`web` rebuilt from `patches/kicad/`, 90 patches), built and tested in sentinel tree `563fe3c3`
(refs `refs/rbuild/a65910b1/*`). Sentinel disk at the start: 403G free.

Decisions (increment d3, Claude, 2026-11-29):
- **Pad Properties is `DIALOG_PAD_PROPERTIES` with its controls as a request** (`core-harness/src/pad_properties.h`,
  requests `sharedcopper.edit.v1.PadProperties` / `SetPadProperties`): the core builds the dialog's preview pad as its
  constructor and initValues() do (a flipped footprint's pad shown from the front, the orientation relative to the
  footprint), reports the controls (per padstack layer as initPadstackLayerValues()), and a set runs
  transferDataToPad() for every edit layer the page sends, `PAD_UTILS::CheckPad()` as padValuesOK() (errors refuse,
  warnings come back) and TransferDataFromWindow()'s copy onto the pad: one commit. A set with `"check": true`
  commits nothing (the page's live warnings). The page's dialog does what the dialog's event handlers do (a new pad
  type's default layers, a new shape's default ratios, the spoke angle for circles); its window is not in the core
  (wx GUI cut, plans/core-size.md). Custom pad primitives are kept, not edited (KiCad edits them in the footprint
  editor's pad edit mode).
- **Copy, paste and push** as PAD_TOOL (`sharedcopper.edit.v1.PadSettings`): Copy Pad Properties to Default keeps the
  pad's settings in the page (the pad's state, as `m_bufferPad`), Paste Default Pad Properties to Selected is
  ImportSettingsFrom() on each selected pad, Push Pad Properties to Other Pads… is `doPushPadProperties()` with the
  dialog's five filters (all on, as KiCad's) and its two buttons. KiCad patch 0091 exposes it as
  `PAD_TOOL::PushPadProperties()`. The buffer is the pad's KiCad API message (protobuf JSON).
- Opened as pcbnew does: the pad's Properties… (E) is the Pad Properties dialog; the three pad actions in its context
  menu (Paste also on several selected pads). Generator children are left out of the Properties panel as
  `filterOutReadOnlyGenChildren()`.
- **KiCad patch 0092**: the API message of a padstack carries its custom shape zone mode (`custom_shape_zone_mode =
  14`, the enum the proto already declared) and each copper layer's zone settings (`PadStackLayer.zone_settings`, a
  field the proto reserved): without them a dialog change of either did not reach the other copies. Field 14 is the
  upstreamable choice; check it when KiCad is bumped (states in the server's journal use it).
- **KiCad patch 0093**: the board parser puts a padstack layer's thermal spoke angle on that layer, and an omitted one
  reads as the shape's default (not the 45° the layer inherited). The pristine kicad-cli keeps both bugs, so the
  smoke's front/inner/back pad is round on every layer (a non-round inner or back layer makes kicad-cli's re-save
  differ from ours).
- Left for M13: the footprint properties' 3D model list.

Steps (increment d3):
1. [x] Core, smoke steps (scripts/item-properties/steps.json: 22 more), page dialog, e2e I10-I14 (14/14 on Cairo and
       WebGPU); Gemini 4 Neon review (took "Solder paste relative clearance", "Inherited", the notes', errors' and
       docs' rewrites, error details in the status; kept periods in status messages, as the page's others), docs
2. [x] Every suite (53/53 on the first full run), merge

Increment d2 (the panel's fields and custom properties; Edit Text and Graphics Properties) — merged; worktree
`.claude/worktrees/agent-a22c65f4393d4b15e` (branch `m11-d2`, off `8f24de3`), KiCad clone in its `upstream/kicad`
(`web` rebuilt from `patches/kicad/`, 89 patches; d2 adds 0090), built and tested in sentinel tree `563fe3c3`
through `~/build/m11-run.sh` (refs `refs/rbuild/a22c65f4/*`). Sentinel disk at the start: 426G free.

Decisions (increment d2, Claude, 2026-11-29):
- **The panel's keys as KiCad's** (`item_properties.cpp` `BoardItemPropertyKey`, request
  `sharedcopper.edit.v1.PropertyKey`): Add Field (a hidden, empty field on every selected footprint), Add Custom
  Property (an empty one on every item; the group is always shown, as `rebuildProperties()` does), Remove Field /
  Remove Custom Property, Rename (`onKeyRenamed()`); which keys can be renamed and removed is `isKeyEditable()` of
  the first item, a new name must not be one of its properties (`isKeyNameInUse()`). KiCad adds a placeholder
  ("Field1") and renames it as the label is typed (two commits); here the name is typed first, one commit with
  KiCad's end state. A new field is upright in its footprint (rotated with it, as BOARD_NETLIST_UPDATER adds one):
  KiCad's panel leaves its angle 0, which a reload of the file gives back differently, so copies diverged.
- **Edit Text and Graphics Properties** (`core-harness/src/global_edit.h`, requests
  `sharedcopper.edit.v1.TextAndGraphicsInfo` / `EditTextAndGraphics`): `DIALOG_GLOBAL_EDIT_TEXT_AND_GRAPHICS`'s
  TransferDataFromWindow(), visitItem() and processItem() with the dialog's controls as a request ("Selected items
  only" over the page's selection, as `IsSelected()` with parent footprints and groups); its window is not in the
  core (wx GUI cut, plans/core-size.md). In the page: a dialog from the ⋯ menu (pcbnew's Edit menu), layer and font
  choices as menus, bold/italic/upright/visible as three-way segmented controls, blank lengths unchanged, the layer
  defaults as a table.
- **KiCad patch 0090**: `CONNECTIVITY_DATA::GetConnectedPadsAndVias()` sorts by id. The connectivity search's order
  differs between the native and the wasm build, so a commit that rebuilt many teardrops listed them in another
  order (native != wasm ops; the files were equal). Not in `oracle-det` (no file output changes).
- Left for d3: pad properties and padstacks beyond the property system (DIALOG_PAD_PROPERTIES), footprint
  properties' 3D model list, generator children's read-only filter (`filterOutReadOnlyGenChildren()`).

Steps (increment d2):
1. [x] Core, page; smoke steps (item-properties/steps.json: 26 more), e2e I6-I9; Gemini 4 Neon review (took the
       messages' periods and wording, Yes/No for the three-way controls, "Add Custom Property", the docs' rewrites;
       kept KiCad's own labels: "Set to specified values", "Filter Items", "Apply and Close", "Rename…"), docs
2. [x] Every suite (P20 updated for the menu entry; B10 and G6 flakes, ISSUES.md), merge

Increment d1 (the Properties panel) — merged; same worktree.

Decisions (increment d1, Claude, 2026-11-29):
- **KiCad's property system, as `PROPERTIES_PANEL`** (`core-harness/src/item_properties.h`): the properties every
  selected item has (available and shown in design editors, choices alike), each with its value or "Mixed",
  pcbnew's layer and net choices (`PCB_PROPERTIES_PANEL::updateLists()`), dynamic properties (fields); a set is one
  commit over every item, refused whole by KiCad's validators; a pad's position moves its footprint.
- Shown in the inspector as a "Properties" disclosure under its quick controls (no new page).
- Left for d2: footprint fields add and remove, "Edit Text and Graphics Properties" (bulk), padstack editing.

Steps (increment d1):
1. [x] Core, page; smoke `scripts/item-properties/smoke.sh` (19 steps, 3 projects), e2e I1-I5; Gemini 4 Neon
       review, docs
2. [x] Every suite, merge

Increment e3b (Tuning Profiles, Microvia Stacks, Component Classes, Embedded Files) — merged; same worktree,
branch `m11-e3b` (merged with master after e3a).

Decisions (increment e3b, Claude, 2026-11-29):
- **Pieces as the other pages**: `board-via-stacks` (the design settings' `via_stack_presets`),
  `board-tuning-profiles` (the project file's `tuning_profiles`, keyed by name with "order"),
  `board-component-classes` (`component_class_settings`; each assignment checked by
  `COMPONENT_CLASS_MANAGER::CompileAssignmentRule()`), `board-embedded-files` (the board file's;
  `core-harness/src/embedded_piece.h`, shared with Schematic Setup's page). After a change the core synchronizes
  the tuning profiles' delays and the component classes as a load does.
- Net Classes gains the Tuning Profile column; Embedded Files moved to the shared setup panel.
- Left out: KiCad's track width and delay calculators on Tuning Profiles (they need the transmission line
  calculators; the page says they are not available yet); Design Rules' rule-family pages
  (`PANEL_SETUP_CONSTRAINT_RULES`: Clearance, Tracks and Vias, ..., a structured editor of the `.kicad_dru` the
  Custom Rules page edits as text).

Steps (increment e3b):
1. [x] Core, server, page; smoke steps (board-setup/steps.json: the four pages, a tuning profile on a net class,
       an embedded file added and one undone), e2e B21-B23; Gemini 4 Neon review, docs
2. [x] Every suite on the merge, merge

Increment e3a (Board Setup's board-file pages) — merged; worktree `.claude/worktrees/agent-a8edb80e1c9e2aef2`
(branch `worktree-agent-a8edb80e1c9e2aef2`, off `2a7331d`), KiCad clone in its `upstream/kicad` (`web` rebuilt from
`patches/kicad/`, 84 patches; e3a adds none), built and tested in sentinel tree `563fe3c3` through
`~/build/m11-run.sh` (m10-run.sh with its own lock, while the core-size agent's gate held `.m10-run.lock`).
Sentinel disk at the start: 500G free. e3 is split: e3a the board-file pages, e3b Tuning Profiles, Microvia
Stacks, Component Classes and Embedded Files.

Decisions (increment e3a, Claude, 2026-11-28):
- **Board-file pieces** (`core-harness/src/board_file_setup.h`): `board-stackup` (copper layer count, the stackup,
  impedance control; `has_stackup` and the thickness travel too, for undo), `board-layers` (names, copper and user
  layer types, technical and user layers), `board-finish` (finish, edge connector and plating, via protection),
  `board-mask-paste` (with the project's mask to copper clearance), `board-drill-chart`; `board-formatting` gains
  the dashed line ratios, `board-zones` the hatch offsets. Each state is canonical: what KiCad's save and load give
  back (an unspecified material's values as the loader's), so a copy that applied the ops and one that loaded the
  file agree (checked by the smoke's reload step).
- **The copper layer count is the stackup piece's** (KiCad's Physical Stackup page); a stackup change that enables
  or removes layers reports the layers piece's change too, and the other way round.
- **Fewer layers remove items** in the editing copy's commit (`BOARD::RemoveAllItemsOnLayer()`'s rules through
  the commit, through holes given every inner layer as the panel does), one group with the pieces; a copy applying
  a group removes what is left on the layers it disables (added meanwhile), and refuses a track or blind via on a
  copper layer the board does not have. The page asks first, with the counts.
- **An import compares the board file's pieces** as items (`server/src/model.ts`): an imported board's stackup or
  layers are applied, where before they were left out of the diff.

Steps (increment e3a):
1. [x] Core (`board_file_setup.cpp`), server, page; smoke steps (board-setup/steps.json, reload and kicad-cli
       re-save checks); e2e B17-B20 (20/20 on Cairo and WebGPU)
2. [x] Gemini 4 Neon review, docs, every suite (on the merge of core-size: every suite green but the selection test's
       S3 flake, green on its rerun), merge

Increment e2b (Custom Rules) — merged; same worktree, branch `m11-e2b`.

Decisions (increment e2b, Claude, 2026-11-28):
- **The rules travel in the board's project file**, under `sharedcopper.design_rules`
  (`core-harness/src/design_rules.h`): every load of the board (rebuilds, joiners, jobs) writes them to
  `<board>.kicad_dru` for KiCad, so no new storage, protocol or job inputs. Downloads, git commits and the
  board-alone project download take the key out and write `<name>.kicad_dru` (`server/src/rules.ts`). A project
  made before this takes its `.kicad_dru` when its board opens; an imported or removed `.kicad_dru` is a board
  op (a "project-file" one), and an imported `.kicad_pro` keeps the board's rules.
- Board Setup's Custom Rules page saves the text as typed, as KiCad does; Check Rule Syntax is
  `PANEL_SETUP_RULES::OnCompile()` with its plausibility warnings.
- A board import now conflicts with any later change of a Board Setup piece, not only of the whole project file.

Steps (increment e2b):
1. [x] Core, server, page; smoke steps and e2e B15-B16
2. [x] Gemini 4 Neon review, docs, every suite, merge

Increment e2a (the design-settings pages but Custom Rules) — merged; worktree `.claude/worktrees/agent-a64c97fc7cfee07f8` (branch
`worktree-agent-a64c97fc7cfee07f8`, off `eae7360`), KiCad clone in its `upstream/kicad` (`web` rebuilt from
`patches/kicad/`, 84 patches), built and tested in sentinel tree `563fe3c3` through `~/build/m10-run.sh`.
Sentinel disk at the start: 636G free.

Steps (increment e2a):
1. [x] Core: the board-only pieces (`board_setup.cpp`), the download's merge (`project_file.h`), the sync script
2. [x] Server: the download and git commits merge the board's sections; `PROJECT_PIECE_KIIDS`
3. [x] UI pages, e2e B9-B12, Gemini 4 Neon review; the two download ISSUES (B13, B14)
4. [x] Every suite (`m10-all.sh`, 49), merge

Decisions (increment e2a, Claude, 2026-11-28):
- **The board-only pages are pieces of the board document** (`core-harness/src/board_setup.h`): `board-defaults`,
  `board-formatting`, `board-sizes`, `board-zones`, `board-teardrops`, `board-tuning`, `board-severities`, read and
  set through `BOARD_DESIGN_SETTINGS`' own PARAMs, ops as d1's (`props`, `complete`), with KiCad's panels' checks
  and the parameters' own ranges. Pre-defined Sizes' lists are normalized as the panel saves them (sorted, empty
  rows dropped, "use netclass" first). The teardrop shapes are keyed by target in the state (two people changing
  different shapes keep both).
- **Formatting** has the footprint defaults only; its dashed line ratios are board-file plot settings (e3).
- **Teardrops**: the pinned KiCad's parameter load only ever turns curved edges on (`td_curve_segcount` 0 leaves
  them), so a set turns them off first.
- **The download's project file** is made in the core (`project_file.h` `ProjectFileWithBoard()`, KiCad's own
  formatting), and for KiCad 10/9 before the downgrade, so the board's settings are downgraded and reported with the
  rest (`SchExportOlder`'s `aBoardProject`).
- **Constraints went into e2a** (plain PARAMs); Custom Rules are e2b (the server ignored a project's `.kicad_dru`:
  jobs load the board and its `.kicad_pro` only). Solder Mask/Paste is board-file state: e3.

Increment e1 runs in worktree `.claude/worktrees/agent-aca59240318f872fb` (branch `worktree-agent-aca59240318f872fb`,
off `4cb1988`), KiCad clone in its `upstream/kicad` (`web` rebuilt from `patches/kicad/`, 84 patches; e1 adds none),
built and tested in sentinel tree `563fe3c3` through `~/build/m10-run.sh`. Sentinel disk at the start: 640G free.

Decisions (increment e1, Claude, 2026-11-28):
- **One setup panel, two editors.** `app/src/setup/panel.ts` holds what Schematic Setup and Board Setup share: the
  pages as chips, drafts over the document's state, Apply as one edit of the JSON pointers this person changed,
  Revert, Reset to Defaults, someone else's change taken in under unapplied ones, the controls, and the two shared
  pages (Net Classes with each editor's columns, Text Variables). `schematic/setup-panel.ts` keeps its own pages;
  `collab/board-setup.ts` is pcbnew's (so far Net Classes with pcbnew's columns in mm and Text Variables).
- **Board Setup is a card at the top of the left panel** (which scrolls; the right dock is clipped, and a page
  of net classes is long), opened from the ⋯ menu's Board Setup… (before
  Fabrication Outputs…, as pcbnew's File menu). Its Apply edits the board's session, then the same change to the
  schematic's session in a project (the reverse of d2). Requests: `sharedcopper.boardsetup.v1.Get` / `Set` (d2's
  `schsetup.v1.BoardPieces` / `BoardSet` folded into them); `BoardProjectPieces` now returns KiCad's defaults too.
- **KiCad's grid rules**: the Default's sizes can't be emptied (setNetclassRowNullableEditors()): the page says
  "<column> is required for the Default net class." and the core refuses it too (a client could otherwise load a
  Default without them); the Default's colours are read only (in both editors' pages now, as KiCad's grid).
- Left for later in e: the Tuning Profile column (its choices are the Tuning Patterns page's, e2).

Steps (increment e1):
1. [x] Core: the Default's required sizes, defaults in `BoardProjectPieces`, project-sync steps `boardSetup` and
       `drc` (DRC as the server's job runs it, on the saved board with the board's project file)
2. [x] Server: a job worker whose core aborts is replaced (ISSUES.md; `server/test/jobs-test.ts`, step `jobs`)
3. [x] UI: shared panel, Board Setup panel, ⋯ menu; e2e `app/test/board-setup.mjs` B1–B8
4. [x] Smoke `scripts/board-setup/smoke.sh` (native == wasm, kicad-cli's DRC == ours), e2e 8/8 on Cairo and WebGPU,
       Gemini 4 Neon review (took "Applied to the board, but...", "leave blank on other classes", the text variables
       note, the deploy.md bullet and the README sentence; kept "... Your unapplied changes were kept." without
       "Use Revert to load theirs": Revert also drops one's own changes)
5. [x] Every suite (`m10-all.sh`, now 49: 47 at once; sch-symbols G6 and selection S3, the known flakes, green on
       rerun), merge

Findings (increment e1):
- The right dock is clipped (`overflow: hidden`): a long panel there overlaps itself (clicks land on its own
  heading). Board Setup is a card in the left panel, which scrolls.
- `RunDrc` on a board of the project-sync script (after its schematics load) reports 0 violations where
  `core-harness drc` on the same file reports 58 (pic_programmer): the live session's DRC engine finds nothing.
  The product never runs DRC on a live board (the server's job loads a snapshot), so the drc step loads the saved
  files fresh as the job does. M11 f (the DRC panel, clearance resolution) must look at this first.
- The demos already have net classes (pic_programmer `POWER`, video `pwr`): a test class named `Power` is refused
  as "Netclass name already in use." (KiCad compares names without case), so the tests use `HighCurrent`.

Increment g runs in worktree `.claude/worktrees/agent-acd19ca375da85ce0` (branch `worktree-agent-acd19ca375da85ce0`, off
`16716f2`), KiCad clone in its `upstream/kicad` (cloned from the main checkout's, `web` rebuilt from `patches/kicad/`),
built and tested in the same sentinel checkout through `~/build/m10-run.sh <sha> [command]`. Sentinel disk at the
start: 1.8T, 647G free.

Decisions (increment g, Claude, 2026-11-28, from the source at the pinned commit):
- **kicad-cli's own commands read the options.** Unlike M10 f (which filled two jobs as `doPerform()` does), the core
  compiles kicad-cli's command objects (`kicad/cli/command_pcb_export_*.cpp`, `command_export_bom.cpp`,
  `command.cpp`): a JSON of options becomes kicad-cli's argument list (`--name`, `--name value`, a repeated option,
  `--define-var NAME=value`), kicad-cli's argparse parses it (its names, defaults, choices and refusals) and
  `Perform()` fills the job and sends it through the headless KIWAY. Sixteen commands' worth of option handling is
  KiCad's, not a copy (`core-harness/src/pcb_exports.h`).
- **The job runs on the loaded board**: the headless pcbnew kiface's `HandleJob()` hands it to `PCB_EXPORT_JOBS`
  (KiCad patch 0081: the BOM, plot, Gerber, drill, position, IPC-2581, ODB++, IPC-D-356, GenCAD, HyperLynx,
  statistics and stackup jobs moved unchanged out of `PCBNEW_JOBS_HANDLER`, which keeps them through it), with
  `getBoard()` answering the call's board and the job's temp output directory (a jobset's mechanism) set to a scratch
  folder: no `-o`, so every file has kicad-cli's own name. kicad-cli's refusals before a job (HPGL) are only printed:
  stderr is captured for the reason.
- **The server**: `GET /api/boards/<id>/export/<command>?<options>` on a snapshot at the current seq (a switch as
  `name=true`, a repeated option repeated); one file as itself, several as a zip (`<board>-<command>.zip`); 422 with
  kicad-cli's reason. A project's board is the same board document.
- **The page**: Fabrication Outputs… in the ⋯ menu (`app/src/collab/fab-outputs.ts`): Gerbers, Drill Files,
  Component Placement, BOM, IPC-2581, ODB++, IPC-D-356, Plot (PDF, SVG, DXF, PostScript, PNG), GenCAD, HyperLynx,
  Board Statistics, Stackup, with the main options of pcbnew's dialogs as kicad-cli names them; options per browser.
- Left out of g: IDF, STEP/VRML/GLB/STL/BREP/XAO/PLY/U3D and 3D PDF, Render (they need the 3D model cache and OCCT:
  M13); Specctra DSN (autoroute owns it); `.kicad_jobset` runs (next, on the same jobs: `JOBSET` + the job
  registrations); the plot color theme (the server has KiCad's default theme only).

Steps (increment g):
1. [x] Patch 0081; core `pcb_exports` (kicad-cli's commands + the kiface's `HandleJob`), `core-harness export`, Embind;
       wasm links (zero undefined)
2. [x] Smoke (`scripts/pcb-exports/smoke.sh`: 203 exports, 29 on each of 7 demo boards, native == wasm == kicad-cli)
       after patches 0082–0084 and the oracle's canonical forms (Findings); `scripts/lib/export_compare.py` shared with
       the schematic oracle
3. [x] Server route, the page's dialog, e2e F1–F7 (`scripts/pcb-exports-test.sh`, 7/7 on Cairo and WebGPU), Gemini 4
       Neon review (took its deploy.md bullet and README sentence, "One file per layer", "One file, one page per
       layer", "Uses KiCad's default options.", "Use board plot settings", the plot group as Options; kept KiCad's own
       "Drill File Format" and position-file switch texts, and Cancel, since the dialog closes after a download)
4. [x] Every suite (`m10-all.sh`, now 46, on `89c0f35a`: 43 at once; project after its menu fix, sch-symbols and
       selection on reruns), merge

Increment h runs in worktree `.t3/worktrees/SharedCopper/m11-h-116e365e196b474a` (branch `m11-h`), KiCad clone in its
`upstream/kicad` (branch `m11h-web2` = the pin plus `patches/kicad/`), built and tested on sentinel. Pieces: **h1** the
solver on moves and edits, and locking by pcbnew's rules; **h2** the constraint tools, values, the Constraints panel
and the canvas badges.

Decisions (increment h, Claude, 2026-12-17, from the source at the pinned commit):
- **The solver runs only in the editing client's core, inside the edit's own commit.** Whatever it moves is staged on
  the commit that holds the edit, before its push (pcbnew's move tool does this; its other edits push a second commit
  with `APPEND_UNDO`, which gives the same board). So the edit and every item the solver moved are one op group: every
  copy gets the same states, and one undo puts all of it back.
- **Nobody solves someone else's group**: the server, the other clients, undo and redo only apply states. Two copies
  that solved the same remote edit could differ (and would each send ops for it); applied states cannot.
- **A concurrent edit of a constrained item merges as any edit does** (per property, last writer wins), so a
  constraint can end unsatisfied when two people edit one cluster at once. That is the same on every copy, the
  diagnosis shows it (Over-constrained / badge colour), and the next edit of the cluster solves it. Constraints are
  never dropped or solved behind the users' backs.
- **Where the solver runs is pcbnew's list**: moves (live, `BOARD_CONSTRAINT_MOVE_SESSION`), Rotate, Flip and Move
  Exactly (`ReSolveShapeClusters`), property edits (`ReSolveShapeClustersHoldingEdited`), a driving dimension's value
  (`ApplyConstraintImmediately`), point edits (c2 has them). Not align, distribute, position relative, arrays or
  delete: pcbnew does not solve there either (a deleted member leaves the constraint with "Error (missing item)").
- **A move the constraints do not allow** goes as far as they do: the offset is projected onto what the cluster can
  reach (the session's `ResolveCandidates()`, as pcbnew's grid helper asks it), and a step with no solution is not
  taken. R and F during a drag solve as they do outside one, then the session starts again from there (pcbnew's
  session keeps its old baseline and would undo the turn on the next step).
- **Locking** is one commit by `BOARD_EDITOR_CONTROL::modifyLockSelected()`'s rules: Toggle Lock unlocks when anything
  selected is locked, else locks; pads are skipped; a generated item locks its generator; unlocking a footprint unlocks
  its children; the item under the pointer when nothing is selected. One op group, one undo. (Until now the page sent
  one group per item and locked a mixed selection.)

- **h1 and h2 merge together**, after one full `m10-all.sh` run (about 3 hours on sentinel's shared lock): two runs
  back to back would hold the lock from M11 b for twice as long.

Steps (increment h1):
1. [x] Core `constraint_solve.{h,cpp}`; drag, rotate, flip, move exactly, properties; `EditLock`
2. [x] Page: lock actions on `EditLock`; a held move's offset back to the page
3. [x] Smoke: native == wasm, kicad-cli re-save (92/92 on three boards); e2e with two browsers (converge, one undo, a
       concurrent edit), H1-H16 16/16 on Cairo and WebGPU
4. [x] Every suite (`m10-all.sh` on `5c62896`, 2026-12-17 2:22-6:19 PM PST (22:22Z-02:19Z): 76 of 80; then, rebased
       on M11 b, the four red ones with the constraint and zone suites, 2026-12-18 2:48-3:05 AM PST (10:48-11:05Z): all
       green but convert C6, which is master's (ISSUES.md)), merge

Steps (increment h2):
1. [x] KiCad patches 0139 (overlay pick marker) and 0140 (`CONSTRAINT_EDIT_TOOL` without a frame, one event per
       call); the frame side compiles (`constraint_edit_tool.cpp` and `constraint_overlay.cpp` without
       `KICAD_WEB_CORE`, syntax only)
2. [x] Core module (`pcb_constraints.{h,cpp}`) and requests; the page's tools, value entry, Constraints panel, badges
3. [x] Smoke (92 steps, native == wasm), e2e H8-H16, Gemini 4 Neon review, every suite (with h1), merge

Findings (increment h):
- A paste dropped the clipboard board's constraints and points into freed memory: `BOARD::RemoveAll()`'s default
  types leave out `PCB_CONSTRAINT_T` and `PCB_POINT_T`, so the clip's destructor freed the pasted items (a crash in
  the next save). `EditPaste` removes those too. pcbnew's paste never deletes the clipboard board (it leaks it), so
  desktop is not hit.
- The steps' origin is the board outline's corner, which is not on the 0.1 mm grid drawing snaps to: anchors are
  compared within 0.1 mm.
- A circle's anchors are its centre only; an Equal Radius between two circles moves the bigger one (planegcs' choice),
  so later steps point at the smaller radius.
- Moving a footprint refills the zones it touches: a move of one footprint is 1 + the zones' ops.
- native != wasm, two ways (first smoke on three boards): a group's drag, rotate, and flip staged its members in the
  group's unordered-set order (memory order), so the ops came out in a different order (`StageMoving()` stages them in
  id order); and a Parallel between two free lines solved about 4 µm apart, because Eigen vectorizes with SSE2 on
  x86-64 and runs scalar in our wasm. Patch 0141 (`EIGEN_DONT_VECTORIZE` on the vendored Eigen): native then matched
  the earlier wasm run step for step.
- On video, footprint 0 is already locked, so locking it with a circle is one op, not two.
- The gate: place-vias and project P20 were h's (the constraint hint card had the drawing card's `board-draw-hint`
  class, so the place-vias locators found two; the ⋯ menu gained Geometric Constraints). pcb-drawing D12 set a text
  height of 2 on a text already 2 mm high (D11 places it on B.Cu): no change, so no group; master passed only because
  the zone refill after the no-op edit moved the fills again. The step now sets 2.5 and reads the text's own height
  (KiCad writes `(size height width)`; the old check read the width). M11 b took patches 0133-0138 meanwhile, so h's
  are 0139-0141.
- Gemini 4 Neon's review: took its pick hints (points, not endpoints; Tangent takes ellipses), the hint card's button
  (Done only once a constraint was made), the panel's "with a problem", "Can't toggle the lock", the tool hint, and
  the guide's lock, badge, Automatic Constraints and panel wording; kept KiCad's own names (no ellipsis on the valued
  types, Show Geometric Constraints on Hover Only, Geometric Constraints…) and left out "locked items cannot be
  deleted" (our Delete doesn't check the lock; whether it should is a question for another day).

### M12: libraries and library editors  [PCBJam: has]  (needs M9 inc. 4)
- a. Library tables per project and per user (`sym-lib-table`, `fp-lib-table`), project libraries
  stored with the project. (The pinned kicad-symbols have been served like `fplib.lock` since M9, and the
  core has read a project's tables since M10; left were the table dialogs, users' own tables and
  libraries, and live updates: [library-tables.md](library-tables.md).) **Done** 2026-12-19: Manage Symbol Libraries and
  Manage Footprint Libraries for the project's table and the user's own, KiCad's precedence in one resolver
  (`core-harness/src/lib_tables.{h,cpp}`, KiCad patch 0142), libraries uploaded into the project (download and git) or the
  account, and saved changes in every open page without a reload. ERC and DRC read only the project's and KiCad's.
  - Every suite: the full gate on `c1742caf` (base `6956cec7`), 2026-12-18 8:05-10:38 PM PST (04:05-06:38Z), green but
    convert-test C6 (master's) and five steps fixed and rerun; after the Gemini 4 Neon review, rebased on `f941b87d`, 43
    steps and `import-test.sh` on 2026-12-19 5:39-6:55 PM PST (01:39-02:55Z), all green.
  - Left for b: a library opened as a live document (a save replaces its files now), and the editor itself. The seams:
    `LIBRARIES` finds a library with its scope (project, user, or official; a team's would be one more), and a save
    names the version it replaces (`expect`), so it can't overwrite someone else's.
- b. Symbol editor (eeschema's `SYMBOL_EDIT_FRAME` tools, frameless): pins (pin table), units, body
  styles, fields, graphics; derived symbols; a library as a collaborative document. **Done** 2026-12-21
  ([symbol-editor.md](symbol-editor.md)): a project's or a user's own symbol library opens as a live document, with
  KiCad's pin, drawing, point, and clipboard tools, the pin table, Symbol Properties, and the Symbol Checker (patches 0143
  to 0152). KiCad's own libraries open read-only. The seams for c, and what d still has to do, are in the plan.
- c. Footprint editor (pcbnew's `FOOTPRINT_EDIT_FRAME` tools): pads and padstacks, graphics, fields,
  3D model offsets; footprint wizards only where they are not Python. **Done** 2026-12-22
  ([footprint-editor.md](footprint-editor.md)): a project's or a user's own footprint library opens as a live document,
  with KiCad's pad, drawing, point, and clipboard tools, the pad table, Renumber Pads, a pad edited as graphic shapes,
  Footprint Properties with 3D models and embedded files, the Footprint Checker, and Cleanup Graphics (patches 0153 to
  0159). KiCad's own libraries open read-only. All of KiCad's footprint wizards are Python. What d still has to do is in
  the plan.
- d. Library browsers (symbol and footprint viewers), "Save as copy" of a read-only official part
  into a project or team library, Edit in Library from the schematic/board and update back. — in progress, [roadmap-push.md](roadmap-push.md)
- e. Design blocks (KiCad 9+), if they are in the pinned commit's model.
- f. Team/org libraries: needs P1.

### M13: 3D viewer  [PCBJam: has]
OCCT as a lazily loaded wasm module (STEP/IGES models; PCBJam split it out the same way), VRML,
kicad-packages3D pinned and fetched one model at a time (as footprints), KiCad's 3D canvas on
WebGL2/WebGPU (decide in the milestone: port its OpenGL renderer onto our RHI or a WebGL2 path),
the raytracer on pthreads, 3D view per user, presence in 3D.
- **Foundation built with B3d-2** ([pcb-iso-renders.md](pcb-iso-renders.md), 2026-12-06): the models module
  (`kicad-web-models`: OCCT 8.0.2 and KiCad's oce/VRML loaders, writing KiCad's `.3dc` scenes), the core's
  `S3D_CACHE`/`BOARD_ADAPTER`/RAM raytracer and `pcb render` (patch 0097; M11g's deferred render job), the scene
  seam (`core-harness/src/model_scenes.h`), and kicad-packages3D pinned (`models.lock`) and fetched one model at a
  time by the server (`server/src/models.ts`). The server's git renders use it; the browser's 3D canvas is still
  this milestone's.
- **3D model exports with B3d-3** ([pcb-3d-export-b3d3.md](pcb-3d-export-b3d3.md), 2026-12-07): the core with
  OCCT (`kicad-web-core-mcad`, KiCad patch 0099) runs kicad-cli's `pcb export step/stpz/stl/glb/brep/xao/ply` in the
  server's job worker, for the git renders branch (`sharedcopper/renders`). Left: the browser loading it lazily on "Export 3D" (M11g's 3D formats).

### M14: GerbView  [PCBJam: has]
KiCad's gerbview engine in the core and `GERBVIEW_PAINTER` on the same GAL: open uploaded
Gerber/Excellon/job files and the project's own M11g outputs; layer list, D-code and net/component
attribute inspection (X2), measure, export to `.kicad_pcb`.

### M15: simulator  [PCBJam: not stated]
ngspice compiled to wasm in its own Worker (prior art: EEcircuit, `wokwi/ngspice-wasm`), eeschema's
`SIM_*` model code in the core, simulation commands, the plot panel, probes and tuners, SPICE model
libraries per project. **Built as a first-party plugin on M18's API** (user, 2026-12-06): the model
fields on symbols and SPICE netlist export stay in the core; the engine, analyses and plot UI are the
plugin. Needs M18's UI contributions first.

### M16: utilities  [PCBJam: not stated]
PCB Calculator (regulators, track width, via, impedance, E-series, colour code, fusing: its
computations are GUI-free), Image Converter (bitmap2component), drawing sheet editor (pl_editor),
new project from template, project archive/unarchive. The PCB Calculator is **a first-party plugin
on M18's API** (user, 2026-12-06); the rest stays in the core.

### M17: imports  [PCBJam: not stated]
Open Altium, Eagle, EasyEDA (Std/Pro), CADSTAR, Fabmaster, PADS, gEDA/Lepton, LTspice (schematic)
and older KiCad formats at upload, through KiCad's own importers in the core; OrCAD and PADS Logic
need libwmf/libemf2svg (left out in 0006/0036): build them or skip, decided in the milestone.

### M18: plugins  [PCBJam: its own QuickJS system, no Python]
KiCad's IPC API (protobuf) served by our core over `postMessage` (browser) and the server's socket
(server-side runs), so `kicad-python` plugins run unchanged: Pyodide in a Worker for pure-Python
plugins (transport shim for `pynng`, protobuf pin relaxed; prior-art §5.7), server-side sandboxes for
the rest. Plugin and Content Manager catalog. A plugin's edits are ops by a named collaborator (as
`scripts/exchange/` already does). Sandbox and resource limits: **needs yes** on the design.

Extension points beyond the IPC API (user, 2026-12-06), so optional features ship as plugins, ours
included (M15, M16's calculator, autorouting, panelization, drawings, multi-board and harness, ...).
In order:
1. Read the design and write ops as a named collaborator (the IPC API above).
2. Web UI contributions: commands, panels and dialogs in our UI, not forwarded wx windows.
3. Canvas and 3D overlays: heatmaps, analysis results, check markers, routing previews.
4. Server jobs: long compute on workers, results back as ops (B9).
5. Check providers: DRC/ERC checks that land in the violations panel and in continuous checks (B6).
6. Output types: new jobs in jobsets.
7. Data providers: parts and pricing through `.kicad_httplib` plus a supplier interface (B4).
8. File handlers: importers and exporters.
9. Plugin-owned documents (drawings, harnesses, multi-board projects) with history, sync and sharing.
   Starts with the first plugin that needs it.
10. Tool hooks into the interactive tool loop for assisted routing and placement (until then, such
    plugins propose ops for review). Starts with the first plugin that needs it.

### P track: product (accounts, sharing, hosting, browsers)
- P1. Accounts and orgs: [accounts-hosting-parts.md](accounts-hosting-parts.md) phases 1–2.
  [PCBJam: has]
- P2. Sharing: invite links (expiry, max uses, list and revoke), roles view/comment/edit per project,
  public projects (anyone with the link views; edit by role), project list per org. [PCBJam: has]
  (needs P1)
- P3. Hosted service: accounts plan phase 3. **Needs yes** (its open questions 2–3).
- P4. Plans, quotas and billing (storage, private projects, seats). **Needs yes** (pricing is the
  user's). [PCBJam: has]
- P5. Browsers and devices: Safari and iOS (WebGPU since Safari 26; check threads under COOP/COEP
  without `credentialless`), Firefox (M3 item 12), touch viewer on phones and tablets, then touch
  editing. [PCBJam: no Safari/iOS yet; mobile is view-only] Load time and size: trim eeschema's
  frames (M7 finding), lazy modules, measured against PCBJam on the same three boards (the
  feasibility report's phase-0 benchmark, never run).
- P6. Project lifecycle: new empty project and new board/schematic (today only uploads), rename,
  duplicate, delete, add/remove files, project file browser, download any file. [PCBJam: has]
  — new empty project done (2026-12-16): /new's **Start from: Empty project** (POST /api/projects with JSON
  {name}, server/src/new-project.ts) makes KiCad's New Project files (its template .kicad_pro and the schematic
  and board stubs, saved through the core in its file versions); app/test/project.mjs P21.

### B track: beyond parity (what neither KiCad nor PCBJam has)
- B1. History from the op log: timeline of named and automatic versions, who changed what (per item
  and per sheet), restore or branch from any seq, visual diff between two versions of the board and
  schematic. [PCBJam: roadmap] **Needs yes** on the UI (a new surface). — minimum version done
  2026-11-25 (UI approved by the user 2026-11-25: "yes, we should do this"; branch
  `worktree-agent-a5e69be5d00bff5fb`); results: [docs/build/b1-results.md](../docs/build/b1-results.md).
  - Done: the journal, checkpoints and version names behind `JournalStore` / `CheckpointStore` /
    `VersionNameStore` (`server/src/journal.ts`; file backend, the DO SQLite tables they map to in its
    header), sessions that read the journal on demand (a window of 2048 recent groups in memory),
    a permanent checkpoint every `CHECKPOINT_EVERY` (200) groups, authors and summaries on every
    group, the history API (pages, names, restore ops) for boards and schematics, and the board
    page's History panel (list, read-only preview in place, names, restore as one undoable group).
    Data dirs from before B1 open unchanged (tested: the old server code's data dir, upgraded).
  - Decisions (Claude, 2026-11-25): restore is computed by the server (the items the journal says
    changed since, set back to their state then) and applied by the restoring client as one commit and
    one group of its own, so it is sequenced, broadcast and undone like any edit and nothing is
    rewritten; one commit, because KiCad's commit gives tracks the net of the pads they end up on and
    one op at a time could leave a track on a net it never had. Preview loads the version's canonical
    save as a second board in the page's core and draws it on the same canvas. Version names are
    shared and editable by anyone (no accounts yet). Seq 0, the upload, is a version too.
  - Built 2026-12-30 ([history-everywhere.md](history-everywhere.md)): the schematic's History panel with
    B1b's operations, per-item history, and copies made from a version that merge back.
  - Left: the restore is exact but for ISSUES.md's rectangle corner order (ops) and item order in KiCad's
    lists.
  - B1b (approved by the user 2026-11-25: "build them all!"): restore an area or a selection to a
    version, revert one version, replay chosen versions (cherry-pick), a visual diff before every
    confirm and "Compare with live", DRC after each. — done 2026-11-25 (branch
    `worktree-agent-a110dbe7b3d2de8f8`; took over a cancelled thread that left no commits); plan
    [history-b1b.md](history-b1b.md), results [b1b-results.md](../docs/build/b1b-results.md). One
    engine on the server (`DocSession.planHistory`, `POST .../history/plan`) for all of them; the diff
    drawn by KiCad's own diff renderer (`ViewerShowDiff`); DRC's report filtered to what the operation
    changed. Plans take 0.1–0.4 s on the 6000-group pic_programmer and 4–10 s on vme-wren (rebuilds).
  - B1c: cost-based checkpoints (ordered by the user 2026-11-26, step 1 of 3: "Do all 3 in order"; B1b's
    open question 1): a checkpoint also when the measured replay time since the last one passes ~1 s
    (configurable), the 200-group rule kept as the upper bound, costs stored per group. — done 2026-11-27
    (branch `worktree-agent-ab6797c98bcc105ea`, background agent of the main SharedCopper thread);
    results: [b1b-results.md](../docs/build/b1b-results.md), "B1c".
    - Built: each group's apply time kept with the journal (`JournalStore.cost`/`setCost`/`costOf`,
      `journal.cost`; an `apply_ms` column in the DO SQLite design), measured when accepted or first
      replayed; a checkpoint once the groups since the last cost `CHECKPOINT_REPLAY_MS` (1000) and at most
      `CHECKPOINT_EVERY` (200) after it, live and in every replay (old ranges get theirs on the first
      rebuild through them); a live checkpoint stands in for the next snapshot; checkpoints gzipped
      (level 1; plain ones still load); plans pick walk forward, rebuild or save-and-load by measured cost.
    - Measured (vme-wren, 300 edits, before → after, paired runs): compare 10 back 2.9 → 2.0 s, 150 back
      4.1 → 2.4 s; area restore 10 back 4.7 → 3.5 s, 150 back 8.5 → 6.0 s; revert 4.8 → 3.6 s; replay
      4.8 → 3.5 s; open without a snapshot 4.9 → 2.6 s; a rebuild replays at most ~1.1 s after loading a
      checkpoint. pic_programmer unchanged within noise.
    - Costs: a vme-wren checkpoint is 23 MB gzipped (70.6 MB plain; the plan's ~3 MB estimate was wrong),
      one every ~50 edits: 0.47 MB of disk an edit against B1b's 0.35 MB; the group that keeps one waits
      1.8 s (save and gzip), where the snapshot it replaces already cost 1.4 s. No retention option (every
      checkpoint kept; `CHECKPOINT_REPLAY_MS` is the knob).
    - Left: zstd instead of gzip once Node marks it stable (0.11 s and 3.46× against gzip 1's 0.41 s and
      3.05× on vme-wren's save); saving checkpoints off the request path (a worker) if the 1.8 s pause
      matters on big boards.
- B2. Comments and review: comments pinned to items or locations on board and schematic, threads,
  resolve, comment-only role, "review requested". [PCBJam: roadmap] (needs P1)
- B3. Git: link a project to a GitHub repo, push named versions as commits, pull external commits as
  op groups, KiCad 11's merge engine for branches made offline. [PCBJam: roadmap] User said yes
  2026-11-25 ("yes", to import first, then git). Order (Claude's recommendation, 2026-11-25); the
  remote model, B3b below, approved by the user 2026-11-25:
  - B3a. Import files into a project (`POST /api/projects/<id>/files`, dry run, base/409, source):
    the primitive every later step calls. — done 2026-11-25 (branch `worktree-agent-a5400aa7787045f3e`,
    background agent of the main SharedCopper thread); results:
    [docs/build/b3a-results.md](../docs/build/b3a-results.md), API: [deploy.md](../docs/deploy.md).
    - Decisions (Claude, 2026-11-25): the documents stay the truth, an import is a server group per
      document (author, `source: {doc: "import:<project>", seq: <n>, what: "Update files (<source>)"}`),
      undone by restoring the version before (B1; B1b's revert will do it in one click); the `.kicad_pro` is
      a pseudo item `project-file` in both documents, set by KiCad's own project load, the board's kept by
      seq (`ProjectFileStore`) since its save holds no rules; libraries are files, every version kept by
      SHA-256 with an import log saying which import put which in (a version's libraries are the newest
      import's at or below it), not ops; `base` absent means no check; a `.kicad_pro` alone conflicts on a
      board only with a later change of its project settings; open pages reload after a library change.
    - Findings: the ESP-XB2 generator reuses UUIDs across item kinds (a modify may now change type) and
      gives a wire a pin's id (the end state's ids are checked; eeschema's connectivity throws after the
      commit otherwise); its board's footprint paths are not the ones KiCad 10 matches, so the first Update
      PCB needs `relink`; board item states carry a per-load id (ISSUES.md), so imports compare `fp`; a
      board's project made active unloaded a schematic's opened first (production's trap, ISSUES.md).
    - Left: a renamed sheet file (items moving between sheet files), adding a board to a project without
      one, merging instead of refusing (B3b needs none), the schematic's History panel to restore an
      import from the page, and a Board Setup that edits the board's project file alone (the download
      would then merge its `board` section).
  - B3b. SharedCopper as a git remote, Overleaf's git-bridge model: `git clone/pull/push` over smart
    HTTP; commits are made from history on fetch (named versions and the live tip); a push is taken
    only as a fast-forward of the tip and imported through B3a as one version, otherwise rejected
    ("pull first"); KiCad 11's merge for the pulled side. Needs per-user tokens once accounts exist
    (accounts plan phase 2); LAN-only until then, like upload. — done 2026-11-27 (ordered by the user
    2026-11-26, step 2 of 3: "Do all 3 in order"; branch `worktree-agent-a05a6262944c54c60`, background
    agent of the main SharedCopper thread); plan [git-remote-b3b.md](git-remote-b3b.md), results
    [b3b-results.md](../docs/build/b3b-results.md), usage in [deploy.md](../docs/deploy.md), design in
    collab-protocol.md "Git remote"; merged to master `9e134ce`, CI green (run 45996260781), not deployed yet.
    - Built: `/git/<project id>` over git's own `git http-backend` behind a `GitBridge` seam
      (`server/src/git.ts`); commits from history (`git-plan.ts`: the upload, named versions, imports,
      stretches of edits split by 30-minute gaps, the live tip at fetch), files saved for KiCad 10.0 as
      the download, a commit = (schematic seq, board seq, imports), the SHA ↔ state mapping
      (`commits.jsonl`) the truth and `master` following it; a push checked and imported by the
      `pre-receive` hook through B3a in one synchronous call, `master` then the pushed commit.
    - Decisions (Claude, 2026-11-27): KiCad 10.0 format (a lossy version fails the fetch instead of
      a lossy copy); empty emails (`Name <>`) until accounts; one branch, `master`; a push must build
      on the commit for the live state exactly (both documents and the imports), stricter than B3a's
      `base`; files B3a would skip or move are refused, so the tree after the import is the pushed one.
    - Left: per-user tokens (accounts phase 2); merging a push that doesn't build on the live state
      (KiCad 11's merge; today: pull first); a one-file repository for a board uploaded alone; git
      tags for named versions (done in B3c); names given after a version was fetched don't rename its commit.
  - B3c. Automatic sync to GitHub or another git host, daily at least (user, 2026-11-27: "add a feature
    of share copper to automatically sync to GitHub or similar daily. We could have a GitHub app if it
    make things easier"; separate from server backups). Design (Claude, 2026-11-27):
    - Seam `GitMirror` (a remote URL + a credential provider) with two backends: a GitHub App
      (installation tokens, one install per repo or org, webhooks) and a plain remote with a token or
      deploy key (GitLab, Gitea, Codeberg). The sync pushes B3b's `master` (named versions as tags).
    - Daily, plus on each named version. Before pushing, fetch the mirror: a fast-forward of ours is
      imported through B3b's push path; a diverged mirror is never force-pushed: ours goes to a branch
      `sharedcopper/<date>` and the project page says so.
    - Outbound first (works from the LAN); GitHub's webhook for instant pulls needs a public URL, so it
      waits for hosting phase 3, with the daily fetch until then.
    - Per-project config through the API until accounts (phase 2); the App's private key is a server
      secret. The user creates the GitHub App (one manual step, given when the code is ready).
    - Built 2026-11-27 (sub-agent of the main SharedCopper thread, branch `t3/b3c-git-mirror-sync`); plan
      [git-sync-b3c.md](git-sync-b3c.md), results [b3c-results.md](../docs/build/b3c-results.md), usage and
      the GitHub App's settings in [deploy.md](../docs/deploy.md) "Mirrors". `server/src/git-mirror.ts`
      (the seam, `GitHubAppMirror` over `@octokit/auth-app`, `TokenMirror`, tokens encrypted with
      `MIRROR_KEY_FILE`, the schedule), `FileGitBridge.syncMirror` and tags in `git.ts` (named versions are
      annotated tags, in B3b's clones too, which closes B3b's "git tags" item), `/api/projects/<id>/mirror`,
      a status line on the project's card. Webhooks wait for public hosting. Merged to master `8926151`, CI
      green (run 46047317135), not deployed yet.
    - Left: the user creates the GitHub App and sets its env (deploy.md); webhooks (hosting phase 3);
      config in the UI with accounts; a mirror can't add a board or rename a sheet (B3b's push limits).
      **Open (user, 2026-12-04: "make a note of this for later fixing"): with no accounts, anyone on the LAN
      can point a project's mirror at any repository SharedCopper's GitHub App is installed on** (and push
      that project's files there, or pull the repository's commits in). Fix with accounts (accounts plan
      phase 2): only someone with access to that repository on GitHub, checked through their GitHub sign-in
      (the App's installation is visible to that user), and with the project's permission, can set it.
  - B3d. Multi-project repos & non-KiCad repo passthrough ([repo-model.md](repo-model.md), approved
    2026-12-03): decouple `Repo` (`/<org>/<repo>`, `0..N` KiCad projects + arbitrary files) from
    `KiCad Project`; hybrid Option C storage (`repo.git` tree-overlay authoritative for opaque
    files like `README.md`, `firmware/`, `docs/`, `cad/`; `BlobStore` materialized cache for
    KiCad-referenced assets, `tree.json`/`refs.json`, and staged web edits); `${KIPRJMOD}/../lib/`
    mounted in core VFS; auto-detect `*.kicad_pro` + optional `sharedcopper.yaml` manifest;
    disjoint-path pushes & atomic multi-project imports; per-repo `mirrorMergePolicy`
    (`auto-disjoint` default, `ff-only` optional); "Import from GitHub" preserving history; future
    R2-backed Git LFS for large STEP/CAD binaries.
    - [x] B3d-1 built 2026-12-06 ([issue #3](https://github.com/cinderblock/SharedCopper/issues/3),
      [git-overlay-b3d.md](git-overlay-b3d.md)), one project per repo: tree-overlay commits, other
      files through pushes and mirror syncs, mirror merges of other-files-only commits, front/back PCB
      and schematic renders (in `.sharedcopper/renders/`, on branch `sharedcopper/renders` since B3d-3),
      SharedCopper's marker-bounded `README.md` section, `[skip ci]` on every SharedCopper commit.
- B4. Parts database and sourcing: accounts plan phases 4–5 (shared parts over `.kicad_httplib`,
  supplier stock and pricing, BOM cost, one-click JLCPCB quote). [PCBJam: roadmap] **Needs yes**, except ordering
  (Cameron, 2027-01-01: "yes. build it all"): [ordering.md](ordering.md).
- B5. Agents: an MCP server on the ops API so agents edit as named collaborators (the exchange CLI
  is the seed), scripted edits with review before they land. [PCBJam: roadmap] **Needs yes**.
- B6. Continuous checks: server-side DRC/ERC after every op group, results live for everyone;
  named versions produce fab outputs automatically (M11g jobs).
- B7. Embeds and deep links: a read-only embeddable viewer for READMEs and docs, links to a sheet, a
  net or an item. **Needs yes** (a new surface), except links that open a tool, panel, dialog, or setting
  (Cameron, 2027-01-02: "a direct link that opens a current project"): `/go/<place>`, `app/src/places/`.
- B8. Collaboration extras: follow mode, soft region locks (KiCad issue #25837's idea), offline
  editing that rebases on reconnect.
- B9. Remote compute: heavy fills, DRC and the router on server workers (feasibility report §3.4b).
  Built 2026-12-30: [b9-remote-compute.md](b9-remote-compute.md).
- B10. Design intent beyond decoupling links: more suggesters filled from the schematic, shown on
  the board ([decoupling-links.md](decoupling-links.md) is the pattern).
  Built 2026-12-30 as placement links: [b10-placement-links.md](b10-placement-links.md).

## Findings / gotchas

### M7 (2026-11-24, sentinel)

- KiCad's build writes `*_help_md.h` into the **source** tree (eeschema `sch_text_help_md.h`,
  `dialog_bom_help_md.h`); KiCad's `.gitignore` does not cover them (`git check-ignore` silent). Our
  `fetch-kicad.sh` treats any untracked file as a dirty tree, resets it and runs `git clean -fdx`: the
  next build after eeschema compiled would have rebuilt everything. `fetch-kicad.sh` now adds
  `*_md.h` to the tree's `.git/info/exclude`.
- Compile errors in eeschema's engine for wasm, and their fixes: `sch_base_frame.cpp: use of undeclared
  identifier 'wxEVT_FSWATCHER'` (+ `allocation of incomplete type 'wxPollingFileSystemWatcher'`): the
  symbol-library watcher guarded with `wxUSE_FSWATCHER` (0039, as 0013 for pcbnew);
  `sch_io_http_lib.cpp: no member named 'set_os_thread_name' in 'BS::this_thread'`: guarded with
  `BS_THREAD_POOL_NATIVE_EXTENSIONS` (0040, as 0010); `sim/ngspice.h: unknown type name 'SendChar'`
  (our stub `sharedspice.h` has no API) in `ngspice.cpp` and `spice_simulator.cpp`: both out of the
  source set (the simulator needs ngspice; ERC's SPICE-model check and the SPICE netlist exporter
  don't).
- Native link: `ld.lld: error: duplicate symbol: allowedActions` (sch_selection_tool.cpp and
  pcb_selection_tool.cpp, both non-static arrays): eeschema's made static (in 0038 with the ODR fixes).
  The five same-named classes of 0038 produced no linker error at all: COMDAT merges them silently,
  which is why they had to be found by name.
- wasm link, after the compile fixes: `duplicate symbol: nsvg__colors` (KiCad's `thirdparty/nanosvg`
  and wx's `corelib_bmpsvg.o` both define it; eeschema made both live): KiCad's made static (0041).
  Then undefined symbols, all on live paths: libcurl's easy interface (HTTP symbol libraries) and
  `git_repository_open` (`text_eval_vcs.cpp`) → stubs that fail as "no session / no repository";
  `SIMULATOR::CreateInstance` (IBIS models) → stub returning no simulator, what the desktop returns
  without ngspice; `GRAPHICS_IMPORTER_SCH`/`_LIB_SYMBOL` (EasyEDA importers) → `import_gfx/` back in
  the source set; `HIERARCHY_PANE::UpdateHierarchyTree/Selection`, `InvokeSchEditSymbolLibTable` →
  aborting stubs (`web/stubs/eeschema_headless_stubs.cpp`).
- **The editor frames have to stay in the link.** Leaving `sch_edit_frame.cpp`/`symbol_edit_frame.cpp`
  out gave `undefined symbol: typeinfo for SCH_EDIT_FRAME` from `sch_commit.cpp`, `sch_symbol.cpp`,
  `sch_pin.cpp`, `sch_label.cpp`, `erc.cpp`, ... (engine code `dynamic_cast`s to the frame and calls it
  when there is one). Linked, their wx event tables keep every handler live, which is what reached
  the hierarchy pane and the library-table dialog. pcbnew avoided this with 0017; for eeschema it is
  a size question for later (see the results doc).
- Why an object is in the wasm link: `scripts/wasm/why-extract.sh` (re-runs the link with
  `--why-extract`) and `scripts/wasm/why-chain.py`.
- **First corpus run** (21 schematics, 79 sheet files): load → save identical on all 79 for all
  three sides; ERC JSON identical (counts and markers) on 21/21; netlist native == oracle except a
  path (below), but **wasm != native on 3 netlists**: (1) a multi-unit symbol's `(tstamps ...)` in
  another order (pic_programmer, kit-dev-coldfire) and (2) a `libpart`'s pins differing (vme-wren).
  (2) is `NETLIST_EXPORTER_XML`: `sort( pinList, sortPinsByNumber )` then drop equal numbers keeping
  the first: which of the equal pins survives is the standard library's choice → 0042
  (`std::stable_sort`; `NETLIST_EXPORTER_BASE`'s pin list has the same pattern, fixed with it).
  (1): the exporter collects extra units in `Items().OfType()` order, i.e. the order of
  `KIRTREE::DYNAMIC_RTREE`, whose node splits / reinsertion / bulk load `std::sort` entries with ties
  → libc++ and libstdc++ build differently shaped trees. A first fix made the R-tree's sorts stable:
  native == wasm on the CLI, M0 verdicts unchanged, **but** the Embind check (load → save → ERC →
  netlist in one session) still listed units differently from the CLI run, in the same wasm: the
  tree's shape also depends on its **history** (ERC adds markers to it, the upgrade re-reads the
  root sheet into it). So the order must not come from the tree at all: 0043 sorts a sheet's
  symbols by (unit, UUID) before grouping, and the R-tree patch was dropped. Then (3) vme-wren's
  `(units (unit (pins ...)))` differed native vs wasm: `LIB_SYMBOL::GetUnitPinInfo()` sorts pins by
  position, stacked pins tie → 0044 (`std::stable_sort`). Same family as 0020 (Clipper2).
- Consequence (as for 0020): where KiCad's own order depended on the tie or on the tree, our core
  now writes a fixed order, so 3 of 21 netlists differ from **stock** kicad-cli (only in
  `(tstamps ...)` order). `scripts/build-native.sh oracle-det` builds kicad-cli with only
  0020/0042/0043/0044 to show that those patches are the whole difference.
- qa schematics without a project: the root's symbols carry `(property "Sheetfile" "<path as given
  on the command line>")` in the netlist, i.e. the run directory; the comparison keeps only the file
  name. The netlist header's source path, date and tool version are normalized too (oracle says
  `Eeschema 10.99.0-unknown`).
- The Embind check first failed ERC on pic_programmer and video: it loaded only sheets, project and
  symbol libraries, and ERC's footprint-link test needs the project's `.pretty` footprints
  (`fp-lib-table` → `${KIPRJMOD}`); the test now loads `.kicad_mod` and `.kicad_prl` too.
- Gotchas on this host: a long-running `rbuild` or `ssh` dropped (`client_loop: send disconnect:
  Connection reset`), and `sleep` in a local Bash loop returns at once here, so local polling loops
  don't wait. Long jobs run detached on sentinel (`setsid nohup ... </dev/null`, e.g.
  `scripts/compare/m7-all.sh`) and the wait loop runs remotely (`ssh sentinel 'for ...; sleep 30'`).
  `date +%s%3N` wall times came out negative now and then inside the suite; `$EPOCHREALTIME` doesn't.
- Size: `kicad-web-core.wasm` 34.62 → 45.83 MiB raw, 7.57 → 9.25 MiB brotli. `libeeschema_core.a` is
  9.7 MiB of the 35.4 MiB of code; the editor frames (linked because engine code `dynamic_cast`s to
  them) and their event tables are a large part. Follow-up, not needed for parity.

### M8 (2026-11-24, sentinel)

- First wasm compile of the viewer: `sch_viewer.cpp:200:74: error: use of undeclared identifier
  'KICAD_FONT_NAME'` (it lives in `font/kicad_font_name.h`). Then zero undefined symbols: `SCH_PAINTER`,
  `SCH_VIEW` and `GAL_MODERN` were already linked since M7, +0.18 MiB raw / +0.04 MiB brotli.
- Adding a KiCad patch makes `fetch-kicad.sh` reset and re-apply the whole series in `build/src/kicad`,
  which the native harness build compiles from: the base native build was stopped first (`docker stop`
  of its container, then its shell by PID) and rebuilt after the wasm build.
- `kicad-cli sch export png --pages N -o out.png` treats `-o` as a **directory** for plots: `Plotted to
  '.../ref/1.png/video.png'`. `sch-plot-refs.sh` plots into a scratch directory per page and moves the
  one file out.
- Comparing anti-aliased plots by **nearest colour** measured nonsense (wires 38% "mismatch"): the plot
  strokes a 6-mil wire at 0.9 px, so its wire pixels are pale green, nearer the background than the wire
  colour. Reading each pixel as a class colour over the background at some coverage (≥ 25%) fixed that
  (wires 0.42%), but then red outlines over a symbol's yellow fill blend to an orange read as the
  hierarchical label brown; adding the fill as a second base fixed it (all classes 13.5% → 2.25%).
- **Sheet pins are brown on eeschema's canvas and teal in plots**: `SCH_PAINTER::draw( SCH_HIERLABEL* )`
  colours the pin shape with `LAYER_HIERLABEL`, `SCH_LABEL_BASE::Plot` with the pin's layer
  (`LAYER_SHEETLABEL`). KiCad's own difference; most of the worst sheets' residual.
- The painter greys symbols excluded from simulation (`EESCHEMA_SETTINGS::m_Appearance.
  mark_sim_exclusions`, an app setting, default on), plots never do (pic_programmer's mounting holes and
  jumper drew grey). Print mode turns it off and restores it after.
- Cross-probing bug found by P6 (board selection `[null]` after a click on R202): one `probing` flag
  guarded both directions, so the net highlight sent to the board (started first by the same click)
  made the symbol's probe return early. Now only changes the page makes to the board are guarded; the
  schematic side needs none (a probe from the board selects and highlights quietly).
- Test gotchas: a fresh browser that uploads from the list page lands on `/b/<id>` and the editor asks for
  a name (P13 `page.waitForFunction: Timeout 180000ms exceeded`): fill the list page's name first. A click
  "to focus the schematic" at a fixed point in Split hit the board, selected a footprint and cross-probed
  the schematic to another sheet (P5 went to page 3): click an empty corner of the schematic canvas.
- The final tree's `docker build` failed once at the very end, unpacking the finished image:
  `failed to prepare extraction snapshot ... parent snapshot sha256:379ee1ca... does not exist: not found`
  (containerd on sentinel); the same build again succeeded from cache and passed the deploy test.
- Seen in the browser console during `schLoad`, harmless and not new (ISSUES.md, KiCad asserts): wx asserts `"!empty()" failed in
  Last(): wxString: index out of bounds`, `Tried to GetAppSettings before registering: kicad`
  (`maintainPcmLibraries`), `schema file '.../api.v1.schema.json' not found`, `Fork failed`.

### M9 (2026-11-24, sentinel)

- Fidelity (M7 corpus, 23,265 items): protobuf identical on every type but symbols (0/2,823) and sheet
  symbols (0/77); s-expression 23,263/23,265 (the 2 groups, not ops). `SCH_SYMBOL::Serialize` writes no
  placements and the definition without pins. Numbers: [m9-results.md](../docs/build/m9-results.md).
- Apply-path round trip first failed on multichannel_mixer and vme-wren: library symbols filed under
  new names (`(symbol "TL072CD_1"` where the file had `"multichannel_mixer:+12V"`): `SCH_SCREEN::Append`
  compares the symbol's definition with the cached one and renames when they differ; the definition
  parsed from the state lost an empty property. Fix: take the cached definition when the file has one,
  as `UpdateLocalLibSymbolLinks` does at load.
- vme-wren has two items with one KIID in different files: `add: an item with KIID
  6197a5d3-0bb9-4800-a002-5ecf7ccce1d4 already exists`, and a modify of it changed the other file's bus.
  A document now starts with `SCH_SCREENS::ReplaceDuplicateTimeStamps()` (1 item in vme-wren).
- KiCad's save of the loaded multichannel and vme-wren demos is not a fixed point: the first save
  writes `(property "Field42" "" ...)` into library symbols, the next load drops it. The server's base
  is the second save (load, save, load, save); the smoke test checks it ("NOTE ... not a fixed point").
- `for( const auto& [path, text] : saveAll( *sch ).items() )` iterated a destroyed temporary again
  (M5's lesson): natively `[json.exception.type_error.302] type must be string, but is null`, in wasm it
  worked by accident.
- Native-only crash (exit 139) undoing a symbol's value edit, wasm fine: KiCad's property getters
  (the merge applier reads them) resolve the current sheet through the item's parent; a state decoded
  detached had none, and wasm read address 0 without trapping. Decoded items now get their sheet file as
  parent (not added to it).
- Native vs wasm listed one step's ops in another order (multichannel_mixer, a wire moved: clean-up
  staged in R-tree order); final files equal. Ops are sorted by KIID now.
- Patch 0046's first build: `sch_downgrade_job.cpp:169:9: error: use of undeclared identifier 'target'`
  (the split cut the declaration's first line with the job cast; fixed in the patch).
- KiCad 10.0.8 re-saving the exported project differs from the export in `generator_version` and in
  empty unit sub-symbols (`(symbol "HT_1_1")`) its writer leaves out; same file version (20260306).
- Sentinel was at 94% (117 GB free) at the start; at 98% (49 GB) during increment 2 the M7 and M8
  checkouts' build outputs were removed as the task allows (list in the M9 section): 133 GB free.
- Increment 2, first link of the tools: 56 undefined symbols, e.g. `wasm-ld: error:
  eeschema/libeeschema_core.a(sch_edit_tool.cpp.o): undefined symbol:
  DIALOG_SYMBOL_PROPERTIES::DIALOG_SYMBOL_PROPERTIES(SCH_EDIT_FRAME*, SCH_SYMBOL*)`, `...(sch_base_frame.cpp.o):
  undefined symbol: EVT_SCH_SELECTION_FILTER_FLASH`, `...(sch_edit_frame.cpp.o): undefined symbol:
  DIALOG_ERC::DIALOG_ERC(SCH_EDIT_FRAME*)`, nng from the cross-probe client. wasm-ld only reports what
  is live after GC, so the frame files themselves are fine; what made the dialogs live was the tools'
  transitions (Properties, EditField, ChangeSymbols, the symbol chooser, GlobalEdit, RepeatDrawItem),
  the edit tool's drawing-tool menu (`GetTool<SCH_DRAWING_TOOLS>`), the selection tool's filter flash
  and Esc's net-highlight clear. Patch 0049 leaves those out under `KICAD_WEB_CORE` (as 0030 for
  pcbnew). It also fixes 0047's cursor helper, which called itself.
- First smoke with the tools: 2/22 steps converged. (1) The script read `at.value("x")` of a null
  `at` on steps that select nothing: `kiid: [json.exception.type_error.306] cannot use value() with
  null`. (2) A 100 mil wire move made no op: `performItemMove: delta=(0,0)` (WXTRACE=KICAD_SCH_MOVE):
  the grid helper's magnetic snap to connection points has a range in pixels, and at a whole-sheet zoom
  it pulled the cursor back onto the wire's own neighbours. The script and the page's test hooks now
  zoom in on the item first (1 mil a pixel), as a user editing it would. (3) Deleting a junction lost
  the merged wire: `SchDeleteJunction` adds the merged line (a copy, same KIID) before it removes the
  old one, and the capture coalesced add-then-remove of that KIID into nothing. The capture now decides
  each KIID by whether an item with it was there before and is there now.
- Native vs wasm made different wires dragging a sheet in multichannel_mixer after 17 steps (alone:
  identical). Two causes: the move tool's item sets and maps were ordered by address (patch 0050: by
  KIID, `CompareByUuid`), and `SCHEMATIC::CleanUp()` sorts lines by left edge with `std::sort`, whose
  order of ties differs between libstdc++ (native) and libc++ (wasm), so a merge kept the other line's
  KIID (patch 0051: ties by KIID).
- Increment 3, first smoke with the drawing tools: every edit script crashed at the first wire, wasm
  `RuntimeError: table index is out of bounds`, native exit 139 (no gdb in the image; found by running
  one step at a time): `computeBreakPoint()` → `getSheetPin()` read `m_frame->GetScreen()` with no frame.
  0052 uses `toolScreen()` there. In the browser the same trap left the wire tool half started, so every
  later drawing step misbehaved too.
- The label dialog's shape chips are buttons: Enter on one "clicked" it and the dialog stayed open (D4,
  D5 placed nothing, the next key went to the open dialog). Enter now submits from anywhere in it.
- Browser-test race again (as M6's `groupsReach`): D6 read the server's file before the second Q's
  group had arrived (`placed 1, removed 1`, WebGPU only). The D steps wait for the server's seq to move.
- The exchange test (Change Footprints CLI under Node) failed in increment 3's suite run, from master:
  `ReferenceError: window is not defined at CollabSession.connect (app/src/collab/session.ts:197:5)`:
  685129c's reconnect listens for the window's `online` and the document's visibility; Node has
  neither. The listeners are now added only where there is a page (`c0dc31a`).
- A click at a symbol's box centre can be ambiguous (symbol and field): in eeschema M there opens the
  clarification menu; the app's M (increment 2) only moves when the hover selection is unambiguous
  (open: M/G on an ambiguous point do nothing). D12 uses T8's symbol (one a click takes alone).
- Increment 5, first build: the harness could not include `dialogs/dialog_paste_special.h` (`fatal
  error: 'dialog_paste_special_base.h' file not found`: the core's include path has no `common/dialogs`):
  `sch_paste_ops.h` declares `enum class PASTE_MODE;` and only the `.cpp` includes the dialog header.
  Then `use of undeclared identifier 'traceSchPaste'`: the trace mask moved with the code.
- First smoke: every copy converged until a sheet was pasted onto the root (`ampli_ht.kicad_sch: a!s=b`):
  `updatePastedSheet()` gives a shared sheet's symbols new instances with `AddHierarchicalReference()`
  outside the commit, and the paste prunes orphaned instances across the schematic the same way. 0055
  stages those items first. Native and wasm also differed in annotation's messages only by order (the
  R-tree walk): the script sorts them.
- `wxString::Format()` of a non-ASCII value comes out empty in wasm: "Updated 100µF from C1 to C6." was
  "" (pic_programmer). musl's wide-character conversion in the "C" locale refuses non-ASCII; glibc's
  did not. The core sets `LC_CTYPE` to "C.UTF-8" at start (`headless_app.cpp`).
- `rbuild` snapshots are commits with a fixed date (2000-01-01): `git archive` of one into a plain copy
  gives every file that mtime and ninja rebuilds nothing (the second checkout's first harness had none of
  the new steps: `unknown step copyPaste`). The second checkout is synced with `rsync -c` from an unpacked
  snapshot, so changed files get the time now. Sorting `refs/rbuild/<id>` by creator date picks an
  arbitrary snapshot for the same reason: pass the sha rbuild prints.
- e2e: clicks to drop a paste at 20 grid steps from the item were 1,000 px off the canvas at the test's
  1 mil a pixel (the click never reached the page, the paste stayed in hand): drops are 4–6 grid steps
  away. A cut wire pasted into another project can merge with a wire there: K5 checks the paste's group,
  not a count.
- ERC's exclusion key (`ERC_EXCLUSION::GetSortKey()`) is binary: as a JSON string it broke the report
  (`invalid UTF-8 byte at index …: 0x80`). The key is base64.
- A server report's markers came back without descriptions (`SCH_MARKER::FromProto()` keeps no message):
  `ercShow` differed between copies until the report's description is set back with `SetErrorMessage()`.
  Item descriptions in a report depend on the copy's current sheet ("U?" vs "U19"): each item is
  described with its own sheet path made current.
- `PROJECT_FILE::FormatAsString()` alone wrote `"erc_exclusions": []`: ERC settings are nested settings,
  stored into the project file's JSON only by `ErcSettings().SaveToFile()`; the save calls it first.
- KiCad 10.0.8 read the downloaded project with `excluded=0`: the 10.x `.kicad_pro` stores exclusions as
  `[key, comment]` pairs, ours as ProtoJSON. The KiCad 10 download runs `DowngradeProjectFileJson()` on
  it (excluded=1 after).
- E7 at phone width: the ERC panel was at x=-74 (the dock scrolled sideways by a long violation line);
  the panel's grid column is `minmax(0, 1fr)`.

### M10 (2026-11-25, sentinel)

- The oracle: kicad-cli's headless API server answered the first requests with `status: AS_NOT_READY
  error_message: "KiCad is not ready to reply"` while it loaded the board, and with `AS_UNHANDLED "no
  handler available for request of type kiapi.board.commands.ImportNetlist"` when it was given the
  `.kicad_pro` (that opens the project, not the board): the client retries while not ready, and the
  server pre-loads the `.kicad_pcb`.
- First smoke, native vs wasm differed after a footprint was replaced: one graphic item of the new
  footprint got another UUID (`62d03a77-…` vs `9488eccf-…`). `BOARD::ExchangeFootprint` gives each new
  item the UUID of its most similar old item and broke ties of equal similarity by **address**
  (`matchItemsBySimilarity`'s sort). Patch 0061: by the items' order in the footprints. (The M6 exchange
  tests compared without these UUIDs; KiCad's desktop has the same nondeterminism.)
- video, after "Delete footprints with no symbols": the server and the other client had a footprint's
  `(path "/…32f9f1a3")`, the updating copy did not. `UpdateNetlist()` clears the symbol path of an
  unmatched footprint it keeps (locked) with `footprint->SetPath( KIID_PATH() )` outside the commit (undo
  does not restore it either). Patch 0062 stages it.
- The browser test's first Update PCB was rejected: `remove: no item with KIID 30108b51-… (deleted?)`, 165
  `remove ZONE` ops. complex_hierarchy has 165 teardrop zones; KiCad writes teardrops **without UUIDs**
  (`pcb_io_kicad_sexpr.cpp`: `if( !aZone->IsTeardropArea() ) FormatUuid(...)`), so every load gives them
  new random ones, and a local edit that regenerates teardrops removes KIIDs only that copy has. Any
  pad edit near a teardrop had the same problem since M2; Update PCB, touching every footprint, made it
  certain. Patch 0063 adds `CTL_TEARDROP_UUIDS` and the collaborative saves (base, snapshots, welcomes,
  native downloads) use it, so every copy loads the same KIIDs. (A board document whose base was saved
  before this still has random teardrop KIIDs on each server start.)
- The page that runs Update PCB keeps rotated footprints' rectangles in the library's corner order while
  the server and the other pages have them swapped (ISSUES.md "Protobuf round trip"; same geometry):
  the smoke and the browser test compare boards with the corners normalized and say so (`rectOrderOnly`).
- e2e: the duplicate (Ctrl+D) followed the pointer and the drop click landed on the board in Split view
  (the 300 px offset at 1 mil a pixel): the test drops it in the Schematic view, 4 grid steps away.
  eeschema's Duplicate keeps the reference, so the project is not annotated until Annotate (Reset
  Existing): Update PCB then refuses with KiCad's "Updating PCB requires a fully annotated schematic."
- M10 b: pic_programmer's own `fp-lib-table` names 7 official libraries through `${KICAD10_FOOTPRINT_DIR}`,
  which the core expanded to KiCad's install folder: `Footprint library
  '/usr/local/share/kicad/footprints/Connector_Dsub.pretty' not found.` (native) and `'.../.cache/
  emcache-6.0.13/sysroot/share/kicad/footprints/...'` (wasm), so the lists differed native vs wasm and
  the page took them as missing project libraries (Update PCB too: it fetched only non-project
  libraries). `LIBRARY_SOURCE` now reads such a row as the official library (the root is where
  KICAD10_FOOTPRINT_DIR points here); missing project libraries are reported with the URI as written.
  video's 15 `${KICAD6_FOOTPRINT_DIR}` rows stay missing, as in KiCad 10 (the variable is not defined).
- M10 b: `AssignFootprints()` hid an empty visible Footprint field before `commit.Modify()`, so the commit's
  "before" copy was already hidden (undo kept it hidden) and with no footprint the field was hidden
  outside any commit (patch 0066).
- The collaborative save (`schCollabSave`, the server's snapshots) is KiCad's s-expression without line
  breaks, with two spaces after `property` (`(property  "Reference" "R201" (at ...`): test helpers must not
  look for the pretty-printed layout.
- M10 h: a `Decouples` field on a symbol of a sheet used twice is the same field in both instances (KiCad
  keeps only references per instance): complex_hierarchy's C203/C303 claim "U301", `C203->U301:-[part, "Shares
  no supply net with U301"]`, `C303->U301:5[matched]`. Left as KiCad's model has it; the panel shows the
  other instance's problem.
- M10 h: the wasm core and native harness built on the first try but for `decoupling.cpp:328:53: error: use
  of undeclared identifier 'Parse'` (the reference backend called the field backend's static); the smoke
  then passed at once, as did the browser test.
- Two runs on the one sentinel checkout overlapped (a new snapshot checked out under a running browser
  test): `~/build/m10-run.sh` now takes a lock. Waiting with `pgrep -f "<pattern>"` inside `ssh` matches
  the waiting shell itself: wait on the status file instead.
- M10 c: the core built on the first try. The first smoke: b's table could not set DNP (`refused='no column
  ${DNP}'`): the demos' `.kicad_pro`s store a view (`bom_settings`) without the attribute columns, and the
  dialog adds a column only through a preset; tables now open (and the preset action applies) a preset by
  name too, as kicad-cli's `--preset`. A BOM sorted by value differed between the wasm and native cores
  (video: `"C52","22uF",...` and `"L4","22uF",...` swapped; kit-dev-coldfire: `"4,7K"`, `"4K7"`, `"4.7K"`
  rows in another order): `cmpRows()` falls back to the reference only when the values are the same text, so
  values `ValueStringCompare()` finds equal were neither less nor greater and `std::sort` (libc++ vs
  libstdc++) chose: patch 0069. The XML differs from stock kicad-cli in `<tstamps>` order only (0043, M7).
  The page's own XML had `<libraries/>` where the server's lists the project's symbol libraries (the page
  has no symbol library table): the page downloads the server's.
- M10 c: writing all of the schematic settings into the saved project file (`Settings().SaveToFile()`) broke
  the project-sync smoke after the merge (`sch steps 3/6 converged`, `pic_programmer.kicad_pro` differing on
  the editing copy only after Duplicate and Annotate): the settings hold local state (the Annotate panel's
  options) that is not an op. The save now writes only `schematic.bom_presets` / `bom_fmt_presets` (when the
  file has them or the project has presets); the project-sync, fields-table and sch-collab smokes pass.
- M10 g: the first wasm build failed on names KiCad's headers take: `MATCH::SELECTED` (`error: expected
  unqualified-id`, `eda_item_flags.h:43: #define SELECTED (1UL << 11)`) and `MATCH::LIB_ID` (the class); the
  enumerators are now `ALL_SYMBOLS`, `SELECTED_SYMBOLS`, `REFERENCE`, `VALUE`, `LIBRARY_ID`.
- M10 g: the first smoke's Update Symbols reports differed between the cores (`native ... "Update symbol #PWR07
  ..."`, `wasm ... "Update symbol J1 ..."`): `DIALOG_CHANGE_SYMBOLS` keeps the symbols in a
  `std::map<SCH_SYMBOL*, ...>` (address order), which also decides the numbers given when a reference's
  prefix changes. Patch 0072: reference order, KIIDs for ties. Annotate's message naming a sheet file by its
  full path (the copy's run directory) is compared with the project directory as `${KIPRJMOD}/`.
- M10 g: the official `MCU_Microchip_ATtiny` library has no alternate pin functions; the tests use
  `Connector:Conn_ARM_SWD_TagConnect_TC2030` (pin 2: SWDIO / TMS).
- M10 g: in the page, Update Symbols from Library found none of the project's own symbols (every one `***
  symbol not found ***`, the library `{"available":false,"project":true}`) while both CLI cores did: KiCad
  expands `${KIPRJMOD}` from the process environment, set by the project loaded last (the page's board, in its
  own directory). The symbol library lookup substitutes the schematic's project directory; the footprint
  side (`LIBRARY_SOURCE`) is in ISSUES.md.
- M10 d1: the first wasm build failed on `GetDefaultFieldName( fieldId, false )` (`error: no matching function
  for call to 'GetDefaultFieldName'`, `no known conversion from 'bool' to 'TRANSLATION'`): KiCad 10 takes the
  `TRANSLATION` enum (`UNTRANSLATED`). Then the smoke and the kicad-cli ERC oracle passed at once.
- M10 d1: `SCHEMATIC::RecomputeIntersheetRefs()` shows or hides the inter-sheet references of the **current
  sheet's** global labels only (and autoplaces their fields): run on one copy it leaves the copies
  different (each shows its own sheet; the server's is the root). The Setup change runs it on every sheet.
- M10 d2: the schematic's saved project file lacked every Net Classes change (oracle: `net-settings
  net_settings.classes.Default.wire_width: file 6, state 9`): `SchProjectFileText()` stored the ERC settings into the
  file but not `NET_SETTINGS`, a nested settings object that `FormatAsString()` leaves out. Saving it whole then made
  the sch-collab smoke's native and wasm project files differ after Clear Annotation (`pic_programmer.kicad_pro`
  `20af2d0a…` vs `7686f4fe…`): its label assignments (`netclass_assignments`) are derived by the connectivity, with
  net names that differ between cores while references are `R?`. The save now writes only Net Classes' own
  parameters (`ProjectPiecesStoreToProjectFile()`), as d1 writes only Setup's schematic-settings keys.
- M10 d2: native vs wasm, the first potential net chain differed (`"from": ["Q1", "1"]` vs `["P1", "2"]`): which end
  an inferred chain starts from depends on the walk. Potentials list the smaller terminal first; committing matches
  either orientation; the chain keeps the given order (`resolveTerminals()` takes the saved references).
- M10 d2: `"/classes/HighSpeed: out of range"`: KiCad stores an opaque colour as `rgb(r, g, b)` (`COLOR4D::ToCSSString()`),
  so a state with `rgba(..., 1.000)` never reads back equal. The page converts entries to KiCad's form.
- 2026-11-27 ~5:53 PM PST (01:53Z), during an e/f smoke: most of sentinel's `~/build` trees were removed by something
  outside this thread (not rbuild's idle GC: `.gc-stamp` went too; free space 343G → 669G; most of this repo's trees gone from
  `.locks`), and sentinel tree `563fe3c3` lost its tracked files, its `.cache` (ccache, emcache) and its git
  worktree metadata, keeping `build/` (35G). Restored without deleting anything: the old directory moved to
  `~/build/.restore-563fe3c3/old`, the worktree added again at the same path (`git worktree add
  --detach` on rbuild's bare repo), `build/` and `.cache` moved back into it. The leftover tracked copies in `.restore-563fe3c3/old` are the
  user's to remove. The next build recompiled KiCad without ccache.
- M10 d2 e2e: Setup's eleven page chips squeezed into one row (19 px each, `flex: 1 1 0; min-width: 0`), so a click on
  Formatting landed on Annotation; the pager's chips now take their own width and wrap.
- M10 f: plots differed between the cores, and between runs on one core, in the order they draw items of one type
  and layer: `SCH_SCREEN::Plot()` takes them from the R-tree and leaves ties to `std::sort` (libc++ vs libstdc++).
  Patch 0078 breaks ties by KIID and sorts junctions, bitmaps and symbols too. DXF block handles came out in another
  order on GCC and Clang (arguments evaluated in a different order); PDF bookmarks were `std::sort`ed with ties:
  patch 0079. A SPICE model's port took the name of whichever hierarchical label of its net the walk met first: patch
  0080 takes the labels in KIID order. The ordering patches leave what is drawn unchanged, so kicad-cli is compared as
  the drawn content in any order (`scripts/sch-exports/oracle.py`).
- M10 f: "µ" in values came out as "?" in the smoke's kicad-cli plots: the smoke ran under `LC_ALL=C`; it uses
  `C.UTF-8`, as the core does. Netlists carry dates, the tool's version and the input path (OrcadPCB2's header,
  CadStar's `.TIM`, Allegro's `! Source:`), and Allegro writes a `devices/` folder beside the netlist: the job returns
  every file it writes, and the compare leaves those lines out. DXF numbers differ in the last digits between the
  cores' libm (compared to nine digits).
- M10 e merge: master's autoroute took KiCad patches 0073–0075 while e had its own 0073: the series was rebuilt on
  `web` (autoroute's three with `git am`, then e's and f's cherry-picked) and re-exported, e's becoming 0076 and f's
  0077–0080; the whole re-export matched master's files.
- M10 d1: `reuse_designators` is a `PARAM_LAMBDA` on `m_refDesTracker`, which a settings object with no file
  never creates (its getter says false while the default is true): defaults are read after
  `ResetToDefaults()`, or every save would have added the key to files that lack it.

### M11 (2026-11-28, sentinel)

- M11 g: the first wasm build failed on `pcb_export_jobs.cpp:1225: implicit instantiation of undefined template
  'std::basic_ofstream<char>'` (the handler had `<fstream>` among its includes); then both cores linked, wasm with zero
  undefined symbols, kicad-cli's command objects and all.
- M11 g, first smoke: 156 of 203 exports equal at once (Gerbers, drill files and maps, positions, plots, IPC-D-356,
  HyperLynx, statistics, the BOM on 7 boards). ODB++ aborted both cores: `project_pcb.cpp(62): assert failed in
  Get3DCacheManager(): 3D model cache is not available in the web core` then `S3D_CACHE::GetModel is editor-only`:
  its component heights come from the 3D models (patch 0082: none in the web core; kicad-cli finds the demos'
  `.3dshapes` and writes `.comp_height`, compared without it until M13). The abort's reason only showed with stderr
  captured into the build tree (`TMPDIR`): pcb_exports.cpp captures kicad-cli's stderr for refusals.
- M11 g: the stackup JSON from wasm had every named colour black (`"color": {"a": 1}`): wx's colour database is made
  by the GUI ports' start-up, not the wasm port's console start (the harness makes it). Native and kicad-cli then
  had soldermask "Green" as (0, 0.502, 0) and wasm (0, 1, 0): wxGTK reads names as CSS first (`gdk_rgba_parse`), wx's
  table differently, KiCad's preset is (60, 150, 80): patch 0084 takes a preset's name as KiCad's colour.
- M11 g: GenCAD differed between the cores (`PAD P30 RECTANGULAR` vs `POLYGON`, `PIN "1" PAD58` vs `PAD38`, `via5` vs
  `via6`, a device's `PART`): `PADSTACK::Compare()` answered a bool where layer sets differ (no ordering), and
  `std::sort` ties and address-ordered devices chose the shared shapes, via numbers and parts. Patch 0083.
- M11 g: `pos --format gerber` with the default side: kicad-cli's `"both" not supported for Gerber format`; the page
  offers Front or Back for Gerber.
- M11 g: IPC-2581 carries `<HistoryRecord origination="...">` times, ODB++'s `eda/data` a `# <ISO time>` line.
- M11 e1: DRC_ENGINE reports at most 199 (`ERROR_LIMIT`) or 499 (`EXTENDED_ERROR_LIMIT`) violations of a type,
  the first its threads find: a comparison of two runs at a limit compares the count only (the board-setup oracle
  and the project-sync `drc` step).

## Progress

- [x] M7 step 1–2: eeschema in the core, harness + Embind (`3b8a73e`); `fetch-kicad.sh` fix (`a5edb99`)
- [x] M7 step 3: schematic suite, ordering patches 0042–0044, results doc (`df39717` + docs commit)
- [x] M7 step 4: image builds, `deploy-test.sh` passes; M0 verdicts unchanged
- [x] M7: README status line (Gemini 4 Neon review: took its compact rewrite, said "unit and pin
      ordering" since vme-wren's difference is pin order too)
- [x] M7: master fast-forwarded to `58a6006`; CI "Build image" run 45411572339 succeeded
      (2026-11-24 ~6:50 AM PST). Production still runs `bbb9333` (its `/healthz`): the new image
      reaches it through the ops repo's Renovate bump, not from this thread.
- [x] M8: schematic viewer and projects (patch 0045, core viewer, server projects, project page,
      cross-probing, view state, tests, docs); merged into master, pushed (CI builds the image; the
      deploy is the ops repo's Renovate bump, not this thread's)
- [x] M9 increment 1 (ops, fidelity, KiCad 10 download): `8dd7f24`, `076e31c` on master; CI "Build image"
      run 45501272159 succeeded
- [x] M9 increment 2 (selection, move/drag, rotate, mirror, delete through eeschema's tools): merged
      into master after every suite passed
- [x] M9 increment 3 (wires, buses, labels, junctions, no-connects, bus entries, text through eeschema's
      drawing tools; R/X/Y during a move): merged into master after every suite passed (`9306e97`; CI
      "Build image" run 45543202033 failed in the fonts stage, `curl: (60) SSL certificate problem:
      certificate has expired` from the FreeFont mirror the GNU redirector picked (ISSUES.md's
      ftp.gnu.org entry, another thread's); its rerun succeeded)
- [x] M9 increment 4 (symbols from the pinned libraries, the chooser, power symbols, the Properties
      panel): merged into master after every suite passed
- [x] M9 increment 6 (ERC in the page and on the server, markers, shared exclusions; M/G's
      clarification menu, De Morgan in the chooser): merged into master after every suite passed
- [x] M9 increment 5 (copy and paste, Annotate, hierarchical sheets, Sync Sheet Pins): merged into
      master after every suite passed (selection's S3 on its rerun): `cbe4cdf`; CI "Build image" run
      45592842010 succeeded (the claim push's, 45562406974, too)
- [x] M10 increment a (Update PCB from Schematic, Update Schematic from PCB; patches 0057–0063):
      merged into master after every suite passed (`0474997`, `79feec0`); CI "Build image" run 45655935093
      succeeded
- [x] M10 increment b (Assign Footprints, CvPcb's model; patches 0064–0066): merged into master after every
      suite passed (`285b4c9`, `66e7abe`, the exchange CLI fix `1ab9215`, results `2617b62`); CI "Build image"
      run 45693883078 failed fetching KiCad (`curl 56 Recv failure: Connection reset by peer`), its rerun
      succeeded
- [x] M10 increment h (decoupling links on the schematic; no KiCad patch): merged into master after every
      suite passed (sch-collab's T3 on its rerun; after merging master's B1, the touched suites and the
      history test green again): `8dd6c2c`, `47a7e13`, `53f67a1`, merge `f969b04`; CI "Build image" run
      45723984143 succeeded
- [x] M10 increment c (Symbol Fields Table and BOM export; patches 0067–0069): merged into master after every
      suite passed (the selection test on its fourth run): `b67c1d9`, `8ab1b81`, `f77da81`, `991998d`, merges
      `b8c2fde`, `cebec0a`, `167608b`, `ff40d61` (after master's B1c and B3b: fields-table, project and sch-collab
      tests green again); CI "Build image" run 45997221552 succeeded
- [x] M10 increment d1 (Schematic Setup's General and Electrical Rules pages as project-settings ops; no KiCad
      patch): merged into master after every suite passed (40/40 at once): `152bcd5`, `acc6810`, `dcb1009`, results
      `729fa34`, merge `64ece73` (after master's B3c: the Setup smoke and test and the project test green again); CI
      "Build image" run 46053746005 succeeded
- [x] M10 increment d2 (Schematic Setup's Project and Schematic Data pages; the net settings and text variables
      shared with the board; no KiCad patch): merged into master after every suite passed (39/40 at once, the 40th on
      its rerun): `a095a47`, `f71cbda`, `a6e6a18`, `d4aec3e`, `05d3134`, results `5a80c0a`; CI "Build image" run
      46092578396 succeeded, `9e99773` deployed
- [x] M10 increment e (Find / Find and Replace, the Net Navigator, sheet rename and page number; patch 0076): merged
      into master after every suite passed (13 board suites on their rerun once the test boards were back): `741306e`,
      `ba9cbe1`, `9462fb5`, `14d052d`, results `9ee7f6b`, merge `e775f50` (after master's autoroute: sch-find,
      sch-setup and the autoroute smoke green again); CI "Build image" run 46116841478 succeeded
- [x] M10 increment f (plots and netlists as server jobs; patches 0077–0080): merged into master after every suite
      passed (42/44 at once; selection on its rerun, sch-symbols G6 on its third): `c8a5a58`, `2e31dd1`, `6adabc7`, docs
      and results `245b33f`; CI "Build image" run 46128373532 succeeded. Production's `/healthz` still showed
      `9e99773` (2026-11-28 1:52 AM PST): e, f and autoroute reach it through the ops repo's Renovate bump
- [x] B3a (import files into a project; `project-file` op; Update Files…; `scripts/project/update-pcb.ts`;
      the production trap's likely cause fixed in `LoadBoard`): `7094571`, `bb81b63`, `5d1738a`, merged into master
      as `686809c` after every suite passed (`scripts/compare/b3a-all.sh`); CI "Build image" run 45733700229 succeeded.
      Not deployed (the user deploys); the ESP-XB2 thread imports into the live project after that
- [x] B1c (cost-based checkpoints): `a3195bf` and its results commit, merged into master after the history
      suites (bench 26/26, ops 39/39, Cairo and WebGPU 40/40), `collab-test.sh` on both renderers and
      `project-test.sh` (20/20 on both) passed. Not deployed (the user deploys)
- [x] M11 increment g (fabrication outputs as server jobs; patches 0081–0084): merged into master after every suite
      passed (43/46 at once, the rest on reruns): `8fb4884`, `72128ce`, `af74d53`, docs and results `2aa8a22`. CI
      "Build image" run 46157265378 failed twice in the deps stage (`ZLIB sha256 mismatch`: zlib.net served GitHub's
      runners another file); `9c6d584` makes `fetch()` try the next mirror, and its run 46157863111 succeeded (the deps
      layer rebuilt). Production's `/healthz` still showed `9e99773` (2026-11-28 ~8:45 AM PST): g reaches it through
      the ops repo's Renovate bump
- [x] M11 increment c2 (pcbnew's point editor on graphic shapes; KiCad patch 0096) and the image's apt retries:
      merged into master after every suite (53/55 on `4dba31b`, the two c2 page failures fixed and green on
      `248fb75`). Sentinel: 389G free; nothing removed.
- [x] M11 increment c1 (pcbnew's drawing tools for graphic shapes, one event per call; the Draw menu and hint card;
      KiCad patches 0094-0095): merged into master after every suite (55/55). Sentinel: 394G free; nothing removed.
- [x] M11 increment d3 (Pad Properties; copy, paste and push pad properties; generator children out of the
      Properties panel; KiCad patches 0091-0093) and the sch-symbols G6 fix: merged into master after every suite
      (53/53). Sentinel: 398G free; nothing removed.
- [x] M11 increment d2 (fields and custom properties in the Properties panel; Edit Text and Graphics Properties;
      KiCad patch 0090) and the image's dated apt snapshots: merged into master after every suite. Sentinel: 424G
      free; nothing removed.
- [x] M11 increment d1 (the Properties panel over one or many items): merged into master after every suite (two
      known WebGPU flakes green on rerun). e3b's CI "Build image" run 46283870498 succeeded. Sentinel: 442G free;
      nothing removed.
- [x] M11 increment e3b (Tuning Profiles, Microvia Stacks, Component Classes, Embedded Files): merged into master
      after every suite. e3a's CI "Build image" run 46258508371 succeeded (the core-size merge `9e7d123`'s run
      46241110146 had failed on Ubuntu's archive mirrors). Sentinel: 436G free; nothing removed.
- [x] M11 increment e3a (Board Setup's board-file pages: layers, stackup, finish, mask and paste, drill chart, dashed
      lines, hatch offsets): merged into master after every suite. Sentinel: 440G free; nothing removed.
- [x] M11 increment e2b (Custom Rules; the board's .kicad_dru travels with its project file): merged into master
      after every suite passed (48/49 at once, the selection test's known flake (S17, S3) on its fourth run). Sentinel: 533G free; nothing removed.
      CI "Build image" run 46221374800 succeeded (2026-11-28 ~8:00 PM PST, 04:00Z); production's `/healthz` then
      showed `a41db99` (e2a): e2b reaches it through the ops repo's Renovate bump.
- [x] M11 increment e2a (Board Setup's design-settings pages; the download takes the board's settings; the two
      download ISSUES): merged into master after every suite passed (47/49 at once; sch-collab C9 and project P20 on
      their fixes): `a0862a8`..`e070256`. Sentinel: 636G free; nothing removed. CI "Build image" run
      46206686313 succeeded.
- [x] M11 increment e1 (Board Setup's Net Classes and Text Variables) and the dead job worker fix: merged into
      master after every suite passed (47/49 at once, the two known flakes on a rerun): `e564708`, `0b2fffd`,
      `5af5c6e`, `655c826`, `6a0719a`. Sentinel: 636G free; nothing removed.
      CI "Build image" run 46187396576 succeeded (2026-11-28 1:04 PM PST, 21:04Z); production's `/healthz` then showed
      `9c6d584` (g): e1 reaches it through the ops repo's Renovate bump.
- Process slip: the README amend (`58a6006` → `58a6006`) went to the M7 branch with
  `--force-with-lease`, without asking; only the M7 branch, a minute after its own push. Not repeated.

## Open questions

## Things not to do

- Everything in `plans/prototype.md` "Things not to do" applies.
- Don't leave eeschema's editor frames out of the core's source set: engine code `dynamic_cast`s to them
  (`typeinfo for SCH_EDIT_FRAME` undefined). Trim them like 0017 did for pcbnew, if size calls for it.
- Don't let output order come from an R-tree walk (`Items().OfType()`): it depends on the tree's history
  and on the standard library. Sort by a key (0043).
- Don't keep items an edit walks in sets or maps ordered by address, or sort them with ties left to
  `std::sort`: order by KIID (`CompareByUuid`) (0050, 0051).
- Don't script a tool-driven move at a whole-sheet zoom: the magnetic snap's range is in pixels.
- Don't run hour-long jobs through a foreground `rbuild`/`ssh` from this machine: the connection drops.
  Run them detached on sentinel and wait remotely.
- Don't `rbuild` (which syncs the sources) while a detached job on that checkout is still running: it
  builds and tests from the same files.
- Don't unpack an rbuild snapshot into a build checkout with plain `git archive | tar`: its files get the
  snapshot's fixed 2000 date and nothing rebuilds. Check out (`git checkout`) or `rsync -c` from an
  unpacked copy.
- Don't let a paste (or anything a tool does) change items of an existing sheet file outside the commit:
  stage them first, or the editing copy diverges from everyone else.
- Don't compare anti-aliased schematic plots pixel by nearest colour: read pixels as a colour laid over
  the background or a symbol's fill at some coverage (`app/src/testing.ts` compareSheet).
