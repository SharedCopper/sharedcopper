# KiCad in the Browser: Prior Art, Platform and Licensing Research

Researched 2026-11-21. Every non-obvious claim carries a source URL. Dates are given where they matter; "as of" means as of this research date unless stated otherwise. Sources that are vendor marketing, aggregators or forum opinion are flagged as such.

---

## 0. Decision-relevant summary

1. **Option B ("fork KiCad, compile core + wx to WASM") already exists and is shipping.** PCBJam (Emergence Engineering, GPL-3.0, repo created 2025-11-28) runs the real KiCad source (Eeschema, Pcbnew, GerbView, 3D viewer) in the browser on a forked wxWidgets-wasm, with a WebGL GAL backend, pthreads, JSPI, and **Yjs-based live multi-user editing keyed on KIIDs**. It reports ~150 changed KiCad files and is a paid hosted product ($10/mo Pro). atopile has forked it for its web IDE. Any plan here is either a competitor to, or a collaborator with, PCBJam. See §1.1.
2. **Option C ("fresh implementation sharing the file format") also exists in a "transliterated" form.** ZiroEDA (GPL-3.0, created 2026-06-26, ~4,000 commits) is a file-by-file TypeScript translation of KiCad 10.0.6, using `kicad-cli` as a test oracle, with E2E-encrypted cloud projects and live collaboration. See §1.2.
3. **Option A ("upstream") looks unlikely to land a web target soon.** No official statement supports a web/WASM KiCad. A core developer said in June 2025 "KiCad developers have no desire to work on cloud anything"; the lead developer told a would-be contributor in Aug 2026 that complex features are not something "we're comfortable having outside developers implement"; new contributors need a lead-team-accepted issue before any MR. A real-time collaboration request (#25837, 2026-10-18) is untriaged. See §4.
4. **Existing-plugin compatibility is a moving target regardless of approach.** SWIG Python bindings were removed from KiCad nightlies in March 2026 and will be gone in KiCad 11 (~Feb 2027). The replacement IPC API is out-of-process (local Unix socket / named pipe, Protobuf over NNG via `pynng`). `pynng` is not in Pyodide, and Pyodide's protobuf (7.34.1) is outside `kicad-python`'s `protobuf<6` pin. Browser plugin compatibility therefore means re-implementing the IPC API transport (e.g. over `postMessage`) and running plugins in Pyodide or server-side. See §4.4 and §5.7.
5. **The web platform finally covers what a wx/KiCad port needs, with Safari caveats.** JSPI (needed for modal dialogs / nested event loops without Asyncify) shipped in Chrome 137, Firefox 153 and Safari 27 (Sept 2026). Wasm exception handling (exnref) is in all three. Threads work everywhere but need COOP/COEP, and Safari still lacks `COEP: credentialless`. Memory64 is **not** in stable Safari (Technology Preview 251 only) and is slower anyway, so plan for wasm32 (4 GB cap). WebGPU is in all three engines but Firefox/Linux is still Nightly-only, so WebGL2 must remain the baseline renderer. See §5.
6. **wxWidgets has no official WASM port** (upstream issue open since 2019, stalled since Feb 2023 over licensing). GTK Broadway cannot run KiCad's OpenGL canvas. Pixel-streaming (linuxserver/kicad on Selkies) works today but gives no real multi-user editing. See §3.
7. **Collaboration model.** Commercial EDA mostly does not do true co-editing: Altium uses soft locks plus VCS merge; EasyEDA docs show only roles/permissions; Flux claims live editing via an OT+CRDT hybrid (2020 post). Figma's server-authoritative, per-property LWW design is the best-documented model for structured graphics. Among CRDT libraries, Loro is the best functional fit (movable tree/list, UndoManager, Rust core); Yjs has the biggest ecosystem but no native move. See §2 and §7.
8. **Licensing.** Serving a GPL WASM build to browsers is distribution (Corresponding Source required, incl. build scripts). A proprietary UI linked in the same address space is a combined work. Serving KiCad libraries is redistribution under CC-BY-SA 4.0 (the exception covers only designs). The KICAD mark is a US registered trademark (Reg. 6568683), reportedly owned by LF Projects, LLC, whose policy forbids "KiCad &lt;product&gt;" names but allows "&lt;product&gt; for KiCad". See §6.

---

## 1. Prior art: compiling KiCad (or parts) to WebAssembly

### 1.1 PCBJam (Emergence Engineering): full KiCad compiled to WASM

The most important finding of this research.

- **Repos:** [github.com/PCBJam/pcbjam](https://github.com/PCBJam/pcbjam) (formerly `emergence-engineering/pcbjam`, now a redirect). GPL-3.0, created 2025-11-28, last commit 2026-11-10 at research time ([GitHub API](https://api.github.com/repos/PCBJam/pcbjam)). Submodules point at their own forks: `PCBJam/kicad-source-mirror` (branch `wasm-port`) and `PCBJam/wxWidgets` (branch `wasm-port`) ([.gitmodules](https://raw.githubusercontent.com/PCBJam/pcbjam/HEAD/.gitmodules)).
- **Timeline:**
  - 2025-12-14: author ViktorEE says on HN that an updated wxWidgets port "supports all the features KiCad needs" with ~200 tests, a build loads in the browser, and Yjs will be the collaboration backend. Web-worker threading was the open problem; Asyncify caused a race that left the main thread spinning while waiting for workers ([HN comment](https://news.ycombinator.com/item?id=46266467)).
  - 2026-07-05: "Show HN: KiCad in the Browser", 111 points ([HN](https://news.ycombinator.com/item?id=48793542); date from the [HN API](https://hacker-news.firebaseio.com/v0/item/48793542.json)).
  - 2026-10-06: design docs and the marketing site moved to a private repo ([README](https://github.com/PCBJam/pcbjam)).
- **Technical approach** (HN post and README):
  - Emscripten build in Docker (16 GB RAM; 1–2 h full build, ~10 min incremental). Outputs `pcbnew.js`/`pcbnew.wasm` ([README](https://github.com/PCBJam/pcbjam)).
  - **wxWidgets:** started from ahilss's old wx web port, which "needed substantial work". The port's files are LGPL v2 **without** the wxWindows exception ([HN](https://news.ycombinator.com/item?id=48793542), [README](https://github.com/PCBJam/pcbjam)). The project rule is to fix things in the WASM layer and not touch wx core ([CLAUDE.md](https://raw.githubusercontent.com/PCBJam/pcbjam/HEAD/CLAUDE.md)).
  - **Rendering:** new WebGL code behind KiCad's GAL (Graphics Abstraction Layer), not OpenGL emulation, validated step by step against native ([HN](https://news.ycombinator.com/item?id=48793542)).
  - **Threads:** Emscripten pthreads for DRC and the software 3D raytracer. No threads on Safari, which the author puts at ~30% of visitors ([HN](https://news.ycombinator.com/item?id=48793542)).
  - **Async:** Asyncify was incompatible with native Wasm exceptions. A new Binaryen pass fixed that and cut bundle size 30–40% and load time from ~10 s to ~1 s ([HN](https://news.ycombinator.com/item?id=48793542)). The landing page says Safari/iOS support depends on JSPI, scheduled for Safari's Sept 2026 release ([pcbjam.com](https://www.pcbjam.com/)).
  - **Size:** OpenCASCADE moved into a lazily loaded module; 180 → 130 MB of WASM (24 MB brotli), still at `-O1` ([HN](https://news.ycombinator.com/item?id=48793542)).
  - **Fork divergence:** ~150 KiCad core files changed, mostly build scripts. The stated goal is to stay close to mainline and upstream eventually, including the Binaryen and wx changes ([HN](https://news.ycombinator.com/item?id=48793542)).
  - **Not ported:** the Python plugin system ("Pyodide isn't enough"), autorouting. Mobile is not optimized ([HN](https://news.ycombinator.com/item?id=48793542)).
- **Collaboration design (Yjs).** The MIT-licensed `@pcbjam/shared` package depends on `yjs` ([package.json](https://raw.githubusercontent.com/PCBJam/pcbjam-shared/HEAD/package.json)):
  - The C++ side exposes `kicadCollabSnapshot()` / `kicadCollabApply(json)` / `onDelta(json)` through Embind. Items are keyed by **KIID** ([collab-wire.ts](https://raw.githubusercontent.com/PCBJam/pcbjam-shared/HEAD/src/collab-wire.ts)).
  - The board is stored as a "y-s-expr v2" **slot map**: each s-expression node's children live in a `Y.Map` keyed by identity (uuid, or keyword plus first atom), so edits to different fields of one item merge. Small all-atom tuples (`at`, `xy`, `size`) are atomic leaves so coordinates never half-merge, and `filled_polygon` is force-atomic. Ordering is a `#attr_order` hint array ([kicad-y2.ts](https://raw.githubusercontent.com/PCBJam/pcbjam-shared/HEAD/src/kicad-y2.ts)).
  - Deltas carry a baseline body so writes are slot-granular ([kicad-delta.ts](https://raw.githubusercontent.com/PCBJam/pcbjam-shared/HEAD/src/kicad-delta.ts)).
  - This is the most detailed public EDA-specific CRDT design found in this research.
- **Plugin platform:** new plugins run as QuickJS inside a Worker, with a UI iframe and a permissioned host API. Large reads are time-sliced: 8 ms work slices, max 256 KiB per slice, NDJSON transfer, worst measured slice 13.4 ms with the CPU slowed 6× ([architecture.md](https://raw.githubusercontent.com/PCBJam/pcbjam-shared/HEAD/docs/plugins/architecture.md), created 2026-09-16).
- **GPL split:** the MIT shared library describes only the JSON wire format. "the GPL editor never imports the CLOSED contract", which implies closed server/back-end code ([collab-wire.ts](https://raw.githubusercontent.com/PCBJam/pcbjam-shared/HEAD/src/collab-wire.ts)). The author says the front end is GPL "(it has to be)" ([HN](https://news.ycombinator.com/item?id=48793542)).
- **Product:** self-hosting is on the roadmap. Live co-editing, invite links and team libraries are advertised. "Not affiliated with or endorsed by the KiCad project" ([pcbjam.com](https://www.pcbjam.com/)).
- **Downstream:** [atopile/pcbjam](https://github.com/atopile/pcbjam) is a fork for atopile's web IDE: PCB editor only, schematic and 3D removed, custom themes, "bidirectional sync". It is published as `ghcr.io/atopile/pcbjam-assets`.

### 1.2 ZiroEDA / Ziro Designer: TypeScript transliteration of KiCad 10

- [github.com/ZiroEDA/ziro-designer](https://github.com/ZiroEDA/ziro-designer): GPL-3.0-or-later, created 2026-06-26, 4,026 commits, last push 2026-11-20 ([GitHub API](https://api.github.com/repos/ZiroEDA/ziro-designer)).
- **Approach:** "a TypeScript port of KiCad's C++ source, mirrored file by file against the KiCad 10.0.6 tag". KiCad's own `kicad-cli` is the test oracle. Heavy libraries (OCCT, zstd, Argon2id) are compiled to WASM. The rest is WebGL 2D with KiCad's stroke/outline fonts and three.js for 3D. 1,500+ Vitest files, said to be mutation-tested ([README](https://github.com/ZiroEDA/ziro-designer)).
- **Status:** schematic and PCB editors, the interactive router, ERC/DRC and library editors run. Some dialogs are missing. Reads and writes native files with no import step. Zone fills are reported as vertex-identical to KiCad ([Hackaday, 2026-10-22](https://hackaday.com/2026/10/22/kicad-in-the-browser/)).
- **Collaboration:** E2E-encrypted cloud projects (AES-256-GCM, ECDH P-256, Argon2id). Live edit/cursor/selection traffic is encrypted with the project key ([README](https://github.com/ZiroEDA/ziro-designer)).
- **Coverage:** CNX Software (2026-11-10) covers it alongside a native **KiCad Android** port (KiCad 10.99 with a Vulkan GPU backend and an MCP server). Both projects are unaffiliated and both were developed with Claude's help. CNX suggests the Android project rename itself ([CNX](https://www.cnx-software.com/?p=179476)).
- **Takeaway:** this is evidence that Option C is tractable with AI-assisted transliteration. Note, though, that a transliteration of GPL code is a derivative work and stays GPL.

### 1.3 Smaller and adjacent efforts

- **kicad-cli / s-expression parser to WASM:** no standalone public attempt found. KiCad's maintainers state they have **no plans for a standalone library** that reads and edits KiCad files outside the client/server (IPC) model ([IPC API docs](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/)). So any "core-only" WASM build means carving the kiface libraries out yourself.
- **Router:** no WASM build of KiCad's PNS router outside PCBJam/ZiroEDA was found. An HN user (dilawar) is building a Rust DSN parser and router with a WASM target ([HN](https://news.ycombinator.com/item?id=46266467)).
- **Format libraries useful for Option C:**
  - Rust `kiutils-rs` / `kiutils_sexpr`: byte-identical lossless round-trip; unknown nodes preserved ([docs.rs](https://docs.rs/crate/kiutils-rs/latest)).
  - TypeScript `kicadts` (tscircuit): v0.0.65, 2026-11-10 ([npm](https://registry.npmjs.org/kicadts)); snapshot-tested output formatting ([README](https://cdn.jsdelivr.net/npm/kicadts@0.0.49/README.md)).
  - Python `kiutils` ([PyPI](https://pypi.org/project/kiutils/1.1.1/)).
- **Other CAD to WASM:** SolveSpace has an Emscripten web build ([solvespace.com/webver.pl](https://solvespace.com/webver.pl)). Wavacity/Wavvy (Audacity on the same ahilss wx port) ship ~5.2 MB of WASM ([HN](https://news.ycombinator.com/item?id=37356497)), which proves a wx app can run on that port.
- **No KiCad GitLab issue mentions WebAssembly or Emscripten.** An unauthenticated title search of `kicad/code/kicad` for "webassembly", "emscripten" and "wasm" returned nothing ([GitLab API](https://gitlab.com/api/v4/projects/kicad%2Fcode%2Fkicad/issues?search=webassembly&in=title)).

---

## 2. Browser viewers/editors and commercial collaboration models

| Project | What it is | KiCad files | Collaboration model (as published) |
|---|---|---|---|
| **KiCanvas** | Read-only viewer, vanilla TS, MIT. Own parser, Canvas2D and WebGL renderers (`src/graphics/{canvas2d.ts,webgl}`), Newstroke font. "Early alpha". 1,174 stars, last commit 2026-04-28 ([repo](https://github.com/theacodes/kicanvas), [LICENSE](https://raw.githubusercontent.com/theacodes/kicanvas/main/LICENSE.md), [API](https://api.github.com/repos/theacodes/kicanvas)) | KiCad 6+, some v7 features missing | None (viewer). Listed on [kicad.org external tools](https://www.kicad.org/external-tools/kicanvas/) |
| **PCBJam** | Real KiCad compiled to WASM (§1.1) | Native | Yjs CRDT, KIID-keyed slot maps |
| **ZiroEDA** | TS transliteration of KiCad 10.0.6 (§1.2) | Native | Live collab, E2E-encrypted (mechanism unpublished) |
| **tscircuit** | React/TS "circuits as code", MIT, very active (3,061 stars, commit 2026-11-21) ([API](https://api.github.com/repos/tscircuit/tscircuit)) | Exports KiCad; imports components via a converter ([docs](https://docs.tscircuit.com/guides/importing-modules-and-chips/importing-from-kicad)) | Git/code-based |
| **Flux.ai** | Browser-native EDA | Imports KiCad projects ([Flux vs KiCad](https://www.flux.ai/p/compare/flux-vs-kicad-comparison), marketing) | "Combination of Operational Transforms and CRDT", like Figma (2020 Medium post quoted in search results: [link](https://medium.com/buildwithflux/flux-is-the-collaborative-circuit-design-platform-youve-been-waiting-for-72dd7fcc2654); page returns 403 to fetchers). July 2026 blog: "without file locking", live cursors, version history, no technical detail ([blog](https://www.flux.ai/p/blog/real-time-pcb-collaboration)) |
| **EasyEDA / LCEDA Pro** | Browser/desktop EDA (JLC/LCSC) | Imports KiCad projects; docs list KiCad 5.1/5.9 ([docs](https://prodocs.easyeda.com/en/import-export/import-kicad/)). KiCad in turn imports EasyEDA Std/Pro ([KiCad dev docs](https://dev-docs.kicad.org/en/import-formats/easyeda/index.html)) | Official docs show only teams, roles (Admin/Developer/Observer) and last-modified info ([docs](https://prodocs.easyeda.com/en/introduction/collaboration/)). "Real-time co-editing" claims come from affiliated marketing ([LCSC blog](https://lcsc.com/blog/smarter-pcb-design-easyeda/)) |
| **Altium 365 / AD** | Desktop plus cloud workspace | n/a | **Soft locks**: "the system effectively locks a document to the first user that edits it". Collaborator bar; "Ignore Lock" can create conflicting versions resolved through VCS; PCB CoDesign compare/merge ([docs, updated 2026-11-02](https://www.altium.com/documentation/altium-designer/collaborators-visualization-conflict-prevention)) |
| **CircuitMaker** | Free Altium community tool | n/a | Altium 365 personal spaces. Projects shared for editing (through CircuitMaker) or viewing ([docs](https://www.altium.com/documentation/altium-circuitmaker/new)). No EOL announcement found |
| **Upverter** | Browser PCB tool, acquired by Altium Aug 2017 ([BetaKit](https://betakit.com/altium-acquires-toronto-based-product-design-platform-upverter/)). 2018 plan to merge with CircuitMaker reversed in 2019 ([Wikipedia](https://en.wikipedia.org/wiki/Upverter)) | n/a | Historical "Google Docs for hardware" positioning; current status unclear |
| **Quilter** | AI/physics layout service, cloud or on-prem | Reads/writes native KiCad, Altium, Allegro, Xpedition ([press release 2026-07-08](https://www.accessnewswire.com/newsroom/en/electronics-and-engineering/automated-bga-fanout-headlines-quilters-2026-releases-that-expand-the-c-1188028)) | Batch round-trip, not co-editing |
| **atopile** | Code-based design (MIT). Web IDE embeds a PCBJam fork ([atopile/pcbjam](https://github.com/atopile/pcbjam)) | Generates KiCad | Git plus embedded editor sync |
| **JITX** | Code-based design (commercial) | Export opens in KiCad 7/8; KiCad import ([docs](https://docs.jitx.com/cad-integration/kicad-export.html)) | Git/code |
| **Horizon EDA** | Desktop GTK3 EDA with its own JSON format; v2.7.2 2025-12-05, commits through 2026-11-17 ([releases API](https://api.github.com/repos/horizon-eda/horizon/releases)) | No KiCad round-trip | Git-backed pool/libraries |

No commercial EDA vendor found publishes a technical design of its multiplayer engine. Flux's one-liner (OT+CRDT, 2020) is the only disclosure.

---

## 3. wxWidgets in the browser

### 3.1 Native wx WASM port

- **Official:** none. [wxWidgets#18600](https://github.com/wxWidgets/wxWidgets/issues/18600) "WebAssembly Support" has been open since 2019-11-27.
  - Vadim Zeitlin welcomes a wxUniv-on-WASM port but won't build it himself.
  - On 2023-02-08 a commenter noted the ahilss port lacks about two-thirds of the classes present in `src/gtk` or `src/qt`.
  - The last activity (2023-02-10) is stuck on licensing: ahilss removed the wxWindows exception, so the port can't be merged as-is.
- **ahilss/wxWidgets-wasm:** last commit 2023-07-19, LGPL without the exception ([repo](https://github.com/ahilss/wxWidgets-wasm), [API](https://api.github.com/repos/ahilss/wxWidgets-wasm)).
- **PCBJam/wxWidgets (`wasm-port`):** the de facto most complete wx WASM port today, covering menus, dialogs, grids, trees and OpenGL. It also adds hooks that expose UI element positions to Playwright tests ([README](https://github.com/PCBJam/pcbjam), [CLAUDE.md](https://raw.githubusercontent.com/PCBJam/pcbjam/HEAD/CLAUDE.md)).

### 3.2 wxQt + Qt for WebAssembly

- No report was found of anyone building KiCad, or any wxQt app, on Qt for WebAssembly.
- wxQt itself has known gaps: partial `wxListCtrl`, missing menu accelerators/bitmaps, unimplemented tooltips ([wx wiki status](https://wiki.wxwidgets.org/WxQt/Status), undated and likely old).
- **Qt for WASM (Qt 6.12 docs)** is mature:
  - Built against Emscripten 5.0.5.
  - Threads need COOP/COEP.
  - `QDialog::exec()` / nested loops need Asyncify, or JSPI via `-feature-wasm-jspi -feature-wasm-exceptions`.
  - **`QOpenGLWidget` is unsupported** and each `QOpenGLContext` supports only one surface.
  - MEMFS filesystem, no printing.
  - Sources: [Qt docs](https://doc.qt.io/qt-6/wasm.html).
  - wxQt's `wxGLCanvas` would sit on exactly those GL limits, and KiCad's GAL depends on `wxGLCanvas`.
- **Verdict:** this route stacks two incomplete layers. It is strictly worse than PCBJam's direct wx port.

### 3.3 GTK Broadway (wxGTK on GTK3/4 Broadway)

- Broadway renders GTK to a browser over WebSockets. GTK4's docs call it an experiment and "not the most actively developed backend" ([GTK4 docs](https://docs.gtk.org/gtk4/broadway.html)). A GNOME Discourse thread calls it "kind of a science experiment" ([Discourse](https://discourse.gnome.org/t/funding-or-otherwise-encouraging-gtk-functionality-copy-paste-in-broadway/2575)).
- **Broadway does not support OpenGL** ([GNOME Bugzilla 766782](https://bugzilla.gnome.org/766782)). KiCad's accelerated canvas would fail, leaving only KiCad's Cairo fallback GAL. It is also single-session: each user gets their own server-side process, so it adds no collaboration.
- No KiCad-on-Broadway attempt was found.

### 3.4 Pixel/remote-desktop streaming

- **linuxserver/kicad** runs on the Selkies base and streams a desktop or single app to the browser. Selkies replaced their KasmVNC bases "for greatly increased performance" ([docs](https://docs.linuxserver.io/images/docker-kicad/)).
- One-click hosting templates exist on Railway ([template](https://railway.com/deploy/kicad-in-your-browser)) and Zeabur, which uses KasmVNC ([template](https://zeabur.com/templates/7ED6LW)).
- No Kasm Workspaces or Xpra KiCad offering was found.
- **Limits:** one process per user, server GPU/CPU cost, latency, no co-editing beyond screen-sharing. This is useful as a zero-effort baseline or fallback, but it is not a product answer to "live multi-user editing".

---

## 4. KiCad project stance and roadmap

### 4.1 Releases

- **KiCad 9.0.0: 2025-02-20** (blog metadata; Hillbrand's slides say Feb 19).
  - Headline features: Jobsets, embedded files, component classes, Bezier tool, multi-channel design, design blocks, zone manager, padstacks, creepage DRC.
  - **The IPC API debuted (PCB editor only)**, intended to replace SWIG ([release post](https://kicad.org/blog/2025/02/Version-9.0.0-Released), [Hillbrand KiCon Asia 2025 slides](https://www.nextpcb.com/uploads/attach/blog/1.%20Seth%20Hillbrand%20-%20KiCad%20Project%20Status.pdf)).
- **KiCad 10.0.0: 2026-03-20**, after 7,609 commits since 9.
  - Headline features: Windows dark mode (with the wxWidgets team), customizable toolbars, dialog undo/redo, lasso select, Allegro/PADS/gEDA importers, design variants, time-domain tuning, PCB design blocks, graphical DRC rule editor, 3D PDF, STEP-only 3D models ([release post](https://www.kicad.org/blog/2026/03/Version-10.0.0-Released/)).
  - Hillbrand's slides list "IPC support for schematic editor API" among v10 features ([slides](https://www.nextpcb.com/uploads/attach/blog/1.%20Seth%20Hillbrand%20-%20KiCad%20Project%20Status.pdf)).
  - Latest point release found: 10.0.8 (Oct 2026) ([blog](https://www.kicad.org/blog/2026/10/KiCad-10.0.8-Release/)).
- **KiCad 11** is "expected to be released around February, 2027" (Wayne Stambaugh, 2026-01-27).
  - Merged so far: headless `kicad-cli api-server` (2026-03-21), git diff/merge GUI and `git mergetool` support (2026-06-18), tabbed library editors, pin-to-pad mapping, many importers.
  - Nothing web-, WASM-, toolkit- or collaboration-related ([forum thread](https://forum.kicad.info/t/post-v10-new-features-and-development-news/66611)).

### 4.2 Official statements on web, cloud, collaboration and toolkits

- **No official statement supporting a browser or WASM KiCad was found.** The FOSDEM 2026 status talk transcript has no mention of web, browser or WASM ([VTT](https://ftp.fau.de/fosdem/2026/h1309/WDEHKY-kicad_status.vtt)). Neither do Hillbrand's Nov 2025 slides.
- **2025-06-26:** forum user `marekr` (Mark Roszko, a longtime KiCad core developer; the forum page itself does not label his role) wrote: "KiCad developers have no desire to work on cloud anything." ([forum](https://forum.kicad.info/t/will-kicad-offer-a-cloud-based-application/62038)).
- **2022-10-17:** Seth Hillbrand, replying to a cloud-sync proposal, said any such feature would likely be git-backed with storage to an arbitrary endpoint, and that the first step is a design document ([devlist](https://groups.google.com/a/kicad.org/g/devlist/c/qiNPY5SZvoc/m/Wn2S4IrkAQAJ)).
- **2026-08-11:** on a contributor offering to build multi-board projects, Hillbrand said it "is not a feature that we're comfortable having outside developers implement". New contributors should start with bugs ([devlist](http://www.mail-archive.com/devlist@kicad.org/msg00923.html)). This is a strong signal for how a large Emscripten backend or headless refactor would be received.
- **Collaboration requests:**
  - #3437 (2019, "status::opinion"; [issue](https://gitlab.com/kicad/code/kicad/-/work_items/3437)).
  - #15335 (2023, closed as incomplete; [issue](https://gitlab.com/kicad/code/kicad/-/work_items/15335)).
  - **#25837 (2026-10-18)** proposes live multi-user editing with region locking and a relay server, with a prototype in the reporter's fork. Labels are `priority::wishlist` and `status::new` with no maintainer response visible ([issue](https://gitlab.com/kicad/code/kicad/-/work_items/25837)).
- **Leaving wxWidgets:** no formal discussion found. The project collaborates with wx upstream instead (dark mode in v10), and Wayland problems are tracked as wx bugs ([known issues](https://kicad.org/help/known-system-related-issues/), [#17090](https://gitlab.com/kicad/code/kicad/-/work_items/17090)).
- **Kicad-org-sanctioned "cloud" efforts:** none found. PCBJam and ZiroEDA both disclaim affiliation.

### 4.3 Contribution policy relevant to an Emscripten target or headless refactor

- Without a lead-team-accepted issue, "the kicad bot will auto-close your MR". New contributors must get an issue accepted and assigned before coding ([Code Contribution Policy](https://dev-docs.kicad.org/en/rules-guidelines/code-contribution/)). GitHub mirror PRs are ignored ([Getting Started](https://dev-docs.kicad.org/en/getting-started)).
- **Tool-generated content policy:** substantial AI-generated code needs an `Assisted-by:` trailer, and **all commit messages, MR/issue descriptions and comments must be human-written** ([policy](https://dev-docs.kicad.org/en/rules-guidelines/tool-generated-content/index.html)).
- **Practical read:** a big new platform backend from outsiders is unlikely to be accepted wholesale. The plausible upstream path is small, independently justified patches that reduce PCBJam-style fork deltas (build-system options, `#ifdef`-free abstractions, fewer blocking modal loops, threading guards), each with its own accepted issue.

### 4.4 Plugin API trajectory (bears on "existing-plugin compatibility")

- SWIG bindings were "deprecated as of KiCad 9.0", and "The current plan is to remove the SWIG bindings in KiCad 11.0" ([dev docs](https://dev-docs.kicad.org/en/apis-and-binding/pcbnew/)). Jon Evans announced on **2026-03-29** that SWIG "was removed last week" from nightlies. Unmigrated plugins "will stop working in KiCad 11" ([devlist](https://mid.mail-archive.com/devlist@kicad.org/msg00846.html)).
- **IPC API:**
  - Local transport only: a Unix domain socket or Windows named pipe in the temp dir. Protobuf messages.
  - Plugins are **separate processes**: Python in a per-plugin venv, or any executable, described by `plugin.json`.
  - PCB editor only in 9 and 10; the schematic editor arrives in 11. Headless via `kicad-cli` arrives in 11.
  - Source: [IPC API for add-on developers](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/).
- `kicad-python` 0.8.0 (2026-08-30) requires `pynng>=0.9,<0.10` and `protobuf>=5.29,<6` ([PyPI JSON](https://pypi.org/pypi/kicad-python/json)).
- **Implication:** "existing-plugin compatibility" for a 2027+ product means **IPC-API plugin compatibility**, not SWIG. Because the API is a versioned protobuf schema over a message transport, a browser build can in principle implement the same server over `postMessage`/WebSocket. That is a cleaner compatibility target than SWIG ever was.

---

## 5. Web platform capability check (late 2026)

Main source: the WebAssembly feature table data, [features.json](https://raw.githubusercontent.com/WebAssembly/website/main/features.json), last updated 2026-11-10. It backs [webassembly.org/features](https://webassembly.org/features).

| Feature | Chrome | Firefox | Safari | Emscripten (7.0.1, 2026-11-21) |
|---|---|---|---|---|
| Threads (SAB + atomics) | 74 | 79 | 14.1 / iOS 14.5 | `-pthread` (the `-sUSE_PTHREADS` name is deprecated) |
| Exceptions (legacy) | 95 | 100 | 15.2 | `-fwasm-exceptions` |
| Exceptions (exnref, final) | 137 | 131 | 18.4 | `-sWASM_EXNREF` |
| **JSPI** | 137 | **153** | **27** (released Sept 2026, [WebKit](https://webkit.org/blog/18325/webkit-features-for-safari-27-0/)) | `-sJSPI`, no longer experimental since 6.0.8 (2026-08-20). Building with it bumps the minimum to Chrome 137 / Firefox 153 / Safari 27 / Node 24 |
| **Memory64** | 133 | 134 | **flag / Technology Preview 251 only** ([STP 251](https://webkit.org/blog/18194/release-notes-for-safari-technology-preview-251/), 2026-08-26) | `-m64` / `--target=wasm64`, not experimental since 3.1.72 |
| Wasm GC / tail call / SIMD | 119 / 112 / 91 | 120 / 121 / 89 | 18.2 / 18.2 / 16.4 | n/a for C++ |

Emscripten changelog source: [ChangeLog.md](https://raw.githubusercontent.com/emscripten-core/emscripten/main/ChangeLog.md).

### 5.1 Threads, SharedArrayBuffer, COOP/COEP

- SharedArrayBuffer requires `crossOriginIsolated`, which means `Cross-Origin-Opener-Policy: same-origin` plus `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`) ([MDN COEP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cross-Origin-Embedder-Policy)).
- **Safari does not support `COEP: credentialless`** (caniuse lists it unsupported through 26.6, and WebKit has "no plan yet"). So every cross-origin subresource, including CDN assets, OAuth iframes and embedded viewers, must send CORP/CORS on Safari ([caniuse](https://caniuse.com/mdn-http_headers_cross-origin-embedder-policy_credentialless), [Chromium I2S](https://groups.google.com/a/chromium.org/g/blink-dev/c/Zr9n9_LG7s4), [StackBlitz call to action](https://blog.stackblitz.com/posts/bringing-webcontainers-to-all-browsers/)).
- PCBJam currently ships **no threads on Safari** ([HN](https://news.ycombinator.com/item?id=48793542)).
- Emscripten 7.0.1 fixed a Safari bug where `performance.timeOrigin` varies between reads in pthreads, making the clock go backwards ([ChangeLog](https://raw.githubusercontent.com/emscripten-core/emscripten/main/ChangeLog.md)). It is a small sign that Safari threading still has rough edges.

### 5.2 JSPI vs Asyncify

- wxWidgets and KiCad lean on blocking modal loops (`ShowModal`, progress dialogs, `wxYield`). Asyncify instruments the whole binary (size and speed cost), and PCBJam found it incompatible with native Wasm EH until they wrote a Binaryen pass.
- **With JSPI now in all three engines, a 2027 build can require JSPI and drop Asyncify.** Emscripten defaults the minimum browser versions accordingly. Qt documents the same JSPI+wasm-exceptions combination for `QDialog::exec()` ([Qt docs](https://doc.qt.io/qt-6/wasm.html)).

### 5.3 Memory64

- It is not in stable Safari. SpiderMonkey's analysis says Memory64 is slower because bounds checks can't be elided, and that it only makes sense if you need more than 4 GB. Browsers cap memory at 16 GB ([SpiderMonkey blog, 2025-01-15](https://spidermonkey.dev/blog/2025/01/15/is-memory64-actually-worth-using.html)). One exploratory measurement showed ~17% overhead ([Bugzilla 1761439](https://bugzilla.mozilla.org/show_bug.cgi?id=1761439)).
- **Recommendation:** target wasm32 and keep large boards' working set under ~2–3 GB. Offload OCCT (STEP) and other heavy modules to separate lazily loaded modules or workers, as PCBJam did.

### 5.4 WebGPU

Source: the gpuweb [Implementation Status wiki](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status), edited 2026-10-02.

- **Chrome:** Mac/Windows/ChromeOS since 113 and Android 12+ since 121. Linux since 144 (Intel Gen12+) and 147 (NVIDIA on Wayland). Other Linux setups are behind a flag.
- **Firefox:** Windows since 141. Apple Silicon since 145 (macOS 26) and 147 (all macOS). **Linux and Intel Mac are Nightly only.**
- **Safari:** 26 (Sept 2025), on macOS, iOS and visionOS.
- **Emscripten:** `-sUSE_WEBGPU` was deprecated in favour of the external **Emdawnwebgpu** port ([ChangeLog](https://raw.githubusercontent.com/emscripten-core/emscripten/main/ChangeLog.md)).
- **Implication:** WebGL2 remains the must-have GAL backend. WebGPU is an optional fast path.

### 5.5 Storage and files

- **OPFS** is supported in all engines (Firefox 111+, Safari 15.2+), including `createSyncAccessHandle` in workers. Firefox can't yet open the same file from multiple contexts ([web.dev](https://web.dev/opfs), [caniuse](https://caniuse.com/mdn-api_filesystemfilehandle_createsyncaccesshandle)).
- Emscripten's **WasmFS OPFS backend** exists. As of 7.0.0 (2026-11-06) it uses `readwrite-unsafe` handles in pthread builds ([ChangeLog](https://raw.githubusercontent.com/emscripten-core/emscripten/main/ChangeLog.md)).
- **File System Access API** (`showOpenFilePicker`, writable handles to the user's real folders) is **Chromium-only**. Mozilla's position is negative and Safari opposes it ([caniuse](https://caniuse.com/mdn-api_window_showopenfilepicker), [web-features](https://web-platform-dx.github.io/web-features-explorer/features/file-system-access)).
- So "open my local KiCad project folder in place" works only in Chrome/Edge. Elsewhere it means upload/download, or a server/git-backed project store.

### 5.6 WASM builds of key dependencies

- **OpenCASCADE:**
  - `opencascade.js` stable is 1.1.1 (2020) and beta 2.0.0-beta (2023), effectively stale ([npm](https://registry.npmjs.org/opencascade.js)).
  - `occt-import-js` 0.0.23 (2024-12-03) is LGPL-2.1, reads STEP/IGES/BREP and outputs meshes ([repo](https://github.com/kovacsv/occt-import-js), [npm](https://registry.npmjs.org/occt-import-js)).
  - **`occt-wasm`** (OCCT 8, TS API, ~4.5 MB brotli, claims 2× smaller than opencascade.js) is very active: 5.18.0 on 2026-11-21 ([repo](https://github.com/andymai/occt-wasm), [npm](https://registry.npmjs.org/occt-wasm)).
  - OCCT 8.0 was released 2026 ([Wikipedia](https://en.wikipedia.org/wiki/Open_Cascade_Technology)).
  - PCBJam and ZiroEDA both ship OCCT as WASM.
- **ngspice:**
  - **EEcircuit** (MIT; ngspice in a Web Worker; last push 2026-10-06) ([repo](https://github.com/eelab-dev/EEcircuit)).
  - Its `eecircuit-engine` npm package is at 1.9.0 (2026-10-25) ([npm](https://registry.npmjs.org/eecircuit-engine)).
  - Also [wokwi/ngspice-wasm](https://github.com/wokwi/ngspice-wasm).
- **Python / Pyodide:**
  - **Pyodide 314.0.8 (2026-11-13)** runs Python 3.14.2 on Emscripten 5.0.3 ([releases](https://github.com/pyodide/pyodide/releases), [lock file](https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide-lock.json)).
  - It includes protobuf **7.34.1**, numpy 2.4.6, shapely, pyclipper and opencv.
  - **No `pynng`** in [pyodide-recipes](https://github.com/pyodide/pyodide-recipes/tree/main/packages), and NNG's native sockets wouldn't work in a browser anyway.
  - `kicad-python` pins `protobuf<6`, so it would need a protobuf relaxation plus a custom transport shim.
- **Boost:** Emscripten has a built-in `boost_headers` port ([ports dir](https://github.com/emscripten-core/emscripten/tree/main/tools/ports)), and **emscripten-forge** has `boost-cpp` ([recipes](https://github.com/emscripten-forge/recipes/tree/main/recipes/recipes_emscripten)).
- **Clipper2:** `clipper2-wasm` 0.4.0 (2026-05-18, BSL-1.0) ([npm](https://registry.npmjs.org/clipper2-wasm), [demo](https://eriksom.github.io/Clipper2-WASM)). It is a plain C++ library, so it compiles directly inside a KiCad build.
- **FreeType / HarfBuzz:** built-in Emscripten ports (`-sUSE_FREETYPE`, `-sUSE_HARFBUZZ`). FreeType was updated to 2.14.3 in 6.0.x ([ports dir](https://github.com/emscripten-core/emscripten/tree/main/tools/ports), [ChangeLog](https://raw.githubusercontent.com/emscripten-core/emscripten/main/ChangeLog.md)).
- **cairo / pixman:** not an Emscripten port. Available from **emscripten-forge** (`cairo`, `pixman`, also `libgit2`, `libprotobuf`, `zstd`) ([recipes](https://github.com/emscripten-forge/recipes/tree/main/recipes/recipes_emscripten)).
- **libgit2 / curl:** PCBJam stubs them ([README](https://github.com/PCBJam/pcbjam)). KiCad 10/11's git integration therefore needs a JS-side git (e.g. isomorphic-git) or a server.

### 5.7 Plugin execution in the browser (synthesis)

For IPC-API plugins:

1. Implement KiCad's IPC protobuf API server inside the WASM build, or in the host JS, over `postMessage`.
2. Run Python plugins in Pyodide in a Worker, with a patched `kicad-python` transport that replaces pynng.
3. Relax `kicad-python`'s protobuf pin.
4. Fall back to server-side sandboxes for plugins with native wheels.

PCBJam instead built a new QuickJS plugin system rather than chase Python compatibility.

---

## 6. Licensing

### 6.1 KiCad code (GPLv3-or-later)

- KiCad is "under the GNU General Public License (GPL) version 3 or greater", and some files are MIT etc. ([kicad.org licenses](https://www.kicad.org/about/licenses/)).
- **Browser WASM build = distribution.** The GNU FAQ says that when a site distributes programs that run on the user's machine (e.g. JavaScript), "the source code for the programs being distributed must be released to the user under the terms of the GPL" ([#UnreleasedMods](https://www.gnu.org/licenses/gpl-faq.html#UnreleasedMods)).
  - Source must be "just as easy to access as the object code" and must correspond exactly to the served binary version, per GPLv3 §6(d) ([#AnonFTPAndSendSources](https://www.gnu.org/licenses/gpl-faq.html#AnonFTPAndSendSources)).
  - It may be hosted on a different site with clear instructions, for as long as you serve the binary ([#SourceAndBinaryOnDifferentSites](https://www.gnu.org/licenses/gpl-faq.html#SourceAndBinaryOnDifferentSites)).
  - Corresponding Source includes build scripts: the Emscripten/Docker setup and patched Binaryen/wx if they are needed to rebuild.
  - PCBJam links the exact pinned commit from its site footer as its "GPLv3 corresponding-source pointer" ([README](https://github.com/PCBJam/pcbjam)).
- **Hosted SaaS (server-side only):** plain GPL (not AGPL) imposes no source obligation for code that only runs on your servers ([#UnreleasedMods](https://www.gnu.org/licenses/gpl-faq.html#UnreleasedMods)). So a closed sync/storage back end is permissible.
- **Proprietary UI combined with GPL core in the browser:**
  - "If modules are included in the same executable file, they are definitely combined in one program", and "function calls within a shared address space" indicate one program ([#MereAggregation](https://www.gnu.org/licenses/gpl-faq.html#MereAggregation)).
  - An Embind-linked JS UI that drives KiCad's C++ objects directly is very likely a combined work and must be GPL-compatible.
  - Message-passing to a separate Worker with a simple, documented protocol is the FSF's "separate programs" pattern. But "shipping complex data structures back and forth" can still make them one program ([#GPLPlugins](https://www.gnu.org/licenses/gpl-faq.html#GPLPlugins)).
  - PCBJam's split: a GPL editor, an MIT wire-format package, and a closed back end ([collab-wire.ts](https://raw.githubusercontent.com/PCBJam/pcbjam-shared/HEAD/src/collab-wire.ts)).
- **A fresh implementation (Option C)** escapes GPL only if it is a genuine clean-room reimplementation of the file format. ZiroEDA-style transliteration remains GPL.
- **wx WASM port:** ahilss and PCBJam ship it as LGPL v2 without the wxWindows exception. Inside a GPLv3 combined work that is fine, because LGPL code can be relicensed under GPL. It only matters if you wanted a non-GPL product on top of wx.

### 6.2 KiCad libraries (CC-BY-SA 4.0 with exception)

- The exception waives article 3 (attribution/ShareAlike) only for **designs** and generated files that use library data. "if you redistribute the libraries ... (including in modified form) as a collection", the exception does not apply, and attribution and license documents must be retained ([library license](https://www.kicad.org/libraries/license/)).
- **Serving the libraries from a server** is redistribution of the collection. Show attribution and the license, and keep any converted or derived library formats (pre-parsed JSON, database, search index content) under CC-BY-SA 4.0.
- User designs that merely use the parts are unaffected.
- ZiroEDA follows exactly this pattern in its NOTICE ([README](https://github.com/ZiroEDA/ziro-designer)).

### 6.3 Trademark

- The KICAD mark is a US registration: serial 90476958, filed 2021-01-20, Reg. No. 6568683, issued 2021-11-23, Class 9 ([Justia](https://trademarks.justia.com/904/76/kicad-90476958.html)).
- The owner is reported as **LF Projects, LLC**, consistent with KiCad joining the Linux Foundation in 2019 ([Markinton](https://markinton.com/trademark/kicad-90476958), a secondary source; confirm in USPTO TSDR).
- **LF Projects trademark policy:**
  - Allowed: "&lt;your product&gt; for &lt;mark&gt;", "compatible with &lt;mark&gt;".
  - Forbidden: "&lt;mark&gt; &lt;your product name&gt;", "&lt;mark&gt; – &lt;product&gt;", the mark in domains or company logos, or making the mark more prominent than your own name.
  - A code license grants no trademark rights.
  - Source: [LF Projects trademark policy](https://lfprojects.org/policies/trademark-policy/) (page header says "Last updated 2026-10-22").
  - So "KiCadWeb" as a public product name is likely a problem. "PCBJam", "Ziro" and "&lt;Name&gt; for KiCad" are the safe pattern.
- Both PCBJam and ZiroEDA carry "not affiliated with or endorsed by" disclaimers. CNX flagged the "KiCad Android" name as confusing ([CNX](https://www.cnx-software.com/?p=179476)).

---

## 7. Real-time collaboration technology fit

### 7.1 Reference architectures

- **Figma (server-authoritative, per-property LWW).** Evan Wallace, 2019 ([blog](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/)):
  - One server process per document is the arbiter, and "Figma isn't using true CRDTs".
  - OT was rejected as too complex.
  - Conflicts are resolved per (object, property) with last-writer-wins, ordered by the server.
  - Clients apply edits optimistically and ignore server echoes that conflict with their pending edits.
  - The tree uses child→parent links. The server rejects cycles from concurrent reparenting.
  - Child order uses **fractional indexing** ([ordered sequences post](https://www.figma.com/blog/realtime-editing-of-ordered-sequences/)).
  - Undo is defined so that undo/redo round-trips don't clobber others.
- **Figma reliability follow-up** (2022-10-20, [blog](https://www.figma.com/blog/making-multiplayer-more-reliable/)): a DynamoDB **journal** of incremental changes with per-file sequence numbers, plus periodic checkpoints. It handles 2.2 B changes/day, with 95% persisted within ~600 ms. A separate DynamoDB lock ensures one writer per file.
- **Microsoft Fluid Framework SharedTree:** server-sequenced op log with tree moves, transactions and undo/redo ([MS devblog, 2024-05-09](https://devblogs.microsoft.com/microsoft365dev/fluid-framework-undo-redo-and-transactions-in-sharedtree/)). It is another server-ordered alternative to pure CRDTs.
- **EDA-specific:**
  - PCBJam's y-s-expr slot-map design (§1.1) is the most concrete published design.
  - Flux: "combination of Operational Transforms and CRDT" (2020).
  - Altium: soft locks and VCS merge.
  - KiCad issue #25837 proposes region locking.
  - Academic: CRDT synchronization for collaborative feature-based CAD ([Advanced Engineering Informatics 2018](https://www.sciencedirect.com/science/article/abs/pii/S147403461730486X)) and custom CRDTs for modeling environments ([arXiv 2205.11303](https://arxiv.org/pdf/2205.11303)).
  - No published treatment of **netlist-level** conflicts (concurrent net renames, connectivity changes) was found.

### 7.2 CRDT libraries (versions as of 2026-11-21)

| | Yjs | Automerge | Loro |
|---|---|---|---|
| Latest | 13.6.33 (2026-09-23); v14 in beta since 2025 ([npm](https://registry.npmjs.org/yjs)). Rust port `yrs` 0.28.2 (2026-11-19) ([crates.io](https://crates.io/crates/yrs)) | 3.5.0 (2026-09-16) ([npm](https://registry.npmjs.org/@automerge/automerge)). 3.0 in July 2025 cut memory >10× (Moby Dick 700 MB → 1.3 MB), same file format as 2 ([blog](https://automerge.org/blog/automerge-3/)) | 1.18.0 (2026-11-16) ([npm](https://registry.npmjs.org/loro-crdt)). 1.0 on 2024-10-23 ([blog](https://loro.dev/blog/v1.0)) |
| Core | JS (YATA). Rust `yrs` / `ywasm` for other hosts | Rust core compiled to WASM for JS | Rust core plus WASM bindings |
| Move | **No native move**: move = delete + insert, which risks duplicates under concurrent moves ([forum](https://discuss.yjs.dev/t/moving-elements-in-lists/92)). Community `yjs-orderedtree` ([README](https://github.com/yjs/yjs/)) | No shipped move op found. Research design ([arXiv 2311.14007](https://arxiv.org/abs/2311.14007v2)) | **Movable List and Movable Tree** (no cycles after concurrent moves) ([1.0 post](https://loro.dev/blog/v1.0), [movable tree post](https://loro.dev/blog/movable-tree)). A tree convergence bug was fixed in 1.14.1 ([changelog](https://unpkg.com/loro-crdt@1.14.1/CHANGELOG.md)) |
| Undo | `Y.UndoManager` with tracked origins and scoped undo (mature) | Limited, still a research topic ([arXiv 2404.11308](https://arxiv.org/html/2404.11308v1)) | `UndoManager` (local-only undo; `group_start`/`group_end` since 1.11) ([changelog](https://unpkg.com/loro-crdt@1.14.1/CHANGELOG.md)) |
| Perf/size | Fast, small; huge ecosystem (y-websocket, Hocuspocus, y-sweet, Liveblocks). Presence via the awareness protocol | Full history retained; good for git-like history | ~10× faster loads with the new format; shallow snapshots ([1.0 post](https://loro.dev/blog/v1.0)); version checkout/fork |
| Fit for KiCad | Proven here: PCBJam uses it. Item-level maps keyed by KIID work well. Ordering and reparenting (groups, sheets, footprint children) need care | Good for audit/history. Weaker for move-heavy trees, no built-in undo | Best feature fit: footprints→pads trees, group moves, layer/stackup lists, collaborative undo |

### 7.3 Assessment for a KiCad-compatible multi-user editor

These are inferences from the sources above.

- **Why KiCad's data suits keyed maps:** since v6 every board and schematic item has a stable UUID (KIID). PCBJam already keys its collaboration on KIID ([collab-wire.ts](https://raw.githubusercontent.com/PCBJam/pcbjam-shared/HEAD/src/collab-wire.ts)). That makes "map of items keyed by UUID, with per-field LWW" a natural model, whether it is CRDT or Figma-style server LWW.
- **Global invariants don't merge field by field:** zone fills, connectivity/ratsnest, DRC results, net names and annotation are derived or global state. Two concurrent valid edits can produce an invalid board, such as overlapping copper or a duplicate reference. Options:
  - **Recompute** derived data locally from the merged state. PCBJam force-atomics `filled_polygon`.
  - Use **server-authoritative validation/rejection**, as Figma does for cycles.
  - Use soft locks or region locks on top, as Altium does and as #25837 proposes.
- **Server-authoritative op log versus pure CRDT:**
  - A server-authoritative op log (Figma, or Fluid's sequenced ops) makes these invariants enforceable, makes auth/permissions and audit trails easy, and keeps clients simple.
  - Pure CRDT buys offline-first and peer-to-peer. That matters less for an EDA SaaS but more for a "local-first, git-backed" product.
  - A hybrid is common: a CRDT document for convergence and offline use, plus a server that sequences, validates and journals (Figma's journal).
- **Undo:** each user's undo must touch only their own ops. Yjs and Loro provide this. KiCad's own `COMMIT`/undo stack would need to be bridged to the collaborative undo manager, not run in parallel.

---

## 8. Open questions for follow-up research

1. Compare notes with Emergence Engineering (PCBJam). Their kicad and wx forks plus the y-sexpr design cover most of Option B. Note their design docs went private on 2026-10-06.
2. Measure PCBJam's demo on large real boards (memory, load time, interaction latency) to calibrate wasm32 limits ([demo](https://demo.pcbjam.com/)).
3. Confirm the KICAD trademark owner in USPTO TSDR, and ask LF Projects or the KiCad lead team about naming before choosing a public name.
4. Check whether the KiCad lead team would accept small, generic portability patches (each with an issue) that shrink the WASM fork delta, before betting on upstream.
