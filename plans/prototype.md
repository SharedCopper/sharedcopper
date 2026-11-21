# Prototype: collaborative KiCad core in the browser

## Goal

A demo-able prototype of the architecture recommended in `docs/feasibility-report.md`
(Option B2): KiCad's own core compiled to WebAssembly in a Web Worker, a browser viewer, and
two browsers editing the same real `.kicad_pcb` live through a server. Longer term: a hosted
service users can rent, with the code released as AGPL.

## Environment / context

- Repo: `C:\Users\camer\git\Personal Projects\KiCadWeb` (git, branch `master`, local only, no remote yet).
- KiCad source: pinned in `kicad.lock` (master `4cf93977`, 2026-11-21 5:56 AM PST (13:56Z)).
  Our patch series lives in `patches/kicad/` and is authored on branch `web` of the local clone
  `upstream/kicad` (git-ignored), then exported with `scripts/export-kicad-patches.sh`. Builds
  fetch the commit themselves (`scripts/fetch-kicad.sh` → `build/src/kicad`).
- Build host: `sentinel` (24 threads, 122 GiB, Ubuntu 26.04, Docker 29) via `rbuild`, allowed
  2026-11-21. All builds run in Docker images from `docker/` (no host packages, no sudo).
  How to run: `docs/build/README.md`. Outputs go to git-ignored `build/` and `.cache/` inside
  the rbuild checkout on sentinel (`~/build/KiCadWeb-eaba44ff/`).
- Local machine: Windows 11, 6 cores shared via `compute-budget` (4 slots); not used for builds.
- Prior art to reuse (GPL, legal to borrow with attribution): PCBJam's Emscripten build of KiCad
  (`github.com/PCBJam/pcbjam`, submodules `PCBJam/kicad-source-mirror` and `PCBJam/wxWidgets`,
  branch `wasm-port`).

## Decisions already made (don't re-ask)

- Architecture B2 (core→WASM + web-native UI + WebGPU RHI + server-authoritative collab).
- Desktop wx GUI is dropped.
- Plugin target: KiCad 11 IPC API, plugins hosted server-side; no SWIG.
- Server is a single self-hostable container (LAN or cloud); plugins co-located with it.
- PCB first, schematic second (recommended; confirm).
- Heavy jobs (full DRC, zone refill, ERC, exports, autoroute) are placeable local or remote
  (user asked 2026-11-21). Jobs are pinned to (doc, seq); remote runs a native build of the
  same core; a native "compute worker" can also run on the user's own machine. Interactive
  work stays local. Design: report §3.4b. Native core-harness build is therefore a product
  component, not just an M0 test oracle.

## Milestones

### M0: headless core → WASM  ← current
Exit criteria: in Node and in a browser Worker, load 3 real boards, re-save byte-identical to
`kicad-cli`'s output, run connectivity + DRC + zone fill, report timings and `.wasm` size.
1. [x] Build recipe: `docs/build/m0-recipe.md` (design only, nothing built yet; §7 = ordered
       next actions, patch series P01–P11).
2. [x] Toolchain: `docker/emsdk.Dockerfile` (emsdk 6.0.13 by digest + autotools/meson/ninja/
       ccache/glslang from a dated apt snapshot) and `docker/native.Dockerfile` (Ubuntu 24.04 by
       digest, KiCad build deps) built on sentinel by `scripts/docker-images.sh`.
3. [x] Dependencies built for wasm32 (`scripts/build-deps-wasm.sh`): zlib, zstd, protobuf (+host
       protoc), Boost headers + Locale, FreeType, HarfBuzz, Pixman, Cairo, GLM, SQLite,
       curl/libgit2/nng headers, PCBJam wx fork (no `--enable-utf8`), C stubs for curl/libgit2/
       nng/fontconfig. Vendored libs (Clipper2, fmt, nlohmann, ...) build with KiCad.
4. [ ] KiCad core for wasm (`scripts/build-kicad-wasm.sh`) ← current
       - [x] configure succeeds with `KICAD_WEB_CORE=ON` (patches 0001–0007 + `web/` layer)
       - [x] every library compiles; `ninja` (all) passes: kicommon, common, pcbcommon, gal,
             kiapi, kimath, kiplatform, connectivity, pnsrouter, the IO plugin libs and the
             pcbnew objects (as static `_pcbnew.kiface`). 2026-11-21 2:50 PM PST (22:50Z).
       - [x] P06 pcbnew source filter (0014), P08 singleton guard (0010), P09 libcontext (0008)
       - [ ] P06 rest: `pcbnew_core` STATIC + `pcbnew_core_registrars` OBJECT (whole-archive)
       - [ ] link `core-harness` (step 5); fill `web/stubs` from the undefined list; zero
             undefined symbols
       - [ ] pick one zlib (sysroot vs Emscripten port pulled by wx-config, see Findings)
5. [ ] `core-harness`: tiny C++ entry point + Embind API (load/save/drc/fill) + Node test.

### M1: browser viewer
Cairo→canvas first pixels, then WebGPU `RHI_DEVICE` + GAL_MODERN; layers, zoom/pan, net highlight.

### M2: two-browser live editing
Server (same core, native or WASM) with sequenced op log on COMMIT/KIID; move/delete/property
edits; presence cursors; per-user undo; first remote job (full DRC on the server's native core,
results tagged with doc seq and shared with all collaborators).

## Findings / gotchas

- No wx-free build at first: model headers (`property.h`, `rc_item.h`, `color4d.h`,
  `marker_base.h`, `sharded_cache.h`) pull wx GUI headers; 96 engine-reachable files include
  wx GUI headers directly. M0 links PCBJam's wx fork (wx 3.2.6, non-UTF-8 string mode to match
  native) without calling it; upstream-wx `--disable-gui` + ~20 header refactors comes after.
- PCBJam's model fixes are already upstream on master; we need only their build plumbing,
  web kiplatform, a thread-priority guard and stubs (curl, libgit2, nng, fontconfig).
- Toolchain pin: emsdk 6.0.13 (7.0.0's libc++ 23 breaks KiCad includes). Native Wasm EH,
  pthreads with a prestarted pool, 4 MB thread stacks; module runs in Worker/Node only.
- Oracle: master's file format differs from 10.x, so a native `kicad-cli` must be built from
  the same commit (Ubuntu 24.04, matching FreeType/HarfBuzz/zstd).
- Estimated local cost (4 jobs): 1.5–3 h deps+core, 2–3 h native oracle; sentinel ~4–5× faster.

### Build findings (M0 steps 2–4, 2026-11-21, sentinel)

Measured: emsdk image 20 s, native image ~2.5 min (cold); all wasm deps cold ~6.5 min (wx
fork ~1.5 min at -j24); KiCad configure ~15 s; KiCad fetch 13 s. Timings accumulate in
`build/logs/timings.log` on sentinel.

Patch numbering: our files are `patches/kicad/00NN-*.patch` in apply order; the recipe's P-ids
map as 0001=P01, 0002=P02, 0003=P03 (subdir gating + `KICAD_EXTRA_SUBDIRS`), 0004=P05,
0005/0007=part of P06, 0008=P09, singleton guard=P08. Recipe P04 (STATIC kicommon/gal/kiapi) was
**not needed**: `web/cmake/WebCoreProject.cmake` (via `CMAKE_PROJECT_INCLUDE`) sets
`TARGET_SUPPORTS_SHARED_LIBS FALSE`, so CMake builds every SHARED/MODULE target as a static
archive. Find modules for OCC/ngspice/Fontconfig/wx are overridden from `web/cmake` (P01 makes
that possible), so P03 gates only subdirectories.

Errors hit and what fixed them (in order):
- `deps.sh` exited 1 silently: `[ "$n" = x ] && cmd` as the last command of a `{ }` group
  under `set -e`/`pipefail`. Also, `set -e` is ignored inside functions run under `||`, so each
  dependency runs in its own `bash deps.sh --one <name>` process.
- Scripts in git have no exec bit from Windows (`Permission denied`): always call them with
  `bash`, and copy the autoconf SHELL wrapper with `install -m 755`.
- Cairo: `-Dc_args` on the meson command line **replaces** the cross file's c_args (lost the
  EH/pthread flags); then `unknown type name 'FT_Color'` (needs `-include ft2build.h -include
  freetype/ftcolor.h`, as PCBJam found); then `Compiler emcc cannot compile programs` (that
  `-include` needs `-I.../freetype2` too); then `meson install` fails on the unbuilt
  script-interpreter lib (build both static libs, install `--tags devel`).
- wx: `config.sub ... emscripten failed` / `machine 'emscripten-unknown' not recognized`.
  PCBJam patched a bare `emscripten` alias into their config.sub; we pass
  `--host=wasm32-unknown-emscripten` (the fork's configure matches `*-*-emscripten*`) and route
  config.sub to the system copy. The fork's `make install` leaves out `wx/generic/*.h`
  (`'wx/generic/statusbr.h' file not found`): copy the source header tree in. Installed
  archives carry the host suffix (`-3.2-wasm32-unknown-emscripten.a`) but `wx-config --libs`
  names `-3.2.a`: symlink. Configured toolkit: `wasm`, config `wasm-unicode-static-3.2`.
- wx-config `--libs` adds `-sUSE_LIBPNG=1 -sUSE_ZLIB=1` (Emscripten ports) next to our sysroot
  zlib. **Open for the link step**: two zlibs (archive order decides); pick one.
- KiCad asks wx-config for `--static=no` → `Could NOT find wxWidgets`; `web/cmake/
  FindwxWidgets.cmake` swaps it for `--static=yes` and includes KiCad's module.
- `boost_locale ... No suitable build variant ... (static runtime, Boost_USE_STATIC_RUNTIME not
  ON)`: build Boost without `runtime-link=static`.
- `Could NOT find PNG` / `JPEG` (libemf2svg/libwmf, eeschema-only): 0006 skips them.
  `can not find a suitable odbc driver manager` (nanodbc): 0007 drops the database backends.
- `RHI shader tool glslangValidator not found` at configure: glslang-tools + spirv-tools in the
  emsdk image.
- First build: `libwx_wasmu_gl-3.2.a ... missing` and `libkicommon.so.10.99.0` (side modules) →
  symlinks above + WebCoreProject.cmake.
- `google/protobuf/any.proto: File not found`: protoc looks in `<bin>/../include`; install the
  well-known `.proto` files there.
- `libcontext.h: variable has incomplete type 'void'` (no platform macro on Emscripten): 0008
  adds an abort-on-switch wasm backend (recipe P09).
- nanosvg calls ~12 Fontconfig functions (`FcWeightFromOpenType`, `FcFontMatch`, ...): the
  stub header now declares them and `web/stubs/fontconfig_stub.c` (→ sysroot `libfontconfig.a`)
  implements them as "no fonts". KiCad's own font lookup is `web/font/fontconfig_web.cpp`
  (FreeType over `$KICAD_WEB_FONT_DIRS` + embedded fonts; parity is risk R6).
- `kiway.h: #error Platform support missing`: LIB_ENV_VAR for Emscripten. `redefinition of
  'glad_glClear' as different kind of symbol` (wx wasm `glcanvas.h` includes GLES2 after GLAD):
  kiglad.h marks GLES2 as included. `no member named 'GetGLXVersion'` (Emscripten defines
  `__unix__`): gl_utils.cpp excludes Emscripten. `no member named 'os_thread_priority' in
  namespace 'BS'`: singleton guard (recipe P08, upstreamable).
- `use of undeclared identifier 'wxEVT_FSWATCHER'` (pcb_base_frame.cpp; wasm wx has no
  wxFileSystemWatcher): 0013 guards the footprint watcher with `wxUSE_FSWATCHER`
  (upstreamable). OpenCASCADE headers missing in `exporters/step`, `exporters/u3d`,
  `dialogs/panel_fp_properties_3d_model.cpp`: 0014 applies the recipe's PCBNEW_SRCS filter.
  `unknown type name 'wxWebView'`: 0012. `cairo_surface_write_to_png` undeclared
  (PNG_plotter.cpp): cairo now built with PNG (libpng 1.6.43, noble's version).
- After that, the only failure was linking the desktop launcher `pcbnew.js` (single_top +
  kicommon), now `EXCLUDE_FROM_ALL`. Its 20 undefined symbols were all libgit2
  (`git_repository_workdir`, `git_oid_tostr`, `git_error_last`, ...) and curl
  (`curl_global_init/cleanup`): the first entries for `web/stubs`. That link also made
  Emscripten **download the zlib port from GitHub** (`-sUSE_ZLIB=1` from wx-config): a build
  that reaches the network. Fix with the zlib decision above (pre-build the port in the image
  or strip the flag from wx-config's output).
- Compile time: the KiCad tree (~1,790 ninja steps with PCH, ccache) took about 5 min of
  wall time at -j24 across the fix-up rounds; a no-op rebuild is ~1 s.
- Noted, not yet acted on: `KICAD_BUILD_ARCH_X86` is defined (32-bit pointer → "x86"; only
  affects curl user-agent/update-check strings); `KICAD_NATIVE_MODEL_PREVIEW` defaults ON.
- KiCad's `AGENTS.md` (in the KiCad tree) requires an `Assisted-by:` trailer on agent-assisted
  commits and human-written commit messages / MR descriptions for anything submitted upstream.
  Our patch commits carry `Assisted-by: Claude Code`; any patch proposed upstream needs the user
  to write its message and MR text.

## Progress log

- [x] Repo initialised, research + report committed
- [x] M0 step 1 (build recipe)
- [x] M0 step 2: pinned images (`3a98dc6`, `077b0a2`)
- [x] M0 step 3: wasm deps (`9c5d847`)
- [x] M0 step 4a: configure (`427b845`); 4b: all libraries compile (patches 0008–0014)
- [ ] M0 step 4c: `pcbnew_core` archive + registrars, then step 5 (`core-harness` link)
- [ ] Native oracle build in `kicadweb-native` image (image built; build script not written)

## Open questions for the user

1. ~~Sentinel?~~ Yes (2026-11-21); skill updated. Docker works there without sudo.
2. ~~License?~~ AGPL-3.0-or-later (2026-11-21); `LICENSE` committed.
3. Public name ("X for KiCad"): brainstorming 2026-11-21. Create the public GitHub repo
   under `cinderblock` once named (user approved public).
4. ~~Remote?~~ Public GitHub under `cinderblock` (approved 2026-11-21), pending name.

## Things not to do

- Don't push or create remotes without asking; private repos with workflows bill CI.
- Don't port the OpenGL GAL to WebGL2; target the RHI.
- Don't run heavy builds on the Windows machine; use `rbuild` on sentinel.
- Don't install packages on sentinel or use sudo; add tools to `docker/*.Dockerfile` instead.
- Don't edit `build/src/kicad` by hand: `fetch-kicad.sh` resets it. Edit `upstream/kicad`
  branch `web`, commit, then `scripts/export-kicad-patches.sh`.
- Don't write `\\n` or backslash-newline through python/sed heredocs in the Bash tool here: it
  turned `\n` into a real newline and joined continued lines. Use the Edit tool for those.
- Don't submit any patch upstream without the user writing the commit message and MR text
  (KiCad AGENTS.md policy; posting also needs the user's per-post approval).
