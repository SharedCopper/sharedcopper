# Building the KiCad core for WebAssembly

Design and rationale: [m0-recipe.md](m0-recipe.md). Progress and findings:
[plans/prototype.md](../../plans/prototype.md).

Everything runs in Docker on a Linux build host (we use `sentinel` through `rbuild`). Nothing
needs to be installed on the host besides Docker, git, bash and curl. All outputs go to
git-ignored `build/` and `.cache/` in the checkout.

## Run it

From the repo root, on the build host (prefix each with `rbuild --` from Windows):

```bash
bash scripts/docker-images.sh        # build/reuse the pinned toolchain images (emsdk, native)
bash scripts/build-deps-wasm.sh      # wasm32 dependencies into build/wasm/sysroot
bash scripts/build-kicad-wasm.sh configure
bash scripts/build-kicad-wasm.sh build [target...]   # e.g. kimath core kicommon pcbcommon
```

Native builds and the comparison against `kicad-cli` (results:
[m0-results.md](m0-results.md)):

```bash
bash scripts/build-native.sh oracle    # kicad-cli from the pristine pinned commit (~23 min cold)
bash scripts/build-native.sh harness   # core-harness, native, from the patched tree
bash scripts/compare/m0-suite.sh       # oracle vs native vs wasm on 10 boards, sizes, Embind test
bash scripts/compare/run.sh demos/video/video.kicad_pcb   # one board
bash scripts/browser-test.sh           # headless Chromium + Firefox, core in a Web Worker
bash scripts/wasm/size-report.sh       # (in the emsdk image) wasm-opt passes + size breakdown
bash scripts/build-native.sh oracle-clipper   # kicad-cli with only the Clipper2 fix (0020)
```

The core carries eeschema's engine too (M7, results: [m7-results.md](m7-results.md); KiCad patches
0036–0041): schematic load/save, connectivity, ERC and netlist export on kicad-cli's own code paths,
in the same `.wasm` and the same native harness as pcbnew's. Compared with kicad-cli the same way:

```bash
bash scripts/compare/sch-suite.sh      # oracle vs native vs wasm on 21 schematics (KiCad demos'
                                       # hierarchies + qa/data/eeschema): every sheet file re-saved,
                                       # ERC JSON, KiCad netlist, nets; the Embind API; sizes
                                       # -> build/compare-sch/summary.txt
bash scripts/compare/sch-suite.sh demos/video/video.kicad_sch     # one schematic (its root sheet)
bash scripts/compare/sch-oracle-probe.sh demos/video/video.kicad_sch   # kicad-cli's outputs only
```

The schematic viewer and projects (M8, results: [m8-results.md](m8-results.md); KiCad patch 0045):
eeschema's `SCH_VIEW` + `SCH_PAINTER` draw a project's sheets on the same two canvases as the board
(`core-harness/src/sch_viewer.h`), next to the board on the project page (`/p/<id>`), with sheet
navigation and cross-probing:

```bash
bash scripts/compare/sch-plot-refs.sh  # per sheet of the 21 schematics: kicad-cli `sch export png` (with and
                                       # without the drawing sheet) and the core's viewer under Node
                                       # (core-harness/test/sch-viewer-smoke.mjs) -> build/viewer/sch/
bash scripts/sch-view-test.sh          # every sheet drawn by the app's Cairo and WebGPU canvases vs kicad-cli,
                                       # per colour class, and WebGPU vs Cairo -> build/viewer/sch-summary.md
bash scripts/project-test.sh           # server + headless Chromium, Cairo and WebGPU: project upload (zip and
                                       # folder), sheets, navigation, cross-probing, view state, phone, download,
                                       # deleting boards and projects from the list and the editor's menu
                                       # (inline confirm, open pages, trash, restart)
bash scripts/compare/m8-all.sh         # the M8 tests and every suite before them, then the image + deploy test
                                       # (detached: setsid nohup; build/logs/m8-all.status)
```

Collaborative schematic editing (M9, results: [m9-results.md](m9-results.md); design: the
"Schematics" section of [collab-protocol.md](../design/collab-protocol.md); KiCad patches 0046–0056): a
project's sheet hierarchy is one collaborative document; edits are ops captured from eeschema's own
`SCH_COMMIT` (`core-harness/src/sch_collab.h`), made by eeschema's own selection, move and edit tools
driven one UI event per call (`core-harness/src/sch_selection.h`), and its drawing tools (wires, buses,
labels, junctions, no-connect flags, bus entries, text: `core-harness/src/sch_drawing.h`):

```bash
bash scripts/sch-collab/smoke.sh       # core level, native and wasm: item state fidelity of both encodings on the
                                       # M7 corpus, the apply path (every item set to / re-added from its state:
                                       # sheet files unchanged), scripted edits on three copies (two clients and
                                       # the server: `core-harness sch edit`, through the tools, + a grid of clicks)
                                       # -> build/sch-collab/summary.txt
bash scripts/sch-collab-test.sh cairo webgpu   # server + headless Chromium pages on one project's schematic:
                                       # edits, concurrent edits, a conflict, undo/redo, a late joiner, byte-identical
                                       # sheet files, the tools by mouse, touch and keys, ERC; then the KiCad 10.0 download through KiCad
                                       # 10.0.8 (scripts/compare/sch-v10-check.sh: its ERC must see MIN_ERC_EXCLUDED exclusions)
bash scripts/compare/m9-all.sh         # the M9 tests and every suite before them, then the image + deploy test
bash scripts/symlib/fetch.sh           # KiCad's symbol libraries (symlib.lock) bundled for the server:
                                       # build/symlib/<version>/ (index.json, libs/<Library>.json), read
                                       # from the archive in place; the smoke and the browser test use it
```

Schematic ↔ board (M10, results: [m10-results.md](m10-results.md); KiCad patches 0057–0063): pcbnew's
Update PCB from Schematic (`BOARD_NETLIST_UPDATER` on eeschema's netlist) and eeschema's Update
Schematic from PCB (`BACK_ANNOTATE` on the board's netlist) without their frames
(`core-harness/src/project_sync.h`, `sch_netlist.h`), each update one op group:

```bash
bash scripts/project-sync/smoke.sh     # core level, native and wasm: three copies of 4 demo projects, 14 steps
                                       # (scripts/project-sync/steps.json), converged, native == wasm
                                       # -> build/project-sync/summary.txt (official libraries unpacked there)
bash scripts/project-sync/oracle.sh build/project-sync/fplib
                                       # the same update by KiCad itself: the pinned kicad-cli's headless API
                                       # server (ImportNetlist), boards compared footprint by footprint
bash scripts/project-sync-test.sh cairo webgpu   # two browsers: the panels, F8, undo, phone width, and the
                                       # KiCad 10.0.8 round trip of the project (sheets + ERC, board + DRC)
bash scripts/compare/m10-all.sh        # the M10 tests and every suite before them, then the image + deploy test
```

Assign Footprints (M10 b; KiCad patches 0064–0066) is CvPcb's model without its frame
(`core-harness/src/cvpcb.h`): CvPcb's symbol list from eeschema's netlist, KiCad's `FOOTPRINT_FILTER` set up
as CvPcb's list box does, over a footprint list of `FOOTPRINT_INFO`s (the official libraries' from
`fp-info.json`, which `server/scripts/fp-info.mjs` makes with the wasm core when the image is built; the
project's own libraries read in place), and CvPcb's Apply through `SCH_EDITOR_CONTROL::AssignFootprints()`
as one op group:

```bash
bash scripts/cvpcb/smoke.sh            # fp-info.json from the wasm core == `core-harness fplib info` (native) on
                                       # every official footprint; then the project-sync smoke with
                                       # scripts/project-sync/steps-cvpcb.json (lists, filters, assignments,
                                       # undo, Update PCB after), native == wasm -> build/cvpcb/summary.txt
bash scripts/cvpcb-test.sh cairo webgpu   # two browsers: the panel, filters, preview, Apply, undo, phone
                                       # width, and the KiCad 10.0.8 round trip of the sheets (ERC)
```

The Symbol Fields Table and BOM export (M10 c; KiCad patches 0067–0068) are eeschema's
`SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL` without its dialog (`core-harness/src/sch_fields_table.h`): the dialog's
columns and BOM presets, its edits kept in the model until Apply (`ApplyData()` into one capturing commit: one
op group), the model following everyone's ops as the dialog's schematic listener does (0068 moves its two
reference helpers next to the model), the Export tab's `Export()`, and kicad-cli's `sch export bom` and
`sch export python-bom` (0067 moves `JobExportBom()` and `JobExportPythonBom()` out of the jobs handler) for the
server's `GET /api/projects/<id>/export/bom` and `/export/bom-xml`. The project's own BOM presets are a project
item of the document (`sch_project_items.h`, with the ERC exclusions):

```bash
bash scripts/fields-table/smoke.sh     # the project-sync smoke with scripts/fields-table/steps.json (BOM exports,
                                       # table edits and Apply while another copy's table has edits, undo, the
                                       # view's actions, presets), native == wasm; then the pristine kicad-cli's
                                       # `sch export bom` / `python-bom` on the same inputs -> build/fields-table/
bash scripts/fields-table-test.sh cairo webgpu   # two browsers: the panel, cell edits, Apply, undo, presets,
                                       # the Export tab and the server's export, phone width, KiCad 10.0.8 round trip
```

eeschema's symbol edits (M10 g; KiCad patches 0070–0071; `core-harness/src/sch_symbol_edits.h`): Change
Symbols / Update Symbols from Library are the dialog's logic, which 0070 moves into `CHANGE_SYMBOLS`, with
library symbols from the project's `sym-lib-table` and then the official libraries the page fetched; Swap,
Swap Pins, Swap Pin Labels, Swap Unit Labels and the Attributes toggles (DNP, exclude from BOM / board /
simulation / position files) are `SCH_EDIT_TOOL`'s own, run without a frame on the caller's commit (0071);
a pin's alternate function is `SetAltPinFunction()`'s edit; design variants are `SCHEMATIC`'s calls, the
variant list a project item (`variants`) and the variant shown each browser's own; Annotate's Reused Sheets
choice is the `annotation` project item:

```bash
bash scripts/sch-symbols/smoke.sh      # the project-sync smoke with scripts/sch-symbols/steps.json (variants,
                                       # attributes in a variant, swaps, Update / Change Symbols, pin functions,
                                       # Reused Sheets), native == wasm; then the pristine kicad-cli's `sch export
                                       # bom` (--variant) on the final files -> build/sch-symbols/
bash scripts/sch-symbols-test.sh cairo webgpu   # two browsers: the variants panel, the selection's actions,
                                       # Swap and Alt+S, Change / Update Symbols, a pin function, Reused Sheets,
                                       # phone width, KiCad 10.0.8 round trip
```

Schematic Setup (M10 d; `core-harness/src/sch_setup.h`, no KiCad patch): Formatting, Annotation, Field
Name Templates, Violation Severity, Compare Symbol with Library and Pin Conflicts Map, each a project item
whose state is KiCad's JSON for the page's parameters (read and set through KiCad's own `PARAM` objects),
its ops listing the values that changed so concurrent changes of one page merge value by value:

```bash
bash scripts/sch-setup/smoke.sh        # the project-sync smoke with scripts/sch-setup/steps.json (every page,
                                       # KiCad's refusals, undo/redo of only an op's values, two people on one
                                       # page, Annotate's order), native == wasm; then the final project file
                                       # holds every page under KiCad's keys, and the pristine kicad-cli's ERC
                                       # on the final files equals our core's (and differs from the
                                       # original's) -> build/sch-setup/
bash scripts/sch-setup-test.sh cairo webgpu   # two browsers: the Setup panel's pages, KiCad's messages, two
                                       # people on one page, undo, a reload, phone width, KiCad 10.0.8 round trip
```

M10 d2 added the Project and Schematic Data pages to both: Net Classes and Text Variables, which the board
shares (`core-harness/src/project_pieces.h`: the same change goes to the board's document), Bus Alias
Definitions, Net Chains and Embedded Files (pieces of the root sheet file). The smoke's oracle also reads the
root sheet file and compares kicad-cli's XML netlist (each net's class, the chains) with ours.

Find / Find and Replace, the net navigator and the hierarchy navigator's Rename and Edit Page Number (M10 e;
`core-harness/src/sch_find.h`, KiCad patch 0076 for the navigator's item text):

```bash
bash scripts/sch-find/smoke.sh         # the project-sync smoke with scripts/sch-find/steps.json (Find with each of
                                       # the dialog's options, the net navigator, Replace, Replace All on values and
                                       # references, undo/redo, sheet rename and page number), native == wasm; then
                                       # kicad-cli's XML netlist of the final files has our nets -> build/sch-find/
bash scripts/sch-find-test.sh cairo webgpu    # two browsers: Ctrl+F, F3, the current sheet only, Replace, Replace
                                       # All, references, the net navigator, sheet rename and page number, phone
                                       # width, KiCad 10.0.8 round trip
```

Plots and netlists as the server's export jobs (M10 f; `core-harness/src/sch_exports.h`, KiCad patch 0077 moves
`JobExportPlot()` / `JobExportNetlist()` out of the jobs handler, 0078–0080 put plots, DXF handles, PDF bookmarks and
SPICE model ports in one order on every build):

```bash
bash scripts/sch-exports/smoke.sh      # two collaborative edits, then every export of scripts/sch-exports/exports.json
                                       # (eight netlist formats; SVG, DXF, PS, PDF, PNG) on the final files by kicad-cli,
                                       # the native and the wasm harness (`core-harness sch export`): native == wasm,
                                       # both == kicad-cli but for drawing order -> build/sch-exports/
bash scripts/sch-exports-test.sh cairo webgpu # two browsers: Plot All / Current Page, SVG zip, netlists, the
                                       # endpoints' refusals, phone width
```

Decoupling links on the schematic (M10 h; `core-harness/src/sch_decoupling.h`, no KiCad patch): the
board's capacitor → pin links drawn over the schematic (`SCH_DECOUPLING_VIEW_ITEM` on the viewer's
overlay), from the capacitor symbols' `Decouples` fields, else the footprints'; a claim without a pin ends
where the board's link ends (`ProjectDecouplingAttach()` hands the schematic the board's resolution
through `REFERENCE_DECOUPLING_SOURCE`), else at the part's nearest pin on the capacitor's supply net:

```bash
bash scripts/sch-decoupling/smoke.sh   # the project-sync smoke with scripts/project-sync/steps-decoupling.json
                                       # (fields set and cleared, a footprint-only claim, undo, Update PCB),
                                       # every copy lists the same links, native == wasm -> build/sch-decoupling/
bash scripts/sch-decoupling-test.sh cairo webgpu   # two browsers on pic_programmer: the panel, the pick
                                       # tool, undo, a problem's go-to, Update PCB, the overlay switch,
                                       # phone width, and the KiCad 10.0.8 round trip of the sheets (ERC)
```

History (B1, results: [b1-results.md](b1-results.md); design: "History" in
[collab-protocol.md](../design/collab-protocol.md)): the journal, checkpoints and version names behind a
storage seam (`server/src/journal.ts`), the history API, and the board page's History panel:

```bash
bash scripts/history-test.sh           # store level (server/test/history-bench.ts, Node + the wasm core): 6000 groups
                                       # written by the server code before B1, open time, memory and old-version
                                       # rebuilds before and after, the upgrade, checkpoint rebuild == replay from base
                                       # at 202 seqs, paging, names across a restart, restore; then two headless
                                       # Chromium pages on Cairo and WebGPU: the panel, preview isolation, naming,
                                       # restore on both pages, one Ctrl+Z; a project's schematic history
                                       # (API, restore through the page's session, undo) -> build/history/
bash scripts/history-test.sh bench     # one part: bench, ops, cairo or webgpu (HISTORY_GROUPS, HISTORY_EVERY)
bash scripts/history-test.sh ops       # B1b (results: b1b-results.md): area and selection restore, revert and
                                       # replay with conflicts, the diff == what the group changed, DRC after a
                                       # partial restore (server/test/history-ops.ts); plan timings on the bench's
                                       # 6000-group board and vme-wren. Needs bench's data first; the browser
                                       # steps then drive the same operations through the History panel
```

Importing files into a project (B3a, results: [b3a-results.md](b3a-results.md); design: "Project
settings" and "Imports" in [collab-protocol.md](../design/collab-protocol.md)): `POST
/api/projects/<id>/files`, the project page's Update Files…, and `scripts/project/update-pcb.ts`:

```bash
bash scripts/core-image.sh             # the wasm core from the image's `core` stage (a checkout without its own
                                       # KiCad build: only core-harness/ rebuilds) -> build/wasm/kicad/extra/core-harness
bash scripts/import-test.sh            # store level (server/test/import-test.ts), the ESP-XB2 flow over HTTP and
                                       # the CLI (scripts/project/flow-test.ts), Update Files… on Cairo and WebGPU
                                       # (app/test/update-files.mjs); needs .cache/testboards/esp-xb2-import (live/,
                                       # new/; not in git) -> build/import/
bash scripts/compare/b3a-all.sh        # the above, the browser suites around the documents, the image, deploy-test
```

SharedCopper as a git remote (B3b, results: [b3b-results.md](b3b-results.md); design: "Git remote" in
[collab-protocol.md](../design/collab-protocol.md)): `/git/<project id>` over git's own `http-backend`:

```bash
bash scripts/git-test.sh               # server/test/git-test.ts: the git command line against a server of this
                                       # checkout with live collaborators (clone, pull, named versions, imports, pushes,
                                       # restarts, races, refusals), then kicad-cli 10.0.8's ERC and DRC on its clone;
                                       # needs .cache/testboards/esp-xb2-import -> build/git-test/ (also runs on Windows:
                                       # node server/test/git-test.ts --core <dir> --fixture <dir> --out <dir>)
bash scripts/git-image-test.sh <image> # the image's git remote: clone, a push through its hook, a new clone
bash scripts/compare/b3b-all.sh        # the above, the import tests, the suites around the documents, the image, deploy-test
```

Hosting phase 1 (results: [hosting-phase1-results.md](hosting-phase1-results.md); design:
[seams.md](../design/seams.md)): the metadata database, blobs and the document host, idle documents closed:

```bash
bash scripts/hosting-test.sh           # migrate (server/test/migrate-test.ts: the server code before phase 1 writes a data dir
                                       # with every feature, this one takes it in, the API says the same) and unload
                                       # (server/test/unload-test.ts: idle close and reopen on every path, memory, reopen time);
                                       # .cache/testboards/esp-xb2-live/native.zip (the live project, optional) -> build/hosting/
bash scripts/compare/phase1-all.sh     # the above, the remote and import tests, the suites around the documents, the image, deploy-test
```

Symbols come from the pinned libraries through the core (`core-harness/src/sch_symbols.h`: KiCad's
s-expression library plugin on a `.kicad_symdir` the Worker writes, eeschema's SVG plot as the chooser's
preview) and are placed with eeschema's `PlaceSymbol()` steps (KiCad patch 0053); the Properties panel
is KiCad's property system (`core-harness/src/sch_properties.h`). Copy, cut, paste and duplicate are
eeschema's paste code without its frame (`core-harness/src/sch_clipboard.h`, KiCad patch 0055), annotation
and Sync Sheet Pins are in `core-harness/src/sch_hierarchy.h` (patch 0054), hierarchical sheets are
the drawing tools' "sheet" tool (patch 0056), and ERC with its markers and exclusions is
`core-harness/src/sch_erc.h` (eeschema's `ERC_TESTER`, also run as the server's `erc` job).

The harness commands behind it: `core-harness sch load|save|erc|netlist|nets <root.kicad_sch> ...`
(see `core-harness/src/cli_main.cpp`); Embind `schLoad(files, root)`, `schSave`, `schErc`,
`schNetlist`, `schNets`, `schStats`, `schFree` (see `core-harness/src/embind.cpp`). Symbols come from
each schematic's embedded `lib_symbols`; no symbol library is needed. Link debugging:
`scripts/wasm/why-extract.sh` (in the emsdk image) and `scripts/wasm/why-chain.py` show which reference
pulled an archive member into the wasm link; `scripts/wasm/why-live.sh` (in the emsdk image) shows why a
function stayed in it (`--why <regex>` chains from a root), what references wx (`--entries`) and what a
cut would save (`--cut`, `--cut-obj`).

The web core never opens a window, so it links wx with the GUI gutted
([core-size.md](../../plans/core-size.md)): configuring (`web/cmake/FindwxWidgets.cmake`) copies wx's GUI
archives with the functions of the objects listed in `web/wx-headless/members.txt` replaced by
`unreachable` (`web/wx-headless/gut.py`), so the linker drops what only they used. A call to one traps.
When a trap's stack names an unexpected function (wasm-opt merges the identical stubs), rebuild with every
stub distinct:
`DOCKER_EXTRA_ARGS="-e GUT_DISTINCT=1" bash scripts/build-kicad-wasm.sh build kicad-web-core`, and keep what
headless code needs with a `keep` line. The native harness links GTK wx unchanged.

A board alone needs no schematic ([first-load.md](../../plans/first-load.md)): `kicad-web-board.mjs` is the core
without eeschema, linked from the same objects with `core-harness/src/board_faces.cpp` in place of the full
core's faces and without `src/embind_sch.cpp` (the schematic's Embind calls). The page loads it for `/b/<id>` when
the board has no project, `/view` and `?board=`; projects and their boards load `kicad-web-core.mjs`, and
`?core=full` forces it (the schematic tests' pages). Its link writes `kicad-web-board.why-extract.txt`, which should
name no `libeeschema*` member. Building `kicad-web-core` builds it too.

Other tools' boards (Altium, Eagle, PADS, Allegro, CADSTAR, EasyEDA and more; [core-size.md](../../plans/core-size.md)):
KiCad's importers, kicad-cli's `pcb import` job (KiCad patches 0085–0086), are a module of their own
(`kicad-web-import.mjs`, `core-harness/src/import_board.cpp`), which the core does not carry (nor eeschema's
other-tool importers: patch 0087). The list page runs it in a Worker of its own ("In this browser",
`app/src/convert.worker.ts`), the server in a worker thread per file (`server/src/convert.ts`, `POST /api/convert`).
Building `kicad-web-core` builds it too.

3D models (M13's foundation, [pcb-iso-renders.md](../../plans/pcb-iso-renders.md)): KiCad's model loaders and
OCCT (`scripts/wasm/deps.sh`, built without `OCC_CONVERT_SIGNALS`) are a module of their own too
(`kicad-web-models.mjs`, `core-harness/src/models_embind.cpp`), turning a STEP, IGES or VRML file into KiCad's `.3dc`
scene; the core reads scenes (`core-harness/src/model_scenes.h`) and renders with KiCad's raytracer (`pcb render`).
Building `kicad-web-core` builds it too. `scripts/pcb-render-test.sh` renders the ESP-XB2 head board with it.

```bash
bash scripts/convert/suite.sh          # KiCad's own importer test files: kicad-cli `pcb import` (oracle), the native
                                       # and wasm harness (`core-harness import`) and the module, byte for byte (same
                                       # UUID seed) and against kicad-cli in canonical form -> build/convert/
bash scripts/convert-test.sh           # headless Chromium: both ways from the list page, their boards the same,
                                       # a refused file, the module only fetched to convert, phone width
```

The browser viewer (results: [m1-results.md](m1-results.md)):

```bash
bash scripts/compare/plot-refs.sh      # kicad-cli PNG plots of 4 layers per board (DPI=200)
bash scripts/app-test.sh               # build app/, open every board in headless Chromium: layer
                                       # diffs vs kicad-cli, real click -> net highlight, timings
bash scripts/app-assets.sh             # copy the core + fonts (+ their index.tsv) into app/public for `bun run dev`
```

Local development of the app (`app/`, Vite + TypeScript, Bun): run `scripts/app-assets.sh` where
the core was built (or copy `kicad-web-core.mjs/.wasm` into `app/public/core/`), then
`cd app && bun install && bun run dev`; open `/?board=<url of a .kicad_pcb>` or drop a board
on the page. The dev server sends the COOP/COEP headers the core's threads need.

Fonts: a page's core gets only the pinned fonts' index (`/fonts/index.tsv`: the server's core's
`fontIndex()`, `server/scripts/font-index.mjs` without the server) and fetches a font's file the first
time a text uses it (`app/src/fonts.ts`, `web/font/fontconfig_web.cpp`). The server's cores read every
font from disk.

The WebGPU renderer (KiCad's GPU canvas; results: [m3-results.md](m3-results.md), design:
[webgpu-rhi.md](../design/webgpu-rhi.md)) builds with the rest: the emsdk image carries naga (the
build translates the RHI shaders to WGSL) and Emscripten's WebGPU bindings as a local port.

```bash
RENDERER=webgpu VS=$PWD/build/viewer/browser bash scripts/app-test.sh   # GPU canvas vs kicad-cli and vs Cairo
python3 -I scripts/compare/m3-summary.py build/viewer/browser build/viewer/browser-webgpu
RENDERER=webgpu bash scripts/collab-test.sh                              # M2 test on WebGPU
ALLOW_FALLBACK=1 BROWSER=firefox RENDERER=webgpu OUT_SUFFIX=-ff bash scripts/app-test.sh pic_programmer
ALLOW_FALLBACK=1 DOCKER_EXTRA_ARGS="-e LOSE_GPU_AT=3" RENDERER=webgpu OUT_SUFFIX=-loss bash scripts/app-test.sh pic_programmer
bash scripts/webgpu/present-probe.sh   # can the headless browser present WebGPU canvases (and with which flags)
```

Spike tools from before the device existed: `scripts/webgpu/wgsl-spike.sh`, `wgsl-split-spike.sh`,
`wgsl-browser.mjs` (compile the WGSL in headless Chromium), `probe.sh` (WebGPU in the test browser).

Live collaboration (results: [m2-results.md](m2-results.md), design:
[collab-protocol.md](../design/collab-protocol.md)):

```bash
bash scripts/collab/smoke.sh           # core-level: 3 copies of a board as server + 2 clients, all op
                                       # kinds and conflicts, saves compared; protobuf round-trip
                                       # fidelity report on the corpus
bash scripts/collab-test.sh            # server + two headless Chromium clients: demo, conflicts,
                                       # convergence, latency, kicad-cli re-save of the final board
```

Layout tools (M4, results: [m4-results.md](m4-results.md)):

```bash
bash scripts/router/smoke.sh           # core-level: KiCad's router on the ESP-XB2 head test copy, routes,
                                       # via, shove, cancel, drag 45°; a project-file op (net class, presets)
                                       # routed on at once; 3 copies converge; router timings
bash scripts/zones/smoke.sh            # core-level: draw a zone, settings, corners, fills, a fill job; converge
bash scripts/basics/smoke.sh           # core-level: rotate, flip, box selection, copy/paste (KiCad's format)
bash scripts/fplib/fetch.sh            # KiCad's footprint libraries (fplib.lock) bundled for the server:
                                       # build/fplib/<version>/ (index.json, libs/<Library>.json)
bash scripts/layout-test.sh            # server + two headless Chromium clients: the layout tools by mouse
                                       # and keyboard, convergence, then the KiCad 10.0.8 round trip
                                       # (RENDERER=webgpu: both clients on the GPU canvas)
bash scripts/router/fiber-spike.sh     # approach (a) measured: Emscripten fibers + Asyncify on the core
```

Selection (M5, results: [m5-results.md](m5-results.md)):

```bash
bash scripts/selection/smoke.sh        # core-level: KiCad's selection tool, scripted events replayed by the
                                       # native and the wasm harness (`core-harness select`): identical
                                       # answers, pcbnew's expected ones; a click grid over vme-wren
bash scripts/selection-test.sh         # server + two headless Chromium clients: clicks, modifiers, box,
                                       # long press menu, filter chips, drag preference, phone width
                                       # (RENDERER=webgpu: both clients on the GPU canvas)
bash scripts/zoom-test.sh              # headless Chromium, Cairo and WebGPU: rapid wheel zooms on XB2 head
                                       # and vme-wren; every composited frame at the zoom asked for
bash scripts/gpu-test.sh               # headless Chromium, WebGPU vs Cairo on XB2 head and pic_programmer:
                                       # WebGPU -> Cairo -> WebGPU draws the same frame, each layer's
                                       # coverage matches Cairo's, close-ups of both (build/gpu/)
```

Placement tools and per-user view state (M6, results: [m6-results.md](m6-results.md)): pcbnew's
Align/Distribute, Move Exactly, Position Relative To and Create Array on KiCad's code (patches 0034, 0035):

```bash
bash scripts/placement/smoke.sh        # core level: native vs wasm on scripted placement steps (XB2 head,
                                       # vme-wren), every result recomputed from pcbnew's rules
bash scripts/placement-test.sh         # server + two headless Chromium clients: menus, keys, dialogs and
                                       # touch at phone width; convergence, one-step undo, KiCad 10.0.8 round trip
bash scripts/viewstate-test.sh         # each user's view of a board: back after a reload, nobody else's,
                                       # nothing over /collab, works without storage
```

Decoupling links ([plan](../../plans/decoupling-links.md)): the "Decouples" field drawn as a line
from each bypass capacitor to its part's pin (`core-harness/src/decoupling.h`), and the schematic
suggester (`app/src/collab/schematic.ts`, `decoupling.ts`):

```bash
cd app && bun run test                 # schematic reader and suggester (unit, no core needed)
bash scripts/decoupling-test.sh        # the unit tests, then server + two headless Chromium clients on KiCad's
                                       # coldfire demo: suggest from its schematics, links drawn and toggled,
                                       # following a drag, the inspector's field, convergence, one-step undo
```

Change Footprints (pcbnew's Edit > Change Footprints on KiCad's own exchange code, patch 0031;
`kicadweb.edit.v1.ExchangeFootprints`), and the Node CLI that applies it to a live board as a
collaborator (the app's session and core Worker code hosted in Node):

```bash
bash scripts/exchange-test.sh          # server + two headless Chromium clients + the CLI: one op group,
                                       # convergence, one-step undo, Update Footprint, KiCad 10.0.8 round trip
bash scripts/exchange/scratch-check.sh <image> <board> <changes.json>
                                       # rehearsal on a scratch board in a given server image: the CLI,
                                       # the native harness on the same board, KiCad 10.0.8 re-save + DRC
node scripts/exchange/exchange-footprints.ts --board https://host/b/<id> --core <dir> --changes c.json \
  [--expect-seq N] [--dry-run] [--options '{"resetTextLayers": false}'] [--out <dir>]
                                       # Node 22.15+; prints the new seq; exit 0 only if every check holds
```

ECAD-MCAD sync ([plans/mcad-sync.md](../../plans/mcad-sync.md); the board side
`core-harness/src/mcad.h`, the exchange and its IDX format `server/src/mcad/`):

```bash
bash scripts/mcad/test.sh              # per KiCad demo: MCAD changes on three copies converge, native ==
                                       # wasm export; the IDX format on the spec's samples and round trips
                                       # (scripts/mcad/fetch-idx.sh); the exchange at the store level
```

Export for KiCad 10.0 (KiCad's "Export for Older KiCad Version", Embind `exportOlder`), checked
with a real KiCad 10.0.8 `kicad-cli` (`docker/kicad10.Dockerfile`, the official image by digest):

```bash
node core-harness/test/export-older.mjs build/wasm/kicad/extra/core-harness <v10 board> build/v10/x --move C14
bash scripts/compare/v10-check.sh --original <v10 board> build/v10/x/older.kicad_pcb
                                       # KiCad 10 loads + re-saves it, runs DRC; diff vs the original
```

The service image (all of the above in one multi-stage `Dockerfile`; CI builds it, see
[../deploy.md](../deploy.md)) and its end-to-end test:

```bash
docker build -t sharedcopper:dev .     # ~10 min cold at 24 threads; KiCad's libraries are their own
                                       # stage, so a core-harness change rebuilds only the harness
bash scripts/deploy-test.sh sharedcopper:dev   # container + two browsers: upload, edit, DRC,
                                       # KiCad 10 download, restart and SIGKILL recovery, kicad-cli 10
```

Run the server yourself (Node 22+, after `scripts/app-assets.sh` or with `--core`/`--fonts`):
`cd server && bun install && node src/main.ts --core <dir with kicad-web-core.mjs> --fonts <dir>
--app ../app/dist --doc demo=<board.kicad_pcb> [--journal <dir> [--resume]]`, then open
`http://127.0.0.1:8080/?doc=demo&name=Alice` in two browsers.

Determinism investigation helpers (each says what it does at the top): `compare/fill-trace.sh`
(per-stage zone fill fingerprints, native vs wasm), `compare/libm-test.sh` and
`native/musl-math.sh` (Emscripten's libm preloaded into the native build),
`compare/perturb-test.sh`, `compare/drc-repeat.sh`, `compare/drc-bin-test.sh`,
`compare/fill-geometry.py`, `compare/classify-diff.py`, `compare/drc-diff.py`.
Fonts: `scripts/fonts.sh` (the pinned font set every side uses).

Every step is safe to re-run. `build-deps-wasm.sh` skips dependencies whose recipe hasn't
changed (stamps in `build/wasm/stamps/`); `FORCE=1 bash scripts/build-deps-wasm.sh cairo`
rebuilds one. `KEEP_GOING=1` makes the KiCad build collect all errors (`ninja -k 0`).
Logs land in `build/logs/` (`dep-<name>.log`, `kicad-<action>.log`) and wall times in
`build/logs/timings.log`.

## Pieces

| Path | What |
|---|---|
| `kicad.lock` | Upstream KiCad commit our patches apply to |
| `scripts/fetch-kicad.sh` | Fetches that commit into `build/src/kicad`, applies `patches/kicad/*.patch` on branch `web` (no-op when already applied) |
| `patches/kicad/` | Our KiCad patch series (GPL, `git format-patch` files) |
| `scripts/export-kicad-patches.sh` | Regenerates the series from a checkout's `web` branch (we edit in `upstream/kicad`) |
| `docker/emsdk.Dockerfile` | emsdk 6.0.13 image (by digest) + autotools, meson, ninja, ccache, glslang |
| `docker/native.Dockerfile` | Ubuntu 24.04 (by digest) with KiCad's build deps, for the native oracle |
| `scripts/wasm/versions.sh` | Dependency versions, URLs and sha256 pins |
| `scripts/wasm/flags.sh` | The one flag set every wasm object is built with |
| `scripts/wasm/deps.sh` | Dependency recipes (runs inside the emsdk image) |
| `scripts/wasm/kicad.sh` | KiCad CMake configure/build (runs inside the emsdk image) |
| `web/cmake/` | Find-module overrides for libraries the web core doesn't have (OCC, ngspice, Fontconfig) |
| `web/include/` | Stub headers those overrides point at |
| `web/kiplatform/` | Browser/Node implementation of KiCad's kiplatform layer (GPL, KiCad-derived) |
| `web/stubs/` | C stand-ins for libcurl, libgit2, nng, GLU and the Fontconfig calls nanosvg makes (built into the sysroot), and `pcbnew_headless_stubs.cpp` / `eeschema_headless_stubs.cpp` for editor-only symbols (and the simulator, which needs ngspice) |
| `app/` | The web app: Vite + TypeScript, core in a module Worker (`src/core.worker.ts`), UI protocol (`src/protocol.ts`), collaboration client (`src/collab/`), headless tests (`test/run.mjs`, `test/collab.mjs`) |
| `server/` | Document server (TypeScript on Node 22+, Bun for packages): sessions, ops, presence, jobs |
| `core-harness/src/collab.cpp` | Ops captured from / applied through BOARD_COMMIT, edits for the UI tools, fidelity report |
| `core-harness/src/sch_collab.cpp` | The same for a schematic (SCH_COMMIT, protobuf or s-expression states), the hierarchy's save, the KiCad 10 export; `sch_selection.cpp`: eeschema's selection, move and edit tools one event per call; `sch_drawing.cpp`: its drawing tools; `sch_edit_script.cpp`: the three-copy edit script |
| `core-harness/src/project_sync.cpp`, `sch_netlist.cpp` | Update PCB from Schematic / Update Schematic from PCB (the board's side and the schematic's); `project_sync_script.cpp`: the three-copy script (`core-harness project sync`); `project_libs.h`: the netlist and library lookup they share with Assign Footprints |
| `core-harness/src/cvpcb.cpp` | Assign Footprints: CvPcb's symbol list, filtered footprint list and Apply; `FootprintInfoRows()` (`core-harness fplib info`, `server/scripts/fp-info.mjs`) |
| `core-harness/src/sch_fields_table.cpp` | The Symbol Fields Table (the dialog's model, its actions, Apply), BOM export (the Export tab's, kicad-cli's jobs), the project's BOM presets; `sch_project_items.h`: the `.kicad_pro` pieces that are document items |
| `core-harness/src/sch_symbol_edits.cpp` | Change Symbols / Update Symbols from Library, a pin's alternate function, design variants, the `variants` project item |
| `core-harness/src/sch_setup.cpp` | Schematic Setup's pages as project items (KiCad's `PARAM` objects for their state), their per-value merge, what the save writes; net chains and embedded files |
| `core-harness/src/sch_exports.cpp` | kicad-cli's plot and netlist jobs on a loaded schematic (the server's exports) |
| `core-harness/src/sch_find.cpp` | Find / Find and Replace (KiCad's matching), the net navigator's data, sheet rename and page number |
| `core-harness/src/project_pieces.cpp` | the project file's pieces the schematic and the board share (net settings, text variables), KiCad's `PARAM` helpers |
| `core-harness/src/sch_decoupling.cpp`, `decoupling_common.cpp` | Decoupling links on the schematic (the overlay item, the links list); what the board's links (`decoupling.cpp`) and the schematic's share: the claim parser, ground names, capacitance, the dashes |
| `server/src/model.ts` | What a collaborative document is to the session: a board or a project's schematic (load, save, apply) |
| `docker/playwright.Dockerfile`, `docker/naga.Dockerfile` | Headless browsers for tests; naga for the WGSL spike |
| `core-harness/` | The headless program: `core-harness` CLI (native, and wasm under Node) and `kicad-web-core.mjs` (Embind API, including the board viewer in `src/viewer.cpp`, schematics in `src/schematic.cpp`, the schematic viewer in `src/sch_viewer.cpp`, and the canvases both viewers draw on in `src/buffer_gal.cpp` and `src/gpu_canvas.cpp`); `test/` has the Node smoke tests (`embind-smoke.mjs`, `sch-embind-smoke.mjs`, `viewer-smoke.mjs`, `sch-viewer-smoke.mjs`) and size report |
| `server/src/projects.ts` | KiCad projects: upload (zip or folder), the sheet list, files, download as a zip; the board is a board document |
| `app/src/schematic/` | The project page's schematic canvas, Sheets panel and cross-probing |
| `scripts/native/`, `scripts/build-native.sh` | Native oracle (`kicad-cli`) and native harness builds in the Ubuntu image |
| `scripts/compare/` | Oracle vs native vs wasm comparison, summary, diff classifiers |

## Editing the KiCad patches

```bash
cd upstream/kicad            # local clone at the kicad.lock commit, branch `web`
# edit, then commit (one logical change per commit, clear message)
cd ../.. && bash scripts/export-kicad-patches.sh
```

The next build run re-applies the series automatically.
