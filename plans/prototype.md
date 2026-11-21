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

## Milestones

### M0: headless core → WASM  ← current
Exit criteria: in Node and in a browser Worker, load 3 real boards, re-save byte-identical to
`kicad-cli`'s output, run connectivity + DRC + zone fill, report timings and `.wasm` size.
1. [ ] Build recipe: minimal target set (kimath, sexpr, model, pcb_io_kicad_sexpr, connectivity,
       DRC, zone filler), dependency list, what to stub. Mine PCBJam's build scripts.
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
edits; presence cursors; per-user undo.

## Findings / gotchas

(none yet)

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
