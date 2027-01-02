# Building the KiCad core for WebAssembly

Design and rationale: [m0-recipe.md](m0-recipe.md). Progress and findings:
[plans/prototype.md](../../plans/prototype.md).

Everything runs in Docker on a Linux build host (we use `sentinel` through `rbuild`). Nothing needs to be installed on
the host besides Docker, git, bash, and curl. All outputs go to git-ignored `build/` and `.cache/` directories in the
checkout; only the compiler cache is shared between checkouts (below).

## Contents

- [Core build](#core-build)
  - [Native oracle and M0 comparison](#native-oracle-and-m0-comparison)
  - [Headless wx, link debugging, and split modules](#headless-wx-link-debugging-and-split-modules)
- [Local development and service image](#local-development-and-service-image)
  - [Web app and fonts](#web-app-and-fonts)
  - [Document server](#document-server)
  - [Service image and KiCad 10.0 export checks](#service-image-and-kicad-100-export-checks)
- [Test suites by area](#test-suites-by-area)
  - [Board viewer and WebGPU (M1, M3)](#board-viewer-and-webgpu-m1-m3)
  - [Collaborative board editing (M2, M4-M6)](#collaborative-board-editing-m2-m4-m6)
  - [Schematics and project sync (M7-M10)](#schematics-and-project-sync-m7-m10)
  - [History, imports, git, and hosting (B1, B3a, B3b)](#history-imports-git-and-hosting-b1-b3a-b3b)
  - [Determinism investigation helpers](#determinism-investigation-helpers)
- [Pieces](#pieces)
- [Editing the KiCad patches](#editing-the-kicad-patches)

## Core build

Run commands from the repo root on the build host (prefix each with `rbuild --` from Windows):

```bash
bash scripts/docker-images.sh        # build/reuse the pinned toolchain images (emsdk, native)
bash scripts/build-deps-wasm.sh      # wasm32 dependencies into build/wasm/sysroot
bash scripts/build-kicad-wasm.sh configure
bash scripts/build-kicad-wasm.sh build [target...]   # e.g. kimath core kicommon pcbcommon
```

Every step is safe to re-run:

- `build-deps-wasm.sh` skips dependencies whose recipe has not changed (stamps live in `build/wasm/stamps/`). To
  rebuild one dependency, run `FORCE=1 bash scripts/build-deps-wasm.sh cairo`.
- Set `KEEP_GOING=1` to make the KiCad build collect all errors (`ninja -k 0`).
- Build logs land in `build/logs/` (`dep-<name>.log`, `kicad-<action>.log`), and wall times go to
  `build/logs/timings.log`.
- To pull a prebuilt wasm core from the image's `core` stage in a checkout without its own KiCad build (only
  `core-harness/` rebuilds), run `bash scripts/core-image.sh` (outputs to `build/wasm/kicad/extra/core-harness`;
  `WITH_CLI=1` also builds the command-line harness the comparisons run, `core-harness.js`). It records which image
  that core came from (`build/wasm/core-image`), and the gate's `image` step builds the service image on that core.
- **Old images.** The scripts remove the images later builds won't use (`scripts/images.sh`): the gate keeps one service
  image per checkout, and `core-image.sh` keeps the current core and toolchain images plus one older of each. The
  layers stay in BuildKit's cache, which the host limits. Remove an image you build by hand when you're done with it.
- **Compiler cache.** The builds that run in our images (`in_image`: the native harness and oracles, the wasm build
  above) share one ccache per host, outside any checkout: `~/.cache/sharedcopper/ccache` (`$XDG_CACHE_HOME`;
  `SHAREDCOPPER_SHARED_CACHE` moves it), capped at 20 GB, so a fresh checkout compiles warm. `CCACHE_BASEDIR` and
  `-ffile-prefix-map` keep the checkout's path out of the cache keys and the objects. The Dockerfile's KiCad stages
  use a BuildKit cache mount (`id=sharedcopper-ccache-wasm`, 6 GB), which CI keeps in its Actions cache.
- **Shared oracles.** `scripts/build-native.sh oracle` (and `oracle-det`, `oracle-clipper`) builds each kicad-cli once
  per host, into `~/.cache/sharedcopper/oracle/<variant>-<key>` (the key hashes the KiCad series, the recipe and the
  native image), and links it into the checkout as `build/native/[<variant>-]oracle-install`. A checkout that needs
  one another is building waits for it; installs unused for 30 days are removed.

### Native oracle and M0 comparison

Native builds and comparison against `kicad-cli` (results: [m0-results.md](m0-results.md)):

```bash
bash scripts/build-native.sh oracle    # kicad-cli from the pristine pinned commit (~23 min cold, once per host)
bash scripts/build-native.sh harness   # core-harness, native, from the patched tree
bash scripts/compare/m0-suite.sh       # oracle vs native vs wasm on 10 boards, sizes, Embind test
bash scripts/compare/run.sh demos/video/video.kicad_pcb   # one board
bash scripts/browser-test.sh           # headless Chromium + Firefox, core in a Web Worker
bash scripts/wasm/size-report.sh       # (in the emsdk image) wasm-opt passes + size breakdown
bash scripts/build-native.sh oracle-clipper   # kicad-cli with only the Clipper2 fix (0020)
```

### Headless wx, link debugging, and split modules

- **Gutting wx GUI** ([core-size.md](../../plans/core-size.md)): The web core never opens a window, so it links wx
  with its GUI gutted. Configuring (`web/cmake/FindwxWidgets.cmake`) copies wx's GUI archives with the functions of the
  objects listed in `web/wx-headless/members.txt` replaced by `unreachable` (`web/wx-headless/gut.py`), letting the
  linker drop everything only they used. A call to a gutted function traps. When a trap's stack names an unexpected
  function (because `wasm-opt` merges identical stubs), rebuild with distinct stubs:

  ```bash
  DOCKER_EXTRA_ARGS="-e GUT_DISTINCT=1" bash scripts/build-kicad-wasm.sh build kicad-web-core
  ```

  Then keep what headless code needs with a `keep` line in `members.txt`. The native harness links GTK wx unchanged.
- **Link debugging**: `scripts/wasm/why-extract.sh` (in the emsdk image) and `scripts/wasm/why-chain.py` show which
  reference pulled an archive member into the wasm link. `scripts/wasm/why-live.sh` (in the emsdk image) shows why a
  function stayed in it (`--why <regex>` chains from a root), what references wx (`--entries`), and what a cut would
  save (`--cut`, `--cut-obj`).
- **Board-only core** ([first-load.md](../../plans/first-load.md)): A board alone needs no schematic.
  `kicad-web-board.mjs` is the core without eeschema, linked from the same objects with
  `core-harness/src/board_faces.cpp` in place of the full core's faces and without `src/embind_sch.cpp` (the
  schematic's Embind calls). The page loads it for a standalone board page, `/view`, and `?board=`; projects and their
  boards load `kicad-web-core.mjs`, and `?core=full` forces the full core (used by the schematic tests' pages). The
  build fails if its link takes anything of eeschema (`core-harness/no-eeschema.cmake`, from the link's
  `kicad-web-board.why-extract.txt`). Building `kicad-web-core` builds it too.
- **Other-tool importer module** ([core-size.md](../../plans/core-size.md)): KiCad's importers for Altium, Eagle, PADS,
  Allegro, CADSTAR, EasyEDA, and other formats, schematics and boards (`kicad-cli`'s `sch import` and `pcb import` jobs,
  KiCad patches 0085, 0086, and 0168 to 0170) build as a separate module (`kicad-web-import.mjs`) that the main core
  does not carry. `core-harness/src/import_sources.cpp` finds the designs among the files given, and
  `core-harness/src/import_project.cpp` converts one into a KiCad project. The list page runs it in its own Worker ("In this browser",
  `app/src/convert.worker.ts`), and the server runs it in a worker thread per file (`server/src/convert.ts`,
  `POST /api/convert`). Building `kicad-web-core` builds it too.

  ```bash
  bash scripts/convert/suite.sh          # KiCad's own importer test files: kicad-cli `pcb import` (oracle), the native
                                         # and wasm harness (`core-harness import`) and the module, byte for byte (same
                                         # UUID seed) and against kicad-cli in canonical form; whole projects open in
                                         # the core with their parts linked -> build/convert/
  bash scripts/convert-test.sh           # headless Chromium: both ways from the list page, their boards the same,
                                         # a refused file, the module only fetched to convert, phone width
  ```

- **3D models module** (M13's foundation, [pcb-iso-renders.md](../../plans/pcb-iso-renders.md)): KiCad's model loaders
  and OCCT (`scripts/wasm/deps.sh`, built without `OCC_CONVERT_SIGNALS`) are a separate module (`kicad-web-models.mjs`,
  `core-harness/src/models_embind.cpp`) that turns a STEP, IGES, or VRML file into KiCad's `.3dc` scene. The core reads
  scenes (`core-harness/src/model_scenes.h`) and renders with KiCad's raytracer (`pcb render`). Building
  `kicad-web-core` builds it too. `scripts/pcb-render-test.sh` renders the ESP-XB2 head board with it.

## Local development and service image

### Web app and fonts

For local development of the web app (`app/`, Vite + TypeScript, Bun): run `scripts/app-assets.sh` where the core was
built (or copy `kicad-web-core.mjs/.wasm` into `app/public/core/`), then run:

```bash
cd app && bun install && bun run dev
```

Open `/?board=<url of a .kicad_pcb>` or drop a board onto the page. The dev server sends the COOP/COEP headers the
core's threads require.

**Fonts**: `scripts/fonts.sh` manages the pinned font set used by every side. A page's core receives only the pinned
fonts' index (`/fonts/index.tsv`: generated by the server's core's `fontIndex()`, or `server/scripts/font-index.mjs`
without the server) and fetches a font file the first time text uses it (`app/src/fonts.ts`,
`web/font/fontconfig_web.cpp`). The server's cores read every font from disk.

### Document server

Run the document server directly (Node 22+, after `scripts/app-assets.sh` or with `--core`/`--fonts`):

```bash
cd server && bun install && node src/main.ts --core <dir with kicad-web-core.mjs> --fonts <dir> \
  --app ../app/dist --doc demo=<board.kicad_pcb> [--journal <dir> [--resume]]
```

Then open `http://127.0.0.1:8080/?doc=demo&name=Alice` in two browsers.

### Service image and KiCad 10.0 export checks

The service image packages everything in one multi-stage `Dockerfile` (CI builds it; see [../deploy.md](../deploy.md)):

```bash
docker build -t sharedcopper:dev .     # ~10 min cold at 24 threads; KiCad's libraries are their own
                                       # stage, so a core-harness change rebuilds only the harness
bash scripts/deploy-test.sh sharedcopper:dev   # container + two browsers: upload, edit, DRC,
                                       # KiCad 10 download, restart and SIGKILL recovery, kicad-cli 10
```

The image builds without the apt snapshots or the pinned downloads' upstream hosts. Every sha256-pinned download (fonts, footprint and symbol libraries,
Freerouting, the dependency tarballs: `bash scripts/inputs/list.sh`) is fetched by `scripts/inputs/fetch.sh` from our
mirror first, one OCI artifact in the image's own public package (`ghcr.io/sharedcopper/sharedcopper:inputs-<hash>`,
pushed by CI with `scripts/inputs/mirror.sh`), and from its upstream URL only when the mirror lacks it. The stages that
installed apt packages build `FROM` base images in the same package (`docker/base/*.Dockerfile`, tagged by the hash of
their Dockerfile, pushed by CI with `bash scripts/bases.sh push` only when missing; `bash scripts/bases.sh build` makes
them locally). A changed base Dockerfile means a new tag in the `Dockerfile`'s `FROM` (`bash scripts/bases.sh check`
says which). The `toolchain` base is also the build host's emsdk image (`docker/emsdk.Dockerfile` builds `FROM` it).
Still fetched from others' hosts: KiCad's source (GitLab), wxWidgets (GitHub), the Node and Bun base images (Docker
Hub), and the web app's npm packages (ISSUES.md).

Export for KiCad 10.0 (KiCad's "Export for Older KiCad Version", Embind `exportOlder`), checked against a real KiCad
10.0.8 `kicad-cli` (`docker/kicad10.Dockerfile`, the official image by digest):

```bash
node core-harness/test/export-older.mjs build/wasm/kicad/extra/core-harness <v10 board> build/v10/x --move C14
bash scripts/compare/v10-check.sh --original <v10 board> build/v10/x/older.kicad_pcb
                                       # KiCad 10 loads + re-saves it, runs DRC; diff vs the original
```

## Test suites by area

### Board viewer and WebGPU (M1, M3)

Browser viewer (M1, results: [m1-results.md](m1-results.md)):

```bash
bash scripts/compare/plot-refs.sh      # kicad-cli PNG plots of 4 layers per board (DPI=200)
bash scripts/app-test.sh               # build app/, open every board in headless Chromium: layer
                                       # diffs vs kicad-cli, real click -> net highlight, timings
bash scripts/app-assets.sh             # copy the core + fonts (+ their index.tsv) into app/public for `bun run dev`
```

WebGPU renderer (M3, KiCad's GPU canvas; results: [m3-results.md](m3-results.md), design:
[webgpu-rhi.md](../design/webgpu-rhi.md)): builds with the rest of the core. The emsdk image carries naga (the build
translates the RHI shaders to WGSL) and Emscripten's WebGPU bindings as a local port.

```bash
RENDERER=webgpu VS=$PWD/build/viewer/browser bash scripts/app-test.sh   # GPU canvas vs kicad-cli and vs Cairo
python3 -I scripts/compare/m3-summary.py build/viewer/browser build/viewer/browser-webgpu
RENDERER=webgpu bash scripts/collab-test.sh                              # M2 test on WebGPU
ALLOW_FALLBACK=1 BROWSER=firefox RENDERER=webgpu OUT_SUFFIX=-ff bash scripts/app-test.sh pic_programmer
ALLOW_FALLBACK=1 DOCKER_EXTRA_ARGS="-e LOSE_GPU_AT=3" RENDERER=webgpu OUT_SUFFIX=-loss bash scripts/app-test.sh pic_programmer
bash scripts/webgpu/present-probe.sh   # can the headless browser present WebGPU canvases (and with which flags)
```

Spike tools from before the device existed: `scripts/webgpu/wgsl-spike.sh`, `wgsl-split-spike.sh`, `wgsl-browser.mjs`
(compile the WGSL in headless Chromium), and `probe.sh` (WebGPU in the test browser).

### Collaborative board editing (M2, M4-M6)

**Live collaboration** (M2, results: [m2-results.md](m2-results.md), design:
[collab-protocol.md](../design/collab-protocol.md)):

```bash
bash scripts/collab/smoke.sh           # core-level: 3 copies of a board as server + 2 clients, all op
                                       # kinds and conflicts, saves compared; protobuf round-trip
                                       # fidelity report on the corpus
bash scripts/collab/groups-smoke.sh    # core-level: groups and tuning patterns (CM5_MINIMA_3, vme-wren) as ops:
                                       # a member deleted, the whole deleted, both undone; the board as loaded
bash scripts/collab/tuning-smoke.sh    # core-level: the length tuning tools (single, diff pair, skew) on vme-wren:
                                       # picked, tuned to a target, committed, a target set in the properties
                                       # regenerates it; shared with the server and a peer, undone
bash scripts/collab-test.sh            # server + two headless Chromium clients: demo, conflicts,
                                       # convergence, latency, kicad-cli re-save of the final board
```

**Layout tools** (M4, results: [m4-results.md](m4-results.md)):

```bash
bash scripts/router/smoke.sh           # core-level: KiCad's router on the ESP-XB2 head test copy, routes,
                                       # via, shove, cancel, Attempt Finish (F), Route From Other End (Ctrl+E),
                                       # Route Selected (Shift+X, Esc) and Attempt Finish Selected (Shift+F),
                                       # drag 45°, a footprint dragged with its tracks (D), a differential
                                       # pair; a project-file op (net class, presets) routed on
                                       # at once; 3 copies converge; router timings
bash scripts/zones/edits.sh            # M11 b: zone priorities, merging, corners and holes, every setting, thieving
                                       # and placement areas on three copies, native == wasm, kicad-cli's save
bash scripts/zone-manager-test.sh cairo webgpu   # M11 b in two browsers: the Zone Manager, zone properties, corners
bash scripts/zones/smoke.sh            # core-level: draw a zone, settings, corners, fills, a fill job, automatic
                                       # refill of the zones an edit leaves stale, zone cutouts (a hole, a
                                       # split), a rule area and its keepouts, a fill that changes a via's
                                       # flashing (patches 0117-0118: in the group, undone); converge
bash scripts/basics/smoke.sh           # core-level: rotate, flip, box selection, copy/paste (KiCad's format),
                                       # a paste that follows the pointer (Esc; the drop as one add)
bash scripts/fplib/fetch.sh            # KiCad's footprint libraries (fplib.lock) bundled for the server:
                                       # build/fplib/<version>/ (index.json, libs/<Library>.json)
bash scripts/layout-test.sh            # server + two headless Chromium clients: the layout tools by mouse
                                       # and keyboard, convergence, then the KiCad 10.0.8 round trip
                                       # (RENDERER=webgpu: both clients on the GPU canvas)
bash scripts/router/fiber-spike.sh     # approach (a) measured: Emscripten fibers + Asyncify on the core
```

**Selection, zoom, and GPU parity** (M5, results: [m5-results.md](m5-results.md)):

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

**Placement tools and per-user view state** (M6, results: [m6-results.md](m6-results.md)): pcbnew's Align/Distribute,
Move Exactly, Position Relative To, and Create Array on KiCad's code (patches 0034, 0035):

```bash
bash scripts/placement/smoke.sh        # core level: native vs wasm on scripted placement steps (XB2 head,
                                       # vme-wren), every result recomputed from pcbnew's rules
bash scripts/placement-test.sh         # server + two headless Chromium clients: menus, keys, dialogs and
                                       # touch at phone width; convergence, one-step undo, KiCad 10.0.8 round trip
bash scripts/viewstate-test.sh         # each user's view of a board: back after a reload, nobody else's,
                                       # nothing over /collab, works without storage
```

**In-app feedback** ([plan](../../plans/app-feedback.md)): the Send feedback dialog, screenshots with highlight and
black-out boxes, pointing at board items and controls, the admin Feedback page, and the copy for the developers:

```bash
bash scripts/feedback-test.sh          # server unit tests, then server + headless Chromium: the dialog, a marked-up
                                       # screenshot, picks on the board, the admin page, and the upstream copy
                                       # received by a mock (build/feedback/)
```

**AI assistant** ([plan](../../plans/ai-allowance.md)): the `AI` setting, prices, the allowance and the pool, the
answer loop, the Anthropic backend, and the routes, with a scripted backend and a stand-in API (no paid calls):

```bash
cd server && node --test test/ai-test.ts test/quotas-test.ts
```

**Library tables** ([plan](../../plans/library-tables.md)): the project's, its organization's (M12 f), and each user's own
(M12 a; KiCad patch 0142):
which library a nickname means, with KiCad's precedence (`core-harness/src/lib_tables.h`), and the Manage Symbol
Libraries and Manage Footprint Libraries dialogs:

```bash
bash scripts/library-tables/smoke.sh   # tables written and read back, KiCad's demos' tables, precedence, what is
                                       # refused (native == wasm), and the pristine kicad-cli finding the same library
                                       # for every nickname -> build/library-tables/summary.txt
bash scripts/library-tables-test.sh cairo webgpu   # server unit tests, then two browsers: libraries added to the
                                       # project and to one user's own, two people editing one table, a viewer, phone
                                       # width, and the KiCad 10.0.8 round trip
bash scripts/org-libraries-test.sh cairo webgpu   # app/test/org-libraries.mjs: an organization's libraries, for its
                                       # editor, a viewer, and someone outside it
```

**Symbol editor** ([plan](../../plans/symbol-editor.md)): a symbol library as a live document (M12 b; KiCad patches
0143–0147), in the core (`core-harness/src/sym_library.h`, `sym_tools.h`, `sym_pin_table.h`), the server
(`server/src/library-docs.ts`), and its page (`app/src/library/`):

```bash
bash scripts/library-editor/smoke.sh   # two clients and the server edit 12 libraries, whole symbols and pins, with the
                                       # tools and the pin table (native == wasm); the pinned
                                       # kicad-cli and KiCad 10.0.8 read each one and write the same files
                                       # -> build/library-editor/summary.txt
bash scripts/library-editor-test.sh cairo webgpu   # server unit tests, then two browsers: edits, undo, the project's
                                       # file, an upload, git, the server killed before a write-out, history, a viewer,
                                       # KiCad's own libraries, and phone width
```

**Footprint editor** ([plan](../../plans/footprint-editor.md)): a footprint library as a live document (M12 c; KiCad
patch 0153), in the core (`core-harness/src/fp_library.h`), and on the symbol editor's server code and page
(`app/src/library/footprint-page.ts`):

```bash
bash scripts/library-editor/smoke.sh footprints   # as the symbol editor's, with 17 footprint libraries
                                       # -> build/footprint-editor/summary.txt
bash scripts/footprint-editor-test.sh cairo webgpu   # two browsers: as the symbol editor's (they share
                                       # app/test/library-harness.mjs), and files nobody changed keep every byte
```

**Between a design and its libraries** (M12 d): the footprint chooser (`app/src/collab/footprint-chooser.ts`) from the
board, a symbol's fields, and the symbol editor, and a placed part opened in its library's editor:

```bash
bash scripts/library-loop-test.sh cairo webgpu   # app/test/library-loop.mjs, on the library editors' harness
```

**Design blocks** (M12 e): a selection, a sheet or a board saved as a block (`core-harness/src/sch_design_blocks.h`,
`pcb_design_blocks.h`), and placed as items, as a group or as a sheet (`app/src/collab/design-block-dialogs.ts`). A
linked group on the board takes the block's layout by hand or in Update PCB (`ApplyBlockLayout()`, patch 0162):

```bash
bash scripts/design-blocks/smoke.sh    # core-level: made, drawn and placed on a sheet and a board, shared through a
                                       # server copy -> build/design-blocks/log.txt
bash scripts/design-blocks-test.sh cairo webgpu   # app/test/design-blocks.mjs, on the library editors' harness
```

**Placement links** ([plan](../../plans/b10-placement-links.md), [decoupling](../../plans/decoupling-links.md)): the
"Decouples" field drawn as a line from each bypass capacitor to its part's pin, and the "Near" field from any other part
(`core-harness/src/decoupling.h`), the schematic suggester (`app/src/collab/schematic.ts`, `decoupling.ts`), and the
netlist one (`near.ts`):

```bash
cd app && bun run test                 # schematic reader and suggester (unit, no core needed)
bash scripts/decoupling-test.sh        # the unit tests, then server + two headless Chromium clients on KiCad's
                                       # coldfire demo: suggest from its schematics, links drawn and toggled,
                                       # following a drag, the inspector's field, convergence, one-step undo
```

**Change Footprints**: pcbnew's Edit > Change Footprints on KiCad's own exchange code (patch 0031;
`sharedcopper.edit.v1.ExchangeFootprints`), and the Node CLI that applies it to a live board as a collaborator (hosting the
app's session and core Worker code in Node):

```bash
bash scripts/exchange-test.sh          # server + two headless Chromium clients + the CLI: one op group,
                                       # convergence, one-step undo, Update Footprint, KiCad 10.0.8 round trip
bash scripts/exchange/scratch-check.sh <image> <board> <changes.json>
                                       # rehearsal on a scratch board in a given server image: the CLI,
                                       # the native harness on the same board, KiCad 10.0.8 re-save + DRC
node scripts/exchange/exchange-footprints.ts --board https://host/<org>/<repo> --core <dir> --changes c.json \
  [--expect-seq N] [--dry-run] [--options '{"resetTextLayers": false}'] [--out <dir>]
                                       # Node 22.15+; prints the new seq; exit 0 only if every check holds
```

**ECAD-MCAD sync** ([plans/mcad-sync.md](../../plans/mcad-sync.md)): the board side (`core-harness/src/mcad.h`) and the
exchange and IDX format (`server/src/mcad/`):

```bash
bash scripts/mcad/test.sh              # per KiCad demo: MCAD changes on three copies converge, native ==
                                       # wasm export; the IDX format on the spec's samples and round trips
                                       # (scripts/mcad/fetch-idx.sh); the exchange at the store level
```

### Schematics and project sync (M7-M10)

**Schematic engine** (M7, results: [m7-results.md](m7-results.md); KiCad patches 0036–0041): schematic load/save,
connectivity, ERC, and netlist export on `kicad-cli`'s own code paths, in the same `.wasm` and native harness as
pcbnew's. Harness commands: `core-harness sch load|save|erc|netlist|nets <root.kicad_sch> ...` (see
`core-harness/src/cli_main.cpp`). Embind API: `schLoad(files, root)`, `schSave`, `schErc`, `schNetlist`, `schNets`,
`schStats`, and `schFree` (see `core-harness/src/embind.cpp`). Symbols come from each schematic's embedded
`lib_symbols`, so no symbol library is needed.

```bash
bash scripts/compare/sch-suite.sh      # oracle vs native vs wasm on 21 schematics (KiCad demos'
                                       # hierarchies + qa/data/eeschema): every sheet file re-saved,
                                       # ERC JSON, KiCad netlist, nets; the Embind API; sizes
                                       # -> build/compare-sch/summary.txt
bash scripts/compare/sch-suite.sh demos/video/video.kicad_sch     # one schematic (its root sheet)
bash scripts/compare/sch-oracle-probe.sh demos/video/video.kicad_sch   # kicad-cli's outputs only
```

**Schematic viewer and projects** (M8, results: [m8-results.md](m8-results.md); KiCad patch 0045): eeschema's
`SCH_VIEW` + `SCH_PAINTER` draw a project's sheets on the same two canvases as the board
(`core-harness/src/sch_viewer.h`), next to the board on the project page (`/<org>/<repo>`), with sheet navigation and
cross-probing:

```bash
bash scripts/compare/sch-plot-refs.sh  # per sheet of the 21 schematics: kicad-cli `sch export png` (with and
                                       # without the drawing sheet) and the core's viewer under Node
                                       # (core-harness/test/sch-viewer-smoke.mjs) -> build/viewer/sch/
bash scripts/sch-view-test.sh          # every sheet drawn by the app's Cairo and WebGPU canvases vs kicad-cli,
                                       # per colour class, and WebGPU vs Cairo -> build/viewer/sch-summary.md
bash scripts/loading-test.sh           # the loading screen over a slowed connection: details, picture, progress bar
bash scripts/project-test.sh           # server + headless Chromium, Cairo and WebGPU: project upload (zip and
                                       # folder), sheets, navigation, cross-probing, view state, phone, download,
                                       # deleting boards and projects from the list and the editor's menu
                                       # (inline confirm, open pages, trash, restart)
bash scripts/compare/m8-all.sh         # the M8 tests and every suite before them, then the image + deploy test
                                       # (detached: setsid nohup; build/logs/m8-all.status)
```

**Collaborative schematic editing** (M9, results: [m9-results.md](m9-results.md); design: the "Schematics" section of
[collab-protocol.md](../design/collab-protocol.md); KiCad patches 0046–0056): a project's sheet hierarchy is one
collaborative document. Edits are ops captured from eeschema's own `SCH_COMMIT` (`core-harness/src/sch_collab.h`),
driven by eeschema's selection, move, and edit tools one UI event per call (`core-harness/src/sch_selection.h`) and its
drawing tools (wires, buses, labels, junctions, no-connect flags, bus entries, and text:
`core-harness/src/sch_drawing.h`). Symbols come from the pinned libraries through the core
(`core-harness/src/sch_symbols.h`: KiCad's s-expression library plugin on a `.kicad_symdir` written by the Worker,
eeschema's SVG plot for the chooser's preview) and are placed with eeschema's `PlaceSymbol()` steps (patch 0053). The
Properties panel uses KiCad's property system (`core-harness/src/sch_properties.h`), copy/cut/paste/duplicate use
eeschema's paste code without its frame (`core-harness/src/sch_clipboard.h`, patch 0055), annotation and Sync Sheet
Pins live in `core-harness/src/sch_hierarchy.h` (patch 0054), hierarchical sheets use the drawing tools' "sheet" tool
(patch 0056), and ERC with its markers and exclusions lives in `core-harness/src/sch_erc.h` (eeschema's `ERC_TESTER`,
also run as the server's `erc` job).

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

**Schematic ↔ board sync** (M10, results: [m10-results.md](m10-results.md); KiCad patches 0057–0063, 0111): pcbnew's Update
PCB from Schematic (`BOARD_NETLIST_UPDATER` on eeschema's netlist) and eeschema's Update Schematic from PCB
(`BACK_ANNOTATE` on the board's netlist) without their frames (`core-harness/src/project_sync.h`, `sch_netlist.h`),
each update one op group:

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
bash scripts/compare/m10-all.sh $(python3 scripts/compare/gate-steps.py)   # the tiered gate: the steps this
                                       # branch's changes need (scripts/compare/gate-map.txt; --explain says why)
```

**Tiered gate** (plans/parity.md "Gate"): `scripts/compare/gate-steps.py` reads what changed since the merge base with
`origin/master` (`--base`), committed or not, and prints the `m10-all.sh` steps to run: every smoke, `jobs`, `app`,
`image` and `deploy`, plus what `scripts/compare/gate-map.txt` maps each changed path to. KiCad patches count as the
KiCad files they touch. A path the map doesn't know runs every step. Run it in a worktree with `origin/master` and pass
the list to the gate on the build host. The full `m10-all.sh` still runs at milestone ends and before changes to shared
infrastructure.

**The gate lock** (on a shared build host): `m10-all.sh` takes `~/build/.m10-run.lock` around each step, not for the
whole run, since the browser tests use fixed ports. Runs waiting for a step go first come, first served (a ticket each
in `~/build/.m10-run.queue`), so a short rerun goes ahead at the next step boundary instead of waiting out a full gate;
a step that waits writes `<step> waiting` to the status file. Builds (the native harness, `core-image.sh`) run outside
the lock. Start a gate without holding the lock yourself: a run under a wrapper that does
(`flock ~/build/.m10-run.lock ...`, the old way) keeps that hold for its whole run. The `image` step tags
`sharedcopper:gate-<checkout>` (labelled for the host's image GC), so two runs' `image` and `deploy` don't mix.

**Assign Footprints** (M10 b; KiCad patches 0064–0066): CvPcb's model without its frame (`core-harness/src/cvpcb.h`):
CvPcb's symbol list from eeschema's netlist, KiCad's `FOOTPRINT_FILTER` configured as CvPcb's list box does over a list
of `FOOTPRINT_INFO`s (official libraries from `fp-info.json`, generated by `server/scripts/fp-info.mjs` with the wasm
core at image build; project libraries read in place), and CvPcb's Apply through
`SCH_EDITOR_CONTROL::AssignFootprints()` as one op group:

```bash
bash scripts/cvpcb/smoke.sh            # fp-info.json from the wasm core == `core-harness fplib info` (native) on
                                       # every official footprint; then the project-sync smoke with
                                       # scripts/project-sync/steps-cvpcb.json (lists, filters, assignments,
                                       # undo, Update PCB after), native == wasm -> build/cvpcb/summary.txt
bash scripts/cvpcb-test.sh cairo webgpu   # two browsers: the panel, filters, preview, Apply, undo, phone
                                       # width, and the KiCad 10.0.8 round trip of the sheets (ERC)
bash scripts/project-libs-test.sh      # wasm core in Node, six demos loaded as a page loads them (board, then
                                       # schematic, in their own folders): each project's ${KIPRJMOD}
                                       # footprint libraries are found in its own folder
```

**Symbol Fields Table and BOM export** (M10 c; KiCad patches 0067–0068): eeschema's
`SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL` without its dialog (`core-harness/src/sch_fields_table.h`): the dialog's columns
and BOM presets, edits held in the model until Apply (`ApplyData()` into one capturing commit: one op group), the model
following everyone's ops as the dialog's schematic listener does (0068 moves its two reference helpers next to the
model), the Export tab's `Export()`, and `kicad-cli`'s `sch export bom` and `sch export python-bom` (0067 moves
`JobExportBom()` and `JobExportPythonBom()` out of the jobs handler) for the server's
`GET /api/projects/<id>/export/bom` and `/export/bom-xml`. The project's own BOM presets are a project item of the
document (`sch_project_items.h`, alongside ERC exclusions):

```bash
bash scripts/fields-table/smoke.sh     # the project-sync smoke with scripts/fields-table/steps.json (BOM exports,
                                       # table edits and Apply while another copy's table has edits, undo, the
                                       # view's actions, presets), native == wasm; then the pristine kicad-cli's
                                       # `sch export bom` / `python-bom` on the same inputs -> build/fields-table/
bash scripts/fields-table-test.sh cairo webgpu   # two browsers: the panel, cell edits, Apply, undo, presets,
                                       # the Export tab and the server's export, phone width, KiCad 10.0.8 round trip
```

**Schematic Setup and Project pages** (M10 d, M10 d2; `core-harness/src/sch_setup.h`, no KiCad patch): Formatting,
Annotation, Field Name Templates, Violation Severity, Compare Symbol with Library, and Pin Conflicts Map, each a
project item whose state is KiCad's JSON for the page's parameters (read and set through KiCad's `PARAM` objects), with
ops listing only changed values so concurrent edits to one page merge value by value. M10 d2 added the Project and
Schematic Data pages to both: Net Classes and Text Variables shared with the board (`core-harness/src/project_pieces.h`:
the same change goes to the board's document), Bus Alias Definitions, Net Chains, and Embedded Files (pieces of the
root sheet file). The smoke's oracle also reads the root sheet file and compares `kicad-cli`'s XML netlist (each net's
class and the chains) with ours.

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

**Find and Replace, Net Navigator, and sheet rename/renumber** (M10 e; `core-harness/src/sch_find.h`, KiCad patch 0076
for the navigator's item text):

```bash
bash scripts/sch-find/smoke.sh         # the project-sync smoke with scripts/sch-find/steps.json (Find with each of
                                       # the dialog's options, the net navigator, Replace, Replace All on values and
                                       # references, undo/redo, sheet rename and page number), native == wasm; then
                                       # kicad-cli's XML netlist of the final files has our nets -> build/sch-find/
bash scripts/sch-find-test.sh cairo webgpu    # two browsers: Ctrl+F, F3, the current sheet only, Replace, Replace
                                       # All, references, the net navigator, sheet rename and page number, phone
                                       # width, KiCad 10.0.8 round trip
```

**Schematic plots and netlists** (M10 f; `core-harness/src/sch_exports.h`; KiCad patch 0077 moves `JobExportPlot()` /
`JobExportNetlist()` out of the jobs handler; patches 0078–0080 put plots, DXF handles, PDF bookmarks, and SPICE model
ports in one deterministic order on every build):

```bash
bash scripts/sch-exports/smoke.sh      # two collaborative edits, then every export of scripts/sch-exports/exports.json
                                       # (eight netlist formats; SVG, DXF, PS, PDF, PNG) on the final files by kicad-cli,
                                       # the native and the wasm harness (`core-harness sch export`): native == wasm,
                                       # both == kicad-cli but for drawing order -> build/sch-exports/
bash scripts/sch-exports-test.sh cairo webgpu # two browsers: Plot All / Current Page, SVG zip, netlists, the
                                       # endpoints' refusals, phone width
```

**Symbol edits, swaps, and design variants** (M10 g; KiCad patches 0070–0071; `core-harness/src/sch_symbol_edits.h`):
Change Symbols / Update Symbols from Library use the dialog's logic moved into `CHANGE_SYMBOLS` by patch 0070, drawing
library symbols through the library tables (`lib_tables.h`), the official libraries fetched by the page. Swap, Swap
Pins, Swap Pin Labels, Swap Unit Labels, and Attributes toggles (DNP, exclude from BOM / board / simulation / position
files) are `SCH_EDIT_TOOL`'s own, run without a frame on the caller's commit (patch 0071). A pin's alternate function
uses `SetAltPinFunction()`. Design variants use `SCHEMATIC`'s calls, with the variant list stored as a project item
(`variants`) and the active variant stored per browser. Annotate's Reused Sheets choice is stored in the `annotation`
project item.

```bash
bash scripts/sch-symbols/smoke.sh      # the project-sync smoke with scripts/sch-symbols/steps.json (variants,
                                       # attributes in a variant, swaps, Update / Change Symbols, pin functions,
                                       # Reused Sheets), native == wasm; then the pristine kicad-cli's `sch export
                                       # bom` (--variant) on the final files -> build/sch-symbols/
bash scripts/sch-symbols-test.sh cairo webgpu   # two browsers: the variants panel, the selection's actions,
                                       # Swap and Alt+S, Change / Update Symbols, a pin function, Reused Sheets,
                                       # phone width, KiCad 10.0.8 round trip
```

**Placement links on the schematic** (M10 h, B10; `core-harness/src/sch_decoupling.h`, no KiCad patch): draws the board's
links over the schematic (`SCH_DECOUPLING_VIEW_ITEM` on the viewer's overlay) from the symbols'
`Decouples` and `Near` fields, falling back to the footprints'. A claim without a pin ends where the board's link ends
(`ProjectDecouplingAttach()` hands the schematic the board's resolution through `REFERENCE_DECOUPLING_SOURCE`), or else
at the part's nearest pin on the capacitor's supply net:

```bash
bash scripts/sch-decoupling/smoke.sh   # the project-sync smoke with scripts/project-sync/steps-decoupling.json
                                       # (fields set and cleared, a footprint-only claim, undo, Update PCB),
                                       # every copy lists the same links, native == wasm -> build/sch-decoupling/
bash scripts/sch-decoupling-test.sh cairo webgpu   # two browsers on pic_programmer: the panel, the pick
                                       # tool, undo, a problem's go-to, Update PCB, the overlay switch,
                                       # phone width, and the KiCad 10.0.8 round trip of the sheets (ERC)
```

**Pin planner** ([plan](../../plans/pin-planner.md); `core-harness/src/sch_pins.h`, no KiCad patch): what a chip can do is
in the chip modules (`chips/`), which the page plans with; the core reads a chip's pins and puts a plan onto its symbol:

```bash
bash scripts/pin-planner-test.sh       # the chip modules against their datasheets and the planning (node --test), then
                                       # two browsers on a project with an STM32G431, an RP2040, an STM32G030, an ESP32-S3, and a made-up
                                       # chip that only a module added to the project knows: nets
                                       # found by name, clashes, nets that move, undo, reset pins, others' edits,
                                       # phone width, pins of several pads, memory inside, the pin map of a named version,
                                       # chip modules added, refused, broken in the repository, and removed,
                                       # the router moving signals marked May Move to pins that can do the same job, and the
                                       # plan following (app/test/swap-router.mjs plays the router; with
                                       # SHAREDCOPPER_ROUTER=<program> once more with the real one ->
                                       # build/pin-planner-router-test/), and
                                       # the KiCad 10.0.8 round trip
                                       # -> build/pin-planner-test/
```

**Website screenshots**: two signed-in pages ("Alex" and "Riley") staged on pic_programmer, 1680×1050 at 2×, every
frame checked for toasts, banners, and private names. The uploaded copy's `.kicad_pro` sets `lib_footprint_issues` and
`lib_footprint_mismatch` to ignore (the server's DRC has no global footprint table); the demo itself is unchanged:

```bash
bash scripts/site-shots-test.sh webgpu   # hero (live routing), Update PCB (Split), a history compare,
                                         # Fabrication Outputs, each light and dark -> build/site-shots/<renderer>/
bash scripts/site-shots-test.sh clips    # looping clips of the hero, Update PCB (Split), and the compare, light and
                                         # dark: frames at 2x, encoded on the host's NVIDIA GPU (av1_nvenc,
                                         # h264_nvenc; none, no clips) -> build/site-clips/out/

# One picture per feature (3D, simulator, Gerber viewer, editors, checks, agents, and so on), and two looping demos,
# from the published image of a commit: no build -> build/site-features/out/
REVISION=<commit> bash scripts/site-features-test.sh [scene...]
REVISION=<commit> bash scripts/site-features-test.sh clips
```

### History, imports, git, and hosting (B1, B3a, B3b)

**History** (B1, results: [b1-results.md](b1-results.md); design: "History" in
[collab-protocol.md](../design/collab-protocol.md)): journal, checkpoints, and version names behind a storage seam
(`server/src/journal.ts`), the history API, and the board page's History panel:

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

**Importing files into a project** (B3a, results: [b3a-results.md](b3a-results.md); design: "Project settings" and
"Imports" in [collab-protocol.md](../design/collab-protocol.md)): `POST /api/projects/<id>/files`, the project page's
**Update Files…**, and `scripts/project/update-pcb.ts`:

```bash
bash scripts/core-image.sh             # the wasm core from the image's `core` stage (a checkout without its own
                                       # KiCad build: only core-harness/ rebuilds) -> build/wasm/kicad/extra/core-harness
bash scripts/import-test.sh            # store level (server/test/import-test.ts), the ESP-XB2 flow over HTTP and
                                       # the CLI (scripts/project/flow-test.ts), the CLI on a board with TrueType text
                                       # (scripts/project/text-test.ts: `text`, KiCad's ecc83 demo), its refusal of a
                                       # schematic not fully annotated, naming the symbols (`annotation`,
                                       # scripts/project/annotation-test.ts), Update Files… on Cairo and WebGPU
                                       # (app/test/update-files.mjs); all but `text` and `annotation` need
                                       # .cache/testboards/esp-xb2-import (live/, new/; not in git) -> build/import/
node --test scripts/exchange/node-core-test.ts  # the synchronous GET a core in Node fetches fonts with
bash scripts/compare/b3a-all.sh        # the above, the browser suites around the documents, the image, deploy-test
```

**SharedCopper as a git remote** (B3b, results: [b3b-results.md](b3b-results.md); design: "Git remote" in
[collab-protocol.md](../design/collab-protocol.md)): `/<org>/<repo>.git` over git's own `http-backend`:

```bash
bash scripts/git-test.sh               # server/test/git-test.ts: the git command line against a server of this
                                       # checkout with live collaborators (clone, pull, named versions, imports, pushes,
                                       # restarts, races, refusals), then kicad-cli 10.0.8's ERC and DRC on its clone;
                                       # needs .cache/testboards/esp-xb2-import -> build/git-test/ (also runs on Windows:
                                       # node server/test/git-test.ts --core <dir> --fixture <dir> --out <dir>)
bash scripts/git-image-test.sh <image> # the image's git remote: clone, a push through its hook, a new clone
bash scripts/compare/b3b-all.sh        # the above, the import tests, the suites around the documents, the image, deploy-test
```

**Hosting phase 1** (results: [hosting-phase1-results.md](hosting-phase1-results.md); design:
[seams.md](../design/seams.md)): metadata database, blobs, and the document host with idle documents closed:

```bash
bash scripts/hosting-test.sh           # unload (server/test/unload-test.ts: idle close and reopen on every path, memory,
                                       # reopen time) -> build/hosting/ (the migrate step went with the repo model's clean slate)
bash scripts/compare/phase1-all.sh     # the above, the remote and import tests, the suites around the documents, the image, deploy-test
```

### Determinism investigation helpers

Each helper script documents its purpose at the top:

- `compare/fill-trace.sh`: per-stage zone fill fingerprints, native vs wasm.
- `compare/libm-test.sh` and `native/musl-math.sh`: Emscripten's libm preloaded into the native build.
- `compare/perturb-test.sh`, `compare/drc-repeat.sh`, `compare/drc-bin-test.sh`, `compare/fill-geometry.py`,
  `compare/classify-diff.py`, and `compare/drc-diff.py`.

## Pieces

| Path | What |
|---|---|
| `kicad.lock` | Upstream KiCad commit our patches apply to |
| `scripts/fetch-kicad.sh` | Fetches that commit into `build/src/kicad` and applies `patches/kicad/*.patch` on branch `web` (no-op when already applied; a changed or new patch re-applies the series from there on) |
| `patches/kicad/` | Our KiCad patch series (GPL, `git format-patch` files) |
| `scripts/export-kicad-patches.sh` | Regenerates the series from a checkout's `web` branch (we edit in `upstream/kicad`) |
| `docker/emsdk.Dockerfile` | The wasm toolchain image: `FROM` the toolchain base (`docker/base/toolchain.Dockerfile`: emsdk 6.0.13 by digest + autotools, meson, ninja, ccache, glslang, naga, and emdawnwebgpu) |
| `docker/native.Dockerfile` | Ubuntu 24.04 (by digest) with KiCad's build deps, for the native oracle |
| `docker/playwright.Dockerfile`, `docker/naga.Dockerfile` | Headless browsers for tests; naga for the WGSL spike |
| `scripts/wasm/versions.sh` | Dependency versions, URLs, and sha256 pins |
| `scripts/wasm/flags.sh` | The single flag set every wasm object is built with |
| `scripts/wasm/deps.sh` | Dependency recipes (runs inside the emsdk image) |
| `scripts/wasm/kicad.sh` | KiCad CMake configure/build (runs inside the emsdk image) |
| `scripts/native/`, `scripts/build-native.sh` | Native oracle (`kicad-cli`) and native harness builds in the Ubuntu image |
| `scripts/compare/` | Oracle vs native vs wasm comparison, summary, and diff classifiers |
| `web/cmake/` | Find-module overrides for libraries the web core does not have (OCC, ngspice, and Fontconfig) |
| `web/include/` | Stub headers those overrides point at |
| `web/kiplatform/` | Browser/Node implementation of KiCad's kiplatform layer (GPL, KiCad-derived) |
| `web/stubs/` | C stand-ins for libcurl, libgit2, nng, and the Fontconfig calls nanosvg makes (built into the sysroot), plus `pcbnew_headless_stubs.cpp` / `eeschema_headless_stubs.cpp` for editor-only symbols (and the simulator, which needs ngspice) |
| `core-harness/` | Headless program: `core-harness` CLI (native, and wasm under Node) and `kicad-web-core.mjs` (Embind API, including the board viewer in `src/viewer.cpp`, schematics in `src/schematic.cpp`, the schematic viewer in `src/sch_viewer.cpp`, and the canvases both viewers draw on in `src/buffer_gal.cpp` and `src/gpu_canvas.cpp`); `test/` has the Node smoke tests (`embind-smoke.mjs`, `sch-embind-smoke.mjs`, `viewer-smoke.mjs`, and `sch-viewer-smoke.mjs`) and size report |
| `core-harness/src/collab.cpp` | Ops captured from / applied through `BOARD_COMMIT`, edits for the UI tools, and fidelity report |
| `core-harness/src/sch_collab.cpp` | The same for a schematic (`SCH_COMMIT`, protobuf or s-expression states), hierarchy save, and KiCad 10 export; `sch_selection.cpp`: eeschema's selection, move, and edit tools one event per call; `sch_drawing.cpp`: its drawing tools; `sch_edit_script.cpp`: the three-copy edit script |
| `core-harness/src/project_sync.cpp`, `sch_netlist.cpp` | Update PCB from Schematic / Update Schematic from PCB (board side and schematic side); `project_sync_script.cpp`: the three-copy script (`core-harness project sync`); `project_libs.h`: netlist and library lookup shared with Assign Footprints |
| `core-harness/src/lib_tables.cpp` | Library tables: the project's, the user's, and KiCad's own combined with KiCad's precedence, rows read and written, and which paths may be opened; `fp_catalog.cpp`: the footprints in the project's and the user's own libraries |
| `core-harness/src/cvpcb.cpp` | Assign Footprints: CvPcb's symbol list, filtered footprint list, and Apply; `FootprintInfoRows()` (`core-harness fplib info`, `server/scripts/fp-info.mjs`) |
| `core-harness/src/sch_fields_table.cpp` | Symbol Fields Table (the dialog's model, its actions, and Apply), BOM export (Export tab and `kicad-cli` jobs), and project BOM presets; `sch_project_items.h`: the `.kicad_pro` pieces that are document items |
| `core-harness/src/sch_symbol_edits.cpp` | Change Symbols / Update Symbols from Library, pin alternate functions, design variants, and the `variants` project item |
| `core-harness/src/sch_setup.cpp` | Schematic Setup's pages as project items (KiCad's `PARAM` objects for their state), per-value merge, save output, net chains, and embedded files |
| `core-harness/src/sch_exports.cpp` | `kicad-cli`'s plot and netlist jobs on a loaded schematic (server exports) |
| `core-harness/src/groups.cpp`, `sch_groups.cpp` | Group, Ungroup, Add to Group, and Remove from Group on the selection of a board or a sheet |
| `core-harness/src/design_blocks.cpp`, `sch_design_blocks.cpp`, `pcb_design_blocks.cpp` | Design blocks: what a block says about itself, the text of its sheet or layout from a selection or a whole sheet or board, its preview, and placing it as items, as a group linked to it, or as a sheet, and giving its layout to a group on the board |
| `core-harness/src/sch_find.cpp` | Find / Find and Replace (KiCad's matching), Net Navigator data, and sheet rename and page number |
| `core-harness/src/project_pieces.cpp` | Project file pieces shared by the schematic and the board (net settings and text variables) and KiCad's `PARAM` helpers |
| `core-harness/src/sch_pins.cpp`, `sch_parts.h` | The pin planner's half of the core: a part's pins with their nets and functions, and a plan put onto its symbol as one edit; the lookup of parts and pins it shares with `sch_swap.cpp` |
| `core-harness/src/sch_decoupling.cpp`, `decoupling_common.cpp` | Decoupling links on the schematic (overlay item and links list), and code shared between board (`decoupling.cpp`) and schematic links: claim parser, ground names, capacitance, and dashes |
| `app/` | Web app: Vite + TypeScript, core in a module Worker (`src/core.worker.ts`), UI protocol (`src/protocol.ts`), collaboration client (`src/collab/`), and headless tests (`test/run.mjs`, `test/collab.mjs`) |
| `app/src/schematic/` | Project page's schematic canvas, Sheets panel, and cross-probing |
| `app/guide-plugin.ts`, `app/src/docs/`, `app/src/help.ts`, `app/src/shortcuts-overlay.ts` | The user guide (`docs/guide/*.md`) rendered at build time and served at `/docs`, the dialogs' and panels' help links, and the editors' `?` shortcut overlay (from `docs/guide/shortcuts.md`); `test/unit/guide.test.ts` checks the guide's links, help anchors, and shortcut format |
| `server/` | Document server (TypeScript on Node 22+, Bun for packages): sessions, ops, presence, and jobs |
| `server/src/model.ts` | What a collaborative document is to the session: a board or a project's schematic (load, save, and apply) |
| `server/src/projects.ts` | KiCad projects: upload (zip or folder), sheet list, files, and download as a zip; the board is a board document |

## Editing the KiCad patches

```bash
cd upstream/kicad            # local clone at the kicad.lock commit, branch `web`
# edit, then commit (one logical change per commit, clear message)
cd ../.. && bash scripts/export-kicad-patches.sh
```

The next build run re-applies the series automatically.
