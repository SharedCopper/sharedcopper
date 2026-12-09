# M0 build recipe: KiCad headless core → WebAssembly

Status: design only. Nothing here has been built yet. Every claim cites a file, commit or URL;
estimates are marked as estimates.

Scope: milestone M0 of [`plans/prototype.md`](../../plans/prototype.md). In Node and in a browser
Worker, load real `.kicad_pcb` boards, re-save them byte-identical to `kicad-cli`, run connectivity,
DRC and zone fill, and report timings and `.wasm` size.

Inputs: KiCad master `4cf93977` (2026-11-21 5:56 AM PST (13:56Z)) in `upstream/kicad`, the
feasibility report §3.1, and `docs/research/codebase-analysis.md` §2–4, 7, 10.

---

## 0. Decisions in one page

| Topic | Decision | Why (details in the linked section) |
|---|---|---|
| Toolchain | **emsdk 6.0.13** (2026-10-19, LLVM 22 libc++). Fallback: 6.0.6, PCBJam's pin. | Newest 6.x, more than 4 weeks old. 7.0.0 (2026-11-06) moves to libc++ 23, which drops transitive includes and will break KiCad TUs ([ChangeLog 7.0.0](https://github.com/emscripten-core/emscripten/blob/main/ChangeLog.md)). §4 |
| Exceptions | Native Wasm EH everywhere: `-fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1` | KiCad relies on exceptions (`IO_ERROR`, `PARSE_ERROR`). FreeType and cairo use setjmp. The legacy encoding runs on every current engine. This matches PCBJam (`scripts/common/env.sh`). §1.2 |
| Threads | `-pthread`, pre-warmed pool sized to `hardwareConcurrency + 4`, **no** `PROXY_TO_PTHREAD`. The module always runs off the browser main thread (a Worker) or on Node's main thread. | BS::thread_pool and `std::async` in DRC, fill and connectivity block in `wait_for`. Blocking is legal in a Worker and on Node, never on the browser main thread. §5 |
| Coroutines | M0 runs no tool coroutine. libcontext gets a wasm32 **abort-on-switch** backend so the tool framework links. PCBJam's JSPI backend is the candidate for M1+. | kicad-cli's headless fill path builds a `TOOL_MANAGER` but never starts a coroutine. §2.3 |
| wx | **M0: PCBJam's wx fork (`PCBJam/wxWidgets@852e2c5e`, 3.2.6-based DOM port), built as a dormant GUI provider, *without* `--enable-utf8`.** Follow-on (M0.5): upstream wx 3.3.4 `--disable-gui` plus a header-hygiene patch series. | Real model headers (`board_item.h`, `rc_item.h`, `color4d.h`, `marker_base.h`, …) include wxCore, wxPropertyGrid and wxDataView headers. Upstream `--disable-gui` cannot compile them without about 20 header refactors first. §3.2 |
| Link set | Reuse KiCad's own CMake with a new `KICAD_WEB_CORE` option. Link archives, so the linker keeps only what is referenced. Force-link a short list of self-registering TUs. | Upstream source-list changes keep flowing on rebase. Archive semantics give the minimal set without hand-maintained lists. §2 |
| Harness | `core-harness`: built on `BOARD_LOADER` + `PCB_IO_KICAD_SEXPR` + a headless `TOOL_MANAGER`, the same objects `kicad-cli` uses. Embind API. Also built natively. | Byte identity with `kicad-cli pcb upgrade --force` and with `kicad-cli pcb drc --refill-zones` needs the same code path. §5 |
| Oracle | Native `kicad-cli` built from **the same upstream commit** on Ubuntu 24.04 (WSL), plus a native build of `core-harness`. | Master's board format (`SEXPR_BOARD_FILE_VERSION 20261031`) differs from 10.0.x (`20260206`), so no release or nightly package can serve as the oracle. Noble's FreeType 2.13.2, HarfBuzz 8.3.0, zstd 1.5.5 and wx 3.2 line up with the wasm pins. §5.4 |

Expected cost (estimates): on this machine (i7-10710U, 6C/12T, 64 GB) at `-j4`, deps take 25–40 min,
the KiCad core 60–120 min and the native oracle 2–3 h. Peak RAM is about 10 GB while compiling
(about 2 GB per job) and 8–12 GB during link plus `wasm-opt`. Sentinel would cut this 4–5× once the
repo is allowed there.

---

## 1. Prior art: PCBJam

Sources: `github.com/PCBJam/pcbjam` at `9a082484` (2026-11-10 4:52 AM PST (12:52Z)), shallow-cloned
to the scratchpad and read as data only. Its submodules are `PCBJam/kicad-source-mirror@9257c4b2`
(branch `wasm-port`, 2026-11-03 5:06 AM PST (13:06Z)) and `PCBJam/wxWidgets@852e2c5e` (`wasm-port`,
same time). Everything is GPL-3.0; their wx port files are LGPL-2 without the wxWindows exception
(`README.md` § License). Code taken from them needs attribution and a GPL-compatible license, and
ours (AGPL) is compatible.

### 1.1 Toolchain and versions (`scripts/common/versions.sh`)

| Item | PCBJam pin |
|---|---|
| emsdk | 6.0.6 (tarball sha256 pinned; it was 4.0.2 before their JSPI migration) |
| KiCad base | tag **10.0.7** (`69cafb90`, 2026-10-06 1:41 PM PDT (20:41Z)) + 153 commits. The `versions.sh` "8.99"/`KICAD_COMMIT` lines are stale. |
| wxWidgets | fork reports 3.2.6 (`include/wx/version.h`); merge base with `v3.2.8` is `5ff25322` (2024-09-03), 179 commits ahead |
| Boost | 1.84.0 (headers + Boost.Locale built with b2 `toolset=clang-emscripten`) |
| Protobuf | 3.21.12 (pre-abseil), host `protoc` built from the same tarball |
| zstd / FreeType / HarfBuzz | 1.5.5 / 2.13.2 / 8.3.0 |
| Cairo / Pixman | 1.18.0 / 0.42.2 (meson cross-file, `-Dfontconfig=disabled -Dpng=disabled -Dxlib=disabled`) |
| GLM | 0.9.9.8 (headers) |
| OCC | 7.8.0 (moved out of the editor into a separate `occ_service` worker module) |
| curl / libgit2 | headers only (8.5.0 / 1.7.1) + C stubs |
| Build host | Docker `ubuntu:22.04` (`docker/Dockerfile`); CI on `ubicloud-standard-30` with a 300 min timeout (`.github/workflows/wasm-build.yml:179`) |

### 1.2 Compiler and linker flags (`scripts/kicad/build-kicad-target.sh`)

- Compile: `-O2` (release) or `-g -O1` (debug; `-O0` exceeds V8's local-count limit). Also
  `-fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1 -matomics -mbulk-memory -pthread --use-port=zlib`,
  and `-include char_traits_uint16_workaround.h` (needed only by the Altium/Allegro importers,
  `std::basic_string<uint16_t>`).
- Link (editor): `-pthread -sJSPI -sJSPI_EXPORTS=@jspi-exports.txt -sMALLOC=mimalloc
  -sPTHREAD_POOL_SIZE='navigator.hardwareConcurrency' -sPTHREAD_POOL_SIZE_STRICT=0
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=256MB -sMAXIMUM_MEMORY=4GB --bind`, plus
  `-Wl,--allow-multiple-definition` (wx/KiCad duplicate symbols) and `--whole-archive` on
  `pcbcommon` so vtables and typeinfo referenced only through RTTI get linked. A separate
  `wasm-opt -O2` pass runs after the link.
- Link (their **headless Node CLI** `kicad_tools`, `wasm/tools/CMakeLists.txt`): `-Oz -g0
  --profiling-funcs -sSTACK_SIZE=2MB -sENVIRONMENT=node -sNODERAWFS=1 -sPTHREAD_POOL_SIZE=2
  -sERROR_ON_UNDEFINED_SYMBOLS=0`. Undefined functions become aborting JS imports, and no JSPI.
  It caps KiCad to `MaximumThreads=1` through `kicad_advanced`, because a blocking Node CLI cannot
  grow the pthread pool (`wasm/cli/pcb_convert_main.cpp`, `kiRuntime()`).
- CMake: `emcmake cmake <kicad> -DCMAKE_MODULE_PATH=<pcbjam>/wasm/cmake` (Find-module overrides for
  CURL, Cairo, Fontconfig, GLEW, GLM, OCC, Pixman, PythonLibs, SPNAV, ZLIB, ZSTD, libgit2, ngspice,
  nng and wxWidgets), `-DKICAD_BUILD_QA_TESTS=OFF -DKICAD_USE_PCH=ON`, explicit `-DZSTD_*`,
  `-DFREETYPE_*`, `-DHarfBuzz_*`, `-DProtobuf_*` (with `Protobuf_PROTOC_EXECUTABLE` = host protoc)
  and fake `ODBC_*` cache values.

### 1.3 How each dependency is handled

| Dep | PCBJam approach | File |
|---|---|---|
| wxWidgets | Own DOM port; `emconfigure ./configure --host=emscripten --disable-shared --with-opengl --enable-exceptions --disable-richtext --without-libtiff --disable-xlocale --with-cxx=17 --enable-utf8 --with-zlib=sys --with-regex=builtin`; empty stub archives for `richtext`/`webview` | `scripts/build-wx-wasm.sh` |
| Boost | b2 `using clang : emscripten : em++`, `--with-locale link=static threading=multi` | `scripts/deps/build-boost.sh` |
| Protobuf | host `protoc` (gcc) + `emcmake` lib, `protobuf_BUILD_PROTOC_BINARIES=OFF` | `build-protobuf.sh` |
| FreeType | `emcmake`, brotli/harfbuzz/png off, zlib on | `build-freetype.sh` |
| HarfBuzz | `emcmake`, FreeType on, glib/icu/cairo off | `build-harfbuzz.sh` |
| zstd | `emcmake build/cmake`, static, multithread on | `build-zstd.sh` |
| Cairo/Pixman | meson cross-file | `build-cairo.sh`, `build-pixman.sh` |
| Fontconfig | **replaced**: `wasm/stubs/fontconfig_wasm.cpp` (654 lines) scans embedded fonts, upload and env dirs, and Local Font Access, with a bundled Noto Sans fallback compiled in (`fallback_font.cmake`) | `wasm/stubs/` |
| curl, libgit2, nng | C stubs (100, 448, 66 lines) + real headers | `wasm/stubs/*_stub.c` |
| ngspice | separate worker service; editor links a client stub | `wasm/ngspice-service/` |
| OCC | separate `occ_service` module; editor links shadow stubs | `wasm/occ-service/`, `stubs/exporter_step_stub.cpp` |
| SQLite/ODBC | database sources removed under `EMSCRIPTEN` | fork `common/CMakeLists.txt` |
| Python/SWIG | `KICAD_SCRIPTING` option added (not relevant: master removed SWIG) | fork root `CMakeLists.txt` |
| kiplatform | 9 files in `wasm/kiplatform/` added by an `EMSCRIPTEN` branch | fork `libs/kiplatform/CMakeLists.txt` |
| lemon | native lemon compiled with `cc` at configure time | fork `thirdparty/lemon/CMakeLists.txt` |

### 1.4 Their KiCad fork vs 10.0.7: diff stats and categories

`git diff --numstat 69cafb90 9257c4b2`: **239 files, +39,471 / −420** (67 added, 172 modified).
Most of the volume is the WebGL GAL.

| Category | Files / lines | Need for a GUI-less core? |
|---|---|---|
| WebGL GAL backend (`include/gal` 24 files +18,778; `common/gal` 21 files +9,604; `kicad_gl`) | ~47 / +28.4k | **No.** GUI rendering; we target an RHI WebGPU device instead. |
| 3D viewer (`3d-viewer` 15 files +1,014; `libs/kimath/glu_tess` earcut + GLU tesselator +1,137) | GUI only | No |
| Editor UI and product features (`eeschema/tools`, `pcbnew/tools`, dialogs, toolbars, frames, `pcbjam_remote_lock/read_only/editor_events`, `pcbjam_fp` and `pcbjam_lib` IO plugins for their CDN libraries, footprint/symbol tree adapters, `kiway`, `single_top`) | ~90 files | No (product- or GUI-specific) |
| **CMake build plumbing** (root +205/−66, `common` +127/−39, `pcbnew` +245/−26, `eeschema` +263/−17, `api` kiapi STATIC, `lemon`, `libcontext`, `kiplatform`, `scripting`, `thirdparty` nanodbc) | 12 files | **Yes, in adapted form** (§2.4, §6.2) |
| **kiplatform hooks** (`os/common/io.cpp` FlushDirectory no-op under JSPI, port detection `wasm`) | 2 | Yes |
| **Coroutines** (`thirdparty/libcontext` JSPI backend +621; `include/tool/coroutine.h` ownership fixes +36/−8: never release the borrowed `m_mainStackContext`/`m_caller` handles, add `finish_fcontext` and `context_alive`) | 4 | Not M0. Needed when tools run (M1+). |
| **Threading** (`common/singleton.cpp` skips `set_os_thread_priority` on Emscripten; `progress_reporter_base.cpp` yields to the browser every 80 ms because they run on the main thread) | 2 | Singleton guard: **yes**. Yield hack: no (we run in a Worker). |
| **Model/engine fixes** | | |
| · `shape_poly_set.cpp` RTree `intptr_t` area overflow on wasm32 | 1 | Already fixed on master (uses `SEGMENT_INDEX`) |
| · `vector2d.h` libc++ 22 `__make_transparent` vs `std::less<VECTOR2I>` | 1 | Already fixed on master (`operator<` is now lexicographic, `vector2d.h:591`) |
| · `footprint.cpp` copy ctor: `m_unitInfo`, mandatory-field UUIDs | 1 | Already on master (`footprint.cpp:259`, `:311 SetUuidDirect`) |
| · `board_commit.cpp` notify listeners on child-only removal | 1 | Already on master (`board_commit.cpp:541`) |
| · `padstack.cpp` `wx_str()`→`c_str()`; `kicad_io_utils.cpp` `%ls`→UTF-8 and the quadratic base64 slicing | 2 | **Only if wx is built with `--enable-utf8`.** We plan not to; the perf fix is worth upstreaming anyway. |
| · `board_item.cpp`, `pgm_base`, `build_version.cpp` Python/ngspice include guards | 3 | Python: n/a on master. ngspice/OCC version headers: solved by stub headers (§3.3). |
| · `fontconfig.h` `KICAD_USE_FONTCONFIG` guard; `profile.cpp` emscripten timer | 2 | Avoidable: a stub `<fontconfig/fontconfig.h>`; `HAVE_CLOCK_GETTIME` should be detected. Verify. |

Takeaways for us:
1. Every model-level correctness fix PCBJam found is already upstream on master. What's left for a
   headless core is build plumbing, kiplatform, the singleton guard and stubs.
2. PCBJam proved that **headless load → DRC → zone fill → re-save works in Node** on KiCad 10.0.7
   (`wasm/cli/pcb_convert_main.cpp`: `loadBoardHeadless`, `runDrc --refill-zones`,
   `pcbToolsResaveBoard`). It did so with their full GUI wx linked but dormant.
3. Their headless approach leans on `-sERROR_ON_UNDEFINED_SYMBOLS=0` and on stand-ins such as
   `HEADLESS_GENERATOR` for `tuning_pattern`, because their diet prunes `generators/` and
   `tools/`. Their fill skips teardrop and generator regeneration, which `kicad-cli` does
   (`ZONE_FILLER_TOOL::FillAllZones`, `pcbnew/tools/zone_filler_tool.cpp:180`). We keep those TUs
   so the fill matches the oracle (§5.3).

---

## 2. Target and source set

### 2.1 What the engines actually drag in

Method: an include-closure scan over `upstream/kicad` with scripts in the session scratchpad
(`tools/incl.py`, `tools/closure.py`). Seeds were the DRC sources, connectivity, `board_loader.cpp`,
the s-expr IO, `zone_filler.cpp` and `pcb_io_mgr.cpp`. wx headers were classified against
wxWidgets' own `BASE_CMN_HDR`/`NET_CMN_HDR`/`XML_HDR` lists
([`build/files` @ v3.3.1](https://raw.githubusercontent.com/wxWidgets/wxWidgets/v3.3.1/build/files)).

Through **headers alone** (before any `.cpp` is pulled for linking), the engine seeds reach 469
files and these non-base wx headers:

| GUI wx header | Reached via (first chain) |
|---|---|
| `wx/propgrid/property.h`, `wx/bitmap.h`, `wx/font.h`, `wx/validate.h` | `include/properties/property.h` ← `include/board_item.h` (every board item) |
| `wx/dataview.h` | `include/rc_item.h` (`RC_TREE_MODEL : wxDataViewModel`) ← `drc/drc_item.h` |
| `wx/dc.h`, `wx/pen.h` | `include/gr_basic.h` ← `include/marker_base.h` ← `drc_item.h`; `include/render_settings.h` ← `plotters/plotter.h` ← `pcb_plot_params.h` ← `board.h`; `include/gal/painter.h` ← `pcb_painter.h` ← `pcb_track.cpp` |
| `wx/wx.h` | `pcbnew/sharded_cache.h` ← `board.h` |
| `wx/colour.h` | `include/gal/color4d.h` (every item through `VIEW_ITEM`) |
| `wx/gdicmn.h` | `libs/core/include/core/wx_stl_compat.h`, `libs/kimath/include/math/vector2wx.h`, `include/gr_text.h` |
| `wx/image.h` | `include/bitmap_base.h`; `pcbnew/board_loader.cpp` |
| `wx/window.h` | `include/local_history.h` ← `board.cpp`; `libs/core/include/core/raii.h`; the parser `.cpp` |
| `wx/msgdlg.h`, `wx/richmsgdlg.h` | `include/confirm.h`, `include/kidialog.h` (zone filler prompts), `pcb_io_kicad_sexpr.cpp` |
| `wx/aui/aui.h`, `wx/frame.h`, `wx/grid.h`, `wx/menu.h` | `pcb_base_frame.h`, `kiway_player.h`, `class_draw_panel_gal.h` ← `board_commit.cpp`; `pcb_io_mgr.cpp` |
| `wx/cursor.h` | `libs/kiplatform/include/kiplatform/ui.h`, `gal/cursors.h` |

Approximating the link closure (header → same-named `.cpp`, with dialogs, widgets, tools and
frames excluded) gives about 500 TUs, and **96 files that directly include a GUI wx header (55
headers, 41 sources)**. This is the decisive fact for §3.2: a wxBase-only build needs header
refactoring before the engines compile, while a build with wx GUI headers compiles them unchanged.

### 2.2 Two tiers

- **Tier A (M0, recommended): "kicad-cli-equivalent headless".** Keep KiCad's libraries and source
  lists, cut only the subsystems that can't apply (other editors, 3D, OCC, sim, scripting, network,
  database), and link as archives so the linker pulls only what the harness reaches. GUI TUs that do
  get pulled compile and link against the dormant wx GUI. This gives the same code paths as the
  oracle at the lowest patch count.
- **Tier B (M0.5 / pre-M1 option): GUI-free `pcbcore`.** The same sources against wxBase only,
  after the header refactors in §2.5. Smaller binary, no wx GUI at all, upstream-friendly patches.
  Decide after M0 measures how much of the wasm is wx GUI (§5.5).

### 2.3 Tier A: CMake target graph under `-DKICAD_WEB_CORE=ON`

| Target (existing) | Type change | Kept sources | Cut |
|---|---|---|---|
| `kiapi` (`api/`) | SHARED → **STATIC** | all generated protobuf C++ | — (needed: every item has `Serialize`/`Deserialize`) |
| `core`, `kimath`, `sexpr`, `snap` (`libs/`) | — | all | — |
| `kiplatform` | — | `os/common/io.cpp` + **our** `os/web/*.cpp` + `port/web/{ui,touchpad,webview}.cpp` | `os/unix/*`, `port/wxgtk/*`, libsecret, Poppler, GTK, X11, Wayland |
| `kinng` | replaced | — | real nng → `nng_stub` (adapted from PCBJam `wasm/stubs/nng_stub.c`) |
| thirdparty | — | all except below | `sentry-native`, `3dxware_sdk`, `nanodbc`, `compoundfilereader` (only with Altium) |
| `libcontext` | — | `libcontext.cpp` with new `wasm32` abort backend (P09) | asm backends |
| `kicommon` (`common/`) | SHARED → **STATIC** | `KICOMMON_SRCS` minus cut list | `spacenav/*`; `font/fontconfig.cpp` → our `fontconfig_web.cpp`; `api/api_server.cpp`, `api/api_plugin_manager.cpp`, `api/python_manager.cpp` → stubs. `git/*` and `kicad_curl/*` stay and link against the libgit2/curl C stubs. |
| `gal` (`common/gal/`) | SHARED → **STATIC** | all (cairo + GL compile against real cairo and Emscripten GL headers; never called in M0) | — |
| `rhi` | — | backend-less (no Vulkan headers are found, so only the generic sources) | — |
| `common` | — | `COMMON_SRCS` minus cut list | `database/{odbc_backend,ace_backend,sqlite_backend,db_worker_thread,database_connection,…}.cpp` (or keep sqlite via `--use-port=sqlite3`); `spacenav/spnav_2d_plugin.cpp`; `io/altium/*` |
| `pcbcommon` | — | all of `PCB_COMMON_SRCS` | — |
| `connectivity`, `pnsrouter` | — | all | — |
| `pcbnew_kiface_objects` → **`pcbnew_core`** | OBJECT → **STATIC** archive | `PCBNEW_SRCS` filtered by the regex below | see below |
| `pcbnew_core_registrars` (new) | OBJECT (linked whole) | `drc/drc_test_provider_*.cpp` (31 providers, `DRC_REGISTER_TEST_PROVIDER` statics), `generators/pcb_{tuning_pattern,via_stack,via_stitch}.cpp` (`GENERATORS_MGR::REGISTER` statics), `pcb_io/pcb_io_mgr.cpp` (`REGISTER_PLUGIN` statics) | — |
| `PCBNEW_IO_LIBRARIES` | — | none at M0 if P07 lands; otherwise all except `allegro2pcbnew`, `altium2pcbnew` | importers |
| `core-harness` (ours, via `KICAD_EXTRA_SUBDIRS`) | executable | `harness.cpp`, `headless_kiface.cpp`, `embind.cpp` | — |

Subdirectories skipped under `KICAD_WEB_CORE`: `3d-viewer eeschema gerbview pagelayout_editor
bitmap2component pcb_calculator plugins cvpcb kicad tools utils qa demos translation doxygen
signing resources`.

Filter applied to `PCBNEW_SRCS`. It adapts PCBJam's validated diet
(`kicad-source-mirror@9257c4b2:pcbnew/CMakeLists.txt`, `KICAD_PCB_CONVERTER_WASM`) to master's
paths, but **keeps `tools/` and `generators/`** because the archive link drops what isn't
referenced:

```cmake
list( FILTER PCBNEW_SRCS EXCLUDE REGEX
      "^(dialogs|widgets|autorouter|microwave|import_gfx|zone_manager|specctra_import_export|git|navlib|footprint_wizard|diff_merge|drc/rule_editor|exporters/step|exporters/u3d)/" )
list( FILTER PCBNEW_SRCS EXCLUDE REGEX "^api/api_handler" )   # keep api/{pcb_context,headless_pcb_context,footprint_context,headless_footprint_context}.cpp
list( REMOVE_ITEM PCBNEW_SRCS
      cross-probing.cpp files.cpp initpcb.cpp load_select_footprint.cpp
      footprint_chooser_frame.cpp footprint_edit_frame.cpp footprint_viewer_frame.cpp
      footprint_wizard.cpp footprint_wizard_frame.cpp footprint_wizard_frame_functions.cpp
      footprint_editor_utils.cpp footprint_libraries_utils.cpp footprint_preview_panel.cpp footprint_tree_pane.cpp
      menubar_footprint_editor.cpp menubar_pcb_editor.cpp toolbars_footprint_editor.cpp
      toolbars_footprint_viewer.cpp toolbars_footprint_wizard.cpp toolbars_pcb_editor.cpp
      pcb_base_edit_frame.cpp pcb_edit_frame.cpp pcbnew_config.cpp pcbnew_printout.cpp
      pcbnew_jobs_handler.cpp )
```

Shipped as archives, these exclusions mostly save compile time; correctness doesn't depend on them.
`pcbnew.cpp` (the real `IFACE`, whose `CreateKiWindow` roots every frame) is **not** linked. The
harness supplies `headless_kiface.cpp`, which defines `Kiface()` as a `KIFACE_BASE` subclass. Its
`OnKifaceStart` mirrors `pcbnew/pcbnew.cpp` `IFACE::OnKifaceStart`: `InitSettings(new
PCBNEW_SETTINGS)`, then register `FOOTPRINT_EDITOR_SETTINGS` and `CVPCB_SETTINGS`, then
`start_common`. It skips the job handler, merge drivers and API handlers. About 40 call sites in
pcbnew and common call `Kiface()`.

Undefined-symbol policy: link with Emscripten's default `-sERROR_ON_UNDEFINED_SYMBOLS=1`, and close
every hole with an explicit stub in our layer, so nothing aborts silently at runtime. For first
light only, `-sERROR_ON_UNDEFINED_SYMBOLS=0 -sWARN_ON_UNDEFINED_SYMBOLS=1` is allowed, with the
printed list checked into `docs/build/undefined-symbols.txt` and driven to zero before M0 exit.

### 2.4 How to cut: patch existing targets, not a parallel source list

Two options:

- **(a) Patch KiCad's CMake** behind `KICAD_WEB_CORE`: `list(FILTER/REMOVE_ITEM)` on the existing
  source lists, STATIC instead of SHARED, gated subdirectories and finds. New upstream sources
  arrive automatically on rebase; GUI-only ones are caught by the regex or by a link error.
- **(b) Our own CMake project listing about 600 KiCad sources explicitly.** Total control, but it
  drifts silently on every rebase (master moves fast: PCBJam's own fork sits 6,868 commits behind
  master after branching off in March 2026). It also duplicates lexer, lemon, protoc and
  version-header generation.

**Choose (a)** for Tier A. Tier B's `pcbcore` should *still* be (a): a new target in
`common/CMakeLists.txt` whose list is computed from `PCB_COMMON_SRCS` + `PCBNEW_SRCS` minus
GUI regexes, which is also the shape an upstream MR would take ("split a GUI-free `pcbmodel`
target", codebase-analysis §10.3 item 2).

Host tools need no source patch:
- **lemon**: `cmake/Functions.cmake:76` declares `LEMON_EXE` as a CACHE FILEPATH, so
  `-DLEMON_EXE=$W/host/lemon` overrides it. Build the host lemon with
  `cc -O2 thirdparty/lemon/lemon.c`. PCBJam's lemon CMake patch is unnecessary.
- **protoc**: `-DProtobuf_PROTOC_EXECUTABLE=$SYSROOT/bin/protoc` (host build, same version as the
  wasm lib).
- **make_lexer, version header, shaders**: `cmake -P` scripts, host-side already.

Emscripten sets `UNIX=1`. These raw `UNIX AND NOT APPLE` sites would pull in GTK, X11, spnav and
libsecret: `CMakeLists.txt:81,822,1132`, `common/CMakeLists.txt:406,582,1103`,
`libs/kiplatform/CMakeLists.txt:83` (`elseif( UNIX )`) and `thirdparty/glad/CMakeLists.txt:9`.
P02 makes `UNIX_NOT_APPLE` false on Emscripten and routes those sites through it.

### 2.5 Tier B cut list: GUI leaks to refactor for a wxBase-only build

Each item is a small, upstream-style patch, compile-level first:

| # | Header / file | Leak | Fix |
|---|---|---|---|
| B1 | `include/properties/property.h` | wxPropertyGrid, wxBitmap, wxFont, wxValidator | Move the `wxPGProperty` factory/editor hooks to `properties/property_pg.h`; the model sees only `PROPERTY_BASE` + `wxAny` |
| B2 | `include/rc_item.h` | `RC_TREE_MODEL : wxDataViewModel` | Split into `rc_tree_model.h` |
| B3 | `include/gal/color4d.h` | `wxColour` ctor/`ToColour()` | `#if wxUSE_GUI` around the conversions |
| B4 | `include/marker_base.h` → `gr_basic.h` | `wxDC` drawing | Forward-declare `wxDC`; move `PrintMarker` out of line |
| B5 | `include/render_settings.h`, `plotters/plotter.h`, `gal/painter.h` | `wx/dc.h` | Forward-declare `wxDC` |
| B6 | `pcbnew/sharded_cache.h` | `<wx/wx.h>` | `<wx/string.h>` |
| B7 | `include/local_history.h`, `libs/core/include/core/raii.h` | `wx/window.h` | Forward-declare; split the window RAII helpers |
| B8 | `core/wx_stl_compat.h`, `math/vector2wx.h`, `gr_text.h` | `wxPoint`/`wxSize` (`wx/gdicmn.h`) | `#if wxUSE_GUI` |
| B9 | `include/bitmap_base.h`, `render_utils.h`, `board_loader.cpp` | `wxImage` | Image-decode interface (PNG/JPEG via a small decoder) behind `BITMAP_BASE` |
| B10 | `zone_filler.cpp` (`KIDIALOG` ×3, `wxWindow*` parameter), `pcb_io_kicad_sexpr.cpp` (`wxMessageBox`), parser (`dynamic_cast<wxWindow*>`), `board_item.cpp` (`wxMessageBox` asserts) | prompts | Callbacks (the parser already has `m_queryUserCallback`) |
| B11 | `kiplatform/ui.h`, `stackup_predefined_prms.h` | `wx/cursor.h`, `wx/colour.h` | Forward-declare / `COLOR4D` |
| B12 | `board_commit.cpp` → `pcb_base_frame.h`; `pcb_io_mgr.cpp` → `kiway_player.h` | frame headers | Trim the includes and forward-declare |

Link-level, Tier B also needs `kicommon` split into `kicommon_core` (settings, project, paths,
richio, kiid, lset, string utils, jobs, libraries, embedded files, text eval) and the GUI remainder
(dialogs, widgets, `grid_tricks`, `scintilla_tricks`, `dialog_shim`, `kidialog`, `confirm`,
`bitmap_store`, startwizard, oauth).

---

## 3. Dependency plan (wasm32)

### 3.1 Table

| Dep | Needed by | Plan | Version | Notes / flags |
|---|---|---|---|---|
| emsdk | everything | install via emsdk | **6.0.13** | All deps and KiCad share one flag set: `-O2 -pthread -matomics -mbulk-memory -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1` |
| wxWidgets | everything | **PCBJam fork @`852e2c5e`**, emconfigure (§3.2) | 3.2.6-based | without `--enable-utf8` (try first) |
| zlib | wx, FreeType, KiCad | Emscripten port (`embuilder build zlib`) | port | pass `ZLIB_LIBRARY`/`ZLIB_INCLUDE_DIR` from the emsdk cache |
| zstd | embedded files | build from source (`emcmake build/cmake`) | **1.5.5** | equals noble's `libzstd1`, so font embedding compresses identically to the oracle |
| Boost | headers everywhere; `Boost::locale` (`common/libraries/library_table_parser.cpp`, `odbc_backend.cpp`) | headers + Boost.Locale via b2 `clang-emscripten` | 1.84.0 | `threading=multi link=static --with-locale`; iconv backend from musl |
| Protobuf | `kiapi`, item serialization | wasm lib + host `protoc`, same tarball | **3.21.12** | KiCad needs ≥3.15 (`CMakeLists.txt:914`); 21.x avoids abseil. Upgrade to 33.x later if the API work needs it. |
| FreeType | outline fonts (text geometry feeds DRC and fill) | `emcmake` | **2.13.2** | equals noble; brotli/png/harfbuzz off, zlib on |
| HarfBuzz | text shaping | `emcmake` | **8.3.0** | equals noble; FreeType on |
| Cairo + Pixman | `gal` cairo backend (dormant in M0; M1's first pixels) | meson cross-file | 1.18.0 / 0.42.2 | PCBJam's options (§1.3) |
| GLM | `gal`, `rhi` headers | copy headers | 0.9.9.8 | |
| Clipper2, fmt, nlohmann_json, fast_float, magic_enum, pegtl, delaunator, nanoflann, rtree, thread-pool, zint, planegcs, eigen, … | various | **vendored** (`thirdparty/`) | as vendored | compile unchanged |
| Fontconfig | `FONTCONFIG::FindFont`/`ListFonts` | **stub**: `fontconfig_web.cpp` replaces `common/font/fontconfig.cpp`. It serves font files from `$KICAD_WEB_FONT_DIRS` (MEMFS) and embedded files, plus a bundled fallback, and a stub `<fontconfig/fontconfig.h>` keeps `include/font/fontconfig.h` unpatched. | — | Adapt PCBJam's `fontconfig_wasm.cpp` without the Local-Font-Access/JSPI parts. If font-matching parity bites, port real fontconfig + expat instead. |
| libcurl | `kicad_curl/*` (PCM, HTTP libs, update check) | headers + C stub returning `CURLE_UNSUPPORTED_PROTOCOL` | headers 8.5.0 | PCBJam `curl_stub.c` as base |
| libgit2 | `git/*`, `local_history.cpp` | headers + C stub returning errors | headers matching master's API (≥1.5; check against the stub at link) | PCBJam's 448-line stub targets 10.0.7 and will need additions for master's larger `KIGIT_SRCS` |
| nng | `kinng` (IPC transport) | C stub | — | real transport replaced in M2 |
| SQLite3 | database libraries | drop the `database/*` backends (preferred), or Emscripten `--use-port=sqlite3` if a link chain insists | — | |
| ODBC/nanodbc | database | **drop** | — | |
| OpenCASCADE | STEP/U3D export, `oce` 3D plugin, `build_version.cpp` | **drop**; stub `Standard_Version.hxx` on the include path | — | lazy separate module later (as PCBJam's `occ_service`) |
| ngspice | sim; `build_version.cpp` include | **drop**; stub `ngspice/sharedspice.h` | — | |
| OpenGL | `gal/opengl`, `kicad_gl` | Emscripten GL headers; link `-lGL` (never called) | — | glad has `GLAD_PLATFORM_EMSCRIPTEN` |
| Vulkan | `rhi` backends | none found, so `rhi` builds backend-less | — | WebGPU device is M1 |
| Python | build-time check (`find_package(PythonInterp)` is REQUIRED) | **host** python3 | — | no embedding on master |
| GTK3, X11, Wayland, libsecret, Poppler, SPNAV, sentry, gettext, Doxygen | Linux platform layer / optional | **drop** (P02/P03, `KICAD_BUILD_I18N=OFF`, `KICAD_USE_SENTRY=OFF`) | — | |

### 3.2 wx: upstream `--disable-gui` vs PCBJam's fork

| | Upstream wx 3.3.4 `--disable-gui` (wxBase) | PCBJam fork, dormant GUI |
|---|---|---|
| Compiles KiCad engine TUs unmodified | **No.** 96 files in the engine closure include GUI wx headers (§2.1); wx GUI headers don't compile without a port (`wx/colour.h` dispatches to `wx/<port>/colour.h`). | **Yes.** It's a real port (`include/wx/wasm/*`, 128 port files), and PCBJam compiles all of KiCad 10.0.7 against it. |
| Patch load before first light | B1–B12 plus the kicommon split: about 20 header refactors and about 40 include trims, on code we don't own | ~0 in wx; KiCad port-detection one-liner |
| Binary size | Smallest | Larger: wx GUI code reachable through retained vtables (e.g. `RC_TREE_MODEL`, `wxPGProperty` editors). Measured in M0 (§5.5). |
| Matches native string semantics | Yes (wchar `wxString`) | Yes, **if** built without `--enable-utf8`. PCBJam's UTF-8 mode needed the `padstack.cpp`/`kicad_io_utils.cpp` fixes and risks formatter differences. |
| Version vs oracle | 3.3.4 | 3.2.6. The noble oracle uses `libwxgtk3.2-dev` (`install-deps.sh`), a closer match. KiCad master needs only ≥3.2.0 (`CMakeLists.txt:990`); its 107 `wxCHECK_VERSION(3,3,…)` sites are guarded. |
| Maintenance | wxWidgets upstream | Third-party fork; LGPL-2 port files without the wx exception (fine for GPL/AGPL) |
| Long-term fit for B2 (no wx GUI) | **Target state** | Transitional |

**Decision:** use the PCBJam fork, dormant, for M0. Then measure the wx-GUI share of the wasm
(`twiggy`/`wasm-objdump`, symbol map) and decide whether Tier B (upstream wxBase plus B1–B12) runs
before M1 or alongside it. Building the fork without `--enable-utf8` is the first experiment. If
their DOM port depends on UTF-8 strings, fall back to `--enable-utf8` and carry PCBJam's two string
fixes as P12.

Rejected: wxQt on Qt-for-WebAssembly (huge, adds Qt licensing, no headless benefit). Also rejected:
"wxGTK headers plus wxBase lib plus generated stub library" (vtables and typeinfo of wx base
classes such as `wxDataViewModel` can't be faked safely).

### 3.3 Zero-patch stub headers (our layer, on the include path)

`Standard_Version.hxx` (defines `OCC_VERSION_COMPLETE "none"`), `ngspice/sharedspice.h`,
`fontconfig/fontconfig.h` (opaque `FcPattern`/`FcConfig` typedefs only), `nng/nng.h` and
`nng/protocol/reqrep0/rep.h` (as PCBJam `wasm/stubs/nng/`).

---

## 4. Build host: exact steps (WSL Ubuntu 24.04 or any Linux box, no Docker)

Run in the WSL ext4 filesystem (`~/`), **not** under `/mnt/c` (much slower I/O). Wrap heavy steps
in the `compute-budget` skill (`srmctl run --low …`) per the plan's "Things not to do". Sentinel
stays off until the repo is allowed there.

```bash
# 0. Host packages
sudo apt-get install -y build-essential cmake ninja-build autoconf automake libtool meson \
     pkg-config python3 git curl xz-utils ccache
export W=$HOME/sharedcopper-build SYSROOT=$HOME/sharedcopper-build/sysroot; mkdir -p $W/{src,host,deps} $SYSROOT/{include,lib,bin}

# 1. emsdk (pinned)
git clone https://github.com/emscripten-core/emsdk.git $W/emsdk
cd $W/emsdk && git checkout 6.0.13 && ./emsdk install 6.0.13 && ./emsdk activate 6.0.13
source $W/emsdk/emsdk_env.sh
export EMFLAGS="-O2 -pthread -matomics -mbulk-memory -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1"
embuilder build zlib
EMC=$(em-config CACHE)/sysroot

# 2. Host tools: lemon and protoc (same protobuf version as the wasm lib)
cc -O2 -o $W/host/lemon <kicad>/thirdparty/lemon/lemon.c
#   protobuf 3.21.12 host:  cmake -S protobuf-3.21.12 -B $W/host/pb -Dprotobuf_BUILD_TESTS=OFF && cmake --build $W/host/pb --target protoc
cp $W/host/pb/protoc $SYSROOT/bin/

# 3. Deps, in this order (each: emcmake/emconfigure/meson with $EMFLAGS, static, prefix $SYSROOT)
#   a. zstd 1.5.5       emcmake cmake -S zstd/build/cmake -DZSTD_BUILD_PROGRAMS=OFF -DZSTD_BUILD_SHARED=OFF -DZSTD_MULTITHREAD_SUPPORT=ON
#   b. protobuf 3.21.12 emcmake cmake -Dprotobuf_BUILD_TESTS=OFF -Dprotobuf_BUILD_PROTOC_BINARIES=OFF -Dprotobuf_BUILD_SHARED_LIBS=OFF -Dprotobuf_WITH_ZLIB=OFF
#   c. Boost 1.84.0     ./bootstrap.sh --with-toolset=gcc; user-config.jam "using clang : emscripten : em++ : <cxxflags>\"$EMFLAGS\" ;"
#                       ./b2 --user-config=user-config.jam toolset=clang-emscripten link=static threading=multi runtime-link=static --with-locale --prefix=$SYSROOT install
#   d. FreeType 2.13.2  emcmake cmake -DFT_DISABLE_BROTLI=ON -DFT_DISABLE_HARFBUZZ=ON -DFT_DISABLE_PNG=ON -DBUILD_SHARED_LIBS=OFF
#   e. HarfBuzz 8.3.0   emcmake cmake -DHB_HAVE_FREETYPE=ON -DHB_HAVE_GLIB=OFF -DHB_HAVE_ICU=OFF -DHB_BUILD_SUBSET=OFF
#   f. Pixman 0.42.2, Cairo 1.18.0   meson --cross-file (emcc/em++/emar), PCBJam option set
#   g. GLM 0.9.9.8 headers; curl 8.5.0 and libgit2 (master's API) headers only
#   h. wxWidgets (PCBJam fork @852e2c5e) in $W/wx:
#      (cd wxwidgets && autoconf); (cd 3rdparty/pcre && autoreconf -fi)
#      CFLAGS/CXXFLAGS="$EMFLAGS -DZ_HAVE_UNISTD_H=1 -I$EMC/include" emconfigure ../wxwidgets/configure \
#        --host=emscripten --without-subdirs --disable-shared --with-opengl --enable-exceptions \
#        --disable-richtext --without-libtiff --disable-xlocale --with-cxx=17 --with-zlib=sys --with-regex=builtin
#        # NOTE: no --enable-utf8 (§3.2). Needs PCBJam's config.sub wrapper (scripts/config/) for host=emscripten.
#      emmake make -C 3rdparty/pcre && emmake make -j4; then create empty stub archives for richtext/webview as PCBJam does.

# 4. Stubs and layer libs (our repo: web/stubs, web/kiplatform, web/cmake)

# 5. KiCad (our fork branch `web`)
emcmake cmake -S <kicad> -B $W/kicad -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DKICAD_WEB_CORE=ON -DKICAD_WEB_LAYER=<checkout>/web \
  -DKICAD_EXTRA_SUBDIRS=<checkout>/core-harness \
  -DCMAKE_MODULE_PATH=<checkout>/web/cmake \
  -DCMAKE_C_FLAGS="$EMFLAGS -I$SYSROOT/include" \
  -DCMAKE_CXX_FLAGS="$EMFLAGS -I$SYSROOT/include -Xclang -fno-pch-timestamp" \
  -DCMAKE_PREFIX_PATH="$SYSROOT;$W/wx" -DwxWidgets_CONFIG_EXECUTABLE=$W/wx/wx-config \
  -DLEMON_EXE=$W/host/lemon -DProtobuf_PROTOC_EXECUTABLE=$SYSROOT/bin/protoc -DKICAD_USE_CMAKE_FINDPROTOBUF=ON \
  -DProtobuf_INCLUDE_DIR=$SYSROOT/include -DProtobuf_LIBRARY=$SYSROOT/lib/libprotobuf.a \
  -DZLIB_LIBRARY=$EMC/lib/wasm32-emscripten/libz.a -DZLIB_INCLUDE_DIR=$EMC/include \
  -DZSTD_INCLUDE_DIR=$SYSROOT/include -DZSTD_LIBRARY=$SYSROOT/lib/libzstd.a \
  -DFREETYPE_INCLUDE_DIR_ft2build=$SYSROOT/include/freetype2 -DFREETYPE_INCLUDE_DIR_freetype2=$SYSROOT/include/freetype2 \
  -DFREETYPE_LIBRARY=$SYSROOT/lib/libfreetype.a -DHarfBuzz_INCLUDE_DIR=$SYSROOT/include/harfbuzz \
  -DHarfBuzz_LIBRARY=$SYSROOT/lib/libharfbuzz.a -DBOOST_ROOT=$SYSROOT -DBoost_NO_SYSTEM_PATHS=ON \
  -DGLM_INCLUDE_DIR=$SYSROOT/include \
  -DKICAD_BUILD_QA_TESTS=OFF -DKICAD_BUILD_I18N=OFF -DKICAD_USE_SENTRY=OFF -DKICAD_USE_PCH=ON
ninja -C $W/kicad -j4 core-harness
wasm-opt -O2 (only if the link ran below -O2) ; record sizes raw / gzip -9 / brotli -q 11
```

Time and RAM (estimates for this machine, i7-10710U, 64 GB; WSL needs `memory=24GB` or more in
`.wslconfig`):

| Step | -j4 here | 24-thread sentinel |
|---|---|---|
| emsdk download + install | 5 min | 3 min |
| Deps a–g | 15–25 min | 5 min |
| wx fork | 10–20 min | 4 min |
| KiCad Tier A + harness (≈1,500–1,800 TUs with PCH) | 60–120 min | 15–25 min |
| Link + `wasm-opt` | 5–15 min, 8–12 GB peak | 3–8 min |
| Native oracle (full KiCad, upstream commit) | 2–3 h | 30–40 min |

Incremental rebuilds after a harness or stub edit: 1–5 min (ccache plus Ninja). Debug variant:
`-g -O1` (not `-O0`; V8's local-count limit) with `-gseparate-dwarf`, link `-g0` if
`wasm-emscripten-finalize` runs out of memory on DWARF (PCBJam's note in
`wasm/tools/CMakeLists.txt`).

---

## 5. `core-harness`

### 5.1 Shape

```
core-harness/
  CMakeLists.txt        # add_executable(core-harness); links pcbnew_core, registrars (whole), pcbcommon,
                        # connectivity, pnsrouter, common, gal, kicommon, kiapi, kiplatform, core, kimath, …
  src/headless_pgm.cpp  # PGM_CORE : PGM_BASE; wxInitializer; InitPgm(headless=true); empty LIBRARY_MANAGER
  src/headless_kiface.cpp  # Kiface(): settings registration as pcbnew IFACE::OnKifaceStart (§2.3)
  src/harness.cpp       # the engine calls below (no Emscripten includes; also built natively)
  src/embind.cpp        # EMSCRIPTEN_BINDINGS (wasm only)
  src/cli_main.cpp      # native and Node CLI: core-harness {resave|drc|fill|stats} board.kicad_pcb
  test/*.mjs            # node:test suites + Playwright worker test
```

Program setup mirrors `kicad/kicad_cli.cpp`: a `wxAppConsole` through `wxInitializer`, then
`PGM_BASE::InitPgm(true)`. `KICAD_CONFIG_HOME=/config` in MEMFS holds a fixed `kicad_advanced`
(`MaximumThreads=N`, the same file the oracle uses) and empty `fp-lib-table`/`sym-lib-table`. If
`InitPgm` drags in too much (`API_PLUGIN_MANAGER`, sentry), fall back to PCBJam's minimal pattern
(`DRC_PGM` in `pcb_convert_main.cpp`: settings manager, `m_singleton.Init()` for the thread pool,
empty library manager, `wxInitAllImageHandlers()`).

### 5.2 Embind API

```cpp
// All calls are synchronous and must run on a thread that may block (Worker / Node main).
int         init( std::string configJson );          // threads, font dirs, log level; idempotent
int         loadBoard( val pcbBytes, val proBytes, val druBytes );   // → handle (>0) or throws
val         saveBoard( int h );                      // → Uint8Array, upgrade semantics (§5.3)
std::string runDrc( int h, std::string optsJson );   // → kicad-cli-compatible JSON report
std::string fillZones( int h );                      // → {zones, filledPolys, ms}
std::string stats( int h );                          // → {items, nets, pads, tracks, zones,
                                                     //    timings:{parse,init,connectivity,drc,fill,save}, heapBytes}
void        freeBoard( int h );
std::string version();                               // KiCad version, git hash, emsdk, wx
```

Implementation:
- **Bytes in.** Write to `/work/<h>/board.kicad_pcb` (plus `.kicad_pro`/`.kicad_dru` with the same
  stem) in MEMFS. Load with `BOARD_LOADER::Load(path, PCB_IO_MGR::KICAD_SEXP, project)`
  (`pcbnew/board_loader.cpp`), which is exactly what `kicad-cli`'s
  `PCBNEW_JOBS_HANDLER::getBoard` does. It loads the project via `SETTINGS_MANAGER`, the drawing
  sheet and the DRC engine with `.kicad_dru`, and runs `BuildConnectivity`,
  `SynchronizeNetsAndNetClasses`, component classes and tuning profiles.
- **Context.** Wrap the board in `HEADLESS_PCB_CONTEXT` (`pcbnew/api/headless_pcb_context.cpp`),
  which owns a headless `TOOL_MANAGER` like `getToolManager()` in the jobs handler. The same object
  serves the M2 API handlers.
- **Bytes out.** `PCB_IO_KICAD_SEXPR::SaveBoard()` to MEMFS, read back, return a copied
  `Uint8Array`. `FlushDirectory` is a no-op in our kiplatform; there's no JSPI, but keep it cheap
  anyway.
- **Timings.** `std::chrono::steady_clock` around each phase. Report the pthread count and
  `mallinfo`-style heap via `emscripten_get_heap_size()`.

Link flags (wasm):

```
-O2 $EMFLAGS -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadCore
-sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS
-sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=256MB -sMAXIMUM_MEMORY=4GB
-sSTACK_SIZE=8MB -sDEFAULT_PTHREAD_STACK_SIZE=4MB          # default pthread stack is 64 KB, too small for fill/clipper
-sPTHREAD_POOL_SIZE='(globalThis.navigator?.hardwareConcurrency??4)+4' -sPTHREAD_POOL_SIZE_STRICT=2
-sMALLOC=mimalloc --emit-symbol-map
```

The pool must cover KiCad's BS pool (`MaximumThreads`, 0 means hardware concurrency;
`common/singleton.cpp:65`) plus `std::async`/`std::thread` users. `STRICT=2` turns pool exhaustion
into an error instead of a silent deadlock (new Workers can't start while the caller blocks).
The harness pins `MaximumThreads` to `hardwareConcurrency` explicitly in `kicad_advanced`, on both
sides.

### 5.3 Same code paths as the oracle

| Operation | Oracle command | Harness path |
|---|---|---|
| Re-save | `kicad-cli pcb upgrade --force <copy>.kicad_pcb` (in place) | `JobUpgrade` logic (`pcbnew_jobs_handler.cpp:3475`): `RefreshGeneratedTables`, then `PCB_IO_KICAD_SEXPR::SaveBoard` |
| DRC | `kicad-cli pcb drc --format json --units mm --severity-all [--refill-zones] -o out.json <board>` | `JobExportDrc`: `InitEngine(rules)`, violation handler adding markers, `RunTests(units, false, parity=false)`; `DRC_REPORT::WriteJsonReport` |
| Zone fill | `kicad-cli pcb drc --refill-zones --save-board` | `ZONE_FILLER_TOOL::FillAllZones(nullptr, reporter, true)` on the headless `TOOL_MANAGER` (teardrops, `IncrementTimeStamp`, `ZONE_FILLER::Fill`, `OnZonesFilled`, generator regeneration, commit, refill around generators), then `BOARD_LOADER::SaveBoard` |

`--schematic-parity` stays off on both sides (it needs the eeschema kiface). The library-parity
DRC tests see empty library tables on both sides, so they behave the same.

### 5.4 Oracle and test plan

**Oracle version.** Board files written by master carry `(version 20261031)`
(`pcb_io_kicad_sexpr.h:229`); KiCad 10 writes `20260206` (`writers/pcb_writer_v10.h`). The output
also embeds `(generator_version "10.99")`. So the oracle must be **native `kicad-cli` built from the
same upstream commit `4cf93977`**. PPA, flatpak and Windows nightlies can't be pinned to a commit.

- Build it on WSL Ubuntu 24.04 with `upstream/kicad/install-deps.sh` packages (wx 3.2 GTK,
  FreeType 2.13.2, HarfBuzz 8.3.0, zstd 1.5.5, the same as the wasm pins), `Release`,
  `KICAD_BUILD_QA_TESTS=OFF`.
- Also build **`core-harness` natively** from the `web` branch (host compiler, same CMake option)
  for a three-way comparison:
  1. **oracle ↔ native harness** isolates our harness or patch effects;
  2. **native harness ↔ wasm harness** isolates toolchain, libc++/musl and threading effects;
  3. **native ↔ wasm timings** gives the speed ratio.
- When the `web` branch rebases, rebuild the oracle at the new base commit. Keep a
  `docs/build/oracle.json` recording commit, build flags and package versions.

**Corpus** (all in-tree, GPL-compatible):
- the 20 demo boards in `upstream/kicad/demos/**/*.kicad_pcb` (for example `video`, `pic_programmer`,
  `kit-dev-coldfire-xilinx_5213`, `jetson-agx-thor-baseboard`, `cm5_minima`, `tiny_tapeout`,
  `multichannel`, `constraints`);
- a selection from the 159 boards in `qa/data/pcbnew/` (DRC and zone-fill regression cases, e.g.
  `api_kitchen_sink`, `c4_motherboard`);
- the three M0 headline boards: one small (`pic_programmer`), one medium (`video`), one large
  (`jetson-agx-thor-baseboard`).

**Environment pinning, both sides.** Identical `KICAD_CONFIG_HOME` contents. `FONTCONFIG_FILE`
on the native side points at a fonts.conf listing only the same font dir the wasm harness
mounts (Noto Sans fallback + any fonts the corpus names). `LC_ALL=C`, `TZ=UTC`.
`KICAD*_FOOTPRINT_DIR`/`3RD_PARTY` unset.

**Tests** (`node:test` on Node 24 LTS; install with Bun per repo convention, but run on Node,
because Bun's worker support for Emscripten pthreads is unproven):
1. `resave.test.mjs`: for each board, harness bytes must equal oracle bytes (`Buffer.equals`). On a
   mismatch, write a unified diff and classify it with a tolerant s-expression compare (numbers
   within 1 nm, i.e. 1e-6 mm), so we can tell real bugs from libm last-bit rounding (R7).
2. `drc.test.mjs`: JSON compare after dropping `date`, `kicad_version`, `source`; violations
   sorted by `(type, items[].uuid, pos)`; counts per type must match exactly.
3. `fill.test.mjs`: re-saved filled board must be byte-equal. On mismatch, compare per zone and
   layer polygon area and XOR area (≤ 1e-6 relative) using the harness itself.
4. `stats.test.mjs`: timings and heap to `docs/build/m0-results.json`, five runs, median.
5. `worker.spec.ts` (Playwright, Chromium + Firefox, **headless**, local static server sending
   `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`):
   load `createKiCadCore` in a dedicated Worker, run the same three boards, compare against the
   oracle files fetched from the server.
6. Size report: raw/gzip/brotli `.wasm` + `.js`, top 50 symbols by size from the symbol map,
   and the wx-GUI share (symbols matching `^wx` outside wxBase classes).

### 5.5 M0 exit report contents

Per board: file size; item counts; parse, init, connectivity, DRC (threads=N) and fill times for
native and wasm in Node and in Chromium/Firefox Workers; byte-identity pass/fail for re-save and
fill; DRC JSON equality. Whole module: wasm size raw/gz/br, wx-GUI share, peak heap. Estimate (to be
replaced by measurement): Tier A 25–45 MB raw at `-O2`, 6–10 MB brotli. For comparison, PCBJam's
full editor is ~130 MB at `-O1` (24 MB brotli; `plans/kicad-web-feasibility.md`).

---

## 6. Risks and patch series

### 6.1 Risks

| # | Risk | Likelihood / impact | Mitigation |
|---|---|---|---|
| R1 | PCBJam wx fork won't build without `--enable-utf8`, or doesn't build for KiCad master (it was used with 10.0.7) | Med / Med | Fallback: `--enable-utf8` + P12. Second fallback: Tier B (upstream wxBase). |
| R2 | Archive linking drops a self-registering TU (DRC provider, generator, IO plugin, `*_DESC` property statics), so behavior differs silently | Med / High | Explicit registrars OBJECT lib. Harness self-check at `init()`: provider count equals 31 (from `DRC_TEST_PROVIDER_REGISTRY`), generator types {`tuning_pattern`, `via_stack`, `via_stitch`} present, and `PROPERTY_MANAGER` type count compared with the native harness. |
| R3 | Pthread pool exhaustion or deadlock (`std::async` spawning beyond the pre-warmed pool while the caller blocks) | Med / High | Pool = hc+4, `PTHREAD_POOL_SIZE_STRICT=2`, pin `MaximumThreads`; audit the 8 `std::async` files in the closure; test with 1, 2 and hc threads. |
| R4 | Main-thread blocking in browsers | Certain if misused / High | The module only ever loads in a Worker; the test asserts `typeof window === 'undefined'`. |
| R5 | GUI symbols reachable from engine code abort at runtime (PCBJam's `ERROR_ON_UNDEFINED_SYMBOLS=0` hides them) | Med / Med | Keep `ERROR_ON_UNDEFINED_SYMBOLS=1`; explicit stubs log and abort with a name; the M0 exit requires zero undefined. |
| R6 | Fonts: outline-font text geometry (DRC, fill) and `EmbedFonts()` on save depend on which font file matches | High for boards using TTF / High | Same font dir on both sides; corpus first restricted to stroke-font or embedded-font boards, then widened; real fontconfig port if needed. |
| R7 | libm differences (musl vs glibc `sin`/`cos`/`atan2`) shift a value by 1 nm in rotated footprints or arcs, breaking byte identity | Low–Med / Med | Tolerant classifier (test 1). The native harness built with musl-gcc (Alpine) separates libm effects from wasm effects. Don't loosen the exit criterion silently: report counts. |
| R8 | Zone fill nondeterminism across thread counts | Low / Med | Run the fill at threads=1 and N on both sides; compare. |
| R9 | Master churn: KiCad master moves daily; patches rot | High / Med | Keep patches small and mechanical (§6.2); rebase weekly; CI job (when allowed) rebuilds against the new base. |
| R10 | `libgit2`/`curl` stubs lag master's API (`KIGIT_SRCS` grew past what PCBJam's 10.0.7 stub covers) | High / Low | Generate the stub list from link errors; all stubs return errors and log. |
| R11 | Build resources on a 6-core laptop | High / Med | `compute-budget` slots, ccache, PCH; ask the user to allow sentinel (open question 1 in the plan). |
| R12 | Exceptions crossing pthreads/futures under Wasm EH; legacy-EH removal in a future emsdk | Low / Med | Pin emsdk; test `IO_ERROR` from a pool task; plan an exnref switch once all target engines support it. |
| R13 | Memory: large boards plus 4 GB wasm32 cap, and memory growth with pthreads is slow (views must be refreshed) | Med / Med | `INITIAL_MEMORY` sized from measurements; report peak heap; Memory64 isn't an option (Safari). |
| R14 | Licensing: wx port files are LGPL-2 without the exception; PCBJam code reused | Low / Low | GPL/AGPL-compatible; keep attribution headers and a NOTICE entry for every adapted PCBJam file. |
| R15 | emsdk 7.x (libc++ 23) breaks the build when we eventually bump | High at bump / Low | Stay on 6.0.x for M0; when bumping, try `-D_LIBCPP_KEEP_TRANSITIVE_INCLUDES_LLVM23` first, then add includes (upstreamable). |

### 6.2 Patch series for fork branch `web` (on upstream `4cf93977`)

| # | Patch | Files | Upstreamable |
|---|---|---|---|
| P01 | Append to `CMAKE_MODULE_PATH` instead of replacing it | `CMakeLists.txt:58` | **Yes** |
| P02 | `UNIX_NOT_APPLE` is false on Emscripten; route raw `UNIX AND NOT APPLE` / `elseif(UNIX)` through it | `CMakeLists.txt:81,822,1132`; `common/CMakeLists.txt:406,582,1103`; `libs/kiplatform/CMakeLists.txt:83`; `thirdparty/glad/CMakeLists.txt:9` | **Yes** (cleanup) |
| P03 | `KICAD_WEB_CORE` option: gate subdirectories (§2.3), gate finds (CURL, libgit2, SQLite3, ngspice, OCC, Fontconfig, SPNAV, OpenGL, nng, Doxygen) with stub interface targets from `KICAD_WEB_LAYER` | `CMakeLists.txt` | No |
| P04 | `KICAD_STATIC_CORE` (implied by P03): `kicommon`, `gal`, `kiapi` STATIC | `common/CMakeLists.txt`, `common/gal/CMakeLists.txt`, `api/CMakeLists.txt` | Maybe (useful for static/QA builds) |
| P05 | wx port detection accepts `wasm`; kiplatform `web` branch taking `os/web/*`, `port/web/*` from `KICAD_WEB_LAYER` | `CMakeLists.txt` (port regex), `libs/kiplatform/CMakeLists.txt` | No |
| P06 | Web-core source cuts: `list(FILTER/REMOVE_ITEM)` on `KICOMMON_SRCS`, `COMMON_SRCS`, `PCBNEW_SRCS`; `pcbnew_core` STATIC + `pcbnew_core_registrars` OBJECT; `KICAD_EXTRA_SUBDIRS` hook at the end of the top-level file | `common/CMakeLists.txt`, `pcbnew/CMakeLists.txt`, `CMakeLists.txt` | No |
| P07 | Move non-KiCad importer registrations and includes out of `pcb_io_mgr.cpp` into `pcb_io_mgr_importers.cpp`, behind `KICAD_PCB_IO_IMPORTERS` (default ON) | `pcbnew/pcb_io/pcb_io_mgr.cpp` (+ new file), `pcbnew/CMakeLists.txt` | Maybe |
| P08 | Call `set_os_thread_priority` only when `BS_THREAD_POOL_NATIVE_EXTENSIONS` is defined (bs_thread_pool undefines it on unknown platforms, `bs_thread_pool.hpp:80-97`) | `common/singleton.cpp:67-72` | **Yes** (correct on every platform) |
| P09 | libcontext `wasm32` backend: `make_fcontext`/`jump_fcontext` abort with a message; `LIBCONTEXT_HAS_OWN_STACK` | `thirdparty/libcontext/libcontext.{h,cpp}` | No (replaced by a JSPI backend in M1+, adapted from PCBJam, plus the `coroutine.h` ownership fixes, which **are** upstreamable on their own) |
| P10 | *(only if needed)* emscripten branch in `GetRunningMicroSecs` | `libs/core/profile.cpp` | Yes |
| P11 | *(only if R1 forces UTF-8 wx)* `padstack.cpp` `c_str()`, `kicad_io_utils.cpp` UTF-8 `%s` + linear base64 slicing | 2 files | Yes (the base64 one is a perf fix everywhere) |

Not patches (our `web/` layer, zero KiCad edits): Find-module overrides, kiplatform `os/web` +
`port/web`, `fontconfig_web.cpp`, curl/libgit2/nng C stubs, `Standard_Version.hxx` and
`ngspice/sharedspice.h` stub headers, `headless_kiface.cpp`, the harness.

Tier B series (B1–B12 in §2.5): each is a standalone header-hygiene patch, **all upstreamable**,
best proposed upstream one at a time with an issue first. Upstream auto-closes MRs without an
accepted issue, and posting there needs the user's per-post approval.

---

## 7. Next actions (ordered)

1. Decide the repo layout for our layer (`web/` + `core-harness/` in this repo) and create branch
   `web` in `upstream/kicad`.
2. Install emsdk 6.0.13 in WSL; build deps a–g and the wx fork (no UTF-8). Record versions.
3. Apply P01–P06 and P08–P09; configure; iterate on link errors until zero undefined.
4. Build the native oracle and native harness in parallel (separate compute-budget slot).
5. Run tests 1–6; write `docs/build/m0-results.json` and the exit report; decide on Tier B.

## Appendix: evidence

- PCBJam clone: scratchpad `pcbjam/pcbjam` (`9a082484`); fork diff:
  `pcbjam/kicad-fork` partial clone, `git diff --numstat 69cafb90 9257c4b2` → `pcbjam/numstat.txt`.
- Fork comparisons: `gh api repos/KiCad/kicad-source-mirror/compare/10.0...PCBJam:kicad-source-mirror:wasm-port`
  (ahead 153 / behind 174, merge base = tag 10.0.7); vs `master`: ahead 2,242 / behind 6,868.
- wx fork: `gh api repos/wxWidgets/wxWidgets/compare/v3.2.8...PCBJam:wxWidgets:wasm-port` (ahead
  179, merge base `5ff25322`); `include/wx/version.h` 3.2.6; tree has 128 `src/wasm`,
  `include/wx/wasm` files.
- Include-closure scripts: scratchpad `tools/incl.py`, `tools/closure.py`, `tools/wxbase.txt`
  (from wx `build/files` v3.3.1).
- emsdk tags and dates: `gh api repos/emscripten-core/emsdk/tags`; changelog
  `https://github.com/emscripten-core/emscripten/blob/main/ChangeLog.md` (6.0.8: JSPI no longer
  experimental; 7.0.0: libc++ 23).
