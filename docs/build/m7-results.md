# M7 results: eeschema's engine in the core

Plan and decisions: [plans/parity.md](../../plans/parity.md) (M7). Everything below ran on `sentinel`,
KiCad master `4cf93977` with `patches/kicad/0001–0044`; the oracle is `kicad-cli` built natively from the
**pristine** commit (Ubuntu 24.04), as for M0 ([m0-results.md](m0-results.md)).

Reproduce after the wasm and native builds ([README](README.md)):

```bash
bash scripts/build-native.sh oracle       # stock kicad-cli (the oracle)
bash scripts/build-native.sh oracle-det   # kicad-cli with only the determinism fixes (below)
bash scripts/compare/sch-suite.sh         # oracle vs native vs wasm -> build/compare-sch/summary.txt
ORACLE_PREFIX=$PWD/build/native/det-oracle-install COMPARE_DIR=$PWD/build/compare-sch-det \
  SIDES="oracle native" bash scripts/compare/sch-suite.sh
bash scripts/compare/m7-all.sh            # all of it, plus the M0 board suite (run detached)
```

## What is in the core now

One `.wasm` (and one native harness) holds pcbnew's engine and now eeschema's: the schematic model,
the KiCad and legacy schematic I/O and most importers, connectivity (the connectivity engine and the
connection graph), ERC (`ERC_TESTER`, every test kicad-cli runs, including the footprint-link and pin-map
tests through cvpcb's services), the netlist exporters, `SCH_PAINTER` and the schematic tools (linked,
not yet driven). The harness runs kicad-cli's own job code paths (`eeschema/eeschema_jobs_handler.cpp`):

| kicad-cli | core-harness (native, wasm under Node) | Embind (`kicad-web-core.mjs`) |
|---|---|---|
| `sch upgrade --force F` | `sch save F OUT` | `schSave(h)` (root sheet) |
| `sch erc --format json --units mm --severity-all` | `sch erc ROOT report.json` | `schErc(h)` |
| `sch export netlist --format kicadsexpr` | `sch netlist ROOT out.net` | `schNetlist(h)` |
| (none) | `sch nets ROOT nets.json`, `sch load ROOT` | `schNets(h)`, `schStats(h)` |

`schLoad(files, root)` takes the project as `{relative path: bytes}` (sheets, `.kicad_pro`, library tables,
the project's own libraries). Symbols come from each schematic's embedded `lib_symbols`; no symbol
library is needed.

KiCad patches (all `KICAD_WEB_CORE`-only or upstreamable fixes):

| Patch | What | Why |
|---|---|---|
| 0036 | eeschema configured in the web core; `eeschema_core` archive; source set without dialogs, widgets, printing, menus/toolbars, simulator frames and ngspice binding, diff/merge, job/API handlers; OrCAD, PADS Logic and database libraries out of `SCH_IO_MGR`; eeschema's objects compiled with `Kiface=KifaceSch` | one link image for both faces; OrCAD/PADS need libwmf/libemf2svg (JPEG), database libraries ODBC/SQLite |
| 0037 | cvpcb's footprint-link and pad-number services moved to `cvpcb/cvpcb_services.cpp` | ERC asks the cvpcb face for them; the core serves the same code |
| 0038 | eeschema's file-local classes that pcbnew also defines (`RECTANGLE_POINT_EDIT_BEHAVIOR`, `TEXTBOX_POINT_EDIT_BEHAVIOR`, `LOCK_CONTEXT_MENU`, `FOOTPRINT_INFO_GENERATOR`, `TEXT_DOWNGRADE_PLAN`) in anonymous namespaces; `allowedActions` static | ODR: one link image silently keeps one of each pair |
| 0039 | symbol-library watcher behind `wxUSE_FSWATCHER` | wasm wx has no file system watcher (as 0013 for pcbnew) |
| 0040 | HTTP library thread name behind `BS_THREAD_POOL_NATIVE_EXTENSIONS` | as 0010 |
| 0041 | nanosvg's `nsvg__colors` static | duplicate symbol with wx's own nanosvg |
| 0042 | netlist pins sorted stably before duplicates are dropped | which duplicate survived was the standard library's choice |
| 0043 | netlist: a package's units in (unit, UUID) order | the order came from the R-tree, whose shape depends on history and on the standard library |
| 0044 | `LIB_SYMBOL::GetUnitPinInfo()` sorts pins stably | stacked pins at one position: standard-library order |

Stubs added to `web/stubs/` (each fails the way the desktop does without the library): libcurl's easy
interface (no session: HTTP symbol libraries report an error), `git_repository_open` (no repository),
`SIMULATOR::CreateInstance` (no ngspice: no simulator), and three editor-only helpers the linked frames'
event tables reach (`HIERARCHY_PANE::UpdateHierarchyTree/Selection`, `InvokeSchEditSymbolLibTable`;
abort with a message). The wasm link has **zero undefined symbols**.

## Corpus

21 schematics, 79 sheet files: KiCad's demos `complex_hierarchy`, `pic_programmer`, `video`,
`kit-dev-coldfire-xilinx_5213`, `ecc83-pp`, `interf_u`, `multichannel_mixer`, `StickHub`, `vme-wren`
(37 sheet files, 73 sheet instances, 2,876 symbols), and 12 from `qa/data/eeschema` (ERC cases, hierarchies,
groups, no-connects). Same pinned environment on every side as M0: empty global library tables,
`MaximumThreads=8`, `LC_ALL=C`, `TZ=UTC`, the pinned fonts.

## Results

**Native == wasm on everything**, and both equal `kicad-cli` except where our determinism fixes pick a
fixed order:

| Check | native == kicad-cli | wasm == kicad-cli | native == wasm |
|---|---|---|---|
| Load → save, every sheet file (`sch upgrade --force`) | 79/79 byte-identical | 79/79 | 79/79 |
| ERC report (JSON minus date/version/source: every violation, its items and marker position) | 21/21 | 21/21 | 21/21 |
| ERC violation counts | equal on all 21 (0 to 5,048 per schematic) | equal | equal |
| KiCad s-expression netlist | 16/21 (5: order of a package's unit timestamps or a unit's pin list, see below) | 16/21 (the same 5) | 21/21 |
| Nets and their pins (`sch nets`, from the connectivity engine) | n/a | n/a | 21/21 |
| Embind API (bytes in, no real filesystem) on complex_hierarchy, pic_programmer, video, coldfire | | save 4/4, ERC 4/4, netlist 2/4 (the other 2 are among the 5) | netlist 4/4 |

**The 5 netlists that differ from stock kicad-cli** differ only in the order of the `(tstamps ...)` of a
multi-unit symbol (pic_programmer, kit-dev-coldfire, ecc83-pp, issue12814, vme-wren) or of the pin numbers
in a unit's `(pins ...)` (vme-wren). Against `kicad-cli` built from the pristine commit plus only the four
determinism patches (0020, 0042, 0043, 0044; `scripts/build-native.sh oracle-det`), the native harness
matches **all** 79 saves, 21 ERC reports and **21/21 netlists**, and the Embind module's netlists match on
4/4: those patches are the whole difference. The netlist header's source path, export time and program
version are normalized (the oracle says `Eeschema 10.99.0-unknown`), and so is the directory in a root
sheet's `Sheetfile` field when a schematic has no project (it is the path given on the command line).

How the native/wasm differences were found and fixed (first run: wasm netlist != native on 3 schematics):

1. **Pins with equal numbers.** `NETLIST_EXPORTER_XML` sorts a library part's pins by number with
   `std::sort`, then keeps the first of each number: which unit's or body style's pin survives was the
   standard library's choice (libc++ in wasm, libstdc++ natively). 0042: `std::stable_sort` (and the same
   in `NETLIST_EXPORTER_BASE`).
2. **A package's units.** The exporter lists extra units in the order the sheet's R-tree yields symbols.
   `KIRTREE::DYNAMIC_RTREE` sorts entries with ties when it splits nodes, so libc++ and libstdc++ build
   differently shaped trees. Making the tree's sorts stable fixed the CLI runs, but the Embind check (load,
   save, ERC, netlist in one session) still differed from the CLI run in the same wasm: the tree's shape
   also depends on its history (ERC adds markers to it). 0043 orders a sheet's symbols by (unit, UUID)
   before grouping; the R-tree patch was dropped.
3. **Stacked pins.** `LIB_SYMBOL::GetUnitPinInfo()` sorts a unit's pins by position; pins at one
   position tie. 0044: `std::stable_sort`.

Same family as M0's Clipper2 fix (0020). Before them, saves and ERC already matched on all three sides.

## Timings

Per schematic, ms; the harness's own phase timings (load = `EESCHEMA_HELPERS::LoadSchematic` with
connectivity; ERC = `JobSchErc`'s work; netlist = `JobExportNetlist`'s), native | wasm under Node (Node 24,
8 threads):

| Schematic | load | ERC | netlist |
|---|---|---|---|
| complex_hierarchy (3 sheets, 119 symbols) | 63 \| 154 | 28 \| 74 | 27 \| 23 |
| pic_programmer (2 sheets, 124 symbols) | 77 \| 171 | 13 \| 72 | 33 \| 44 |
| video (8 sheets, 395 symbols, 602 nets) | 228 \| 409 | 109 \| 221 | 163 \| 261 |
| kit-dev-coldfire (3 sheets, 281 symbols) | 119 \| 252 | 56 \| 131 | 104 \| 159 |
| vme-wren (73 sheet instances, 2,876 symbols, 1,846 nets) | 1,053 \| 1,382 | 2,655 \| 3,715 | 898 \| 944 |
| qa schematics (1–7 sheets, ≤ 16 symbols) | 50–55 \| 108–145 | 0–2 \| 11–22 | 15–23 \| 4–13 |

wasm is 1.0–2.5× native on the real hierarchies (more on the tiny ones, where fixed costs dominate).
Whole-process wall time: kicad-cli 0.7–1.0 s (4.6 s for vme-wren's ERC), native harness 0.6–0.9 s, the
wasm CLI ~5.65 s (Node, module and its 28 pre-started worker threads; see M0). In process (Embind):
module instantiation ~0.3 s, `init` ~45 ms, then e.g. video load 0.39 s, save 67 ms, ERC 0.21 s, netlist
0.20 s.

## Size

`core-harness/test/sizes.mjs` (MiB), both measured the same way:

| `kicad-web-core.wasm` | raw | gzip -9 | brotli q11 |
|---|---|---|---|
| before M7 (master `bbb9333`, taken from the deployed image) | 34.62 | 11.14 | 7.57 |
| M7 | 45.83 | 13.72 | 9.25 |
| delta | **+11.2 (+32%)** | +2.6 (+23%) | **+1.7 (+22%)** |

Code by library (`scripts/wasm/size-breakdown.sh`): 35.4 MB of code in 50,090 functions plus 10.1 MB of
data; `libeeschema_core.a` is 9.7 MB of the code (27%). Much of it is the editor frames and what their
event tables keep alive: engine code (`SCH_COMMIT`, items' `GetMsgPanelInfo`, ERC) `dynamic_cast`s to
`SCH_EDIT_FRAME`/`SYMBOL_EDIT_FRAME`, so their typeinfo, vtables and wx event tables are linked
(leaving the frames out gives `undefined symbol: typeinfo for SCH_EDIT_FRAME` from a dozen engine files).
pcbnew had the same problem in one place (patch 0017). Cutting it for eeschema, and the importers
(EasyEDA, Altium, CADSTAR, Eagle, LTspice, ...), is a size follow-up, not needed for parity.

## Regression

- M0 board suite (`scripts/compare/m0-suite.sh`, 10 boards): byte-identity and DRC verdicts line for line
  the same as M5's run (`diff` of the two summaries' verdict sections is empty); the Embind smoke saves
  pic_programmer and video byte-identical to kicad-cli; `selfCheck` (31 DRC providers, generators, IO
  plugins, and now the eeschema face) passes.
- Service image: `docker build -t sharedcopper:m7 .` builds (the `kicad-libs` stage now compiles eeschema
  too). `scripts/deploy-test.sh sharedcopper:m7` passes: upload, two-browser editing, server DRC, KiCad 10.0
  download, restart and SIGKILL recovery, KiCad 10.0.8 re-save + DRC of the download.

## Open

- Size (above).
- OrCAD and PADS Logic import and database symbol libraries are out of the web core (they need
  libwmf/libemf2svg with JPEG, and ODBC/SQLite). HTTP symbol libraries fail cleanly (no network in the core).
- The simulator is out (no ngspice): `SIMULATOR::CreateInstance` returns none, as on a desktop
  without ngspice (IBIS model evaluation then fails with "Could not create simulator instance").
- M0's open item (DRC marker locations native vs wasm on 2 boards, `ISSUES.md`) is unchanged.
