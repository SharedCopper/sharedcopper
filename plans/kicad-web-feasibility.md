# KiCad in the browser: feasibility study

## Goal

Find out what it would take to build a high-performance KiCad that runs entirely in the
browser, with live multi-person editing, full KiCad file-format compatibility, and ideally
compatibility with existing KiCad plugins. Decide between: upstreaming into KiCad, a full
fork that drops the desktop UI, or a new implementation that only shares the file format.

## Environment / context

- Project dir: `C:\Users\camer\git\Personal Projects\KiCadWeb` (not a git repo yet).
- Upstream source (shallow, read-only reference clone): `upstream/kicad`, master `4cf93977`
  (10.99), committed 2026-11-21 5:56 AM PST (13:56Z).
- Report: `docs/feasibility-report.md`. Evidence: `docs/research/*.md`.

## Decisions already made (don't re-ask)

- Desktop UI support may be dropped if a fork is the best route.
- "Best" over "fastest".

## Plan / steps

1. [x] Prior art: browser EDA tools, KiCanvas, KiCad-to-WASM attempts, wxWidgets in the browser.
2. [x] Plugin ecosystem: SWIG status, IPC API, how plugins are built.
3. [x] Codebase portability analysis on the upstream clone.
4. [x] Collaboration architecture mapped onto KiCad's commit/undo model.
5. [x] Synthesized into `docs/feasibility-report.md` (recommends Option B2: core→WASM + web UI
   + WebGPU RHI device + server-authoritative collab on COMMIT/KIID).
6. [x] User chose to build (2026-11-21), B2 architecture, AGPL likely, rental service as goal.
   Work continues in `plans/prototype.md`; this study plan is complete.

## Findings / gotchas

- **KiCad 11 (target ~Feb 2027, milestone 84% on 2026-11-21)** — forum thread
  https://forum.kicad.info/t/post-v10-new-features-and-development-news/66611.
  `kicad-cli api-server` (headless IPC API), schematic IPC API (stable at 11.0), downgrade/
  export-for-older-version (format changes), GUI diff/merge + Git panel. No web/WASM/live
  collab/toolkit work.
- **Prior art**:
  - PCBJam (github.com/PCBJam/pcbjam, formerly emergence-engineering; GPL-3.0; started
    2025-11-28; last commit 2026-11-10; forked by atopile). Verified from primary sources:
    forked wx (`PCBJam/wxWidgets` `wasm-port`, derived from ahilss/wxWidgets-wasm), WebGL GAL
    backend, Yjs collab with v2 per-field "slot map" keyed by KIID, presence + soft locks,
    web app proprietary, editor GPL; ~130 MB WASM (24 MB brotli) at -O1;
    plugins as QuickJS-in-worker + iframe (not KiCad IPC). Design docs went private 2026-10-06.
  - ZiroEDA (github.com/ZiroEDA/ziro-designer, GPL-3.0+, 4,026 commits): TS translation of
    10.0.6, React dialogs, WebGL 2D, Supabase realtime, E2E-encrypted projects, version CAS.
  - Upstream unreceptive: "no desire to work on cloud anything" (marekr, 2025-06-26); MRs
    auto-closed without accepted issue; AI-content policy requires human-written MR/commit text.
  - Live-collab issue #25837 (2026-10-18) has a prototype in the reporter's fork; no response.
- **Codebase** (`docs/research/codebase-analysis.md`; spot-checked `common/rhi/`, `gal_modern.cpp`,
  no SWIG in CMake): ~1.25M first-party LOC; engines use wxBase heavily, GUI only ~a dozen
  leaks; kicad-cli headless but links all wx; GL GAL is GL2.1 (bad WebGL2 fit) but GAL_MODERN
  + RHI (Vulkan/Metal) is wx-free and WebGPU-shaped; commits = (KIID, op, before/after),
  protobuf per item, per-property 3-way merge engine; settings bypass commits; auto zone
  refill is a commit side effect; tool coroutines use libcontext asm (no WASM).
  Correction after checking source (2026-11-21): libcontext is vendored Boost.Context, ~40 lines
  of inline asm per CPU (`thirdparty/libcontext/libcontext.cpp`); `coroutine.h` keeps a
  `LIBCONTEXT_HAS_OWN_STACK` hook (leftover from a removed WinFiber backend, CMake option
  `KICAD_WIN32_CONTEXT_WINFIBER` still referenced). An Emscripten-fiber backend is a small
  change; the open question is Asyncify overhead, not a tool-layer rewrite.
- **Plugins** (`docs/research/plugin-ecosystem.md`): SWIG removed on master Mar 2026; PCM 115
  plugins, ~77% SWIG, top plugins ~94% wxPython. Pyodide path not viable for existing plugins.
  nng `ws://` should let unmodified kipy reach a remote server (untested).

## Progress log

- [x] Research agents launched and returned (prior art, codebase, plugins, PCBJam/ZiroEDA verify)
- [x] Report written: `docs/feasibility-report.md`
- [ ] User decisions on open questions
- [ ] Phase-0 spikes (only after go-ahead)

## Open questions for the user

1. Architecture: B2 (core→WASM, new web UI, WebGPU, server-authoritative collab), or build
   on/contribute to PCBJam (B1)? *Recommend B2, while reusing PCBJam's GPL build fixes where
   useful and reaching out to them early.*
2. Product shape: open-source self-hostable tool, hosted service, or both? Drives server
   licensing and design. *Recommend open, self-hostable first.*
3. Editor order: PCB first or schematic first? *Recommend PCB viewer → PCB editing (perf
   matters most there), schematic second.*
4. `git init` this project (with `upstream/` ignored) and start phase-0 spikes? *Recommend yes.*
5. Public name: "KiCad X" isn't allowed by the trademark policy; pick "X for KiCad"-style.

## Things not to do

- Don't modify anything in `upstream/kicad`; it's a read-only reference clone.
- Don't promise SWIG plugin compatibility (gone upstream in KiCad 11).
- Don't port the OpenGL GAL to WebGL2 (throwaway once GAL_MODERN is default); target the RHI.
- Don't try to upstream a web backend wholesale; only small, issue-backed portability patches.
- Don't post to KiCad GitLab/forums or contact PCBJam without the user's per-post approval.
