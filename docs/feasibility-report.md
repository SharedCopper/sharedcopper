# KiCad in the browser, with live multi-user editing: feasibility report

*2026-11-21. Based on KiCad master `4cf93977` (10.99, the KiCad 11 dev cycle) plus web research.
Evidence and sources are in [`research/`](research/):
[codebase-analysis.md](research/codebase-analysis.md),
[prior-art-and-platform.md](research/prior-art-and-platform.md),
[plugin-ecosystem.md](research/plugin-ecosystem.md).*

## 1. Bottom line

- **It's feasible, and two groups have already shown it.**
  - **PCBJam** compiles real KiCad plus a forked wxWidgets to WebAssembly. It adds a WebGL renderer behind KiCad's graphics layer and live editing on Yjs keyed on item UUIDs. GPL-3.0, about 12 months old; atopile has forked it.
  - **ZiroEDA** is a file-by-file TypeScript translation of KiCad 10.0.6, tested against `kicad-cli`.
  - The real question is *which architecture*, and whether to build on, fork or compete with them.
- **Upstream KiCad won't take a web version.** Core developers have said they don't want "cloud anything". A merge request without a lead-accepted issue is auto-closed. Outsiders are steered away from large features, and MR and commit text must be human-written.
  - What *can* go upstream is a series of small, independently useful portability patches (§6).
  - "Add it to the latest" therefore means: **build on current master and keep the fork delta small**, not "merge into KiCad".
- **Recommended architecture: a "core fork" (Option B2 below).**
  - Compile KiCad's document model, file I/O and engines (connectivity, DRC, zone filler, router, ERC, netlisters, plotters) to WASM, running in a Web Worker.
  - Drop the wxWidgets GUI for a web-native UI.
  - Render through KiCad's new GPU layer (GAL_MODERN/RHI) with a new WebGPU backend.
  - Run collaboration server-authoritative, on KiCad's own commit system. The server runs the same core.
  - File compatibility is perfect by construction, because KiCad's own parser and formatter do the I/O.
- **Plugins: aim for KiCad 11 IPC-API compatibility, not SWIG.** SWIG was removed on master in March 2026 and is gone in KiCad 11 (~Feb 2027).
  - ~77% of today's plugins still use SWIG and ~94% of popular ones use wxPython GUIs. Neither can run in a browser, so they're out of scope anyway.
  - IPC plugins can run unmodified in server-side containers: nng supports `ws://`, so `KICAD_API_SOCKET=ws://…` should work (untested).
- **Timing is good.** KiCad 11 brings the pieces this needs:
  - the GPU layer with no wx dependency (GAL_MODERN/RHI);
  - headless `kicad-cli api-server`;
  - full schematic editing via the IPC API;
  - a three-way merge engine that resolves conflicts per property, keyed on item UUIDs.

## 2. Options compared

| | A. Upstream into KiCad | B1. Port KiCad + wx GUI to WASM (PCBJam's route) | **B2. Core to WASM + web-native UI** | C. Rewrite/transliterate (ZiroEDA's route) |
|---|---|---|---|---|
| File compatibility | Perfect | Perfect | **Perfect** (KiCad's own I/O) | Chases every release; must stay verified against `kicad-cli` forever |
| Engine fidelity (router, DRC, zone fill) | Perfect | Perfect | **Perfect** (same C++) | Approximate until proven otherwise |
| Performance ceiling | n/a | WASM engines, but desktop UI in a canvas, ~130 MB WASM (24 MB brotli) | **WASM engines + WebGPU + native web UI; smallest critical path** | JS engines; ~6 MB per editor, but heavy compute is slower |
| Live collaboration | Not accepted | Bolted on at s-expression level | **Built on COMMIT/KIID/protobuf + merge engine** | Custom |
| UX on web/mobile | n/a | Desktop dialogs, modal loops, no mobile | **Designed for web; can do mobile/tablet** | Designed for web |
| Tracking upstream | n/a | ~150 KiCad files + wx fork + Binaryen patches; painful rebases (their 9.99 → 10.0.4 rebase "broke a lot of things") | Patch queue on engines; UI is ours, so less to rebase | Re-translate each release |
| Effort to first usable editor | Not possible | Lowest (done in ~7 months by 2–3 devs) | **High: new UI + tool layer** | Very high, mostly done by ZiroEDA |
| Already exists? | No | Yes (PCBJam) | **No one is doing this** | Yes (ZiroEDA) |

B2 is the "best" architecture and no one else is building it. B1 is the fastest route, already taken by someone else. C is viable mostly thanks to AI-assisted transliteration, but it forfeits the "same engine" guarantee.

## 3. Recommended architecture (B2)

```
 Browser tab                                        Collaboration server (per document)
 ┌──────────────────────────────────────┐           ┌──────────────────────────────────────┐
 │ Web UI (TS): panels, dialogs,        │           │ Same KiCad core (native or WASM)      │
 │   properties, layers, presence       │  ops /    │  canonical document, sequences ops,   │
 │        │ protobuf envelope           │  presence │  validates, journals, writes          │
 │        ▼ (postMessage)               │◀────────▶ │  .kicad_pcb/.kicad_sch via formatter  │
 │ Worker: KiCad core (WASM + pthreads) │ WebSocket │  zone refill / DRC authority          │
 │  model · s-expr IO · connectivity    │           │  IPC API endpoint (ws://) for         │
 │  DRC · zone fill · PNS · ERC · plot  │           │  containerised IPC-API plugins        │
 │  VIEW + painters + GAL_MODERN        │           │  storage: git / object store          │
 │  → RHI WebGPU device → OffscreenCanvas│          └──────────────────────────────────────┘
 └──────────────────────────────────────┘
```

### 3.1 Core in WASM

Easiest to hardest to port, from the codebase analysis:

- geometry and s-expr libs
- file parsers and formatters (they already read and write through `LINE_READER`/`OUTPUTFORMATTER`)
- document model
- connectivity, ERC and netlisters
- DRC, zone filler and router core
- commit and API layer
- plotters
- library management
- rendering
- interactive tools

Specific work items:

- **wxWidgets non-GUI layer.** Keep wx's non-GUI library (wxString, wxFileName, wxLog) rather than replacing ~42k uses, and build it for WASM. It's far easier than the GUI. Stub or turn into callbacks the ~dozen GUI leaks in engine code, for example `ZONE_FILLER::Fill(…, wxWindow*)` and `KIDIALOG`. Move `BITMAP_BASE` off `wxImage` and `COLOR4D` off `wxColour`.
- **Linking and build targets.** Link everything statically. The one blocker is the duplicate `KIFACE_GETTER` symbol between pcbnew and eeschema. Split out GUI-free `pcbmodel`/`schmodel` build targets.
- **Threading.** Emscripten pthreads keep BS::thread_pool working, so DRC, zone fill and connectivity stay parallel. That requires COOP/COEP headers. Run the whole core in a Worker, because its blocking `wait_for` loops are illegal on the main thread.
- **Virtual filesystem.** It must handle directories (`.pretty` footprint libraries are directories) and fetch stock libraries and 3D models lazily, driven by the library tables. Settings JSON lives in OPFS.
- **Memory.** Plan for wasm32 (4 GB). Memory64 isn't in stable Safari and is slower.

### 3.2 Rendering

- Reuse `VIEW` + painters + `GAL_MODERN` (which has no wx base) and add an **`RHI_BACKEND::WEBGPU` device**. It's roughly the size of the existing Metal backend (2.5–6k lines), plus translating 23 GLSL 4.50 shaders to WGSL with Tint or naga in the build.
  - The RHI's object model (bind groups, pipelines, passes) is already WebGPU-shaped.
- The old OpenGL GAL is GL 2.1/GLSL 1.20 with fixed-function code. A WebGL2 port of it would be thrown away once GAL_MODERN becomes the default.
- Cairo → canvas 2D is the cheap way to get first pixels and a fallback.
  - WebGPU is in all three engines, but Firefox on Linux has it only in Nightly.
- The 3D viewer comes later: three.js plus occt-import-js, or KiCad's raytracer in a worker.

### 3.3 Interactive tools: the biggest technical risk

- KiCad's 61 tool classes (918 actions) are stackful coroutines (`include/tool/coroutine.h`) with 87 `Wait()` points.
  - The context switch itself is `thirdparty/libcontext`, a vendored two-file trim of Boost.Context. It holds per-CPU inline-asm `jump_fcontext`/`make_fcontext` (~1.6k lines across x86, ARM, RISC-V and others; about 40 lines each).
  - WebAssembly can't manipulate its own stack, so none of those backends can be compiled for it.
  - `coroutine.h` already has a `LIBCONTEXT_HAS_OWN_STACK` hook, left from the removed Windows-fibers backend. So **adding an Emscripten-fiber backend is a small, contained change**. The real cost is Asyncify's code-size and speed overhead on everything that can be on the stack during a switch, not a rewrite.
- Options:
  - **(a)** An Emscripten fiber backend for libcontext (`emscripten_fiber_*`, Asyncify). Low porting effort, but costs code size and speed; measure it in phase 0.
  - **(b)** Rewrite tools as explicit state machines. A big job, but it gives the web-native UX anyway.
  - **(c)** Hybrid: new TypeScript/C++ state-machine tools for the common editing operations (select, move, place, properties, draw) that drive the core through commits. Keep the router's interactive layer (`ROUTER_TOOL` over `PNS::ROUTER`) as C++, run with fibers or as a worker state machine.
- **Recommend (c), decided by a spike.** The router's interactive behaviour is KiCad's crown jewel and must stay identical.

### 3.4 Live collaboration

- **Authority:** one server per open document runs the same core (a headless context like `kicad-cli api-server`'s).
  - Clients apply their own edits optimistically.
  - The server sequences, validates (duplicate references, cycles, illegal states), journals and broadcasts.
  - This is the Figma model, and it's the only clean way to enforce board-wide invariants that a CRDT can't merge field by field.
- **Op format:** `{KIID, add | remove | modify, protobuf state or per-property delta}`, captured from `BOARD_COMMIT::Push` / `SCH_COMMIT::Push`. Every item type already serializes to protobuf.
  - Apply remote ops through a `COMMIT` so connectivity, views and listeners stay consistent. The API's `CreateItems`/`UpdateItems`/`DeleteItems` handlers are the template.
  - Conflicts resolve per property, using the same property granularity as `KICAD_MERGE_ENGINE`.
- **Gaps to close:**
  - **Settings edits.** Board Setup, design rules and project settings bypass commits. They need their own op type for the `.kicad_pro` / `.kicad_dru` documents.
  - **Commit side effects.** Automatic zone refill must run once, on the server, not on every peer. Zone fills are derived data; broadcast them or recompute them deterministically.
  - **Drag previews.** A drag produces one commit at the end, so live previews go over an ephemeral presence channel, along with cursors and selections.
  - **Undo.** Each user's undo must cover only their own ops. Bridge KiCad's undo stack to a collaborative undo manager rather than running both.
  - **Soft locks.** Optional, Altium-style: show "Alice is editing U3" rather than block.
- **Storage:** the canonical files are what the server writes with KiCad's own formatter, committed to git (KiCad 11's merge engine helps with offline branches). Offline-first via a CRDT (Loro has the best feature fit; Yjs has the best ecosystem and is proven by PCBJam) can come later. It isn't needed for v1.

### 3.4a Where the server runs, and how fast it must be

- **Interactivity never waits on the server.**
  - Rendering, drag, routing, snapping and incremental DRC/connectivity all run in the client's WASM core.
  - Local edits apply optimistically at 0 ms.
  - Server latency only decides how soon *collaborators* see an edit, and how quickly a rejected edit gets rolled back.
  - Typical round trips: LAN <1 ms, same-region cloud 10–40 ms, cross-continent 100–200 ms. All of these feel live for co-editing; Figma runs globally on this model.
- **Plugins are the exception: keep them next to the document server.**
  - IPC-API plugins are chatty: one request/response per call, often called in loops.
  - 1,000 sequential calls at 80 ms is 80 s; at 0.1 ms it's 0.1 s.
  - So plugin containers must run on the same host or in the same region as the document server, never on the far side of the user's link.
- **Server sizing is driven by memory and batch work, not interactivity.**
  - Memory: each open document holds a full model, hundreds of MB for big boards.
  - Batch work: authoritative zone refill, full DRC, fab exports, plugin containers, and the snapshot sent when someone joins.
  - Zone fills are computed on the client for instant feedback, and the server's refill confirms them.
- **Stock libraries and 3D models come from a CDN**, not the document server.
- **Client hardware matters most** (cores for pthreads, a GPU for WebGPU).
- **Deployment:** design the server as one self-hostable container that runs equally well on a LAN box or in a cloud region. LAN adds privacy and independence from an internet connection, not needed speed.

### 3.4b Offloading heavy compute

Heavy, non-interactive jobs can run locally (the WASM worker) or remotely. The design makes this cheap, because the server already holds the canonical document and runs the same core.

- **Job model:**
  - Each heavy operation is a job against a specific document version, *(doc id, sequence number)*.
  - Examples: full DRC, zone refill, ERC, fab outputs, STEP/3D export, autorouting, simulation.
  - Results come back tagged with that version. Apply them if still current. Otherwise show them as stale, or re-run only what changed.
- **Placement policy:** *auto* by default, choosing from:
  - estimated cost (item count, zone area, rule count);
  - client capability (cores, whether threads are available; Safari without cross-origin isolation has none);
  - battery and network.
  - The user can override with "always local" or "always remote".
- **Stays local:** anything interactive (online DRC while routing, the router, drag, connectivity updates). Network latency would hurt those, and they're already incremental.
- **Remote is faster than "local but in the cloud".**
  - Remote jobs run a **native** build of the same core: full SIMD, all cores, no 4 GB wasm32 limit.
  - Expect several times faster than WASM on a laptop. Benchmark this in M0 with the native harness.
  - Later, DRC can shard across machines by test provider.
- **Shared results:**
  - Zone fills and DRC markers are document-wide derived data, so one remote run serves every collaborator.
  - Without that, each client would repeat the work.
- **Bring-your-own compute:**
  - The same native worker can run on a user's own strong desktop or LAN box and attach to their sessions.
  - Useful for privacy (designs never leave their network) and for self-hosters.
- **Parity:** native and WASM builds come from the same KiCad commit. The harness's native↔WASM↔`kicad-cli` comparison (M0) is what guarantees the same answer wherever a job runs.

### 3.5 Plugins and other extension points

- **Tier 1, IPC-API plugins:** implement the KiCad 11 IPC API handlers over the shared document, and expose it over WebSocket.
  - Plugins run unmodified in sandboxed server-side containers, with per-plugin venvs as KiCad does.
  - Plugin commits are sequenced like any other user's.
  - Plugin wx dialogs would need Xpra/noVNC; treat that as best-effort.
- **Tier 2, in-browser plugins:** a new sandboxed JS/WASM (QuickJS or Pyodide) runtime speaking the same protobuf envelope over `postMessage`.
  - Pyodide lacks pynng, sockets, subprocesses and wxPython, so existing Python plugins won't run there unmodified.
- **Tier 0, data features that matter more than plugins:**
  - jobsets and `kicad-cli`-equivalent outputs (Gerber, drill, BOM, PDF, STEP);
  - `.kicad_dru` custom rules;
  - design blocks, embedded files, PCM libraries and themes;
  - the intermediate XML netlist for BOM scripts.
- **Not supported:** SWIG `pcbnew` plugins. Upstream KiCad 11 drops them too.

## 4. Platform constraints (late 2026)

- **Fine now:** threads with COOP/COEP; Wasm exceptions everywhere; JSPI in Chrome 137+, Firefox 153+ and Safari 27; WebGPU in all engines; OPFS.
- **Watch:**
  - Safari has no `COEP: credentialless`, which complicates cross-origin assets.
  - Opening a real local project folder (File System Access API) works only in Chromium.
  - WebGPU on Firefox Linux is Nightly-only.
  - Stock libraries and 3D models are gigabytes and must be streamed.
- **Existing WASM builds of dependencies:** OpenCASCADE (opencascade.js / occt-import-js), ngspice (EEcircuit), Python (Pyodide), Clipper2, FreeType/HarfBuzz, cairo.

## 5. Licensing and naming

- **KiCad code is GPLv3+.** Serving the WASM to browsers is distribution, so offer the matching source, including build scripts.
  - A proprietary UI in the same WASM/JS address space is a combined work, so the UI must be GPL-compatible.
  - Server code is only covered if it's distributed (GPL, not AGPL). PCBJam's split is MIT wire-format library + GPL editor + closed backend.
- **KiCad libraries are CC-BY-SA 4.0**, and serving them is redistribution under that license. The exception covers only designs made with them.
- **Trademark:** "KiCad X" product names are not allowed; "X for KiCad" is. **Don't ship publicly under a "KiCad X" name.**

## 6. Upstream-friendly patches (keep the fork small)

Each needs its own lead-accepted issue, a human-written MR description and an `Assisted-by:` trailer:

1. Per-face `KIFACE_GETTER` symbol names, so pcbnew and eeschema link statically together.
2. A GUI-free `pcbmodel`/`schmodel` CMake target, moving frame code out of `pcbcommon`.
3. Replace engine prompts (zone filler `KIDIALOG`, `wxMessageBox` asserts) with callbacks.
4. Abstract `BITMAP_BASE` image decoding away from `wxImage`.
5. `RHI_BACKEND::WEBGPU` and a web surface type.
6. Route Board Setup and project-settings changes through a commit-like path with undo. That's useful for desktop undo too, which makes it the easiest sell.

## 7. Phased plan and effort

The ranges are rough. They assume 2–4 strong engineers (C++/Emscripten, WebGPU, web UI, distributed systems) working with AI assistance.

| Phase | Deliverable | Rough effort |
|---|---|---|
| 0. Spikes (go/no-go) | Headless core → WASM in a Worker: load/save `.kicad_pcb`/`.kicad_sch` byte-identical, DRC, zone fill, timings and bundle size on 3 real boards; tool-coroutine decision (fibers vs state machine); benchmark PCBJam's demo on the same boards | 4–8 weeks |
| 1. Viewer | WebGPU RHI device, VIEW/painters, layers, net highlight, lazy libraries; multi-user presence (cursors, follow) | 2–3 months |
| 2. Collaborative core | Server-authoritative op log on COMMIT/KIID, protobuf ops, settings ops, per-user undo, git-backed storage; basic tools (select, move, properties, place, delete) | 3–5 months |
| 3. Real editing | Interactive router (PNS), zones, DRC/ERC UI, schematic editor tools, library editors | 4–8 months |
| 4. Ecosystem | IPC-API server over WebSocket and plugin containers, jobsets/fab outputs, 3D viewer, simulator (ngspice WASM) | 3–6 months |

Total to a credible collaborative PCB + schematic editor: **roughly 12–24 months**. For comparison, PCBJam reached "runs in the browser with collab" in ~7 months by porting the wx GUI instead of replacing it.

## 8. Key risks

1. **Tool layer** (§3.3). Porting KiCad's tool coroutines needs only a small fiber backend. The real question is whether Asyncify's overhead is acceptable, or whether tools get rewritten as state machines for a web-native UX. The phase-0 spike decides it.
2. **Upstream churn:** a patch queue on fast-moving master (KiCad 11 → 12). Mitigate by upstreaming §6 and keeping the UI outside the C++.
3. **Bundle size and load time:** PCBJam is at 24 MB brotli with -O1. Splitting the core (viewer → editor → 3D/sim) and dropping the wx GUI should land well under that, but measure it in phase 0.
4. **wasm32 memory on huge boards:** 4 GB, and the server can hold the heavy derived data.

## 9. Decisions for you

See the "Open questions" section of [the plan](../plans/kicad-web-feasibility.md).
