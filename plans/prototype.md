# Prototype: collaborative KiCad core in the browser

## Goal

A demo-able prototype of the architecture recommended in `docs/feasibility-report.md`
(Option B2): KiCad's own core compiled to WebAssembly in a Web Worker, a browser viewer, and
two browsers editing the same real `.kicad_pcb` live through a server. Longer term: a hosted
service users can rent, with the code released as AGPL.

## Environment / context

- Repo: the main checkout on noook (git, branch `master`), remote
  `origin` = `github.com/cinderblock/SharedCopper` (public; standard-runner CI is free).
- KiCad source: pinned in `kicad.lock` (master `4cf93977`, 2026-11-21 5:56 AM PST (13:56Z)).
  Our patch series lives in `patches/kicad/` and is authored on branch `web` of the local clone
  `upstream/kicad` (git-ignored), then exported with `scripts/export-kicad-patches.sh`. Builds
  fetch the commit themselves (`scripts/fetch-kicad.sh` → `build/src/kicad`).
- Build host: `sentinel` (24 threads, 122 GiB, Ubuntu 26.04, Docker 29) via `rbuild`, allowed
  2026-11-21. All builds run in Docker images from `docker/` (no host packages, no sudo).
  How to run: `docs/build/README.md`. Outputs go to git-ignored `build/` and `.cache/` inside
  the rbuild checkout on sentinel (sentinel tree `eaba44ff`).
- Local machine: Windows 11, 6 cores shared via `compute-budget` (4 slots); not used for builds.
- Prior art to reuse (GPL, legal to borrow with attribution): PCBJam's Emscripten build of KiCad
  (`github.com/PCBJam/pcbjam`, submodules `PCBJam/kicad-source-mirror` and `PCBJam/wxWidgets`,
  branch `wasm-port`).

## Decisions already made (don't re-ask)

- **Name: SharedCopper**, chosen 2026-11-21. Not "SharedCopper for KiCad" (user, 2026-11-24: it
  is meant to replace KiCad, not extend it); "KiCad" appears only to name the file formats and the
  engines it is built on, with the non-affiliation note. Public GitHub repo
  `cinderblock/SharedCopper` (public approved). The local folder keeps its early name.

- Architecture B2 (core→WASM + web-native UI + WebGPU RHI + server-authoritative collab).
- Desktop wx GUI is dropped.
- Plugin target: KiCad 11 IPC API, plugins hosted server-side; no SWIG.
- Server is a single self-hostable container (LAN or cloud); plugins co-located with it.
- PCB first, schematic second (confirmed 2026-11-24). Schematic and the road to parity continue in
  `plans/parity.md` (M7 onward).
- Heavy jobs (full DRC, zone refill, ERC, exports, autoroute) are placeable local or remote
  (user asked 2026-11-21). Jobs are pinned to (doc, seq); remote runs a native build of the
  same core; a native "compute worker" can also run on the user's own machine. Interactive
  work stays local. Design: report §3.4b. Native core-harness build is therefore a product
  component, not just an M0 test oracle.

## Milestones

### M0: headless core → WASM  — done 2026-11-21 (except item 11, parked in ISSUES.md)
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
4. [x] KiCad core for wasm (`scripts/build-kicad-wasm.sh`)
       - [x] configure succeeds with `KICAD_WEB_CORE=ON` (patches 0001–0007 + `web/` layer)
       - [x] every library compiles; `ninja` (all) passes. 2026-11-21 2:50 PM PST (22:50Z).
       - [x] P06 pcbnew source filter (0014), P08 singleton guard (0010), P09 libcontext (0008)
       - [x] P06 rest: `pcbnew_core` STATIC + `pcbnew_core_registrars` OBJECT (0015)
       - [x] link `core-harness` with **zero undefined symbols** (0016–0018 + `web/stubs`)
       - [x] one zlib (sysroot); `-sUSE_ZLIB/-sUSE_LIBPNG` stripped from wx-config; the build
             fails if a link ever retrieves an Emscripten port
5. [x] `core-harness` (CLI, native + wasm/Node) and `kicad-web-core.mjs` (Embind API);
       runtime self-check: 31 DRC providers, 3 generators, 24 IO plugins registered.
6. [x] Corpus comparison vs native `kicad-cli` (`scripts/compare/m0-suite.sh`): results in
       `docs/build/m0-results.md`. 10 boards; load->save identical (or UUID-only) on 9/10 native
       and wasm; fill->save identical natively on 9/10, in wasm on 6/9 (the 3 differ in a few
       fill polygons, deterministically).
7. [x] wasm-only fill differences: root cause = Clipper2 `std::sort` of coincident
       intersections (libc++ vs libstdc++ tie order); patch 0020 (`std::stable_sort`). Native
       and wasm fills now identical on all 10 boards.
8. [x] Fonts: pinned font set (`scripts/fonts.sh`) on every side; tinytapeout load->save now
       identical to kicad-cli.
9. [x] Browser Worker test (Playwright 1.64.1, headless Chromium 156 + Firefox 157 in a
       container): load/save/DRC/fill on 2 boards, saves byte-identical to kicad-cli.
10. [x] Size: `wasm-opt -O3/-Oz` gain ~nothing; wx GUI = 10% of code (2.35 of 23.5 MB).
11. [ ] DRC marker locations differ native vs wasm on 2 boards (api_kitchen_sink,
       tinytapeout); not libm, not compiler, deterministic: likely another
       standard-library tie (see Findings). Parked in `ISSUES.md` (non-blocking for M1).

### M1: browser viewer  — Cairo viewer done 2026-11-21; WebGPU deferred (decision below)

**Decision (2026-11-21, Claude, reversible):** the Cairo viewer is fast enough for the prototype
demo (10–93 ms full-board frames on typical boards, 262 ms on the 69 MB vme-wren, 4 ms zoomed).
The prototype's point is live collaboration, so M2 goes next and the WebGPU device (multi-day)
moves to M3. When it's picked up: placement A (render on the core Worker), per the design.
Cairo→canvas first pixels, then WebGPU `RHI_DEVICE` + GAL_MODERN; layers, zoom/pan, net highlight.
Web app: TypeScript + Vite, Bun (`bun.lock`), core in a module Worker, COOP/COEP dev server.
1. [x] Core-side viewer (`core-harness/src/viewer.{h,cpp}`, Embind `viewer*`): KiCad's
       PCB_VIEW + PCB_PAINTER + `CAIRO_BUFFER_GAL` (CAIRO_GAL_BASE minus wxWindow, our code, no
       KiCad patch needed for the GAL). KiCad patch 0021 splits the layer order/deps/visibility
       sync out of `pcb_draw_panel_gal.cpp`. Node smoke test renders PNGs (`a0c6df3`).
2. [x] Web app scaffold `app/` (Vite 8, TypeScript 7, Bun): `protocol.ts` (envelope shaped like
       the IPC API's: id + type name + payload), `core.worker.ts` (core + OffscreenCanvas, one
       frame per animation tick), `view.ts` (pointer/wheel → camera ops, last frame moved by a
       CSS transform until the Worker's frame lands), `main.ts` (file open/drop, layer list,
       status), `testing.ts` (hooks for the headless test).
3. [x] Pixel comparison vs `kicad-cli pcb export png` (single layers, coverage masks, 200 dpi):
       `scripts/compare/plot-refs.sh` + `scripts/app-test.sh`. 10 boards × 4 layers; pixels on
       one side only beyond 1 px: median F.Cu 0.04%, B.Cu 0.03%, F.SilkS 0.47%, Edge.Cuts 2.9%
       (max 17%: the canvas's 1 px minimum line width). Results: `docs/build/m1-results.md`.
4. [x] Interaction verified headless (real click → net highlight on 9/10 boards) + frame times
       on vme-wren: fit 262 ms core / 268 ms wall, zoomed ≥8× 4–5 ms (display-bound 16.7 ms).
5. [x] WebGPU `RHI_BACKEND::WEBGPU` for GAL_MODERN: done in M3 (below). In M1: design + shader spike
       (`docs/design/webgpu-rhi.md`). All 20 shader stages → WGSL (naga 30.0.2 after a sampler
       split) and compile in Chromium; WebGPU works in the headless test browser. No device code,
       no frame-time comparison yet. Next: work items 1–5 in the design, starting with the
       `RENDER_THREAD::RunOnce` refactor decision (placement A vs B; recommend A).

### M2: two-browser live editing  — done 2026-11-21 7:30 PM PST (2026-11-22 03:30Z)
Server (same core, native or WASM) with sequenced op log on COMMIT/KIID; move/delete/property
edits; presence cursors; per-user undo; first remote job (full DRC on the server's native core,
results tagged with doc seq and shared with all collaborators).

Demo: two headless browsers open one real board through the server; A drags a footprint,
deletes a track, edits a reference/value; B sees each within ~100 ms of commit; cursors both
ways; per-user undo; "Run DRC on server" job pinned to a seq, markers for both (stale if the
doc moved on). Design: `docs/design/collab-protocol.md`; results: `docs/build/m2-results.md`.

1. [x] Probe: Bun runs the wasm core → **no** (hangs; see M2 findings). Server runs on Node 22+
       (type stripping), Bun manages packages. Recorded in the design doc.
2. [x] Core: `CAPTURE_COMMIT` (before-states at Stage, after-states after Push, changed property
       names + a completeness check via `KICAD_DIFF`); `CollabApply` through a plain BOARD_COMMIT
       (`SKIP_UNDO|SKIP_TEARDROPS`, no frame) following the API handlers (`5e632d3`)
3. [x] Fidelity check: protobuf kept as the payload after patch 0022 (52,081/52,136 corpus items
       round-trip identically; rest in ISSUES.md)
4. [x] Core edit API: drag session, delete, set props, state-of, item info/list, selection
       flags; viewer follows commits through the session's tool manager
5. [x] Server (`server/`): sessions, seq, validation, journal (+`--resume`, save at any seq),
       broadcast, presence, canonical saves (patch 0023), DRC job on a worker thread (`4b69d91`)
6. [x] Client: CollabSession (optimistic, rebase, reject rollback, per-user undo/redo), tool,
       overlay, panel
7. [x] Two-client Playwright scenario on sentinel (`scripts/collab-test.sh`): all steps and six
       conflict cases pass, byte-identical saves, kicad-cli re-save identical
8. [x] Docs: `docs/build/m2-results.md`, `docs/design/collab-protocol.md`, READMEs, 2 images
9. [ ] Follow-ups (not blocking): ISSUES.md entries (API serializer gaps, groups as ops, late-joiner
       track order); drag-start latency; footprint commit ~65 ms; settings ops (reconnect/resync: done,
       `plans/collab-reconnect.md`)

### D2: local copy on noook  — dropped 2026-11-23 (user: "i don't think we need this"; server stopped, script removed)
User: "get this deployed to sentinel and locally" (UI overhaul `2d468dc` + WebGPU default `28cb2ca`).
noook has no Docker, so `scripts/local/run.mjs` (`1b800ef`) unpacks the published image's `/app` into
`%LOCALAPPDATA%\SharedCopper` and runs the server on local Node: `http://localhost:9083/`, boards in
`%LOCALAPPDATA%\SharedCopper\data`, logs `server.log`/`server.err.log` there. Started hidden at
2026-11-23 3:54 PM PST (23:54Z) on `965066c`; doesn't survive logoff/reboot (no start-at-login task,
not asked). Gotcha: Git Bash's GNU `tar` reads `C:\…` as a remote host (`gzip: stdin: unexpected end
of file`), so the script uses Windows' `System32\tar.exe`. Sentinel moved to `965066c` the same minute
(ops `f1d31158`, hand pin bump).

### D1: LAN deployment on sentinel  — live 2026-11-22, retired 2026-12-12
Was at https://sharedcopper.tomsawyerlabs.com (LAN only, no auth by the user's choice). Retired 2026-12-12:
app.sharedcopper.com (jackson) is the only instance; see `plans/retire-sentinel-instance.md`.
`/healthz` answered 200 on 2026-11-22 ~2:30 AM PST (10:30Z) at revision `2cb9b9c`. The ops push
`6d2e7ff4` itself didn't deploy (an unrelated uberfall host-key upload failed, which skips every
`deploy-server-bundle`); the next ops push `29df0d1d` deployed sentinel. Updates: ops Renovate
(daily 12:00Z run plus a chain after each branch check) should move `stacks/sharedcopper/pin.json`
to the app's `:latest`. **It didn't on 2026-11-22:** the 11:50Z run listed SharedCopper (and
practice-field-scheduler) under "Other Branches" on [ops#11](https://github.com/cinderblock/ops/issues/11)
but left `renovate/ghcr.io-apps` at `08bd2dc2` (already merged into master, gate-manager bump), so
`:latest` = `8638a4d` (`sha256:d3273618…`) never deployed. Bumped by hand in ops `c8daf219`
(user approved); `/healthz` reported revision `8638a4d` at 2026-11-22 ~11:00 AM PST (19:00Z).
The stall itself is being investigated in the ops thread
[Renovate stalled on renovate/ghcr.io-apps](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:a0b2fb73-14b0-4323-8322-ceadeccd7e07).
Target: `https://sharedcopper.tomsawyerlabs.com`, LAN only, for footprint placement/review on
the user's ESP-XB2 boards (KiCad 10.0 files, `(version 20260206)`; see
[Fix XB2 Button Tube Interface Fit](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/214a9959-43ac-4ad0-9071-fe98d37edae9)).
1. [x] SharedCopper side (agent): production server (static app + COOP/COEP, WebSocket,
       `/healthz`, persistent boards), "download as KiCad 10.0" via master's downgrade path,
       Dockerfile + GitHub Actions → `ghcr.io/cinderblock/sharedcopper` (public repo, free CI).
2. [x] Ops side **staged, not pushed** (2026-11-21): ops commit `0930701a` on branch
       `sharedcopper-lan` (stack pinned to `sha256:d42d22a8…` / `2cb9b9c`, Caddy site, UniFi
       name; LAN perimeter only, no auth). Awaiting the user's yes to push to ops `master`
       (which deploys sentinel and syncs UniFi DNS). Worktree:
       `C:/Users/camer/.t3/worktrees/ops/sharedcopper-lan` (branch `sharedcopper-lan`, off
       `origin/master`; the main ops checkout is behind/dirty, don't use it):
       - `servers/sentinel/stacks/sharedcopper/` (compose.yml, pin.json; loopback :9083,
         port registry in `stacks/README.md`),
       - `servers/sentinel/sites.d/sharedcopper.tomsawyerlabs.com.caddy` (LAN perimeter as ghidra),
       - `unifi/config/tomsawyerlabs.yaml`: add the name under sentinel's `names:`.
       - Open question: auth beyond the LAN perimeter (Caddy basic_auth with a secret?).
3. [x] User approved (2026-11-21) → pushed ops `6d2e7ff4` → deployed via `29df0d1d` → `/healthz` 200.

Prototype limits for XB2 work: view, move/delete footprints and tracks, edit ref/value, server
DRC. No routing, zone editing, adding parts, or schematic yet.

#### D1 step 1 in detail: the SharedCopper side (this repo; started 2026-11-21 ~9 PM PST)
This repo's CI publishes `ghcr.io/cinderblock/sharedcopper`; ops pins the digest and runs it
(container port 8080 → `127.0.0.1:9083`). Usage, config and results: `docs/deploy.md`.

1. [x] Core: KiCad's "Export for Older KiCad Version" (`ExportBoardToOlderVersion`) behind
       Embind `exportOlder` (dry-run report + export); KiCad patch 0024 (V10 writer rect corners)
       (`718deff`)
2. [x] Server production mode: env config, board store (upload, list, download native / 10.0),
       journal + snapshots, resume, `/healthz`, precompressed static, Host + Origin guard (`e1b6375`)
3. [x] App: board list page, `/b/<id>`, name asked once, Download (KiCad 10.0 default) (`e1b6375`)
4. [x] `Dockerfile` (toolchain → deps → kicad-libs → core → fonts → web → runtime on
       node:24.22.3-trixie-slim, user `node`, HEALTHCHECK). Cold build on sentinel 577 s
       (deps 260 s, KiCad libs 165 s, harness 42 s, precompress 79 s); image 139 MB compressed
5. [x] E2E on sentinel (`scripts/deploy-test.sh`): all steps pass (results: `docs/deploy.md`)
6. [x] CI workflow `.github/workflows/build.yml`
7. [x] Pushed `2cb9b9c`; CI run
       [44989038843](https://github.com/cinderblock/SharedCopper/actions/runs/44989038843) green on
       the first try, cold: 36 min (2026-11-21 9:21–9:57 PM PST (05:21–05:57Z)); KiCad libs stage
       29.5 min on the 4-vCPU runner. **Image `ghcr.io/cinderblock/sharedcopper@sha256:d42d22a892ba8cc4cdfa20fa42cac6ae5a704adf46e51b702af46129d3c83416`,
       source commit `3eac5a4c107e2624fb3b1290c1823feebd27a190`.** Package is public (inherited
       from the repo; anonymous pull works). `scripts/deploy-test.sh` passes on that exact image.

Findings (D1):
- **Round trip to KiCad 10 is exact** after patch 0024: an unedited ESP-XB2 head board exported
  for 10.0 equals KiCad 10.0.8's own re-save except `generator_version "10.99"`. Before 0024 the
  V10 writer swapped `fp_rect` corners in footprints rotated 90/180/270° (69 rects, same geometry):
  it mapped the normalised board-frame box back instead of writing the library corners.
- A footprint edited by a collaborator still gets its rect corners swapped (the protobuf path,
  `ISSUES.md`); geometry and DRC unaffected.
- DRC (master core) vs KiCad 10.0.8 on the head board: identical per check type except master's
  new `copper_outside_board` (1 marker: C31 pad 1 [VLED]).
- The host's Node 22.22.1 on sentinel has no type stripping (`ERR_UNKNOWN_FILE_EXTENSION ".ts"`):
  run the server in the Playwright image (Node 2x) or the service image, not on the host.
- Splitting KiCad's libraries (`KICAD_EXTRA_SUBDIRS=` empty) from the harness works: adding the
  harness later reconfigures and rebuilds 12 steps, not the tree.
- sentinel's `~/.docker/config.json` holds a ghcr.io credential that GHCR answers with `denied`
  for this (public) package; an anonymous pull works (`DOCKER_CONFIG=$(mktemp -d) docker pull`).
  Not changed. The ops deploy logs in with its own token, but worth knowing if a pull fails.

### M3: WebGPU renderer  — done 2026-11-21 11:58 PM PST (07:58Z); hardware timing 2026-11-24 (item 11); other browsers open (item 12)
`RHI_BACKEND::WEBGPU` per `docs/design/webgpu-rhi.md` (placement A), frame-time comparison vs Cairo.
Results: `docs/build/m3-results.md`. Worktree branch `worktree-agent-aef372114e0533744`, KiCad clone
`upstream/kicad` inside that worktree (the shared one in the main checkout is another thread's).

Decisions (this milestone):
- Placement A (render on the core Worker), decided before M3. RENDER_THREAD runs inline
  (`StartInline()` + `RunOnce()`, patch 0025); one loop step per animation frame, the canvas
  presents when the Worker's task returns.
- The page creates the GPUDevice in JS (WebGPU's promises) and leaves it in `Module.sharedCopperGpu`
  with the canvases; the C++ device imports it (`WebGPU.importJsDevice`). No JSPI/Asyncify.
- **Push constants = uniform block at group 3 with a dynamic offset**, not WebGPU immediates: the
  emdawnwebgpu that emsdk 6.0.13 pins (v20260423.175430) has `immediateSize` in the C header but
  its JS ignores it and has no `SetImmediates`. Also works in browsers without immediates.
- Readback: the page reads the canvas back (`copyTextureToBuffer` + `mapAsync`, `app/src/gpu.ts`);
  `ReadbackFramebufferPixels` returns false.
- WebGPU defaults **off**: a renderer select in the toolbar (saved per browser), `?renderer=webgpu`
  overrides; any WebGPU failure (no `navigator.gpu`, no adapter, pipeline errors, uncaptured
  errors, device lost) swaps in a fresh canvas with Cairo.

1. [x] Toolchain: `docker/emsdk.Dockerfile` gets naga-cli 30.0.2 (multi-stage from the pinned
       rust image) and the emdawnwebgpu package emsdk's own port file pins (SHA-512 checked),
       unpacked as a local port; `kicad.sh` passes `-DKICAD_EMDAWNWEBGPU_PORT`. Image builds.
2. [x] Patch 0026: WGSL in the build (`PrepareShaderForWgsl.cmake`: sampler split, immediates →
       uniform group 3; glslang → spirv-opt → naga; `RHI_SHADER_BLOB::wgsl`). All 20 stages build.
3. [x] Patch 0025: `RENDER_THREAD::StartInline/RunOnce` (loop split into start/step/finish).
4. [x] Patch 0027: `RHI_WEBGPU_DEVICE` (`common/rhi/rhi_webgpu_device.cpp`, `rhi_webgpu.js`),
       `RHI_BACKEND::WEBGPU`, `RHI_DISPLAY_TYPE::WEB`. `librhi.a` compiles for wasm.
5. [x] Core: `core-harness/src/gpu_canvas.{h,cpp}` (DoRePaint's RHI path, camera fast path,
       retained-scene layer targets, split ratsnest), `viewerCreateGpu`; app: `gpu.ts`, renderer
       switch with fallback, test hooks.
6. [x] First pixels in headless Chromium (SwiftShader) after two fixes (Findings).
7. [x] Pixel comparison on the corpus: WebGPU vs kicad-cli median F.Cu 0.00%, B.Cu 0.01%,
       F.SilkS 0.27%, Edge.Cuts 2.98% (Cairo 0.04/0.03/0.47/2.87%); WebGPU vs Cairo median ≤0.21%.
8. [x] Frame times on vme-wren (SwiftShader): pan at fit 17 ms wall / 0.2 ms core (Cairo 270 /
       260); full-scene redraws ~2 s of software GPU time (Cairo 0.28 s). Needs a real GPU.
9. [x] M2 two-browser test passes with WebGPU on and off; fallback checked in Firefox, flagless
       Chromium and on a simulated device loss.
10. [x] M0 suite unchanged (same identity/DRC table as before M3), native harness builds with
        patch 0025, service image builds with naga + emdawnwebgpu, `scripts/deploy-test.sh` passes
        on it. Pushed `4900f4b` 2026-11-21 11:58 PM PST (07:58Z); CI run
        [45000587324](https://github.com/cinderblock/SharedCopper/actions/runs/45000587324) green in
        19 min (11:57 PM–12:16 AM PST (07:57–08:16Z)), image
        `ghcr.io/cinderblock/sharedcopper@sha256:060b17a2927e76d770bd7014bc5ba4e2f6ec4e8b934018d39f046f0c378386a1`.
        WebGPU is off by default there, so a deploy of it changes nothing until a user picks it.
11. [x] Frame times on a hardware GPU: noook's Intel UHD Graphics (Comet Lake, D3D12), headless
        Chromium 159, 2026-11-24 8:03–8:06 AM PST (16:03–16:06Z), machine otherwise idle (CPU 9–18%
        before, 12–42% during incl. the test). Results: `docs/build/m3-results.md` (hardware section).
        vme-wren: pan at fit 17 ms op → GPU done / 0.4 ms core / 5.9 ms GPU (Cairo 441 / 427);
        zoom to fit 90 ms / 28 ms GPU (Cairo 470; SwiftShader ~2 s); worst zoom step 107 ms (Cairo
        314); zoomed pan 16 ms (Cairo 33). ESP-XB2 head: every view 16–30 ms (Cairo 41–98 ms).
        Open is ~0.5 s slower on vme-wren (4.0–4.4 s vs 3.5–3.7 s), faster on ESP-XB2. No GPU
        errors, losses or fallbacks. **Recommendation: keep WebGPU the default** (it has been since
        `28cb2ca`, 2026-11-23): on a low-end integrated GPU it is 26× faster than Cairo panning the
        whole big board, 5× on zoom to fit, 2.5–3× on the first zoom steps, display-bound on every
        pan; only deep zoom steps are on par (32× step 47 ms vs Cairo's 26). Browsers without
        WebGPU fall back to Cairo (tested). Test hook: `WEBGPU_ADAPTER=hardware` (`app/test/webgpu-flags.mjs`).
12. [ ] Safari / Firefox WebGPU (no such browser on the build host); a discrete or Apple GPU.

Findings (M3):
- **Headless Chromium cannot present WebGPU canvases with `--enable-unsafe-webgpu` alone**: the
  GPU process logs `Could not find SharedImageBackingFactory ... WebgpuSwapChainTexture` and the
  device is lost ("A valid external Instance reference no longer exists", reason `destroyed`)
  on the first present. `--enable-features=Vulkan --use-vulkan=swiftshader
  --use-angle=swiftshader --use-webgpu-adapter=swiftshader` fixes it (shell and new headless
  alike; `scripts/webgpu/present-probe.sh`). The fallback to Cairo worked in that failure.
- Preferred canvas format there is `rgba8unorm`; the device still configures the preferred format
  and the blit follows it (BGRA elsewhere), readback swizzles.
- **Retained scene vs display changes**: isolation (print mode, page limits) changed what items
  draw, but GAL_MODERN keeps cached groups, so the page-limits outline survived into the layer
  renders (four white edge lines, F.Cu 5.9% mismatch). Recache all items when isolation changes.
- emdawnwebgpu has no `SetImmediates` (see decisions); its imported devices are never destroyed
  by a release.
- TypeScript 7's DOM library has the WebGPU types but not the `GPUBufferUsage`/`GPUMapMode`
  values: numeric constants in `gpu.ts`.
- Sentinel has no GPU (`drmGetDevices2() has not found any devices`): every WebGPU number here is
  SwiftShader.
- Hardware WebGPU headless on Windows (item 11) needs Chromium's new headless mode (Playwright
  `channel: "chromium"`): the old headless shell gets the Intel adapter but `requestDevice` fails with
  `DynamicLib.Open: dxcompiler.dll Windows Error: 87`. New headless presents with only
  `--enable-unsafe-webgpu` (no SwiftShader flags).
- The app tests' static servers used `path.normalize` on URL paths, which gives `\` on Windows: every
  request 404'd (`page.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE`). Now `posix.normalize`
  (`run.mjs`, `gpu.mjs`, `zoom.mjs`).
- Every run logs KiCad asserts from the core on both renderers (ISSUES.md: "Core asserts in the
  browser console").

### M4: real PCB layout tools  — 4 increments done 2026-11-22 (M4 follow-ups below)
Goal: the user does actual layout on his boards (first: ESP-XB2 head, KiCad 10.0, test copy in
`.cache/testboards/esp-xb2-head/` on sentinel, read-only original in the ESP-XB2 repo). Order, each
committed, tested and pushed before the next: (1) ratsnest + KiCad's router, (2) zones, (3) footprints
from KiCad's libraries, (4) basics (grid, rotate/flip, box select, copy/paste, track/via properties,
shortcuts). Every tool must work under collaboration (two-browser test, byte-identical saves) and keep
the KiCad 10.0 download round trip clean (KiCad 10.0.8 `kicad-cli`). Results: `docs/build/m4-results.md`.

Worktree: `.claude/worktrees/agent-ac2be2868ced73d0b` (branch `worktree-agent-…`), sentinel checkout
sentinel tree `89b3d45e` (seeded from the main checkout's oracle install, corpus and caches).
KiCad patches are authored in this worktree's own `upstream/kicad` clone (branch `web`).

**Router decision (2026-11-21 11 PM PST (07:00Z), Claude): approach (b)**, KiCad's `PNS::ROUTER`
driven call by call from a C++ web-router tool (`core-harness/src/router.cpp`, a `PNS::TOOL_BASE`
subclass registered in the board's tool manager), UI events from TypeScript. (a) rejected with numbers
(`scripts/router/fiber-spike.sh`):
- Emscripten fibers work with our legacy Wasm EH only under Asyncify (new EH: `wasm-opt --asyncify`
  aborts; JSPI: `emscripten_fiber_swap` needs Asyncify's runtime, `Asyncify.State` undefined).
- Asyncify on the real core once a switch is reachable through an indirect call (as `Wait()` is, from
  `TOOL_MANAGER`'s virtual dispatch): **35.1 → 58.1 MB wasm (+66%), gzip 11.2 → 16.5 MB (+47%), link
  32 → 160 s**, and every instrumented function (DRC, fill) pays Asyncify's runtime overhead.
  `ASYNCIFY_IGNORE_INDIRECT` keeps the size (+0.1%) but cannot unwind through virtual calls.
- `ROUTER_TOOL` needs a `PCB_EDIT_FRAME`: 56 `frame()` uses in `router_tool.cpp` (infobars, layer
  selection dialogs, canvas, undo block); the core has no frame.
- (b) keeps the router itself identical (walkaround, shove, optimizer, rules, via logic, drag 45°) and
  ports only the event loop (`performRouting`, `handleLayerSwitch`, `performDragging`, ~500 lines).
  It needs KiCad patch 0028 (PNS::TOOL_BASE without an edit frame). Router step in the core: median
  0.5 ms, p90 3 ms per pointer move (Node, ESP-XB2 head); in the browser the move round trip is
  ~23 ms median, dominated by the Cairo frame the Worker draws between moves.

1. [~] Ratsnest + interactive routing (KiCad's PNS router)
   - [x] KiCad patch 0028 (TOOL_BASE frameless: settings, magnetic items, contrast, `createInterface`)
   - [x] core: `router.{h,cpp}` (start/move/click/finish/cancel/undo segment, layer switch with via,
         V via, posture, widths/vias from the board's lists or net class, modes, router drag 45°/free),
         `WEB_PNS_IFACE` commits through a capturing commit (one op group per route), board listener
         resyncs the router's world after remote ops; `view_controls.h` (pointer for headless tools);
         viewer grid + active layer; `listRatsnest`; hit test: zones lose to tracks/pads
   - [x] app: route tool (X, clicks, V, /, W, +/-, PgUp/PgDn, Backspace, End, Esc, double click),
         routing panel (layer, width, via, mode, grid, unrouted count), router drag of tracks/vias in
         the select tool, route previews over presence (overlay draws them in the peer's colour)
   - [x] core-level test `scripts/router/smoke.sh` (routes, via, shove, cancel, drag; 3 copies converge)
   - [x] two-browser test `scripts/layout-test.sh` (R1–R7 green, KiCad 10.0.8 round trip clean)
   - [x] regression (2026-11-22 12:15 AM PST (08:15Z)): M0 corpus as before (after fixing the native
         harness, broken since M1: `6493c65`), collab smoke, M2 two-browser test (same final hash
         `643ddc747e0702e8`), M1 app test 10/10 boards
   - [x] docs (`docs/build/m4-results.md`, collab protocol, README, deploy, build README)
   - [x] pushed `62962bc` (rebased onto M3; my KiCad patch renumbered 0025 → 0028), CI run
         [45002226596](https://github.com/cinderblock/SharedCopper/actions/runs/45002226596)
2. [x] Zones: draw outline (45°/free), properties, corner edit, refill local + server job
   - [x] core `zones.{h,cpp}`: `POLYGON_GEOM_MANAGER` drawing, `ZONE_SETTINGS`, outline edit, `ZONE_FILLER`
         fills as capturing commits (fills travel in the zone protobuf); `listNets`; `ListItems("ZONE")`
   - [x] server: fill job (`runFillJob`: worker fills a snapshot, applied as a server op group if the
         seq is unchanged, else rerun)
   - [x] app: zone tool (Z), zone panel (new-zone settings / selected zone), corner handles in the
         select tool, Fill all (B) / Unfill (Ctrl+B) / Fill on server, outline presence
   - [x] tests: `scripts/zones/smoke.sh`, layout test Z1–Z5 (green, KiCad 10.0.8 round trip clean)
   - [x] regression (2026-11-22 1:00 AM PST (09:00Z)): zones/router/collab smoke, M2 test (same hash),
         M1 app test 10/10, M0 as before; committed and pushed
3. [x] Footprints from KiCad's libraries (pinned release, lazy per-library fetch, chooser, update)
   - [x] `fplib.lock` (kicad-footprints 10.0.8, sha256 pinned), `scripts/fplib/{fetch.sh,bundle.mjs}`,
         Dockerfile stage `fplib` (bundled + precompressed, cached), server `/fplib/` (`FPLIB_DIR`)
   - [x] core `footprints.{h,cpp}`: preview shapes, place (as `PlaceFootprint`), update
         (`BOARD::ExchangeFootprint`, update-dialog defaults), `LIB_ID`
   - [x] app: chooser (A; search, preview, licence line), placement tool (R, F, Esc), "Update from
         library" in the properties panel; worker fetches a library once into `/fplib/<Lib>.pretty`
   - [x] layout test F1, F2 green (+ KiCad 10.0.8 round trip)
   - [x] regression (2026-11-22 1:30 AM PST (09:30Z)): smokes, M2 test (same hash), M1 10/10, M0 as
         before; image `fplib` stage built on sentinel (122 s; GitLab answers Node's fetch() with 406,
         so the download uses `https.get`: `scripts/fplib/download.mjs`)
4. [x] Basics: grid, rotate/flip, box select, copy/paste, track/via properties, undo/redo, shortcuts
   - core `basics.{h,cpp}` (rotate, flip, box, copy/paste via `CLIPBOARD_IO`), `ItemInfo` width/via
     sizes; app: box drag, R/F/Ctrl+C/V/D, track panel, moves on the grid select, Home fits (F flips)
   - layout test B1–B5 green
5. [x] M4 follow-ups, done 2026-12-12 (`plans/m4-followups.md`; the LAN instance dropped: app.sharedcopper.com
   is the only instance):
   - routing: differential pairs, length tuning, route-selected, continue from end; auto-pan; the
     router with the WebGPU canvas (verified on Cairo only); footprint drag with the router
   - zones: cutouts/holes and rule areas, multi-layer zones, automatic refill after edits that touch
     pours (fills are explicit today: B, the server job, or the zone's own edit)
   - footprints: project/user libraries (only the official set is on the server), change footprint
   - basics: paste follows the pointer before the click (today it lands at the pointer at once),
     rotation angle setting, M (move) / D (drag) keys
   - ~~deploy: the LAN instance~~ (the sentinel instance is retired, `plans/retire-sentinel-instance.md`)

Findings (M4):
- A `PNS::TOOL_BASE` subclass must override `createInterface()` (patch 0028) or `Reset()` builds a plain
  `PNS_KICAD_IFACE`, whose commits are not captured (first run: routes landed on Alice's board but sent
  no ops; static_cast of the plain interface then read garbage).
- `ninja -t commands` link lines end with `&& :`: flags appended after them go to `:` (first spike
  "measured" Asyncify at +0 bytes).
- A click on a track inside a copper pour hit the zone (fill layer orders above the track): zones now
  lose to any other item, as pcbnew's selection heuristics do. The active layer draws on top, so with
  B.Cu active a back silkscreen text wins over an F.Cu track (as in pcbnew).
- DRC after routing on a board with stale fills shows new clearance/shorting markers against the old
  zone fills: the router lets tracks cross other nets' pours (the refill clears them). Increment 2.
- The native harness had been broken since M1 (viewer's `CAIRO_COMPOSITOR` hidden in libkigal.so,
  every native run exit 127; M0 had no native side): fixed by building it in (`6493c65`).
- Splitting increments in one worktree: keep each increment's edits as exact-substitution scripts
  (scratchpad `e_*.py` + `sub.py`, all-or-nothing, `--reverse`), so the tested state of one increment
  can be committed while the next one's edits are parked and re-applied afterwards.
- GitLab answers Node's `fetch()` (undici adds `sec-fetch-mode`, `accept-language`) with 406 for the
  library archive; `https.get` works (`scripts/fplib/download.mjs`). The legacy Docker builder on
  sentinel (no buildx) builds every stage before `--target`.
- Pasting many items crashed the next save (`OUTPUTFORMATTER::Quotew` on freed strings): items taken
  out of the clipboard board still pointed at its nets and component classes. Fixed as pcbnew's paste
  does (`BOARD::MapNets`, `ResolveComponentClassNames`, `RemoveAll`).
- `navigator.clipboard.readText()` must not be awaited unguarded (permission): the paste races it
  against 300 ms and falls back to the last copy made in the page.
- Test gotchas: bounding boxes of footprint texts can reach outside the canvas (grab points must be
  on the canvas); a drag that starts off the canvas selects page text (`user-select: none` on the
  stage now); focus left in a panel `<select>` swallows shortcuts (the page ignores keys there).

### M5: KiCad-parity selection  — built and tested 2026-11-22 ~8:50 PM PST (04:50Z); merge and deploy pending
Trigger: the user tried placing on the XB2 head board (https://sharedcopper.tomsawyerlabs.com/b/73fe6ae7a7)
and said: "SharedCopper needs some fixes before we can use it. It's very clunkly. Selects don't work
like they did in KiCad..." Placement in the ESP-XB2 thread
([Fix XB2 Button Tube Interface Fit](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/214a9959-43ac-4ad0-9071-fe98d37edae9))
is paused until this lands, and that thread wants a ping when it's ready.
Approach (same as the router in M4): use KiCad's own selection logic in the core (`PCB_SELECTION_TOOL`
heuristics, `GENERAL_COLLECTOR`, the selection filter) instead of the TS hit-test heuristics in
`app/src/collab/tools.ts`.
Worktree: `.claude/worktrees/agent-a8fa372e97f928bb1` (branch `worktree-agent-a8fa372e97f928bb1`),
sentinel checkout `4988b3cc` (seeded with `.cache/` and the oracle install from the
M4 checkout `…-89b3d45e`, then built cold: deps ~4 min, KiCad ~4 min, native harness ~10 min).

**Decisions (2026-11-22, Claude, from the source at the pinned commit and the 10.0.8 tag):**
- KiCad's own `PCB_SELECTION_TOOL` is registered (not a subclass: `TOOL_MANAGER::GetTool<T>()` keys on
  `typeid`, and `BOARD_COMMIT::Push` must find it to drop removed items from the selection) and driven
  one UI event at a time, as the router is: `core-harness/src/selection.cpp` ports `Main()`'s branches
  (click, drag start, box, Esc, double click, long press) call by call. KiCad patch 0029 makes the tool
  run without an edit frame and exposes the pieces `Main()` uses (modifier latch, point select, the
  clarification menu as a hook, the selection-filter flash as a hook).
- Selection is held in the core tool (pcbnew's look: selected items hidden in the board and drawn in
  the selection overlay group), mirrored to TypeScript as KIIDs. The hand-written `ViewerHitTest`,
  `ListInBox` and `ViewerSetSelection` go.
- Defaults are pcbnew's on a project without a `.kicad_prl`: all filter boxes on, locked items
  selectable (`PCB_SELECTION_FILTER_OPTIONS()`, which `LoadProjectSettings` copies over the tool's own
  constructor values); Ctrl-click toggles (`m_CtrlClickHighlight` false); left drag
  `DRAG_SELECTED` (`input.mouse_left`); track drag 45°; no free pads; long press 500 ms; Alt skips the
  heuristics except on Windows (`#ifndef __WINDOWS__`); Ctrl is Cmd on macOS.
- Pinned master vs 10.0.8 (`git diff 10.0.8 4cf93977`): modifier handling, defaults and the filter
  semantics are the same; master adds grid items, drill charts/maps, constraint badges and generator
  children, none on the target boards. The filter panel lists 10.0.8's boxes (no "Grid Items").

Steps:
1. [x] Patches 0029 (frameless `PCB_SELECTION_TOOL`, `Main()`'s steps split out) and 0030 (links into
       the headless core), core `selection.{h,cpp}` + `selection_script.{h,cpp}` (`core-harness select`),
       Embind, worker, protocol; edits accept footprint fields/texts (drag, rotate, flip, delete)
2. [x] App: select tool on the core tool (click, modifiers, long press, box, drag decision, Esc,
       double click, actions through `RequestSelection` filters), clarification menu, filter panel
3. [x] Tests (2026-11-22 ~8:50 PM PST (04:50Z)): `scripts/selection/smoke.sh` (75 scripted events on
       XB2 head: native == wasm, expectations hold; 3201-step click grid on vme-wren: native == wasm),
       `scripts/selection-test.sh` (S1–S13 green on XB2 head and vme-wren); M0 tables identical to M4's,
       M1 app test 10/10, M2 test green (same final hash `643ddc747e0702e8`), layout test green + KiCad
       10.0.8 round trip, router/zones/basics/collab smokes green. `deploy-test.sh` (image) not rerun.
4. [x] Docs: `docs/build/m5-results.md`, deploy usage, build README, README, this plan
   - Branch `worktree-agent-a8fa372e97f928bb1`, pushed for the user to merge (not master).
5. [ ] The user's specifics of what feels clunky (asked 2026-11-22). Fold in when the user answers.
9. [x] Items 7 and 8 plus the layer hover preview (`plans/layer-hover-preview.md`) merged as master
       `e1d0221` after a combined sentinel run (build, app, zoom, exchange, layout, collab tests green);
       deployed by ops `ef0b3241` (hand pin bump, user: "push and deploy to sentinel when you're done").
       `/healthz` reported `e1d0221` at 2026-11-23 12:54 AM PST (08:54Z); XB2 board still at seq 261.
7. [x] Zoom stutter (user, 2026-11-22 ~10 PM PST): "when I zoom in and out quickly, i get some graphical
       stutters where it jumps large and small for a few frames". User confirmed selection "is working
       better". Fixed 2026-11-22 11:13 PM PST (07:13Z), suites green by 2026-11-23 ~1 AM PST, on branch `worktree-agent-a6ae18f0d0620c305`
       (`b2e0315` test, `687fb16` fix), sentinel checkout `623d4898` (seeded with
       `build/` and `.cache/` from the M5 checkout; TS-only change, the core is M5's build).
       - Cause, confirmed by the new test: the worker presented into the transferred canvas (Cairo
         `putImageData`, WebGPU present) on its own schedule, the UI dropped the pending CSS transform
         when the separate `Frame` message landed (WebGPU: only after `onSubmittedWorkDone`). Recorded
         frames show both errors: a step too far in (new image, old transform) and a step back
         (transform gone, old image).
       - Second cause checked: several wheel events per frame are coalesced in the worker (one frame
         per tick with the newest seq); frames never went backwards in seq in any run (the test checks
         it). One real ordering hole existed only across a renderer switch (a delayed WebGPU frame
         event after a Cairo one); gone, since no frame waits on the GPU now.
       - Fix: worker draws into its own `OffscreenCanvas` (both renderers), `present()` posts
         `transferToImageBitmap()` in the Frame event with seq + camera; UI shows it with
         `ImageBitmapRenderingContext.transferFromImageBitmap` in the same task as the transform drop.
         GPU time + error check moved to a `FrameGpu` event (not blocking the image). Also: camera ops
         during Attach are held and applied to the new viewer; seq is page-wide; renderer switch keeps
         the canvas; `setViewport()` resolves once its frame shows; HitTest uses css×dpr (the core's
         camera already includes pending ops); canvas sized to the frame (1 image px per device px).
       - Test `scripts/zoom-test.sh` (`app/test/zoom.mjs`): CDP screencast of composited frames, a 6-bit
         marker carrying the requested zoom (DOM, same update as the transform), board bbox per frame vs
         the marker's zoom, tolerance 4% (a step is 20%), settled calibration first. Bad frames before
         → after: XB2 head Cairo 81/279 → 0/188, vme-wren Cairo 12/171 → 0/144, XB2 head WebGPU
         48/82 → 0/98, vme-wren WebGPU 15/22 → 0/25 (max error 0.42–0.45 → ≤ 0.006). Outputs
         `build/zoom/`, `build/zoom-before/` on sentinel.
       - Frame times (vme-wren, `measureFrames`, same job, median): Cairo wall unchanged (fit pan 268 vs
         268 ms, zoomed 17 vs 17); worker blit 0.5 → 2.5 ms (`transferToImageBitmap` of a 1380×948 2D
         canvas, headless SwiftShader GL). WebGPU: frame reaches the UI without the GPU wait (fit pan
         3 ms vs 17), GPU-done wall the same (17 vs 17, zoom 56 vs 58, fit 2051 vs 2021);
         `transferToImageBitmap` 0.05 ms.
       - Regression: all suites green, see Findings (M5) "zoom-stutter regression run".
       - Left: merge and deploy (the user's); real-GPU frame times (M3 item 11).
6. [x] Deployed by ops Renovate: `/healthz` reported `2f5e1df` at 2026-11-22 9:34 PM PST (05:34Z);
       ESP-XB2 thread told.
8. [x] Change Footprints on the live ESP-XB2 head board (user, 2026-11-22): 31 passives to 0201 (C1 to
       0402) per `ESP-XB2/hardware/pcb/head/esp-xb2-head.bom.csv` at `1b632c9` (checked: agrees with the
       list in `scripts/exchange/esp-xb2-head-0201.json`), through the normal collaboration path.
       Worktree `.claude/worktrees/agent-a2a08a00e013bc6b0` (branch `worktree-agent-a2a08a00e013bc6b0`),
       sentinel checkout `2b22dacf` (caches seeded from `…-4988b3cc`).
       - [x] KiCad patch 0031: the Change/Update Footprints dialog's per-footprint step, match modes and
             defaults split into `pcbnew/footprint_exchange.{h,cpp}` (loader passed in); the dialog calls
             them; `PrepareLibraryFootprint()` split out of `LoadFootprintFromProject()`
       - [x] core `EditExchangeFootprints` (explicit list or the dialog's match modes, options default to
             pcbnew's, one commit, all or nothing), `FootprintInfo`; "Update from library" now runs the
             same code; `core-harness exchange` (native/wasm); request API `edit.v1.ExchangeFootprints`,
             `edit.v1.FootprintInfo`
       - [x] Node CLI `scripts/exchange/exchange-footprints.ts` (the app's CollabSession and core Worker
             hosted in Node by `node-core.ts`), checks, prints the new seq (`f5c41ef`; core `0a28e1a`)
       - [x] tests (2026-11-23 ~12:20 AM PST (08:20Z)): `scripts/exchange-test.sh` green on the head test
             copy and on a copy of the live board (X1 CLI = one op group of 31 modifies, Alice/Bob/server
             byte-identical; X2 a change from a page undone in one step; X3 Update Footprint = no
             change; KiCad 10.0.8 re-save of the download). Regressions: layout test R1–B5 green (F2 now
             on the shared code) + KiCad 10.0.8 round trip, M2 collab test green (same hash
             `643ddc747e0702e8`)
       - [x] rehearsal on scratch copies of the live board (seq 260) in the **deployed image** `2f5e1df`
             (`scripts/exchange/scratch-check.sh`): the server accepts the group as is, **no deploy
             needed**; native harness == wasm (31/31 footprints apart from random UUIDs of unmatched
             library items; board text differs only in those UUIDs and the known rect-corner order of
             the protobuf path); compat 10.0 lossless before and after; KiCad 10.0.8 re-saves both
       - [x] **Applied live 2026-11-23 12:22 AM PST (08:22Z): seq 260 -> 261**, one op group (31 modifies) from
             "Claude (ESP-XB2 footprint swap)", no rejection, no zone refill (Cameron refills himself).
             Options (coordinator's choice for the requester's "keep reference, value, fields"): pcbnew's
             Change Footprints defaults except the four "Update text layers / sizes / positions / content"
             boxes unchecked, i.e. `{matchPadPositions, resetFabricationAttrs, resetClearanceOverrides,
             reset3DModels, resetTransform: true; removeExtraTexts, resetText*: false}`. Seq re-read just
             before (260), dry run at 260 clean (0 problems), applied with `--expect-seq 260`.
             Verified: the CLI's checks (0 problems; server board == CLI copy == fresh download at 261);
             an independent check of the re-download against seq 260: 31/31 parts keep placement, side,
             lock, every field's text/layer/visibility, and pad nets, library ids as requested,
             zone connection inherited (C1 solid -> inherited, per the generator's rule), no other
             footprint changed; the re-download equals the scratch rehearsal's result line for line
             (UUIDs masked), so the rehearsal's KiCad 10.0.8 results hold: compat 10.0 lossless, re-save OK,
             DRC deltas (refilled and as filled) clearance 3 -> 1 and solder_mask_bridge 2 -> 0 (R18 pad 2
             vs U1 pads 13/15), courtyards_overlap 10 -> 8 (C10|L3, R4|U2), silk_overlap 2 -> 0 (R5 ref vs
             R7), no new violation types, unconnected count unchanged (two VBUS ratsnest pairs re-paired;
             as filled, a GND pair C25|C9 -> C10|C25, stale fill).
       - Live board before the apply: seq **260**, not 3 (nobody connected): 257 groups since seq 3: 48
         footprints moved/rotated, 12 flipped (C10, C23, C26, C27, C3, C30, C6, C7, C8, L1, R15, R16), 4
         track segments; seq 260 moved C22.
       - Why not the dialog's defaults (found in the dry run): with "Update text ..." checked, pcbnew (same
         code) moves the 31 References from Fab to Silkscreen (the generator keeps them on Fab), clears
         Description ("Resistor", "Unpolarized capacitor", "Inductor" -> "": the library footprints have
         none) and moves Reference/Value to the library offsets; KiCad 10.0.8 DRC then adds 18
         silk_over_copper, 10 silk_overlap, 3 silk_edge_clearance warnings, all those references.

Findings (M5):
- `TOOL_MANAGER::GetTool<T>()` keys on `typeid(*tool)`: a subclass of `PCB_SELECTION_TOOL` is invisible
  to `BOARD_COMMIT::Push()` (which drops removed items from the selection) and the other tools, so the
  core registers KiCad's class itself and drives it through public calls (patch 0029).
- Linking `pcb_selection_tool.o` into the core failed: `undefined symbol: typeinfo for
  PCB_BASE_EDIT_FRAME`, `PCB_BASE_EDIT_FRAME::HighlightSelectionFilter(...)`,
  `DIALOG_FILTER_SELECTION::DIALOG_FILTER_SELECTION(PCB_BASE_FRAME*, ...)`, and through `Main()`
  `constraint_edit_tool.o` (`typeinfo for PCB_EDIT_FRAME`, `PANEL_CONSTRAINTS::RefreshList`) and
  `board_inspection_tool.o` (`PCB_EDIT_FRAME::SendCrossProbeNetName`): patch 0030 leaves those calls out
  under `KICAD_WEB_CORE` (as `project_pcb.cpp` and `zone_filler.cpp` already do).
- Nothing in the core may reach `TOOL_MANAGER::RunAction()` with a handler: handlers run in coroutines,
  which the Emscripten libcontext refuses (patch 0008). The tool is registered without
  `InitTools()`/`ResetTools()` (no transitions), and `RequestSelection()`'s hover pick calls
  `selectCursor()` directly when there is no frame.
- `SELECTION` keeps items in pointer order, so native and wasm listed multi-selections in different
  orders (5 of 65 script steps differed, all ordering); the core reports KIIDs sorted.
- `for( auto& [k, v] : filterJson( f ).items() )` iterates a destroyed temporary: natively
  `[json.exception.type_error.302] type must be boolean, but is null`, in wasm silently an empty list
  (the native replay caught it).
- pcbnew facts that look like bugs but are KiCad's: the default left drag is `DRAG_SELECTED`
  (`common_settings.cpp` `input.mouse_left`), so dragging an unselected footprint draws a box (the
  M2/M4/deploy tests now click first); with "drag any", the move's `RequestSelection()` finds a
  selection, so it is not a hover selection and stays selected after the move; on the XB2 head board
  the Fab value fields of C3/C4/D4 overlap U2, so a click on U2's pad with pads filtered out offers them
  in the clarification menu.
- **Zoom-stutter regression run** (item 7, 2026-11-22/23, sentinel tree `623d4898`, outputs in
  `build/suites/`): M1 viewer test 10/10 boards, layer comparisons identical before/after for Cairo
  (median F.Cu 0.06%, B.Cu 0.04%, F.SilkS 0.58%, Edge.Cuts 3.47%) and WebGPU (0.00/0.01/0.36/3.71%,
  vs Cairo 0.17/0.25/0.16/0.12%), so the Snapshot readback still reads the frame it drew; device loss
  (`LOSE_GPU_AT=3`) falls back to Cairo and draws; M2 test green on Cairo and WebGPU (final hash
  `643ddc747e0702e8`, kicad-cli re-save identical); layout test 22/22 + KiCad 10.0.8 round trip;
  selection e2e green on both boards; selection smoke native == wasm (75 + 3201 steps); router, zones,
  basics, collab smokes green; M0 corpus: verdicts as M5's, tinytapeout board outputs byte-identical
  to M5's on all three sides.
- Seeding a sentinel checkout by copying another one's `build/`: the native binaries' RUNPATH
  (`build/native/...`) and `build/fonts/fonts.conf` keep the source checkout's absolute paths, which
  the containers don't mount (only `$ROOT`). Symptoms: native harness `rc=127` (`libkigal.so.10.99.0:
  cannot open shared object file`), and the oracle without the pinned fonts (tinytapeout `oracle=677/1`
  instead of 669/1, `DIFF:shape8`). Workaround: `DOCKER_EXTRA_ARGS="-v <src>/build/native:...:ro -v
  <src>/build/fonts:...:ro"`. A rebuild in the new checkout would be the clean fix.
- `scripts/compare/summarize.py` takes ~15 min after the corpus runs (difflib on vme-wren); not hung.
- `LOSE_GPU_AT` is read by `run.mjs` inside the container: pass it with `DOCKER_EXTRA_ARGS="-e
  LOSE_GPU_AT=3"`; a plain env var never reaches it (the run then silently tests no loss). After a loss
  WebGPU is not retried, so every later board in the same page reports the fallback (expected).
- Old app, WebGPU: in the zoom calibration a settled single step could stay a step too far in (new
  image under the old transform with no later composited frame), so the old stutter could also stick.
- Headless timing: Cairo's `transferToImageBitmap` costs ~2 ms per 1380×948 frame on SwiftShader GL
  (vs 0.5 ms `putImageData` alone); WebGPU's 0.05 ms. Real-GPU numbers: M3 item 11 (Intel UHD).
- Change Footprints (item 8): `SELECTED` is a KiCad flag macro (`eda_item_flags.h`), so an enum value of
  that name fails to compile (`footprint_exchange.h:69:5: error: expected identifier`): the match enum
  uses `SELECTION`/`FPID`. pcbnew's `LoadFootprint` also runs `ApplyDefaultSettings` with the board's
  footprint style flags (patch 0031 exposes it as `PrepareLibraryFootprint`); the old core update path
  skipped it. Description and Datasheet are mandatory fields matched by id, so "Update text content"
  replaces them with the library's (empty) values. Pads, fields and graphics KiCad cannot match get
  random UUIDs, so native and wasm results compare only with those masked. A byte-for-byte board check
  after an op on a never-edited rotated footprint fails on the known rect-corner order (ISSUES.md), so
  the exchange test's undo/update steps prefer footprints at 0°. The app's modules run under Node's
  type stripping except for extensionless imports (`./gpu`): `node-core.ts` adds a resolve hook.

### M6: placement tools and per-user view state  — started 2026-11-23 ~4:10 PM PST (00:10Z)
User (2026-11-23): "where are the "align" features? what about polar options?" and "App should also
remember view preferences per user. I shouldn't have to hide a layer every time i open the document,
and that's independent from others' views". Live at `965066c` before this (UI overhaul, WebGPU default).
Worktree `.claude/worktrees/agent-a23efab3b0d8b1165` (branch `worktree-agent-a23efab3b0d8b1165`), sentinel
checkout `1680d4fb` (`.cache/` seeded from the main checkout's, then built cold: deps ~4 min,
KiCad wasm ~6 min, native harness ~8 min). KiCad clone in the worktree's `upstream/kicad` (branch `web`).

**Decisions (2026-11-23, Claude, from the source at the pinned commit):**
- Same approach as M5's exchange (patch 0031): each GUI tool's non-GUI part is split into a frameless
  `pcbnew/tools/*_ops.{h,cpp}` that the tool itself now calls; the core registers nothing new and calls
  the split functions on a capturing commit. The items come from `SelectionForAction()` with the tool's own
  client filter (new actions "align", "distribute", ...), so clarification and hover selection are M5's.
- pcbnew's master has four distribute actions (horizontally/vertically × by centers/with even gaps), not two;
  all four are offered, with pcbnew's menu conditions (align with 2+ items, distribute with 3+).
- The context menu gets pcbnew's Align/Distribute submenu (the multi-selection menu). The toolbar gets an
  "Arrange" menu button (keyboard: Tab, Enter/ArrowDown, arrows) with the same submenu: it is also the
  phone's way in (no right click on touch). Submenus: ArrowRight/Enter open, ArrowLeft/Esc back; at phone
  width a submenu opens in its parent's place with a "back" entry.
- The cursor that picks the align target: the right-click point (pcbnew keeps the cursor where the menu
  opened), else the last pointer position on the canvas.

1. [x] Align/Distribute as pcbnew's `ALIGN_DISTRIBUTE_TOOL` (top/bottom/left/right/center/middle,
       distribute horizontally/vertically), on KiCad's own code in the core, one commit per action.
   - [x] KiCad patch 0034 (`align_distribute_ops.{h,cpp}`: filters, `AlignItems()`, `DistributeItems()`)
   - [x] core `placement.{h,cpp}` (`EditAlign`, `EditDistribute`, `PlacementBoxes`), ForAction "align" /
         "distribute" (distribute stops when locked items were filtered, as pcbnew)
   - [x] capture fix (`655dd43`): a staged but unchanged item (the align target) is not an op
   - [x] app: `PopupMenu` submenus, context menu Align/Distribute, toolbar Arrange menu, `placement.ts`
   - [x] `scripts/placement/smoke.sh` (XB2 head + vme-wren: native == wasm on 82 steps each; every action's
         boxes equal pcbnew's rules recomputed from the boxes before), `scripts/placement-test.sh` (P1–P3
         green on both boards, KiCad 10.0.8 round trip 0 lines)
2. [x] Polar options as pcbnew has them: polar coordinates display toggle + local origin (Space) in the
       status bar, Move Exactly (Cartesian/polar, rotation), Position Relative To (polar), and Create
       Array (grid + circular), on KiCad's own code where it is UI-free.
   - [x] KiCad patch 0035: `move_exact_ops` (anchors, `ToPolarDeg`/`FromPolar`, filter, `MoveExactly`),
         `position_relative_ops` (filter, selection anchor, move), `array_ops` (filter, origin, stacked
         check, `CreateArray`), `board_reannotate_ops` (`ReannotateDuplicates` on a board); tools and
         dialogs call them
   - [x] core: `EditMoveExact`, `EditPositionRelative`, `PositionRelativeInfo` (the dialog's reset
         buttons), `EditCreateArray` (board editor: reannotation, no pad numbering; stacked copies answer
         `stacked` until confirmed), `PolarConvert`; ForAction "moveExact", "positionRelative" (stops on
         locked items, as pcbnew), "createArray"
   - [x] app: status bar X/Y + dx/dy/dist from the local origin + r/θ toggle (`coords.ts`), Space sets the
         local origin (on the grid) with a marker; dialogs (`placement-dialogs.ts`, `controls.ts`: segmented
         controls, switches, entries with units, inline confirm); Position submenu and Create Array in the
         right-click and Arrange menus; keys Shift+M and Ctrl+M, Shift+P, Ctrl+T and Alt+T; canvas picker
         for the reference item/point and the array centre
   - [x] tests: placement smoke 173 steps × 2 boards native == wasm, moves/arrays/offsets recomputed;
         browser P4–P10 green on both boards; KiCad 10.0.8 round trip of a board with a new array and a
         45° exact move: re-save OK, version 20260206, DRC runs
   - Decisions: pcbnew master's Move Exactly key is Shift+M (Ctrl+M was asked for; both work); Ctrl+T is
     kept by Chrome and Firefox for a new tab, so Alt+T also opens Create Array; Create Array sits in the
     right-click menu directly (pcbnew: "Create from Selection" submenu); the status bar shows r/θ in
     addition to dx/dy/dist (pcbnew: instead of); an array larger than 10,000 items is refused (a typo would
     flood every collaborator); the local origin is per page and not saved (pcbnew's isn't either).
3. [x] Per-user, per-board view state, independent of other users: what pcbnew keeps in `.kicad_prl`
       (visible layers/objects, opacities, high contrast, active layer, selection filter, ratsnest),
       plus renderer and the last viewport. Behind a store interface; backend: browser storage keyed by
       board id (no accounts yet), replaced by a server-side per-user store once auth exists.
   - [x] `app/src/viewstate.ts`: `ViewStateStore` (load/save by {user, board}), `BrowserViewStateStore`
         (localStorage `sharedcopper.view.v1.<user>.<board>`, every access in try/catch),
         `ViewStateController` (patch, save 300 ms later and on pagehide). The server-side per-user store
         replaces the browser one once there are accounts (noted in the code). Never sent over /collab.
   - [x] core: `ViewerConfigure` takes pcbnew's display options (`opacity`, `highContrast`
         normal/dimmed/hidden with `PCB_DRAW_PANEL_GAL::applyHighContrastLayer`'s layer set, `ratsnestMode`)
   - [x] app: Display dock panel (inactive layers, ratsnest, six opacity sliders: custom `role="slider"`),
         collapsible panels (Inspector, Routing & Grid, Copper Zones, Layers, Display, Selection Filter);
         restored at start: layers and objects (by canonical name), display options, active layer,
         selection filter, renderer, collapsed panels, grid, viewport (centre + zoom), polar display. The
         old per-board filter key and the global grid key are gone (the view state holds them).
   - [x] `scripts/viewstate-test.sh` V1–V6 green: back after a reload (page and core), not in another
         browser, not for another user in the same browser, not on another board id, no ops in the
         journal, works with storage throwing.
   - Decisions: the key is the user's name and the board id (no accounts: "per user" = per name in a
     browser profile); the renderer is also still the browser-wide default for boards without a saved
     view; the left-drag preference stays per browser (pcbnew: an app setting, not .kicad_prl).
4. [x] Tests, deploy to sentinel, tell the user. Merged as `663d4dc`; Renovate deployed it (ops
       `19346895`, Server Deploys green) 2026-11-23 9:24 PM PST (05:24Z); `/healthz` shows `663d4dc`.
   - [x] M6 tests above; regression of every existing suite on the final branch (results in
         `docs/build/m6-results.md`); docs (`m6-results.md`, deploy usage, build README, README, protocol)
   - [x] branch `worktree-agent-a23efab3b0d8b1165` pushed for the user to merge (not master)
   - [x] merge and deploy (done by the main thread, see above)

Findings (M6):
- Native vs wasm op states first differed on every placement step (`native and wasm agree` FAIL, 15 of 82
  steps): one UUID per side, the same in every footprint's state (`…&.$06200640-…` native vs
  `…&.$a11744ad-…` wasm), absent from the board file: KiCad gives it at load. `placement-check.mjs` masks
  UUIDs that are not in the board file (inside the decoded protobuf states too); then all 82 agree.
- On vme-wren, Align to Top of 4 footprints made a group of 7 ops: the 3 footprints and 4 vias whose net the
  move changed (`BOARD_COMMIT::Push` "Log undo items for any connectivity or teardrop changes"), as pcbnew
  logs them. The browser test checks that the moved footprints are in the group and the target is not.
- Browser-test race: a click starts an edit asynchronously, so a convergence check right after it could
  compare before the server had the group (`converged: false`, Alice f3ff… vs server ac3c…, equal a moment
  later). The test now waits for the journal to grow first (`groupsReach`).
- Phone: a hover-opened submenu covered the entry that opened it and swallowed the click (Playwright:
  `<span>Align to Bottom</span> … subtree intercepts pointer events`). Touch no longer opens submenus on
  hover, and at phone width the submenu replaces its parent (with "back").
- Patch 0035 first build: `array_tool.cpp:66:50: error: member access into incomplete type 'TOOL_MANAGER'`
  (the includes it lost with the moved code brought it in) and `position_relative_tool.cpp:400:5: error: too
  many arguments to function call, expected 1, have 6; did you mean '::PositionRelative'?` (the tool's own
  `PositionRelative(TOOL_EVENT)` hides the free function).
- KiCad's `ARRAY_TOOL` lists the originals twice in what it selects (the array's last cell and "make sure
  original items are selected"); `selectItems` makes one selection of it, so the core answers each KIID once
  (the smoke test's position check saw 7 of 6).
- Native vs wasm: a polar angle from `atan2` differed in the 17th digit (`-101.88923778327495` vs
  `…496`); the check compares non-integer numbers to 12 significant digits.
- Dialog race: switching to polar converted asynchronously and overwrote what was typed meanwhile (P5 moved
  0 mm on one board). The conversion now runs before the labels and values change, entries disabled.
- The local origin's Space and pcbnew's θ: the status bar's θ is atan2(-dy, dx) (Y up, as pcbnew's status
  bar), while the dialogs' polar angle is in board coordinates (Y down, as pcbnew's dialogs).
- View state: the active layer did not come back after a reload (`differ: ["activeLayer"]`): the router's
  first state at start patched the live view state (F.Cu) before the saved one was applied, and `saved`
  was the same object. The page now applies a copy of what was saved.
- The board's silkscreen layer's canonical name in the viewer is `F.Silkscreen`, not the file's `F.SilkS`
  (first view state test: `Cannot read properties of undefined (reading 'id')`).
- Regression: the M2 collab test's final hash is now `dd5bd7735b4d43b4` (M5: `643ddc747e0702e8`); the boards
  differ in one footprint's `(translate 87.67 49.55)` vs `(translate 91.37 51.45)`. Same hash with the capture
  change disabled, and the start screenshots show the UI overhaul's (`2d468dc`) new layout: a different canvas
  size makes the test's pixel drags move the footprint by another distance. Not an M6 change.
- The Display panel pushed the layer list down to two visible rows at 900 px; it now starts collapsed.

### Bug fixes 2026-11-24
User, on the live ESP-XB2 head board: "selecting and dragging traces, the dragged trace dissapears" and
"when rotating parts while dragging, the ratsnets break". Worktree `.claude/worktrees/agent-a731dc0e927ae333a`,
sentinel checkout `6945c008`. Reproduced on test copies only (the XB2 head test copy, and a
read-only download of the live board at seq 540 for the first bug).
1. [x] **A selected track was drawn nowhere on WebGPU** (Cairo was fine). Cause: the selection hides its
   items in the board and draws them in its overlay group (pcbnew's look); the GPU canvas keeps what its
   overlay target drew until that target is dirty (`GAL_MODERN` persistent targets), and selecting an
   item that is only on cached layers (a track; a footprint has overlay layers too) left it clean, so
   the frame hid the track in the cached scene and kept the old overlay. Proof: on the live copy, Intel
   UHD and SwiftShader, the clicked USB_DN track vanished; any later full redraw (a layer toggled,
   `select.v1.Brighten`) showed it; the view's layer-visibility cache matched the layers throughout.
   Fix (`core-harness/src/selection.cpp`): every selection step updates the selection group, as
   `PCB_SELECTION_TOOL::updateSelection()` does. The drag itself was always drawn (preview on the overlay).
2. [x] **R / F during a footprint drag broke its ratsnest and split the move.** Cause: R and F ran their
   own commit (`edit.v1.Rotate`/`Flip`, about the box centre) in the middle of the drag: 3 op groups per
   drag, and the drag's moving ratsnest kept the pad positions from before the turn
   (`CONNECTIVITY_DATA::Move()` only translates). Fix: as pcbnew's `EDIT_TOOL::Rotate`/`Flip` while
   `doMoveSelection` runs, the select tool sends `edit.v1.DragRotate`/`DragFlip`: the core turns or flips
   the dragged items about the cursor (several flipped items: their box centre) inside the drag's commit
   and rebuilds the moving ratsnest from where the pads are now
   (`BOARD_INSPECTION_TOOL::UpdateLocalRatsnest( VECTOR2I() )`). R/F during a router drag are ignored.
3. [x] Tests (fail before, pass after; layout, selection and the M2 collab test on Cairo and WebGPU):
   - layout test R5s (new; Bob reloads, so the tracks are part of what loads, then clicks one) and R6
     (selected, during the drag, after the drop), drawn over a shot with the Tracks layer hidden
     (`app/test/stage-pixels.mjs`): WebGPU before 3/33 points drawn, after 33/33; Cairo drawn either
     way (42/43 before, 33/33 after).
   - selection test S17 (new, first on the fresh page, vme-wren): WebGPU before 15/281, after 275/281.
   - layout test B1t (new): R then F mid-drag on J1. Before (both renderers): 8 of 10 ratsnest lines
     off the pads after R and after F, 3 op groups (`[Orientation]`, `[Layer]`, the move). After: 0 off,
     one group `[Layer, Orientation, Position X, Position Y]`, one Ctrl+Z restores the board.
   - M2 collab test green on both (final hash `037e421b6eb044c8`, kicad-cli re-save identical).
   - The layout and selection tests take `RENDERER=webgpu` now; before, both ran on Cairo only (no
     WebGPU flags, so the page fell back). On WebGPU the selection test fails one gesture step about
     every other run, a different one each time, before the fix too (ISSUES.md); a rerun after the fix
     was green. Rebased onto M9 drawing (`fe540ff`) and run again: all green (the WebGPU layout test
     on a rerun, after one such flake in B3), KiCad 10.0.8 round trip clean.

### Delete boards and projects (2026-11-25)
Asked for so stale copies of a design can be removed from the live server (the deletions themselves are
done separately, by hand, after the deploy). UI added after the user's yes ("Delete button on app is
good", item 6); no auth yet (LAN-only,
the same Host check as upload). Docs: `docs/deploy.md` (API, trash, restore), `collab-protocol.md`
("Deleted documents").
1. [x] `DELETE /api/boards/<id>`, `DELETE /api/projects/<id>` (with its board and schematic): `200
   {deleted: [{kind, id, name, title}], trash}`; a project's board alone is `409` naming the project; unknown
   ids `404`. Files move, never removed: `<data>/trash/<UTC>-<kind>-<id>/` mirrors the data dir plus
   `deleted.json` (`server/src/trash.ts`); unsnapshotted edits are snapshotted first.
2. [x] Open documents unloaded; their clients get `deleted {doc, what}`, then close code 4410. A hello for a
   document in the trash (index read at start) gets the same, so a page that missed it cannot loop.
3. [x] Client: the session ends for good on either signal (no reconnect); the page says "This board was
   deleted" / "This project was deleted". Unit test `app/test/unit/collab-deleted.test.ts` (fake socket).
4. [x] Browser test: `app/test/project.mjs` P14–P18 (board with a page open, 409, project with its page
   open, unknown ids, restart): 18/18 on Cairo and on WebGPU, sentinel, 2026-11-25 ~12:55 AM PST (08:55Z);
   collab test 23/23 (kicad-cli re-save identical), schematic collab test 40/40 (Cairo). Core reused from
   checkout `563fe3c3` (no core change here; same Embind exports).
   - Found by P18: a page opened on a deleted board showed "This board was deleted", then the core's
     "Ready" replaced it (the failure came first). Fix: the page's failure message waits for the core.
5. [x] Merged to master; deploying is separate (ops repo).
6. [x] Delete in the app: each list row has Delete (a project deletes whole; its board has no row of its
   own), confirmed inline in the row (Esc cancels; the 10 s list refresh waits while a row asks), errors
   shown in the row; the editor's ⋯ menu (new, next to Export: there was no menu with Download) has Delete
   board… / Delete project…, confirmed in a dialog (`collab/delete-doc.ts`, `DialogShell` moved to
   `collab/dialog-shell.ts`). Open pages say "This board was deleted. An admin can restore it." with an
   "All boards" link. Copy reviewed by Gemini 4 Neon (quoted names, what a project takes with it, 404/409
   wording). `project.mjs` P14/P16 now delete through the list, P19 (404 in the row), P20 (editor menu,
   second page told): 20/20 on Cairo and WebGPU, collab test 23/23 (kicad-cli re-save identical), sentinel
   checkout `455c0448` (core copied from `…-563fe3c3`), 2026-11-25 10:15 AM PST (18:15Z).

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

### Harness, oracle and comparison findings (2026-11-21 evening, sentinel)

- **Zero undefined symbols** in the wasm link of `core-harness` and `kicad-web-core`, after
  0015–0018 and stubs: libgit2 (49 functions), libcurl (3), GLU tessellator (9, abort), and
  `web/stubs/pcbnew_headless_stubs.cpp` (`PCB_EDIT_FRAME::UpdateUserInterface`,
  `ShowBoardSetupDialog`, `S3D_CACHE::GetModel`, the `EDA_3D_VIEWER_SETTINGS` key function).
  Errors met on the way: `duplicate symbol: wxGetContentRect(...)` (KiCad copies a wx-private
  function; static wx links both: 0016 makes KiCad's copy static); generators reference
  `DIALOG_TUNING_PATTERN_PROPERTIES`, `DIALOG_MICROVIA_STACK`, `DIALOG_VIA_STITCH_PROPERTIES`
  (+ `DIALOG_TRACK_VIA_PROPERTIES`, `VIA_CROSS_SECTION_PREVIEW`): kept in the source set (0017);
  `typeinfo for PCB_EDIT_FRAME` from `getEditFrame<>()`'s `wxASSERT(dynamic_cast)`: skipped under
  `KICAD_WEB_CORE` like `QA_TEST` (0017); `S3D_CACHE::S3D_CACHE()` from `project_pcb.cpp`: no 3D
  cache in the web core (0018); `CalcModelMatrix` (ODB++ export): `3d-viewer/3d_math.cpp` built in.
- **Registration verified at runtime**, not just linked: `selfcheck` lists 31 DRC providers,
  `tuning_pattern`/`via_stack`/`via_stitch` generators and 24 board IO plugins, native and wasm.
- Runtime fixes: a `.mjs` executable is a module factory that never runs `main()` (CLI is `.js`);
  `ReferenceError: getConfigEntryLength is not defined` = wx port's JS glue missing: link
  `build/wasm/wx.js` and `wx-dom.js` with `--pre-js` (in `SHELL:` form: CMake de-duplicated the
  repeated `--pre-js` flag and dropped the second file: `wasm-ld: unknown file type: wx-dom.js`).
- **The progress-reporter trap**: with `CLI_PROGRESS_REPORTER` passed in, DRC ran zero tests
  (0.2 ms) and fills differed (743 lines). `KeepRefreshing()` returns false there, which the DRC
  cache generator and the zone filler read as "cancelled". kicad-cli runs jobs through
  `KIWAY::ProcessJob()` with *no* reporter; the harness now does the same.
- Native harness link: GNU ld and ELF lld report undefined symbols in every extracted object,
  wasm-ld only in live code. Whole-linked generators pull `drawing_tool.cpp` (via
  `ViaSnapRange()`), which drags editor code (167 undefined natively, 0 in wasm). Native build
  uses lld + `-ffunction-sections/-fdata-sections` + `--gc-sections` +
  `--unresolved-symbols=ignore-in-object-files`; a data relocation to a missing vtable without
  section GC failed at load (`symbol lookup error: undefined symbol: _ZTV22DIALOG_IMPORT_GRAPHICS`).
- Oracle: `kicad-cli` install has no RPATH (`libkigal.so.10.99.0: cannot open shared object
  file`): run with `LD_LIBRARY_PATH=<prefix>/lib`; data dir via `KICAD_STOCK_DATA_HOME`. Both
  native images need glslang-tools + spirv-tools (`RHI shader tool glslangValidator not found`).
- UUID-only diffs (vme-wren, issue23339) are kicad-cli's own nondeterminism: two oracle runs on
  the same file differ in exactly those UUIDs (items without UUIDs get random ones at load).
- wasm-only fill differences are deterministic: identical hashes over 2 runs × {1, 8} threads,
  so not a threading race (R8). 1 nm deltas next to polygon-shape differences point at libm (R7).
  Next test: native harness against musl (Alpine image) — if it reproduces wasm's output, libm
  is confirmed and the fix is a deterministic math layer or accepting tolerance for fills.
- Sizes: 33 MB raw, 10.6 MB gzip, 7.2 MB brotli (`-O2`, no extra `wasm-opt`).
- Wasm CLI startup ~5 s per process (Node + module + 28 pre-started workers); in-process the
  module instantiates in 0.25 s. Phase timings native vs wasm: DRC/fill 1.0–1.6×.

### Determinism round (2026-11-21 late evening, sentinel)

- **Zone fill native != wasm: root cause found.** Per-stage fingerprints (KiCad patch 0019,
  `SHAREDCOPPER_FILL_TRACE`, `scripts/compare/fill-trace.sh`) showed the first differing stage is
  always an `Inflate` (post-knockout min-width prune, or re-inflation) with identical input. In
  there, Clipper2's `ClipperBase::ProcessIntersectList()` does
  `std::sort(intersect_nodes_, IntersectListSort)` ordering by (y desc, x asc); intersections at
  the same point compare equal and their order is unspecified: libc++ (wasm) and libstdc++
  (native) differ, and the processing order changes the output (an extra/missing vertex).
  Patch 0020: `std::stable_sort` (Clipper2 already did this for `minima_list_`, its #594).
  After it, native and wasm fills are byte-identical on all 10 boards. Already fixed upstream:
  Clipper2 moved to PolyClipping/Clipper2 (old repo archived), which made the same change in
  f774daf (2026-11-09); no issue filed. Drop patch 0020 once KiCad vendors a Clipper2 with it.
- Ruled out first, with evidence: **libm** (Emscripten's musl math, built natively in an Alpine
  image, LD_PRELOADed for all 14 transcendental imports, bindings verified with LD_DEBUG: no
  change); **allocator/addresses** (glibc tunables: no change); **compiler** (native build with
  clang/libstdc++ identical to GCC). Fill is thread-count independent (1 vs 8).
- Consequence: our core (native and wasm) now differs from *stock* kicad-cli exactly where such
  ties occur (StickHub, CM5_MINIMA_3, video, tinytapeout fills). `build-native.sh
  oracle-clipper` builds kicad-cli with only 0020 to show that is the whole difference.
- **EM_CACHE never reached emcc**: the emsdk image's entrypoint sources `emsdk_env.sh`, which
  clears an `EM_CACHE` passed with `docker run -e`, so every link rebuilt libc/libc++ in a
  throwaway cache. Now set after the entrypoint (`env EM_CACHE=... nice ...`).
- Gotcha: `docker run` here has no stdin, so `bash -s <<EOF` inside a container silently runs
  nothing; helper steps go through script files.
- **DRC marker locations** still differ native vs wasm on 2 boards (1 marker in
  api_kitchen_sink, 10 silk_over_copper markers in tinytapeout): same items, different
  reported collision point. Deterministic per platform and thread-independent; not libm
  (musl preload), not the compiler (clang native = GCC native). A stable sort in
  `shape_collisions.cpp` segment-pair search did not change it (patch dropped). Three
  approaches failed: stopped per the rules. Next idea: trace which sub-shape pair the silk
  providers visit first (DRC_RTREE::QueryCollidingPairs order), same method as the fill trace.
- **Fonts**: tinytapeout names FreeMono and Liberation Mono; kicad-cli found neither and
  substituted, and so did our lookup, differently. `scripts/fonts.sh` pins GNU FreeFont
  20120503, Liberation 2.1.5 and Noto Sans; kicad-cli sees only them (`FONTCONFIG_FILE`), the
  harness via `KICAD_WEB_FONT_DIRS`. load->save now identical to kicad-cli.
- **Browser**: Playwright image `v1.64.1-noble` (by digest), module Worker, COOP/COEP from a
  tiny Node server; `crossOriginIsolated` true; nested pthread Workers start fine in both
  engines; no code changes were needed.
- **Size**: emcc already runs Binaryen at -O2; extra `wasm-opt -O3` (89 s) and `-Oz` (47 s)
  change raw size by 0-2% and brotli by ~0. Code 23.5 MB + data 9.3 MB. By library (demangled
  symbol map x `llvm-nm`): KiCad 66%, third-party 11.5%, **wx GUI 10% (2.35 MB)**, wx base 3.8%,
  directly linked objects 7.5%, libc/libc++ 1%. Board importers (PADS, CADSTAR, Altium,
  Allegro, IPC-2581, ODB++, EasyEDA...) add ~2.5 MB: recipe P07 would cut them.

### M1 findings (2026-11-21 evening, sentinel)

- **No KiCad patch needed for the GAL**: `CAIRO_GAL_BASE` is separable; our `CAIRO_BUFFER_GAL`
  (core-harness) copies CAIRO_GAL's compositor handling minus wxWindow. Patch 0021 only moves
  the layer order/deps/visibility sync out of `pcb_draw_panel_gal.cpp` (linking that file drags
  the whole wx canvas and every GAL backend in). First attempt dropped two function signature
  lines in the split (`declaration of reference variable 'aList' requires an initializer`).
- **Cairo caches in screen coordinates**, so pcbnew sets every layer `TARGET_NONCACHED` for
  Cairo (`setDefaultLayerDeps`); the viewer does the same: every frame repaints what is visible.
- **Hit-test layer order**: pcbnew's GAL order puts the topmost layer first (lowest order);
  first version picked the bottom-most (B.Mask).
- **`null function` in `VIEW::unlinkItem`** freeing api_kitchen_sink after its view: VIEW::Add
  stamps the view into items with no view layers but never stores them, so `VIEW::Clear()` does
  not detach them. Skip such items (pcbnew skips constraints for the same reason). Possibly
  worth an upstream fix in VIEW::Add (stamp only after the empty-layers check).
- **Plot comparison pitfalls**: `kicad-cli pcb export png --no-antialias` drops sub-pixel lines
  (pic_programmer's board edge vanished at 150 dpi); the PNG plot includes the drawing sheet;
  the canvas draws zone outlines/hatching unless `RENDER_SETTINGS::SetIsPrinting(true)`, and
  print mode flashes pads/vias only on `SetPrintLayers()` (first try: all pads missing); the
  drawing sheet prints the board's file name, so boards are now saved under their own name
  (`loadBoardNamed`); page limits come from `PCBNEW_SETTINGS::m_ShowPageLimits`.
- `LayerName()` names some object layers "In129.Cu" etc.; object toggles carry explicit names.
- WebGPU needs a secure context: `navigator.gpu` is absent on about:blank. Headless Chromium 156
  with `--enable-unsafe-webgpu` gives a SwiftShader adapter (8192 textures, 4 bind groups,
  64 B immediates), also in Workers.
- naga 30.0.2 rejects combined image samplers in SPIR-V (`invalid id %14`); naga-cli 27.0.3 does
  not exist on crates.io (build error), 30.0.2 is current.

### M2 findings (2026-11-21 evening, sentinel)

- **Bun can't host the core** (deviation from "server on Bun"): `bun server/test/bun-probe.mjs`
  printed nothing and hung until `timeout` killed it (exit 124): Emscripten's pthread pool is built
  on `worker_threads` and its workers never report loaded under Bun 1.4.4. Patching the glue to use
  Bun's Web Worker instead: `TypeError: worker.on is not a function`. Third probe (wrapping the
  module's Worker): `TypeError: Attempted to assign to readonly property`. Stopped there. The
  server is TypeScript run by **Node 22+ with type stripping** (no build step), Bun stays the
  package manager (`server/bun.lock`). Same module under Node: load 93 ms, DRC 219 ms.
- **Loading a second board unloaded the first one's project** → `RuntimeError: null function or
  function signature mismatch` in `BOARD::IsLayerVisible` (via `FOOTPRINT::GetBoundingBox` in
  `BOARD_COMMIT::propagateDamage`): `SETTINGS_MANAGER::LoadProject(path, true)` unloads the active
  project ("No MDI yet"). The harness now makes only the first project active. Symbolised with
  the `.symbols` map (`--emit-symbol-map`).
- **Protobuf round trip** (scripts/collab/smoke.sh, per item: KiCad s-expression before vs after
  Serialize→Deserialize): first run 50,728/52,136 identical; the big loss was **text angles**
  (`PCB_TEXT::Deserialize` set the EDA_TEXT attributes but not the library-frame angle that
  `GetTextAngle()` reports: board text came back at 0°, footprint fields at the footprint's
  orientation) and zone lock state. Patch 0022 fixes both → 52,081/52,136. Rest in ISSUES.md.
- **Save is not a fixed point after edits** (stock KiCad too): tracks are written sorted by
  in-memory net code, but a reload numbers nets by first appearance. After Alice deleted a
  footprint, `kicad-cli pcb upgrade` on the server's save moved 32 segments (`17881,18008d17880` /
  `18430a18303,18430`). Patch 0023 adds opt-in `CTL_TRACKS_IN_RELOAD_ORDER`; every collaborating
  copy saves with it (`collabSave`), ordinary saves (M0 parity) unchanged.
- `BOARD_COMMIT(TOOL_MANAGER*, true, false)` (as the API) is needed for ratsnest updates; the plain
  `BOARD_COMMIT(TOOL_MANAGER*)` without a frame is not a board-editor commit and skips them.
  Removed items are never freed by a frameless Push (no undo list owns them): the capture frees them.
- Core-level smoke (3 copies of pic_programmer): footprint move capture: props `[Position X,
  Position Y]`, complete; drag end 66 ms (includes connectivity), server apply 5 ms, peer apply
  3.5 ms; every scenario converged.

## Progress log

- [x] Repo initialised, research + report committed
- [x] M0 step 1 (build recipe)
- [x] M0 step 2: pinned images (`552feb4`, `d987b63`)
- [x] M0 step 3: wasm deps (`13854b4`)
- [x] M0 step 4a: configure (`6a507ab`); 4b: all libraries compile (patches 0008–0014)
- [x] M0 step 4c/5: `pcbnew_core` + registrars, harness linked with 0 undefined (`f61d948`)
- [x] Native oracle (`kicad-cli`, pristine commit) and native harness (`ba47dae`)
- [x] Corpus comparison and timings (`docs/build/m0-results.md`)
- [x] Fill determinism fix (0020), fonts, browser Worker test, size breakdown (this round)
- [ ] DRC marker-location ties (native vs wasm), oracle-with-0020 confirmation
- [x] M1 core viewer + patch 0021 (`a0c6df3`)
- [x] M1 web app, browser test, kicad-cli comparison, interaction, timings (`6c7fe82`)
- [x] M1 results doc, WebGPU design + shader spike (this round)
- [x] M1 WebGPU device (design work items 1–5) → done in M3 (patches 0025–0027, GPU canvas,
      renderer switch, `docs/build/m3-results.md`)
- [x] M2 core collaboration layer + patch 0022 (`5e632d3`), patch 0023 (`af42170`), server +
      client + two-browser test (`4b69d91`), save-at-seq + docs (this round). e2e green 4/4 runs,
      kicad-cli re-save identical, peer latency median 6–8 ms / max ~100 ms
- [x] M4 increment 1 routing (`62962bc`), 2 zones (`774b9ef`), 3 footprints from libraries
      (`96c2335`), 4 basics (this round); layout test 30 steps green, KiCad 10.0.8 round trip clean
- [x] M5 selection on KiCad's PCB_SELECTION_TOOL (patches 0029–0030, core, app, tests, docs);
      branch pushed, merge and deploy pending
- [x] M5 item 8 Change Footprints: patch 0031, core op, request API, Node CLI, tests, rehearsal in the
      deployed image (`0a28e1a`, `f5c41ef`); applied live, ESP-XB2 head board seq 260 -> 261
- [x] M6 Align/Distribute (patch 0034, `3c0efcf`), Move Exactly / Position Relative To / Create Array /
      polar (patch 0035, `415038d`), per-user view state (`2754ab8`); branch pushed, merge and deploy pending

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
- Don't plot comparison references with `--no-antialias` (sub-pixel lines vanish), and don't
  compare composite all-layer renders numerically (canvas blends layers, plots don't).
- Don't reference `pcb_draw_panel_gal.cpp` symbols from the core (drags in the wx canvas and all
  GAL backends); use `pcb_view_layers.cpp` (patch 0021).
- Don't run the RHI render thread's blocking loop in a browser Worker: WebGPU frames present
  and its callbacks run only when the task returns (design §3). Use `StartInline()`/`RunOnce()`.
- Don't test WebGPU in headless Chromium with `--enable-unsafe-webgpu` alone: canvases can't
  present; use `app/test/webgpu-flags.mjs`.
- Don't run ROUTER_TOOL (or other coroutine tools) on Emscripten fibers: Asyncify on the core is
  +66% wasm and the tools need a PCB_EDIT_FRAME (M4 decision); drive PNS::ROUTER call by call.
- Don't fill zones on each copy independently: fills travel as zone states (ops) so every copy has
  the same bytes.
- Don't bundle KiCad's libraries into the wasm or the app: the server serves them per library.
- Don't read WebGPU frames back after the task that drew them: the canvas texture is replaced.
- Don't drop the Cairo fallback: Safari's and Firefox's WebGPU are untested (M3 item 12). (WebGPU is the
  default since `28cb2ca`, user's call; hardware GPU measured 2026-11-24, M3 item 11.)
- Don't subclass a KiCad tool that other KiCad code looks up with `GetTool<T>()` (it keys on the exact
  type): register KiCad's class and patch in public entry points (M5).
- Don't put selection heuristics in TypeScript: ask the core's `PCB_SELECTION_TOOL` (selection.h).
- Don't submit any patch upstream without the user writing the commit message and MR text
  (KiCad AGENTS.md policy; posting also needs the user's per-post approval).
