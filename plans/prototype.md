# Prototype: collaborative KiCad core in the browser

## Goal

A demo-able prototype of the architecture recommended in `docs/feasibility-report.md`
(Option B2): KiCad's own core compiled to WebAssembly in a Web Worker, a browser viewer, and
two browsers editing the same real `.kicad_pcb` live through a server. Longer term: a hosted
service users can rent, with the code released as AGPL.

## Environment / context

- Repo: `C:\Users\camer\git\Personal Projects\KiCadWeb` (git, branch `master`, local only, no remote yet).
- KiCad source: `upstream/kicad`, shallow clone of master `4cf93977` (2026-11-21 5:56 AM PST
  (13:56Z)). It becomes our patched fork (branch `web`) once building starts. Ignored by the outer repo.
- Machine: Windows 11, 6 cores shared via `compute-budget` (4 slots). cmake + ninja + WSL
  installed; no emsdk, no docker. `sentinel` (24 threads) is NOT yet allowed for this repo.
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
2. [ ] Toolchain: emsdk (pinned version) where the build runs (WSL locally or sentinel).
3. [ ] Dependencies built for wasm32: wxBase (non-GUI), Boost headers, protobuf, zstd, fmt,
       freetype/harfbuzz, Clipper2 (vendored), nlohmann (vendored).
4. [ ] Patch series on `upstream/kicad` branch `web`: static kiface symbols, GUI leak stubs,
       libcontext Emscripten fiber backend (if tools needed in M0, else later).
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

## Progress log

- [x] Repo initialised, research + report committed
- [ ] M0 step 1 (build recipe)

## Open questions for the user

1. Allow `rbuild` on sentinel for this repo? Emscripten output is platform-independent and
   KiCad builds are 1–2 h; locally they compete for the 4-slot budget. *Recommend yes.*
2. Confirm license: AGPL-3.0-or-later for our code (KiCad parts stay GPL-3.0+). *Recommend yes.*
3. Public name ("X for KiCad").
4. Remote: GitHub repo under `cinderblock`, public (free CI) or private (Actions off)?

## Things not to do

- Don't push or create remotes without asking; private repos with workflows bill CI.
- Don't port the OpenGL GAL to WebGL2; target the RHI.
- Don't use sentinel until the user allows this repo in the `sentinel-build` skill.
- Don't run heavy local builds outside `compute-budget` (`srmctl run --low`).
