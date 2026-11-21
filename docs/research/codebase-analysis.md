# KiCad Codebase Portability Analysis (Browser / WebAssembly / Multi-user)

**Analysed tree:** `gitlab.com/kicad/code/kicad` master, shallow clone at
`upstream/kicad` (read-only).
**Commit:** `4cf939778df04d2b747bb2c4714fc5014a7565c7` ("common: fix missing translations when
running KiCad from a build tree"), committed 2026-11-21 5:56 AM PST (13:56Z).
**Version:** `KICAD_SEMANTIC_VERSION "10.99.0-unknown"` (KiCad 11 development cycle;
`cmake/KiCadVersion.cmake`). Board file format `SEXPR_BOARD_FILE_VERSION 20261031`, schematic
`SEXPR_SCHEMATIC_FILE_VERSION 20261106`.
**Method:** static inspection only (grep/line counts/reading). Nothing was built. Line counts
are non-blank, non-comment lines of `.c/.cpp/.h/.hpp/.inl`, counted by a small script.

> Three facts about this tree change the picture versus older KiCad (≤ 9) and are worth
> knowing up front:
>
> 1. **SWIG/Python bindings are gone.** There is no `scripting/` directory, no SWIG `.i` files,
>    no `find_package(SWIG)`. Scripting is now only the out-of-process IPC API (protobuf + nng).
> 2. **There is a new GPU backend, `GAL_MODERN`, built on a new "RHI"** (render hardware
>    interface) with Vulkan and Metal backends, GLSL 450 shaders compiled to SPIR-V, and
>    WebGPU-style concepts (bind groups, pipelines). `GAL_MODERN` has *no wxWidgets base class*.
>    This is the single most useful thing in the tree for a browser renderer.
> 3. **There is a headless editing server** (`kicad-cli api-server`) with headless board and
>    schematic contexts, full item CRUD over protobuf, and a property-level three-way
>    **diff/merge engine** keyed on item UUIDs. Both are directly relevant to collaboration.

---

## 1. Size

### 1.1 Top-level rollup

| Directory | Files | Hand-written C/C++ LOC | wxFormBuilder-generated (`*_base.cpp/h`) |
|---|---:|---:|---:|
| `pcbnew/` | 1,521 | 417,926 | 26,389 |
| `common/` | 1,081 | 314,649 | 10,710 |
| `eeschema/` | 950 | 287,111 | 14,254 |
| `include/` (shared headers) | 656 | 51,202 | 1,281 |
| `libs/` (kimath, core, sexpr, kiplatform, kinng, snap) | 185 | 35,856 | 0 |
| `3d-viewer/` | 216 | 35,732 | 2,695 |
| `tools/` (dev tools) | 10 | 30,166 | 0 |
| `kicad/` (project manager + kicad-cli + PCM) | 224 | 23,542 | 1,946 |
| `gerbview/` | 101 | 15,471 | 541 |
| `plugins/` (3D model loaders) | 89 | 13,390 | 1,342 |
| `pcb_calculator/` | 134 | 10,416 | 4,185 |
| `pagelayout_editor/` | 53 | 5,628 | 281 |
| `cvpcb/` | 36 | 3,690 | 269 |
| `utils/` | 14 | 1,238 | 0 |
| **First-party total (excl. thirdparty, qa)** | | **≈1,246,000** | **≈63,900** |
| `qa/` (tests + tools) | 1,000 | 223,390 | 474 |
| `thirdparty/` (vendored) | 3,063 | 730,238 | 58 |

Other languages: 4,968 lines of `.proto` (API), ~24,500 lines of CMake, 303 wxFormBuilder
`.fbp` projects (≈450k lines of XML), ~1,950 lines of GLSL, ~17,600 lines of Python (mostly
tests/tools; only one footprint-wizard plugin ships in `pcbnew/python/wizards/qfp`).

### 1.2 Subsystem breakdown (C/C++ incl. generated code)

| Subsystem | LOC | Notes |
|---|---:|---|
| `pcbnew/` root (model + frames) | 87,295 | BOARD, FOOTPRINT, PAD, ZONE, tracks, painter, frames all in one dir |
| `pcbnew/pcb_io/` (all importers/exporters) | 94,586 | `kicad_sexpr/` alone ≈25k (parser 10,760 lines) |
| `pcbnew/dialogs/` | 69,233 | GUI only |
| `pcbnew/tools/` | 49,778 | interactive tools (coroutine-based) |
| `pcbnew/drc/` | 30,737 | DRC engine + providers + rule editor UI |
| `pcbnew/router/` (PNS) | 30,698 | push-and-shove router |
| `pcbnew/exporters/` | 14,967 | STEP/VRML/Gerber/etc. |
| `pcbnew/widgets/` | 10,904 | GUI |
| `pcbnew/api/` | 8,539 | IPC API handlers (incl. headless contexts) |
| `pcbnew/specctra_import_export/` | 6,842 | |
| `pcbnew/generators/` | 6,009 | tuning patterns etc. |
| `pcbnew/constraints/` | 5,386 | |
| `pcbnew/connectivity/` | 4,254 | |
| `pcbnew/netlist_reader/` | 4,705 | |
| `pcbnew/diff_merge/` | 2,308 | board/footprint diff & merge |
| `eeschema/sch_io/` | 78,223 | `kicad_sexpr/` ≈ parser 6,367 lines + writers v9/v10 |
| `eeschema/` root | 73,118 | SCHEMATIC, SCH_SCREEN, SCH_SYMBOL, connection graph, painter |
| `eeschema/dialogs/` | 41,353 | GUI |
| `eeschema/sim/` | 33,225 | ngspice simulator UI + models |
| `eeschema/tools/` | 30,836 | |
| `eeschema/connectivity/` | 11,259 | |
| `eeschema/api/` | 5,287 | |
| `eeschema/erc/` | 4,554 | |
| `eeschema/netlist_exporters/` | 3,818 | |
| `eeschema/diff_merge/` | 1,863 | |
| `common/` root | 115,582 | mixed model + infra + frames |
| `common/dialogs/` | 31,165 | GUI |
| `common/io/` | 29,575 | shared importers (Altium, Eagle, CADSTAR...) |
| `common/gal/` | 29,484 | OpenGL, Cairo, Modern GAL |
| `common/widgets/` | 20,025 | GUI |
| `common/git/` | 13,093 | libgit2 integration |
| `common/tool/` | 10,597 | TOOL_MANAGER, dispatcher, actions |
| `common/plotters/` | 8,882 | PDF/SVG/PS/Gerber/DXF/HPGL |
| `common/rhi/` | 7,491 | new Vulkan/Metal RHI (+ ≈1,000 GLSL lines) |
| `common/database/` | 5,718 | ODBC/SQLite database libraries |
| `common/settings/` | 5,383 | JSON settings |
| `common/api/` | 5,008 | API server, plugin manager |
| `common/jobs/` | 4,910 | job definitions (CLI/jobsets) |
| `common/view/` | 3,485 | VIEW, VIEW_ITEM, controls |
| `common/diff_merge/` | 3,011 | generic 3-way merge engine |
| `common/libraries/` | 2,827 | library tables + LIBRARY_MANAGER |
| `common/font/` | 1,811 | stroke + outline (FreeType/HarfBuzz) fonts |
| `libs/kimath/` | 25,528 | geometry (SHAPE_POLY_SET, Clipper2) |
| `libs/kiplatform/` | 5,587 | OS/port abstraction |
| `libs/core/` | 1,964 | |
| `libs/sexpr/` | 887 | generic s-expr (main parsers use DSNLEXER instead) |
| `libs/kinng/` | 147 | nng wrapper |
| `kicad/cli/` | 6,884 | kicad-cli commands (+ `kicad_cli.cpp`, `jobs_runner.cpp`) |
| `3d-viewer/` | 38,427 | legacy-GL renderer + CPU raytracer |
| `gerbview/` | 16,012 | |

Third-party (vendored) highlights: sentry-native 322k (only with `KICAD_USE_SENTRY`, default
OFF), Eigen 104k, zint 51k, libwmf 42k, glad 32k (generated GL loader), libemf2svg 28k,
nlohmann_json 18k, fmt 14k, VMA 12k (Vulkan allocator), argparse 11k, planegcs 11k, PEGTL 10k,
Clipper2 8k, tinyspline 7k, dxflib 7k, nanodbc 5k, nanosvg 5k, potrace 5k, libcontext 1.6k,
BS::thread_pool 1.5k.

**Rough split:** GUI-only code (dialogs, widgets, frames, generated `_base`) is roughly
250–300k of the ≈1.31M first-party lines. The model/engine/IO core is the larger part.

---

## 2. Third-party dependencies

Source: root `CMakeLists.txt` (lines ~795–1095), sub-directory `find_package` calls,
`vcpkg.json`, and `target_link_libraries` of `kicommon`/`common`.

### 2.1 External (system / vcpkg) dependencies

| Dependency | Version gate | Where used / centrality | WASM plausibility |
|---|---|---|---|
| **wxWidgets** | ≥ 3.2.0 (vcpkg pins 3.3.4). Components: `gl aui adv html core net base propgrid xml stc richtext webview` | Everywhere. 42,165 `wxString` tokens; 10,214 `#include <wx/…>` lines in 2,530 files. **Central.** | wxBase: plausible (portable C++ with platform shims). wxCore/GUI: **no official Emscripten port**. A wxQt build on Qt-for-WebAssembly is a theoretical route but unproven for an app this size. Realistically the GUI is rewritten in web tech and wxBase (or a shim) is kept for the core. |
| **Boost** ≥ 1.71 | compiled: `locale` (+`unit_test_framework` for QA). Header use: algorithm (24 files), ptr_container (13), uuid (12), random (8), range, endian, property_tree, version | Core (KIID uses boost::uuid). | Headers fine. Boost.Locale needs a backend (ICU/iconv/std); plausible. |
| **OpenCASCADE** ≥ 7.5 (msg says 7.6) | STEP/U3D export (`pcbnew/exporters/step`, `exporters/u3d`), 3D loader plugin `plugins/3d/oce`, version string in `common/build_version.cpp` | **Peripheral** (export + 3D model loading). Required at build time today. | Community WASM builds exist (opencascade.js); large (tens of MB). Lazy-load as a separate module. |
| **ngspice** | `eeschema/sim/ngspice.cpp` loads it **at runtime via `wxDynamicLibrary`** (`ngSpice_Init` etc. by `GetSymbol`) | Simulator only. | Community WASM builds exist. Needs static linking instead of dlopen. |
| **Python 3** (interpreter only) | `find_package(PythonInterp)`; `common/api/python_manager.cpp` | Runs IPC API plugins in venvs via `wxExecute`. No embedding. | No subprocesses in the browser. Pyodide in a worker talking the same protobuf API is the plausible analogue. |
| **Protobuf** ≥ 3.15 (vcpkg 6.33.4), **abseil** | `api/` → `kiapi` lib linked into `kicommon`; `SERIALIZABLE` on every item | **Central** (the model's serialization uses it now). | libprotobuf compiles with Emscripten; `protoc` runs on host. |
| **nng** | `libs/kinng` (147 LOC), `ipc://` REP socket on its own thread | API transport only. | No sockets in browser. Replace the transport (in-process call, `postMessage`, or WebSocket to a server). Small seam. |
| **libcurl** | `common/kicad_curl`, HTTP libraries, remote symbol providers, PCM, update check | Peripheral. | Replace with `fetch` (Emscripten fetch API). |
| **Cairo** ≥ 1.12, **Pixman** ≥ 0.30 | CAIRO_GAL (software canvas, printing), plotters/bitmaps | Medium. | Builds with Emscripten. Usable as a software fallback renderer. |
| **FreeType**, **HarfBuzz**, **Fontconfig** | `common/font` outline fonts; text shapes feed DRC/zone fill/plotting | **Central** for correctness (text geometry). | FreeType/HarfBuzz have Emscripten ports. Fontconfig compiles but needs fonts + config in a virtual FS; could be replaced with a fixed font list. |
| **GLM** ≥ 0.9.8 | 3D viewer, GAL, RHI (27 includes) | Low. | Header-only. |
| **OpenGL** + **glad** (vendored loader) | OPENGL_GAL, 3D viewer, `common/kicad_gl` | Current default canvas. | Legacy/compat GL (see §5) does not map to WebGL2 directly. |
| **Vulkan headers / VMA / glslang / spirv-tools / spirv-cross** | `common/rhi` (GAL_MODERN). Shader tools run at build time. | New canvas. | Vulkan does not exist in browsers; a WebGPU `RHI_DEVICE` is needed (see §5). Shader toolchain is host-side and reusable (SPIR-V → WGSL via Tint/naga). |
| **zlib**, **zstd** | compression (zstd for embedded files etc.) | Core. | Trivial. |
| **SQLite3** | `common/database/sqlite_backend.cpp` (database libraries) | Peripheral. | Official WASM build exists. |
| **ODBC** (via vendored nanodbc) | `common/database/odbc_backend.cpp`; Boost.Locale "required by nanodbc" | Peripheral. | **No.** Drop. |
| **libgit2** ≥ 1.5 | `common/git` (17 files), `local_history.cpp` (autosave history is a git repo), `pcbnew/git` | Medium (local history). | WASM builds exist (wasm-git); no network transport without a proxy. |
| **libpng / libjpeg / iconv** | libwmf, libemf2svg, zint | Image import. | Ports exist. |
| **gettext** | translations (`KICAD_BUILD_I18N`) | Build-time. | N/A. |
| Linux only: **GTK3, X11, Wayland, libsecret, Poppler(glib), SPNAV** | `libs/kiplatform` | Platform layer. | Drop; write a `kiplatform` web port. |
| **sentry-native** | optional (`KICAD_USE_SENTRY` OFF) | Telemetry. | Drop. |
| **3Dconnexion SDK** (vendored headers) | navlib for SpaceMouse | Peripheral. | Drop. |

### 2.2 Vendored (thirdparty/) libraries

All of these are plain C/C++ and should compile under Emscripten, except where noted:
argparse, clipper2, compoundfilereader, delaunator, dxflib_qcad, dynamic_bitset, eigen,
expected, fast_float (has `__EMSCRIPTEN__` handling), fmt, gzip-hpp, json_schema_validator,
lemon, libemf2svg, libpopcnt, libwmf, magic_enum, markdown2html, nanodbc (**no**: needs ODBC),
nanoflann, nanosvg, nlohmann_json (has Emscripten handling), pegtl, picosha2, planegcs, potrace,
rapidcsv, rectpack2d, rtree, thread-pool (needs pthreads), tinyspline, turtle, vma (Vulkan
only), zint, glad (has `GLAD_PLATFORM_EMSCRIPTEN`), sentry-native (drop).

**`libcontext` is the one vendored blocker**: it is hand-written per-ABI assembly
(x86/x64/ARM64/PPC/RISC-V; MASM `.asm` files for Windows) used by `include/tool/coroutine.h`
for the tool framework's stackful coroutines. There is no WASM variant; see §7.3.

---

## 3. wxWidgets entanglement in the document model and engines

### 3.1 Method

`#include <wx/…>` lines were classified as **wxBase** (non-GUI: string, log, filename, intl,
ffile, file, dir, datetime, tokenzr, regex, streams, variant, any, translation, stdpaths,
xml...), **GDI value types** (gdicmn = wxPoint/wxSize/wxRect, colour, font, image, bitmap,
pen, brush, icon; these live in wxCore but are mostly used as value types), and **GUI**
(everything else: windows, controls, dialogs, DCs, aui, stc...).

### 3.2 Whole tree

First-party code (5,241 files): **3,120** wxBase includes, **1,578** GDI-type includes,
**4,912** GUI includes. Most-included headers:

| Header | Count | Class |
|---|---:|---|
| `wx/string.h` | 816 | base |
| `wx/log.h` | 468 | base |
| `wx/filename.h` | 386 | base |
| `wx/sizer.h` | 377 | GUI |
| `wx/settings.h` | 368 | GUI |
| `wx/intl.h` | 362 | base |
| `wx/gdicmn.h` | 338 | GDI types |
| `wx/colour.h` | 319 | GDI types |
| `wx/stattext.h` | 312 | GUI |
| `wx/font.h` | 307 | GDI types |
| `wx/artprov.h` | 304 | GUI |
| `wx/xrc/xmlres.h` | 302 | GUI (wxFormBuilder boilerplate) |
| `wx/button.h` | 285 | GUI |
| `wx/panel.h` | 253 | GUI |
| `wx/image.h` | 230 | GDI types |
| `wx/bitmap.h` | 211 | GDI types |
| `wx/textctrl.h` | 205 | GUI |
| `wx/checkbox.h` | 199 | GUI |
| `wx/dialog.h` | 192 | GUI |
| `wx/msgdlg.h` | 134 | GUI |

GUI-ish token counts across the tree: `wxWindow` 2,761, `wxSize` 2,625, `wxPoint` 1,293,
`DisplayErrorMessage` 289, `wxMessageBox` 257, `wxSafeYield` 55, `KIDIALOG` 70,
`ShowModal()/ShowQuasiModal()` 567 call sites.

### 3.3 Per engine

| Engine | Files | wxBase incl. | GDI-type incl. | GUI incl. | `wxString` uses | GUI leaks found |
|---|---:|---:|---:|---:|---:|---|
| PCB model (board, board_item, footprint, pad, padstack, pcb_track, zone, shapes, text, nets, design settings) | 28 | 11 | 0 | 1 | 719 | `board_item.cpp` `#include <wx/msgdlg.h>` + 4× `wxMessageBox("virtual BOARD_ITEM::Rotate used, should not occur")` (dead-path assertions). `GetMsgPanelInfo(EDA_DRAW_FRAME*, …)` overrides take a frame pointer (24 refs). |
| PCB s-expr IO (`pcb_io/kicad_sexpr`) | 9 | 15 | 0 | 2 | 271 | `pcb_io_kicad_sexpr.cpp:4152` `if( !Pgm().IsGUI() \|\| wxMessageBox(..."Library Not Found"...) )`; parser `#include <wx/window.h>` + `dynamic_cast<wxWindow*>( m_progressReporter )` (line 2762); `wxImage` used for embedded reference images. |
| PCB connectivity | 11 | 6 | 0 | 0 | 84 | none (uses `PROGRESS_REPORTER` interface only) |
| DRC core (`pcbnew/drc/*.cpp/h`, excl. `rule_editor/`) | 61 | 6 | 0 | 0 | 556 | none (uses `REPORTER`/`PROGRESS_REPORTER`); `rule_editor/` is GUI |
| Zone filler | 2 | 1 | 0 | 0 | 2 | `ZONE_FILLER::Fill( …, wxWindow* aParent )` and 3× `KIDIALOG` confirmation prompts (lines 1650, 1938, 1955) |
| PNS router core (`pns_*.cpp/h`) | 80 | 12 | 0 | 0 | 293 | Core clean. The board adapter `pns_kicad_iface.cpp:1999` shows a `KIDIALOG`. Tool/dialog files (`router_tool.cpp` etc.) are GUI. |
| Schematic model (schematic, sch_screen, sch_symbol, sch_item, lib_symbol, sheets, pins, lines, labels, fields, connection graph) | 28 | 25 | 2 | 1 | 1,728 | `sch_symbol.cpp` includes `widgets/msgpanel.h`; `connection_graph.cpp` includes `widgets/ui_common.h`; `schematic.cpp` reads `Pgm().GetCommonSettings()`; one `wx/menu.h` include |
| Schematic s-expr IO | 12 | 15 | 0 | 0 | 254 | parser calls `Pgm().GetLanguageTag()` for Fontconfig font lookup; `wxImage` for bitmaps |
| ERC | 12 | 6 | 0 | 0 | 179 | `Pgm().GetLibraryManager()` (2×); `SCH_EDIT_FRAME` refs (6) |
| eeschema connectivity dir | 58 | 23 | 0 | 0 | 486 | none |
| Netlist exporters | 20 | 5 | 0 | 0 | 400 | one `DisplayError` |
| `libs/kimath` | 106 | 12 | 1 | 0 | 18 | none (wx used for `wxLogTrace`/`wxASSERT`, `vector2wx.h` conversions) |
| `libs/core` | 25 | 8 | 1 | 1 | 50 | `core/raii.h` includes `wx/window.h` |
| `common/view` | 7 | 5 | 0 | 0 | 11 | `wx_view_controls.cpp` is the wx input adapter; `view.cpp` itself only uses `wx/log.h` |
| `common/io` (shared importers) | 89 | 111 | 1 | 0 | 1,543 | none |
| `common/font` | 8 | 4 | 0 | 0 | 83 | none |

### 3.4 Structural (non-include) coupling in the model

These matter more than the include counts:

- **`EDA_ITEM : public KIGFX::VIEW_ITEM, public SERIALIZABLE`** (`include/eda_item.h:97`). Every
  model object *is* a view item. `view/view_item.h` includes `gal/gal.h`, and
  `graphics_abstraction_layer.h` includes `pgm_base.h` and `settings/common_settings.h`. The
  rendering abstraction is therefore compiled into the model, although only as interfaces
  (no wx window).
- **`INSPECTABLE`** (property system base) uses `wxAny` / `wxVariant` (wxBase).
- **`COLOR4D`** (`include/gal/color4d.h`) includes `wx/colour.h` (wxCore) for conversions.
- **`BITMAP_BASE`** (reference images in boards and schematics) stores a `wxImage*` and relies
  on wxImage handlers for PNG/JPEG decode. That ties model-level image items to wxCore.
- `EDA_ITEM::GetMsgPanelInfo( EDA_DRAW_FRAME*, std::vector<MSG_PANEL_ITEM>& )` and
  `GetMenuImage() → BITMAPS` are UI hooks on the model base class (forward-declared only).
- **`PGM_BASE` singleton (`Pgm()`)**: owns settings manager, library manager, thread pool,
  language. `PGM_BASE::App()` returns a `wxApp&`. Engines mostly avoid it: `Pgm()` appears 0×
  in board/footprint/pad/zone/track/text/drc/router/connectivity/zone_filler, 1× in
  `schematic.cpp`, 2× in ERC, 1× in `eda_text.cpp`, 1× in each s-expr parser. Engines instead
  read `ADVANCED_CFG::GetCfg()` (zone filler 10×, router 12×, ERC 31×).
- `wxString` is the universal string type in the model (≈1,700 uses in the schematic model
  files alone). Keeping wxBase (or a drop-in `wxString`) is far cheaper than replacing it.

### 3.5 Verdict

The document model and the heavy engines (connectivity, DRC core, PNS core, zone filler,
s-expr IO, ERC, netlisters) depend on **wxBase** heavily but on **wxCore/GUI only
incidentally**: about a dozen call sites (message boxes, `KIDIALOG` prompts, a `wxWindow*`
parent parameter, `wxImage` for bitmaps, `wxColour` conversions, `wxPoint/wxSize` value types)
plus the `GetMsgPanelInfo` virtual. These are mechanical to stub or route through callbacks.
The structural couplings worth an upstream-style refactor are `EDA_ITEM → VIEW_ITEM` (fine to
keep), `BITMAP_BASE → wxImage` and `COLOR4D → wxColour`.

---

## 4. kicad-cli, KIWAY and kifaces

### 4.1 How kicad-cli runs headless

`kicad/kicad_cli.cpp`:

```cpp
KIWAY Kiway( KFCTL_CPP_PROJECT_SUITE | KFCTL_CLI );
static PGM_KICAD program;
struct APP_KICAD_CLI : public wxAppConsole { ... };
IMPLEMENT_APP_CONSOLE( APP_KICAD_CLI )
```

It is a `wxAppConsole` (no GUI event loop, no display connection), and code checks
`Pgm().IsGUI()` (33 call sites in common/pcbnew/eeschema) to skip prompts. The CLI command
sources (`kicad/cli/*`, 126 files) contain zero wx GUI includes.

**But it links the full GUI stack.** `kicad/CMakeLists.txt` links `kicad-cli` against `common`,
`gal`, `kicommon`, `core`, `pcm` and `${wxWidgets_LIBRARIES}` (the same component list as the
GUI: gl, aui, adv, html, core, net, base, propgrid, xml, stc, richtext, webview), and at runtime
it loads `_pcbnew.kiface` / `_eeschema.kiface`, which contain every dialog and frame. On Linux,
`kiplatform` requires GTK3/X11/Wayland/libsecret/Poppler at link time.

**What this tells us:** the core is *runtime*-separable from the GUI (the same code paths run
without a display), but it is not *build*-separable. There is no "model-only" library:
`pcbcommon` contains `board.cpp`, `footprint.cpp`, `board_commit.cpp` and also
`pcb_base_frame.cpp`; `pcbnew_kiface_objects` mixes the s-expr IO, DRC, zone filler, tools and
all dialogs. A web build needs a new CMake target graph that picks the model/engine sources
and stubs the GUI bits listed in §3.3.

### 4.2 KIWAY / kiface architecture and static linking

- Each editor is a `MODULE` library (`add_library( pcbnew_kiface MODULE pcbnew.cpp )`, output
  `_pcbnew.kiface`) built from an `OBJECT` library (`pcbnew_kiface_objects`).
- `KIWAY::KiFACE()` (`common/kiway.cpp:271-307`) loads it with `wxDynamicLibrary::Load(…,
  wxDL_NOW | wxDL_GLOBAL)`, then `GetSymbol( KIFACE_INSTANCE_NAME_AND_VERSION )` and calls the
  getter, which is `extern "C" KIFACE* KIFACE_1(...)` (`include/kiway.h:110, 594-600`).
- **A static path already exists**: `common/single_top.cpp:350-366` under
  `#if !defined(BUILD_KIWAY_DLL)` takes `&KIFACE_GETTER` directly and calls
  `Kiway.set_kiface(...)`. The comment says only pcb_calculator uses it today.
- **QA already links the editor objects statically**: `qa/tests/pcbnew/CMakeLists.txt` links
  `pcbnew_kiface_objects`, `connectivity`, `pcbcommon`, `pnsrouter`, `gal`, `common` and the IO
  libs into a test executable. That is evidence the model and engines work without the DSO.
- **Obstacle to a single static image with both editors:** every kiface exports the same
  `extern "C"` symbol `KIFACE_1`, so pcbnew and eeschema would collide when linked together.
  A rename per face (or a registry) is a small patch. `kicommon` and `gal` are `SHARED`, which
  is just a CMake switch.
- Emscripten does support dynamic linking (`MAIN_MODULE`/`SIDE_MODULE`), but it is slower and
  heavier; static linking with renamed getters is the better fit.

---

## 5. Rendering

### 5.1 Layering

```
model item (EDA_ITEM is-a VIEW_ITEM)
   └─ KIGFX::VIEW            common/view/view.cpp (2,775 lines): per-layer R-trees, LOD,
                             visibility, cached groups, dirty flags. wx-free except wxLogTrace.
        └─ KIGFX::PAINTER    PCB_PAINTER (4,349 lines), SCH_PAINTER (3,862): item → GAL calls
             └─ KIGFX::GAL   abstract immediate-style API + group caching
                  ├─ OPENGL_GAL : GAL, HIDPI_GL_CANVAS (: wxGLCanvas)
                  ├─ CAIRO_GAL  : CAIRO_GAL_BASE, wxWindow   (CAIRO_PRINT_GAL for printing)
                  └─ GAL_MODERN : GAL                         (no wx base; RHI)
EDA_DRAW_PANEL_GAL : wxScrolledCanvas   common/draw_panel_gal.cpp, owns VIEW + GAL, picks backend
WX_VIEW_CONTROLS                         wx mouse/keyboard → VIEW pan/zoom
```

Backends are chosen in `EDA_DRAW_PANEL_GAL::SwitchBackend` (`draw_panel_gal.cpp` ~1483-1598):
`GAL_TYPE_OPENGL = 1`, `GAL_TYPE_CAIRO = 2`, `GAL_TYPE_MODERN = 3` ("RHI implementation, Vulkan
or Metal on macOS"). OpenGL is the default with Cairo as fallback (`class_draw_panel_gal.h:80-94`).

### 5.2 OPENGL_GAL

- Loader: vendored **glad** (`gladLoaderLoadGL`), requires `GLAD_GL_VERSION_2_1`
  (`opengl_gal.cpp:3438`); context through `wxGLContextAttrs` (`common/kicad_gl/gl_context_mgr.cpp`).
- Shaders: `#version 120` (`common/gal/shaders/kicad_vert.glsl`, `kicad_frag.glsl`,
  `xor_diff_*`), plus SMAA anti-aliasing passes.
- **Compatibility profile, mixed old and new GL.** Call counts across `common/gal/opengl` and
  `hidpi_gl_canvas.cpp`: `glTexCoord2f` 26, `glVertex2f` 21, `glMatrixMode` 19, `glPushMatrix`/
  `glPopMatrix` 11 each, `glLoadIdentity` 9, `glBegin`/`glEnd` 6, `glEnableClientState` 4,
  `glColor4f` 4, `glMapBuffer` 6, `glCopyBufferSubData` 3, alongside VBOs (`glBindBuffer` 18,
  `glBufferData` 5) and shaders. Geometry goes through VBO "containers"
  (`cached_container_gpu.cpp`, `vertex_manager.cpp`), but the fixed-function matrix stack,
  immediate-mode quads for compositing/bitmaps and client-state arrays remain.
- Not portable to WebGL2 without rework (no fixed-function pipeline, no `glMapBuffer`, GLSL ES
  3.00 instead of 1.20). Emscripten's `LEGACY_GL_EMULATION` covers some of it but is slow and
  incomplete.
- The 3D viewer is worse: `glBegin` 28, `glVertex*` 93, display lists (`glNewList` 4,
  `glCallList` 17), fixed-function lighting (`glLight*` 21, `glMaterial*` 22). It also has a CPU
  raytracer (`3d-viewer/3d_rendering/raytracing`), which is portable.

### 5.3 CAIRO_GAL

Software rasterizer drawing into a `wxWindow` via wx DCs. `CAIRO_GAL_BASE : GAL` is separable
from the window. Cairo + Pixman compile under Emscripten, so a Cairo backend blitting into a
`<canvas>` 2D context is the fastest path to *pixels on screen*, at software speed.

### 5.4 GAL_MODERN + RHI (the important one)

- `include/gal/gal_modern.h`: "GAL that turns drawing commands into instanced primitives for
  the RHI device. **It has no wxWidgets base so it can run headless.**
  EDA_DRAW_PANEL_GAL_MODERN does the wx integration." It is a retained scene
  (`HasRetainedScene()`), with scene layers, LOD, typed pads, a glyph atlas and per-group placement.
- `include/rhi/rhi_device.h` is an abstract device: buffers, textures, shaders, pipelines,
  render passes, framebuffers, **bind group layouts / bind groups**, optional compute. That is
  WebGPU's object model almost one-to-one.
- `enum class RHI_BACKEND { NONE, VULKAN, METAL }`. Backend sizes: `rhi_vulkan_device.cpp`
  6,014 lines, `rhi_metal_device.mm` 2,493 lines; whole RHI ≈7.5k LOC plus `gal_modern.cpp`
  4,345 lines.
- Shaders: 23 GLSL `#version 450` files in `common/rhi/shaders` (pcb_track, pcb_arc, pcb_pad,
  pcb_zone, sch_wire, grid, cursor, bitmap, compositor, SDF quads, glyph atlas, element cull).
  `cmake/RHIShaderCompilation.cmake` compiles them with glslangValidator → SPIR-V
  (→ MSL via spirv-cross on Apple) and embeds them as C++ headers.
- `RENDER_THREAD` (`common/rhi/render_thread.cpp`, 2,550 lines) runs the device on its own
  `std::thread`.
- Surface: `rhi_surface.h` takes a native handle (HWND / NSView / X11 Window / wl_surface).
  A browser canvas would be another handle type.
- GPU compute exists (`GPU_COMPUTE`) but no engine uses it yet (only `qa/tests/common/test_rhi_compute.cpp`).

**How hard is a WebGPU or WebGL2 backend?**

| Option | Effort | Notes |
|---|---|---|
| **WebGPU `RHI_DEVICE`** (via Emscripten's WebGPU bindings / Dawn's `emdawnwebgpu`) | **Medium**: one new device implementation, roughly the size of the Metal one (≈2.5–6k lines), plus SPIR-V → WGSL translation of 23 shaders in the existing host toolchain (Tint or naga). | Best fit: the RHI already uses WebGPU-shaped concepts, GAL_MODERN has no wx base, and the Metal backend proves the RHI is not Vulkan-only. Needs a decision on the render thread (pthreads + OffscreenCanvas, or run on the main thread). |
| WebGL2 port of OPENGL_GAL | Medium–high | Must remove the fixed-function/matrix-stack code, `glMapBuffer`, and port GLSL 1.20 → ES 3.00. Throwaway if GAL_MODERN becomes the default upstream. |
| Cairo → canvas 2D | Low | Quick bring-up and fallback, slow on large boards. |
| 3D viewer | High (GL path) / Low (raytracer) | Defer; use the raytracer or a separate WebGL/three.js viewer fed from exported geometry. |

GAL itself is decoupled from wx except for the concrete OpenGL/Cairo canvases and
`EDA_DRAW_PANEL_GAL`. VIEW and the painters are reusable as-is.

---

## 6. Edit/commit model as a collaboration hook

### 6.1 What exists

- **`COMMIT`** (`include/commit.h`): stages `CHT_ADD`, `CHT_REMOVE`, `CHT_MODIFY` (+ `CHT_DONE`)
  entries. Each `COMMIT_LINE` holds `m_item`, `m_copy` (a clone taken **before** modification)
  and `m_screen`. `Push()` applies/finalizes, `Revert()` restores copies.
- **`BOARD_COMMIT`** (`pcbnew/board_commit.cpp`, 1,099 lines) and **`SCH_COMMIT`**
  (`eeschema/sch_commit.cpp`, 918 lines). Constructors take a frame, a tool or a
  `TOOL_MANAGER`. Headless construction via `TOOL_MANAGER` is used by the API
  (`pcbnew/api/headless_pcb_context.cpp` creates a `TOOL_MANAGER` with no view/frame).
- `BOARD_COMMIT::Push` does `board->Add/Remove(…, BULK)`, calls
  `board->OnItemsCompositeUpdate( added, removed, changed )` (→ `BOARD_LISTENER`s), and, only if
  a frame exists, `frame->SaveCopyInUndoList(...)`, `OnModify()`, 3D refresh, and possibly an
  **automatic zone refill** (`m_AutoRefillZones`, line 290).
- **Undo/redo** = `PICKED_ITEMS_LIST` of `ITEM_PICKER {status, item, link(copy), screen,
  groupId}` stored on the **frame**. `UNDO_REDO` kinds: CHANGED, NEWITEM, DELETED, LIBEDIT,
  LIB_RENAME, DRILLORIGIN, GRIDORIGIN, PAGESETTINGS, REPEAT_ITEM, VARIANTS.
- **Listeners:** `BOARD_LISTENER` (`pcbnew/board.h:374-385`): `OnBoardItem(s)Added/Removed/
  Changed`, `OnBoardNetSettingsChanged`, `OnBoardSelectionChanged`,
  `OnBoardHighlightNetChanged`, `OnBoardRatsnestChanged`, `OnBoardCompositeUpdate`.
  `SCHEMATIC_LISTENER` (`eeschema/schematic.h:85-94`): `OnSchItemsAdded/Removed/Changed`,
  `OnSchSheetChanged`, `OnSchSelectionChanged`.
- **Identity:** `KIID` on every `EDA_ITEM` (boost::uuid, `include/kiid.h`); legacy 8-hex
  timestamp IDs still parse. Schematic symbol instances are addressed by `KIID_PATH`
  (sheet-path + item). The API's `Net` message says "net codes are no longer used in KiCad";
  nets are identified by name.
- **Serialization per item:** `SERIALIZABLE::Serialize/Deserialize( google::protobuf::Any& )`
  is implemented for essentially every item type: PCB (34 impls: FOOTPRINT, PAD, PADSTACK,
  PCB_TRACK/ARC/VIA, ZONE, PCB_SHAPE, PCB_TEXT/TEXTBOX, PCB_FIELD, dimensions, PCB_GROUP,
  PCB_TABLE/CELL, PCB_BARCODE, PCB_REFERENCE_IMAGE, PCB_POINT, PCB_MARKER, BOARD_STACKUP,
  PCB_CONSTRAINT, PCB_TUNING_PATTERN, ...) and schematic (23: SCH_SYMBOL, LIB_SYMBOL, SCH_PIN,
  SCH_SHEET, SCH_SHEET_PIN, SCH_LINE, SCH_JUNCTION, SCH_NO_CONNECT, labels, SCH_FIELD,
  SCH_TEXT/TEXTBOX, SCH_SHAPE, SCH_BITMAP, SCH_TABLE/CELL, SCH_GROUP, SCH_RULE_AREA, SCH_MARKER).
  The s-expr formatter can also emit single items (clipboard path:
  `PCB_IO_KICAD_SEXPR::Parse( const wxString& )` via `STRING_LINE_READER`).
- **Property system:** `PROPERTY_MANAGER` / `INSPECTABLE` gives typed get/set per named property.
- **3-way merge engine:** `common/diff_merge/*`, `include/diff_merge/*`, `pcbnew/diff_merge/*`,
  `eeschema/diff_merge/*` (≈7k LOC). `KICAD_MERGE_ENGINE` resolves conflicts **per property,
  not per item** ("we moved it" + "they renamed it" auto-merge), has an `IDENTITY_RECONCILER`,
  `MERGE_PLAN`, `PCB_MERGE_APPLIER`/`SCH_MERGE_APPLIER`, and validators. It backs
  `kicad-cli … mergetool` and a git merge driver.

### 6.2 Assessment

**Capturing local mutations.** Hooking `BOARD_COMMIT::Push`/`SCH_COMMIT::Push` (or a
`BOARD_LISTENER`/`SCHEMATIC_LISTENER` + the commit's entry list) captures nearly all
user-visible edits as (KIID, change type, before-copy, after-item). Each after-state serializes
to protobuf today. The model is **state-based, not operation-based**: a commit says "item X now
looks like this", not "moved by (dx, dy)". For collaboration that means:

- Op = `{kiid, type, protobuf-after}` (or a per-property delta computed against `m_copy` with
  the merge engine's property differ). Property-level deltas give the best concurrency, and the
  merge engine already defines that granularity.
- Interactive drags mutate the live item many times before one `Push`, so remote peers see only
  the final state. Live "ghost" previews need a separate ephemeral channel.

**Applying remote ops.** The API's `CreateItems/UpdateItems/DeleteItems` handlers
(`API_HANDLER_SCH::handleCreateUpdateItemsInternal`, board equivalent) already do
"deserialize, then apply inside a COMMIT", which is the template for a remote-op applier.
Applying through a commit keeps connectivity, ratsnest, view and listeners in sync. Remote
ops must not enter the local undo stack as local actions, and must not re-trigger side
effects such as auto zone refill on every peer (decide: refill on one authority, or treat
zone fills as derived data that each client recomputes deterministically).

**Mutations that bypass commits (found so far):**

1. **Board Setup / design rules / net classes / project settings.**
   `PCB_EDIT_FRAME::ShowBoardSetupDialog` (`pcb_edit_frame.cpp:~1902-1940`) edits
   `BOARD_DESIGN_SETTINGS`/project JSON directly, then just `OnModify()`; the comment says "We
   don't know if anything was modified". No commit, no undo. These live in `.kicad_pro`
   (JSON), not in the board file.
2. **Netinfo repairs**: `board_editor_control.cpp:852,872` `board()->Add( netinfo )` while
   re-parenting orphaned nets.
3. **Temporary items**: `drawing_tool.cpp:2783-2816` adds a grid item directly to the board
   during placement, then removes it and re-adds through a commit (benign).
4. **Viewer frames** (`footprint_viewer_frame.cpp:244,725`) add footprints to a private board
   (not shared state).
5. **Derived state** mutated outside commits by design: connectivity/ratsnest, schematic
   connection graph (`SCH_CONNECTION` objects), zone fill polygons when filled outside a
   commit, DRC markers, net highlighting, selection flags.
6. **Undo of non-item state** uses special `UNDO_REDO` kinds (page settings/title block,
   grid/drill origin, variants). They go through the undo list but not through item listeners.
7. `board.cpp:1728`: "This is redundant with BOARD_COMMIT::Push but necessary to support SWIG
   interaction until the SWIG API is completely removed (since it doesn't use the commit
   system)". SWIG is gone, so this is a leftover safety net that hints at other non-commit
   paths.

Collaboration therefore needs (a) the commit hook for items, (b) a separate, explicit op type
for settings documents (`.kicad_pro` JSON sections, design rules `.kicad_dru`), and (c) rules
for which derived state is synced versus recomputed.

---

## 7. Threading and I/O

### 7.1 Threads

- Thread pool: vendored **BS::thread_pool v5.0** (`thirdparty/thread-pool/bs_thread_pool.hpp`),
  aliased `using thread_pool = BS::priority_thread_pool;` (`include/thread_pool.h`), obtained via
  `GetKiCadThreadPool()` (from `PGM_BASE` or created standalone). 43 files call it, including:
  connectivity (`connectivity_algo.cpp`, `connectivity_data.cpp`, `topo_match.cpp`), DRC (engine,
  cache generator and 10 test providers), `zone_filler.cpp`, `zone_utils.cpp`, `pns_node.cpp`,
  `tracks_cleaner.cpp`, `board.cpp`, `eeschema/connection_graph.cpp`, the library manager, local
  history, STEP export, Altium import, the 3D raytracer.
- Other threading: `std::thread` in 24 files (render thread, Vulkan device, nng listener, SQLite
  DB worker, library manager, PCM, local history...), `std::async` in 8 files, `wxThread` in 15
  files (85 lines), `std::mutex` in 130 files, `std::atomic` in 82 files.
- **Blocking main-thread waits:** long operations wait on futures in a loop while pumping the UI,
  e.g. `zone_filler.cpp:1761-1773` (`ret.wait_for( 100ms )` + `m_progressReporter->KeepRefreshing()`).
  `wxSafeYield`/`wxYield` appear in 37 files.

**WASM implications:** Emscripten pthreads (SharedArrayBuffer, which needs cross-origin
isolation headers COOP/COEP) make BS::thread_pool and `std::thread` work, so the engines can
stay parallel. But the browser main thread must never block on `wait_for`/mutexes. Run the whole
C++ core in a **worker** (with its own pthreads) and keep the UI thread in JS, or restructure
the wait loops.

### 7.2 Blocking file I/O and storage

Counts in first-party code: `FileExists/DirExists` 550 lines in 182 files; `wxDir` 130 lines/53
files; `wxRenameFile/wxCopyFile/wxRemoveFile` 168/65; `std::fstream` family 108/42;
`wxFileInputStream`-family 96/41; `wxFFile` 80/39; `wxFile` 64/47; `fopen/wxFopen` 51/39;
`FILE_LINE_READER` 54/26; `FILE_OUTPUTFORMATTER` 44/21; `std::filesystem` 115/23;
`wxStandardPaths` 49/20; `wxExecute/wxProcess` 71/19.

Good seams that already exist:

- Parsers read from an abstract `LINE_READER` (`PCB_IO_KICAD_SEXPR::DoLoad( LINE_READER&, … )`;
  `STRING_LINE_READER` exists). Writers go through `OUTPUTFORMATTER`
  (`FormatBoardToFormatter( OUTPUTFORMATTER*, … )`). Board/schematic I/O can be done fully in
  memory with little change; the API already has `SaveDocumentToString`.
- Footprint libraries (`.pretty`) are **directories of files** enumerated with `wxDir`
  (`pcb_io_kicad_sexpr.cpp:148, 3985, 4289`); symbol libraries are single files. Both need a
  directory-capable VFS.

What needs a virtual filesystem (Emscripten MEMFS/IDBFS/OPFS or a custom backend):

| Data | Where it is resolved |
|---|---|
| User settings (JSON: `kicad_common.json`, `pcbnew.json`, `eeschema.json`, colors, hotkeys) | `SETTINGS_MANAGER`, `PATHS::GetUserSettingsPath()` (wxStandardPaths) |
| Global library tables `fp-lib-table`, `sym-lib-table`, `design-block-lib-table` | `common/libraries/library_manager.cpp:376, 538, 609, 690` (`PATHS::GetUserSettingsPath()`), env vars `KICADn_FOOTPRINT_DIR`, `KICADn_SYMBOL_DIR`, `KICADn_3RD_PARTY` |
| Project library tables and project files (`.kicad_pro`, `.kicad_prl`, `.kicad_dru`) | project directory |
| Stock libraries (thousands of `.kicad_mod`, `.kicad_sym`), 3D models (STEP/WRL, very large), templates, drawing sheets | `PATHS::GetStock*Path()` |
| Fonts | Fontconfig search paths |
| Local history (a libgit2 repository) | `common/local_history.cpp` (3,255 lines) |
| Autosave, lock files, backups | `lockfile.h`, `history_lock.cpp` |

Stock libraries are too big to preload; they need a lazy, fetch-backed VFS (or a library
server) keyed on the library tables.

### 7.3 Coroutines and modal loops (main-loop structure)

- Interactive tools are **stackful coroutines** (`include/tool/coroutine.h`) built on
  `libcontext` assembly with `mmap/mprotect` stacks. There are 87 `Wait()` calls across 38 tool
  files. WebAssembly has no native stack switching today: options are Emscripten **Asyncify
  fibers** (`emscripten_fiber_*`, code-size and speed cost), JSPI-based stack switching (newer
  and browser-dependent), or rewriting tools as C++20 coroutines/state machines (large).
- 567 `ShowModal()/ShowQuasiModal()` call sites use nested event loops. In a web UI these become
  async dialogs. This only matters if the wx GUI is ported. With a web-native UI the C++ side
  never shows dialogs.

---

## 8. Scripting and plugins

### 8.1 SWIG

**Removed.** No `scripting/` directory, no SWIG interface files, no SWIG CMake logic; the only
first-party Python is the sample footprint wizard and test/tool scripts. Leftovers: comments in
`board.cpp:1601, 1728`, `settings_manager.cpp:1133`, and PCM's `UsesSWIGRuntime()` /
`PCM_PACKAGE_RUNTIME::PPR_SWIG` vs `PPR_IPC`, which now classify legacy packages
(`kicad/pcm/pcm.cpp:729-758, 883`). For a browser port this is good news: there is no
in-process Python to carry.

### 8.2 IPC API

- **Protos** (`api/proto`, 27 files, 4,968 lines):
  - `common/`: `envelope.proto` (`ApiRequest{header, google.protobuf.Any message}` /
    `ApiResponse`, status codes incl. `AS_BUSY`, `AS_UNIMPLEMENTED`), `tasks.proto`;
    `commands/` base (15 messages), editor (48), project (16), library (15), cross-probe (11),
    variant (10); `types/` base (43), library (5), project_settings (6), wizards (11), jobs,
    embedded_files, variants, enums.
  - `board/`: `board.proto` (15), `board_types.proto` (80 messages, 2,139 lines),
    `board_commands.proto` (60), `board_jobs.proto` (20), `board_rules.proto` (18),
    `board_tasks.proto` (4).
  - `schematic/`: `schematic_types.proto` (44), `schematic_commands.proto` (5),
    `schematic_jobs.proto` (11), `schematic_rules.proto` (4), `schematic_tasks.proto` (3).
- There are **no protobuf `service`/`rpc` definitions**. Dispatch is by `Any` type URL to
  handlers registered with `registerHandler<Request, Response>`.
- **Handler counts:** common 33, pcbnew 95, eeschema 47.
  - Common/editor: `GetVersion, Ping, GetPaths, GetNetClasses/SetNetClasses, …Assignments,
    GetTextExtents, GetTextAsShapes, ExpandTextVariables, Get/SetTextVariables,
    Open/Close/CloseAll/CreateDocument, GetTaskStatus, BeginCommit, EndCommit, CreateItems,
    UpdateItems, DeleteItems, HitTest, GetDocumentModifiedState, Get/SetTitleBlockInfo,
    GetLibraryItems, GetLibraryStatuses, ReloadLibrary, GetItemsFromLibrary, LoadAllLibraries`.
  - Board adds stackup, enabled/visible/active layers, design rules + custom rules, origins,
    nets (`GetNets`, `GetItemsByNet`, `GetConnectedItems`, `GetNetClassForNets`),
    `ImportNetlist`, `ImportSpecctraSession`, `RefillZones`, pad polygons, `InjectDrcError`,
    appearance and plot settings, `FlipItems`, `PlaceFootprintFromLibrary`,
    `InteractiveMoveItems`, embedded files, and board jobs/tasks (DRC etc.).
  - Schematic: documents (save/save-as/save-copy/revert, `SaveDocumentToString`,
    `SaveSelectionToString`), `GetItems/GetItemsById`, selection, `FocusOnItems`, export jobs
    (SVG/DXF/PDF/PS/PNG/netlist/BOM), `GetSchematicHierarchy`, `Get/SetPageSettings`,
    `GetSchematicNetlist`, cross-probe, ERC task, `HighlightNets`, variants (8 commands),
    `PlaceSymbolFromLibrary`, plus symbol-editor and library handlers.
  - **Schematic item coverage is now complete for editing**: `API_HANDLER_SCH` implements
    `createItemForType`, `handleCreateUpdateItemsInternal` and `deleteItemsInternal` for
    junctions, no-connects, bus entries, lines, shapes, rule areas, bitmaps, text boxes, text,
    tables, all label kinds, groups, symbols and sheets (`api_handler_sch.cpp:84-101`), with
    pins and sheet pins as children. It is still narrower than the board API: there is no
    schematic counterpart to `Get/SetBoardDesignRules` (ERC settings exist only as
    `schematic_rules.proto` result/severity/exclusion types used by the ERC task), no
    schematic layer/appearance commands, and fewer net/connectivity queries (only
    `GetSchematicNetlist`, `HighlightNets`).
- **Transport:** nng `rep0` socket on `ipc://<socket path>`, listener on its own `std::thread`
  (`libs/kinng/src/kinng.cpp:61, 99-139`). Requests are marshalled to the UI thread via
  `wxEvtHandler::QueueEvent` (`common/api/api_server.cpp:260`).
- **Headless mode:** `kicad-cli api-server [path] [--socket]` (`kicad/cli/command_api_server.cpp`)
  runs the server without a GUI, with `HEADLESS_PCB_CONTEXT`, `HEADLESS_SCH_CONTEXT`,
  `HEADLESS_FOOTPRINT_CONTEXT`, `HEADLESS_SYMBOL_EDITOR_CONTEXT`.

### 8.3 Plugin loading

`common/api/api_plugin_manager.cpp` scans `PATHS::GetStockPluginsPath()` and
`GetUserPluginsPath()` for `plugin.json` manifests (runtime `python` or `exec`), creates a
per-plugin Python **venv** (`python -m venv`, pip install), and launches actions with
`wxExecute`, passing `KICAD_API_SOCKET` / `KICAD_API_TOKEN` in the environment. Footprint
wizards are now IPC plugins too (`FOOTPRINT_WIZARD_MANAGER`, `wizards.proto`). Action-plugin
settings UI is `PANEL_PCBNEW_ACTION_PLUGINS`. In a browser there are no subprocesses. The
equivalent is running plugins in Pyodide/JS workers speaking the same protobuf envelope over
`postMessage` (or running them server-side against `api-server`).

---

## 9. Existing Emscripten/WASM support

**None in first-party code.** A case-insensitive search for `emscripten`, `wasm`,
`webassembly`, `webgl`, `webgpu`, `__WXUNIVERSAL__` over all first-party `.cpp/.h/.cmake/
CMakeLists.txt/.json/.md` finds nothing (the only `wasm` hits are inside base64 blobs in demo
files). There is no Emscripten CMake option, toolchain file or comment. `__WXQT__` appears only
once (CMake port detection); `libs/kiplatform/port/` has only `wxgtk`, `wxmsw` and `wxosx`.

Incidental Emscripten awareness exists only in vendored code: glad (`GLAD_PLATFORM_EMSCRIPTEN`),
nlohmann_json, fast_float, Eigen, argparse's doctest, sentry's benchmark.

The `kiplatform` split (`os/{apple,common,unix,windows}` + `port/{wxgtk,wxmsw,wxosx}`) is the
natural place for a `os/web` + `port/web` layer.

---

## 10. Implications for a browser port

### 10.1 Architecture this evidence suggests

- **C++ core in a Web Worker** (Emscripten + pthreads): model, s-expr IO, connectivity, DRC,
  zone filler, PNS, ERC, netlisters, plotters, kimath, fonts, the commit/merge machinery, keeping
  wxBase (or a `wxString`/`wxFileName`/`wxLog` shim) and stubbing the dozen GUI leaks.
- **Web-native UI** (not wxWidgets) talking to the core through the **existing protobuf API**
  (same envelope, new transport), rather than porting 300 wxFormBuilder dialogs.
- **Rendering** via `VIEW` + painters + `GAL_MODERN` on a new **WebGPU `RHI_DEVICE`**
  (OffscreenCanvas in the worker), with Cairo-to-canvas as an early or fallback path.
- **Collaboration** server-authoritative: a headless core (`api-server`-style, native or WASM)
  owns the canonical document. Clients send intents/commits; ops are `{KIID, protobuf state or
  property delta}` applied through `COMMIT`s, with `KICAD_MERGE_ENGINE`'s property-level rules
  for conflicts. Files stay canonical `.kicad_pcb/.kicad_sch/.kicad_pro`, written by the
  existing formatters, which keeps full compatibility.

### 10.2 Ranking: easiest to hardest to port

| Rank | Subsystem | Difficulty | Why |
|---:|---|---|---|
| 1 | `libs/kimath`, `libs/core`, `libs/sexpr`, Clipper2, geometry | Easy | Pure C++, only wxBase logging/asserts. |
| 2 | S-expression parsers/formatters (board, schematic, libraries) | Easy | `LINE_READER`/`OUTPUTFORMATTER` seams; 3 trivial GUI leaks; full format compatibility for free. |
| 3 | Board & schematic document model | Easy–medium | wxBase + `VIEW_ITEM` base; fix `BITMAP_BASE→wxImage`, `COLOR4D→wxColour`, `GetMsgPanelInfo` frame param. |
| 4 | Connectivity (PCB + schematic connection graph), netlisters, ERC | Easy–medium | Clean; needs pthreads (thread pool) and the library manager for ERC. |
| 5 | DRC engine, zone filler, PNS router core | Medium | Algorithmically clean, but heavy compute (needs threads + SIMD for usable speed), the zone filler's `KIDIALOG`/`wxWindow*` prompts, main-thread wait loops. |
| 6 | Commit/undo/listener layer + protobuf serialization + API handlers | Medium | Exists and works headless; needs a new transport, remote-op applier, settings-document ops, non-commit paths closed. |
| 7 | Plotters/exporters (SVG, PDF, Gerber, DXF, drill, IPC-2581, ODB++) | Medium | Plain C++ writing files; need the VFS. STEP/VRML via OpenCASCADE is a heavy optional module. |
| 8 | Library management (tables, `.pretty` dirs, stock libs, 3D models) | Medium–hard | Needs a directory-capable, lazily fetched VFS; env-var path resolution; size. |
| 9 | Rendering (VIEW/painters + new WebGPU RHI device) | Medium–hard | VIEW/painters reusable; GAL_MODERN wx-free; one new backend + shader translation + threading choice. OpenGL GAL is not a good starting point. |
| 10 | Interactive tools (`TOOL_MANAGER`, 61 tool classes, 918 actions, router tool) | Hard | libcontext coroutines (needs Asyncify fibers/JSPI or a rewrite), wx event dispatch (`TOOL_DISPATCHER`), tight coupling to frames. |
| 11 | Simulator (ngspice), 3D viewer, git integration, database libraries, HTTP libs, PCM | Hard / defer | Big or socket-dependent deps (ngspice dlopen, legacy GL, libgit2 network, ODBC, curl). |
| 12 | wxWidgets GUI (frames, ~300 dialogs, widgets, AUI, STC, propgrid, webview) | Hardest | No official wx WASM port; 567 modal call sites; ≈250–300k LOC. Replace with a web UI rather than port. |

### 10.3 Upstream-friendly patches worth making early

1. Rename/export per-face `KIFACE_GETTER` symbols so both editors can link statically.
2. Split a GUI-free `pcbmodel`/`schmodel` target (model + IO + engines) out of
   `pcbcommon`/`pcbnew_kiface_objects`; move `pcb_base_frame.cpp` out of `pcbcommon`.
3. Replace the engine-level prompts (`ZONE_FILLER::Fill( …, wxWindow* )` + `KIDIALOG`,
   `BOARD_ITEM` `wxMessageBox` asserts, s-expr `wxMessageBox`/`wxWindow` cast) with callbacks.
4. Abstract `BITMAP_BASE` image decode away from `wxImage`.
5. Add an `RHI_BACKEND::WEBGPU` device and a web surface type in `rhi_surface.h`.
6. Route board-setup/settings changes through a commit-like path with undo.
