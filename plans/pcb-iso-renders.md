# B3d-2: 3D isometric PCB renders in `.sharedcopper/renders/` and the README

> Since B3d-3 (2026-12-08) the renders are on branch `sharedcopper/renders`, not master: see
> [pcb-3d-export-b3d3.md](pcb-3d-export-b3d3.md) and [repo-model.md](repo-model.md) "Renders and README".

Parent: [git-overlay-b3d.md](git-overlay-b3d.md) (B3d-1), [repo-model.md](repo-model.md) ("Renders and README"),
[parity.md](parity.md) M13 (3D viewer) and M11g (`pcb render` deferred to M13). Asked 2026-12-06 by the main
SharedCopper thread (an agent's brief, not typed by the user). Branch `t3/pcb-iso-renders`.

Next: [pcb-3d-export-b3d3.md](pcb-3d-export-b3d3.md) (B3d-3: the board's STEP/STL/GLB on a ref of its own).

## Goal

- The server draws the board in 3D, isometric, front and back (`pcb-iso-front.png`, `pcb-iso-back.png`) into
  `.sharedcopper/renders/` with the SVGs, tracked in `index.json` (no churn when the board hasn't changed).
- The README section embeds them (front/back table like the SVGs; "Couldn't render ..." on failure).
- Deterministic; ESP-XB2 checked by eye; git/overlay/mirror suites on sentinel. CI stays off, no deploy.

## Environment

- Sentinel checkout of this worktree: `b5cd05d4` (rbuild). Seeded from sentinel tree `563fe3c3`
  (build/wasm, build/src, build/host; absolute paths rewritten with a same-length perl replace) and
  sentinel tree `708b5134` (`.cache/downloads`, `.cache/testboards/esp-xb2-import`).
- Build: `rbuild -- env KEEP_GOING=1 bash scripts/build-kicad-wasm.sh build kicad-web-core` (builds
  kicad-web-models too: the core target depends on it).
- KiCad patch source: branch `web-iso` in `upstream/kicad` (pin `4cf93977` + `patches/kicad`); regenerate with
  `git format-patch -q --zero-commit --no-signature -N --full-index -o patches/kicad 4cf93977..web-iso`.

## Decisions (Claude, 2026-12-06, from the plans and the source; not the user's)

- **M13's foundation, not a second KiCad.** ESP-XB2's 65 model references are all `.step` (KiCad 10's
  libraries reference STEP), so a render with parts needs OCCT. The project's one engine is KiCad in wasm
  (the server runs the same core in Node); a stock kicad-cli in the image would be a second engine, GBs of
  image, and nothing toward M13. So:
  - **Core** (`kicad-web-core`): KiCad's own `kicad-cli pcb render` (command object, job, `JobExportRender`,
    moved into `PCB_EXPORT_JOBS` by patch 0097) on the headless pcbnew kiface, as M11g did for the other
    exports; with it `BOARD_ADAPTER`, the RAM raytracer (`RENDER_3D_RAYTRACE_RAM`, CPU, pthreads),
    `TRACK_BALL`, `EDA_3D_VIEWER_SETTINGS`, `S3D_CACHE` and `kicad_3dsg`. No OpenGL, no model loaders.
  - **Models module** (`kicad-web-models`, new, M13's "OCCT as a lazily loaded wasm module"): OCCT + KiCad's
    oce and VRML loaders + `kicad_3dsg` (`core-harness/src/models_embind.cpp`); writes a model file's scene
    as KiCad's `.3dc` file named `<sha256 of the file>.3dc`, tag `SHAREDCOPPER_MODELS:1`.
  - **The seam** is KiCad's `S3D_PLUGIN_MANAGER`: the core's own (`core-harness/src/model_scenes.cpp`, in
    place of the dlopen one) "loads" a model by reading its scene from the folder `SHAREDCOPPER_3D_SCENES` names.
    S3D_CACHE, the board adapter and the raytracer run unchanged. Own SHA-256 naming instead of S3D_CACHE's
    MurmurHash3 file cache (`Skip3DModelFileCache=1`), which hashes in whole 4096-byte blocks.
  - **kicad-packages3D** (`models.lock`: 10.0.8, its commit): fetched one model at a time by the server from
    GitLab raw at that commit, only the files a board names, kept under `DATA_DIR/models3d/packages3D/<commit>`;
    scenes under `DATA_DIR/models3d/scenes/<models module build id>/`. Nothing baked into the image.
  - Project models (`${KIPRJMOD}/...`) come from the commit's tree (the project folder is the repo root): the
    KiCad files from the state, the others (`lib/3d/*.step`, outside the KiCad files, so only in git) from the
    commit drawn. `index.json`'s `otherFiles` keeps their blobs, so a push that changes only one draws again.
  - `server/src/models.ts`: `ModelLibrary` seam, `Packages3D` backend, `SceneCache`, `BoardRenderer`.
- **OCCT 8.0.2** (2026-11-22, newest); KiCad's loaders build with it.
- **Camera**: `pcb render` options `--side top|bottom`, `--rotate`, ortho, `--quality basic`, transparent PNG.
- **Unreachable library → no 3D views and `retry: true`** in index.json (drawn again on the next sync), never
  views without models that are only temporarily out of reach (they'd stick until the board changes).
- Models a board names that are nowhere (not in the library, outside the repo) → views drawn without them;
  index.json `summary.models.missing` lists them; the README says how many.

## Plan / steps

1. [x] OCCT 8.0.2 in `scripts/wasm/deps.sh` (built on sentinel, ~10 min).
2. [x] KiCad patches: 0018 reworded (Get3DCacheManager back), 0097 (render job into PCB_EXPORT_JOBS);
       `pcb render` in `core-harness/src/pcb_exports.cpp`; 3D subset in core-harness CMake.
3. [x] `kicad-web-models` target + `pcbModels` in the core. [x] Native harness (`scripts/build-native.sh
       harness`, sentinel, 2026-12-06): builds clean; `core-harness export <pic_programmer> render` exits 0,
       byte-identical PNG twice; selfcheck ok. (Its startup asserts, `maintainPcmLibraries`, are the known
       ISSUES.md one.) The models module is wasm-only, so native renders have no part models.
4. [x] Server code (models.ts, jobs, worker, git-source, git-readme, main, Dockerfile) — typechecks.
   [x] Build passes. [x] `scripts/pcb-render-test.sh` passes (R1–R4); ESP-XB2 checked by eye (front and back
   isometric, 54/65 models; the 11 missing are the project's own `../lib/3d`, outside the repo).
5. [x] Determinism: KiCad patch 0098 (raytracer RNG per thread, seeded by block / SSAO row); byte-identical in
       the same core and a fresh one. [x] Sentinel, 2026-12-06: git 46/46 (same SHAs after a restart and from
       scratch, 3D views included), overlay all pass (3D row, missing-models line, retry), kicad ERC/DRC on the
       clone, mirror 35/35. Renders per sync: ~3.4–5 s warm, 6.5 s the first (fetch + convert).
6. [x] Docs: deploy.md (outbound GitLab fetch, cache dir), repo-model.md, parity.md M13/M11g, upstream list
       (0018 renamed, 0097 new), build docs (kicad-web-models).
7. [x] Copy review (Gemini 4 Neon, 2026-12-06): all four suggestions taken ("are missing N of M models" with a
       link to index.json, "was unreachable; will retry on the next sync", "front 3D view", "Front 3D view of
       the PCB" alt text). [x] sentinel suites; [x] commit (branch `t3/pcb-iso-renders`, not pushed: CI off).
8. [x] **Keep the 3D views on a schematic-only change** (user, 2026-12-06): `BoardRenderer.prepare()` finds the
       model files and hashes the views' inputs (board, project file, the project's model files it names,
       library id = its commit, view options; the renderer itself is RENDER_VERSION's); `index.json`
       `inputs["3d"]`; git.ts hands render() the base commit's index and files (`PreviousRenders`, a file only
       when its blob is the index's); git-source keeps both PNGs and the models summary when the hash matches.
       Log: "(kept pcb-iso-front.png, pcb-iso-back.png)". Tests: overlay 10c (kept; hand-edited one drawn
       again), git-test (step 5's live edit keeps them), pcb-render-test R5 (hash follows the board, not a
       sheet). [x] overlay on Windows. [x] Sentinel, 2026-12-06: render R1–R5, overlay 36/36, git 47/47 (the
       schematic-only commit's renders: 274 ms with the views kept vs ~1.65 s drawn), kicad ERC/DRC, mirror 35/35.
       [x] commit.
9. [x] Merged (user, 2026-12-06: "merge"): `master` fast-forwarded to a437c7d, 2026-12-06. Actions off: no
       image built, nothing deployed.

## Findings / gotchas

- `S3D_CACHE::checkCache`: `<cacheDir>/<MurmurHash3-128 of the model file>.3dc`; read before any plugin.
- `S3D_PLUGIN_MANAGER::CheckTag` upstream needs a loaded plugin; ours accepts exactly `MODEL_SCENE_TAG`.
- `FILENAME_RESOLVER::ResolvePath` caches no misses, so files written after a first `pcbModels` are found.
- **Determinism**: `3d-viewer/3d_fastmath.cpp` `Fast_RandFloat`/`Fast_rand` shared static seeds across render
  threads: two renders of ESP-XB2 differed in ~4000 pixels (`--quality basic`, ortho). Patch 0098: seeds
  `thread_local`, `Fast_RandSeed(iBlock)` at each block and `(y)` at each SSAO row → byte-identical (R3, R4).
- **`pcb render` needs `--output` with `.png`/`.jpg`** ("Invalid image format" otherwise): the core passes
  `--output render.png` for "render" (core-harness/src/pcb_exports.cpp).
- **kicad-cli's argparse takes a value starting with `-` as an option** ("Unknown argument: -45,0,45"); `--k=v`
  doesn't help (argparse splits it back). Angles as 0–360: front `315,0,45`, back `315,0,315` (side bottom).
- **Retry on fetch**: fetches never made render-only commits (only mirror syncs), so a `retry` index would stay
  until the next edit; `FileGitBridge.retryAt` lets a fetch make that commit once due (5 min; overlay test: 0).
- **git-test "fetch failed: other side closed"**: the test's spawnSync git blocks its event loop longer than the
  server's 5 s keep-alive now (clone 8.2 s with the 3D views); fetch then reused the closed socket. The test's
  fetch yields one event-loop turn first.
- The models module needs `/out` made (`could not write /out/<sha>.3dc`).
- Timing (sentinel, ESP-XB2, 1200×900 basic, both views): cold 6.7 s (54 STEP files fetched + converted +
  render), warm 3.1 s (scenes kept). Output PNG is 1176×872 (KiCad's raytracer trims to its block grid),
  ~175 KB each.
- Build: rbuild's seeded tree had absolute paths of the other checkout (`wx-config missing`); fixed by a
  same-length binary-safe replace. CMake: `target_include_directories(t SYSTEM BEFORE PRIVATE ...)` order.
- **OCCT + wasm SjLj + legacy EH**: OCCT defines `OCC_CONVERT_SIGNALS` on every non-MSVC build (setjmp in its
  try blocks); LLVM then emitted `br_table {3, 22, 2, 2} # Invalid depth argument!` in
  `ShapeUpgrade_ShapeDivide::Perform`, and the link's wasm-opt failed: `[parse exception: popping from empty
  stack (at 0:11192317)]`. Fix: `-UOCC_CONVERT_SIGNALS` (deps.sh). No signals in wasm anyway.
- `S3D::ReadCache` returns `SGNODE*`; the plugin manager returns `SCENEGRAPH*`: `reinterpret_cast` (3d_cache.cpp
  casts the same way; `static_cast` doesn't compile).
- A retry that fails the same way would rewrite identical bytes → empty commits on every fetch: `generatedOps` now
  drops ops whose blob is unchanged, and Packages3D fails fast for 5 min after a failed fetch (20 s timeout).
- server: `erasableSyntaxOnly` (Node type stripping): no constructor parameter properties.
- Worker jobs must stay synchronous on the core; `pcbRender` awaits the models module before touching it.
- git-test reads the server's log after `git` ran with spawnSync: the child's stdout isn't read until the event loop
  runs again, so a check right after finds nothing (`keptLine` undefined); it polls (50 ms, up to 5 s).

## Open questions

1. Render time sits in `git fetch`'s path (generatedOps): ~3 s warm, ~7 s the first time for ESP-XB2, once
   per board change. Recommend: keep it inline (it's the same path as the SVGs); revisit for big boards.
   ~~Reuse on schematic-only changes~~: done (user, 2026-12-06: "yes, reuse"; step 8).
2. ~~Native harness build with the 3D subset~~: done (step 3).

## Things not to do

- Don't add stock kicad-cli or kicad-packages3D to the runtime image.
- Don't link OCCT into `kicad-web-core` (the browsers load it).
- Don't enable Actions or deploy.
