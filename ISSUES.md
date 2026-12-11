# Issues

Known problems that aren't being worked on right now. Claim an entry (`in progress — <thread/branch>`)
before starting on it; remove it or mark it fixed with the commit hash when done.

## A project's own footprint libraries may resolve against the wrong project in the page

- **What:** in the browser, a project's `sym-lib-table` row `${KIPRJMOD}/complex_hierarchy.kicad_sym` was
  not found by Update Symbols from Library (M10 g's first browser run: every symbol "*** symbol not
  found ***", the library `{"available":false,"project":true}`), while the CLI smokes found it. KiCad
  expands `${KIPRJMOD}` from the process environment, which the project loaded last sets (in a page, the
  board's, loaded from its own directory). `sch_symbol_edits.cpp` now substitutes the schematic's own
  project directory. `LIBRARY_SOURCE` (`core-harness/src/project_sync.cpp`: Update PCB's and Assign
  Footprints' project `fp-lib-table` rows) still uses `LIBRARY_MANAGER::ExpandURI()` as is.
- **Repro:** a project whose `fp-lib-table` names `${KIPRJMOD}/<lib>.pretty`, opened in the page with its
  board; Assign Footprints' library list (is the project library available?) or Update PCB with a symbol
  using one of its footprints.
- **Why it matters:** project footprint libraries could be missing in Update PCB and Assign Footprints in
  the page while the CLI tests pass.

## The server exited silently once during the git remote test on Windows

- **What:** 2026-11-27 (hosting phase 1 branch, core with the virtual-filesystem fix), noook: one run of
  `server/test/git-test.ts` of six failed with `TypeError: fetch failed` at step 5: the server process had ended
  with nothing in its stdout or stderr (the core's own log was off), right after the import's commit was made.
  The other five runs (four with `SHAREDCOPPER_CORE_LOG=1`) and every run on sentinel passed.
- **Repro:** run `node server/test/git-test.ts --core <dir> --fonts <dir> --fixture .cache/testboards/esp-xb2-import
  --out <dir>` on Windows repeatedly, with `SHAREDCOPPER_CORE_LOG=1`, and keep the server's exit code.
- **Why it matters:** a server that ends without a word loses every open page's connection and says nothing about why.

## Image build fails when ftp.gnu.org is unreachable

- **What:** CI "Build image" run 45523352347 (`c587b4b`, 2026-11-24 5:52 PM PST (01:52Z)) failed in
  the `fonts` stage: `curl: (28) Failed to connect to ftp.gnu.org port 443 after 132774 ms`, four
  tries, then `error: freefont-ttf-20120503.zip: sha256 mismatch ()`. The next run (`cd9d0ca`) passed.
  Again in run 48527194446 (`8e519fa`, 2026-12-10 3:07 AM PST (11:07Z)), now from the mirror the script uses:
  `curl: (28) Failed to connect to ftpmirror.gnu.org port 443 after 134006 ms`, four tries, the same mismatch.
- **Repro:** `scripts/fonts.sh` while ftp.gnu.org is down or slow.
- **Why it matters:** every deploy depends on one host that isn't ours being up.

## Image build fails when snapshot.ubuntu.com is unavailable

- **What:** `apt-get update --snapshot` fails with `503 Service Unavailable` from snapshot.ubuntu.com.
  Seen 2026-12-08 (sentinel image tests) and 2026-12-09 in CI run 48269841871 (`8798107`, the
  "Build the dependencies and KiCad's libraries" step); a direct probe returned HTTP 500 for over
  an hour afterwards.
- **Repro:** build the image (`docker build .`) while snapshot.ubuntu.com is down.
- **Why it matters:** like ftp.gnu.org above, every image build and deploy depends on a host that
  isn't ours being up.

## DRC marker position differs between wasm and native on two boards

- **What:** violation *counts* match, but on `api_kitchen_sink` (1 marker) and `tinytapeout-demo`
  (10 silkscreen markers) the wasm build reports the same violation at a different collision
  point than the native build. Deterministic, thread-independent; not libm, not the compiler.
  A `std::stable_sort` in the segment-collision code did not change it.
- **Likely:** another libc++ vs libstdc++ tie-ordering difference (like the Clipper2 one fixed by
  `patches/kicad/0020-…`), probably in which sub-shape pair the silk/collision checks visit first.
- **Repro:** `scripts/compare/m0-suite.sh` (see `docs/build/m0-results.md`).
- **Why it matters:** remote compute (report §3.4b) requires the same answer wherever a job runs;
  marker positions are user-visible and shared between collaborators.

## vme-wren: one DRC violation lists its two items in the opposite order from kicad-cli

- Native and wasm agree with each other; only stock `kicad-cli` differs. Low priority, cosmetic.

## Protobuf round trip: a few footprint details don't survive (collaboration ops)

- **What:** M2 ops carry items as KiCad's IPC-API protobuf. After patch 0022, 52,081 of 52,136
  corpus items round-trip identically in KiCad's file format. The rest:
  - `fp_rect` start/end come back swapped in footprints rotated by 90/180/270° (40 footprints;
    same geometry): `PCB_SHAPE` serializes the board-frame rectangle, which KiCad normalises to
    a box, so the library-frame corner order is lost.
  - Footprint-internal groups, constraints and dimensions are not serialized at all
    (`FOOTPRINT::SerializeDefinition` has no case for them): lost when a collaborator moves such a
    footprint (api_kitchen_sink, tinytapeout, CM5_MINIMA_3: one footprint each).
  - Net-tie pad groups `"1,2"` come back as `"1, 2"`; one zone in CM5_MINIMA_3 loses a
    `thermal_gap` value.
- **Repro:** `bash scripts/collab/smoke.sh` (fidelity section; per-board counts and examples).
- **Why it matters:** an edit by a collaborator silently rewrites these details in the saved file.
  Fixes belong upstream in the KiCad API serializers (same kind as patch 0022).
- **Seen in KiCad 10.0 downloads too** (2026-11-21, `scripts/deploy-test.sh` on the ESP-XB2 head
  board): after Bob set R41's Value, the downloaded file (re-saved by KiCad 10.0.8, diffed against
  the original) also swaps the two `fp_rect` corner pairs in R41. Same geometry and identical DRC,
  but a git diff of the user's board shows 8 extra lines per such footprint touched. The unedited
  round trip is clean (KiCad patch 0024 fixed the same swap in the KiCad 10 writer).
- **Update PCB from Schematic makes it common** (M10, 2026-11-25): the update touches most footprints
  of a board, so every rotated footprint with a rectangle is written with swapped corners by the server
  and the other pages, while the page that ran the update keeps the library's order until it reloads
  (its own echo is not applied: the protobuf states are equal). Same board, different bytes;
  `scripts/project-sync/smoke.sh` and `app/test/project-sync.mjs` compare boards with the corners
  normalized and report it (`rectOrderOnly`).

## Groups and generators are not collaboration ops yet

- **What:** `CollabApply` refuses group/generator states ("groups and generators are not supported
  by the prototype's ops"); deleting a group member changes the group's membership outside the
  captured ops.
- **Why it matters:** boards with groups (StickHub, tinytapeout, vme-wren, CM5_MINIMA_3) can
  diverge in group membership after deletes. Needs `DeserializeGroup` with the commit, as the API.

## Saved track order can still differ for a late joiner in one edge case

- **What:** patch 0023 writes tracks in the order a reload numbers their nets. Nets that first
  appear among the tracks (no pads) keep their in-memory code order. A client that joined after
  the server loaded numbers those nets from the snapshot; if a net *becomes* pad-less after the
  join (its footprint deleted), the server and that client can order its tracks differently.
- **Why it matters:** byte convergence of saves for late joiners (content is identical). A fix:
  rank pad-less nets by name in the reload order (and accept that order on fresh loads).

## WebGPU: hiding and showing the Tracks toggle doesn't redraw the same pixels

- **What:** on the GPU canvas, `SetLayerVisible(LAYER_TRACKS, false)` then `true` gives a frame that
  differs from the one before by a few pixels (pic_programmer 19 px, vme-wren 190 px, StickHub 48 px
  at fit, 1380x948). Cairo comes back identical, and so does F.Cu on WebGPU.
- **Repro:** `RENDERER=webgpu bash scripts/app-test.sh pic_programmer vme-wren`: `plainToggle` in
  `results.json` → `boards[].preview[]` for Tracks (`app/test/run.mjs` `hoverPreview`).
- **Why it matters:** the view after toggling an object layer isn't the view before; the hover-preview
  test has to compare against a toggled frame instead of the original.

## The selection test is flaky on WebGPU (SwiftShader)

- **What:** `RENDERER=webgpu bash scripts/selection-test.sh` fails one gesture step on the XB2 head copy
  about every other run, a different one each time: S13 (`"fit":null`), S3 (`"shiftAdds":false`), S9
  (`"anyMoved":false`); the next run passes. Cairo runs and vme-wren's gesture steps passed every time
  (2026-11-24, sentinel tree `6945c008`, 5 WebGPU runs). The layout test's box drag did it once
  too (B3 `"selected":0` on WebGPU, green on the rerun). Cairo too, once: S3 (`"shiftAdds":false`)
  in M9 increment 5's `m9-all.sh` run (2026-11-25, sentinel tree `563fe3c3`, the machine busy with
  another checkout's tests), green on the rerun. M10 a's `m10-all.sh` run (Cairo): S3
  (`"windowOk":false`), then on a rerun S17 alone (`"drawn":15` of 281 sampled pixels of a selected
  track), then green. M10 h's `m10-all.sh` run: the schematic's box drag too, `sch-collab-test.sh` T3
  on WebGPU (`"selected":0` of 143), green on the rerun. M10 c's run (Cairo, XB2 head copy, 2026-11-27):
  S3 (`"windowOk":false`), then S16 (`timed out in Bob waiting for ... i.locked === false` after the L
  key), then S3 (`"shiftAdds":false`), then green: four runs. M10 d2's runs (2026-11-27, WebGPU, green on
  the rerun each): `project-sync-test.sh` U4 (the duplicated symbol's footprint not added: `"added":[]`, so
  U5's undo counts were off too) and `sch-symbols-test.sh` G6 (the pin's alternate function not set:
  `"failedChecks":["changed"]`). M10 f's runs (2026-11-28, `faad0f2e`): selection S3 once, then green;
  sch-symbols G6 on WebGPU twice in a row, then green. core-size's increment 2 gate (2026-11-29):
  `project-sync-test.sh` U4 once (green on rerun) and sch-symbols G6; alternating runs of the same core
  with and without the wx gut: G6 failed 2 of 5 with it and 1 of 5 without. M11 d2's runs (2026-11-29):
  G6 failed 5 of 6 WebGPU runs and 1 of 3 Cairo runs, d1's core (`d4e8545`) 1 of 5 WebGPU runs; only
  `"changed"` fails (the `lib_id` read from C104's text), while its pins already have the new symbol's
  alternate functions and the alternate is set, so the change landed; `board-setup-test.sh` B10 on Cairo once
  (Apply still disabled after a typed clearance), green on the rerun. **G6 fixed** (M11 d3, 2026-11-29, `a5b97f1`):
  a test race, not the app's or the core's. The Change Symbols panel kept G5's report until its next run
  finished, so G6's wait for a report returned at once and read C104 before Alice's change reached her copy
  (pin 2 keeps its UUID through the change, so the pin loop still found the new symbol's functions). The panel
  now empties its report as a run starts: 6 of 6 WebGPU runs green.
  The rename to SharedCopper's names (2026-12-09, Cairo, sentinel tree `111754b9`): vme-wren's S3
  (`"shiftAdds":false`) failed 4 runs in a row, then green on the fifth; XB2 head passed every run.
- **Repro:** run `RENDERER=webgpu bash scripts/selection-test.sh` a few times on sentinel.
- **Why it matters:** a red WebGPU selection run doesn't tell a real regression from the flake.

## Core asserts in the browser console

- **What:** opening vme-wren or the ESP-XB2 head in the app logs KiCad asserts as console errors on
  both renderers: `library_manager.cpp(712): assert "settings" failed in maintainPcmLibraries()` once,
  then `pcb_group.h(104): ... PCB_GROUP::GetLayer() isn't well-defined. Don't call it.` (28 times in
  one run of both boards). Loading a project's schematic adds `wx/string.h(1570): assert "!empty()" failed
  in Last(): wxString: index out of bounds` and `arrstr.cpp(542): assert "nIndex < m_nCount" failed in
  RemoveAt()` (three each, in the browser and under Node; `scripts/project-test.sh` `logs`).
- **Repro:** `node app/test/run.mjs ... vme-wren esp-xb2-head` (see `docs/build/m3-results.md`),
  `consoleErrors` in `results.json`.
- **Why it matters:** each assert is a code path KiCad says shouldn't run, and the noise hides real
  errors in the console.

## Browser tests count a check that came out `undefined` as passed

- **What:** `app/test/{decoupling,exchange,layout,placement,project,selection,viewstate}.mjs` record a
  step as passed when its `ok` is anything but `false` (`const ok = s.ok !== false`). A check written
  as `a && b.x !== c.x` with `a` undefined passes. Found in M9's `sch-collab.mjs` (fixed there): T5
  passed with the moved symbol not found (`"moved": null`).
- **Repro:** any of those tests; a step whose `ok` expression short-circuits on `undefined` or `null`.
- **Why it matters:** a broken feature can show as green.

## The source offer leans on third-party hosts for the code we serve

- **What:** `/source` points at our commit, but that commit names the rest of the corresponding
  source by URL: KiCad at `kicad.lock` (gitlab.com/kicad), the wxWidgets fork
  (`WX_REPO=https://github.com/PCBJam/wxWidgets.git`, someone else's repo), and the dependency
  tarballs in `scripts/wasm/versions.sh` (zlib, Boost, cairo, and the rest).
- **Repro:** delete or rewrite any of those upstreams; the commit `/source` names can no longer
  rebuild the served core.
- **Why it matters:** GPLv3 §6(d) makes us responsible for the source staying available for as
  long as we serve the binary, wherever it is hosted. A third-party repo (PCBJam's fork above
  all) can disappear or force-push without notice.

## Production: schematic saves and board compat fail with "null function or function signature mismatch"

- **What:** on https://sharedcopper.tomsawyerlabs.com (revision `9626825`, up ~45 min), seen
  2026-11-25 2:55 PM PST (22:55Z) with read-only GETs: `GET /api/projects/<id>/schematic` and
  `.../download` answer 500 `{"error":"null function or function signature mismatch"}` for both
  projects (`3282fb38ec`, `ff86a62977`), and so does `GET /api/boards/d805329c64/compat?target=10.0`;
  the board's native download and the project and history JSON still work. The same image
  (`ghcr.io/cinderblock/sharedcopper` with that revision) on a copy of the same files, uploaded
  fresh, answers 200 on all of them, also with the project created by the image that was live when
  it was uploaded (`5746bd9`). So it looks like one earlier call trapped in the server's core and
  left it unusable for later ones; what trapped is unknown (the server log would show it).
- **Repro:** not yet outside production. The probes above, on the live server.
- **Why it matters:** every project page's schematic and every project download is broken until
  the server restarts, and nothing says so: the server keeps answering `/health` as healthy.
- **Fixed (B3a, to confirm after the next deploy):** reproduced in one core by opening a schematic before
  the first board: `LoadBoard` made the first board's project active, which unloads the active project
  (`SETTINGS_MANAGER::LoadProject`, "No MDI yet"), the schematic's, and the next call into it traps in
  `SCHEMATIC::Settings()` ("function signature mismatch"; symbolized with a `--profiling-funcs` build).
  A server whose first core call after a start is a schematic's (a page whose schematic hello arrives
  first) gets there. `LoadBoard` now makes a project active only when none is open, as `SchLoad` does;
  `server/test/import-test.ts` checks it. If the board's compat still fails after the deploy, it is
  something else: reopen this.

## A board item's protobuf state differs between two loads of the same board

- **What:** every top-level item's state (`collabStateOf`) ends in a field holding a UUID that is new on
  every load of the board (the same for all items of one load), so the same item has a different state in
  two handles of one save (371 of 371 items of the ESP-XB2 head). The s-expression (`fp`) is the same.
- **Repro:** load one canonical save twice (`loadBoardNamed`) and compare `collabStateOf` of any item.
- **Why it matters:** anything that compares states across handles sees every item as changed: B1's
  `restoreOps` sends a modify for every item the journal touched since the target, even unchanged ones, and
  a footprint's modify replaces it (it moves to the end of KiCad's list). The import (B3a) compares `fp`.

## KiCad's load errors don't reach the server (a file that won't load says only that)

- **What:** a sheet or board KiCad can't parse makes the core throw a C++ exception that reaches
  JavaScript as `[object WebAssembly.Exception]`, without KiCad's message (the core is built without
  Emscripten's exception helpers, and `schLoad`/`loadBoardNamed` don't catch it). B3a's import (and a
  git push, B3b) said "KiCad could not read the imported schematic: [object WebAssembly.Exception]";
  the server now says "(it isn't a file KiCad can load)" instead (`projects.ts` `loadError`).
- **Repro:** `POST /api/projects/<id>/files` with a `.kicad_sch` holding `(kicad_sch (version 20250114) (this is not`.
- **Why it matters:** the user gets no line number or reason for a file KiCad desktop would explain.

## A job worker's core stays dead after a wasm abort (fixed: the runner replaces a worker whose core aborted, `server/test/jobs-test.ts`)

- **What:** M11 g's first browser run: an ODB++ export aborted the job worker's wasm core (`S3D_CACHE::GetModel is
  editor-only and not available`, fixed by KiCad patch 0082); `server/src/job-worker.ts` answers the job with the error
  and keeps the same core instance, which an Emscripten abort leaves unusable, for the jobs after it.
- **Repro:** make a core call abort inside a job (an export the web core cannot run), then run DRC or another export on
  the same server.
- **Why it matters:** one aborting job could fail every later job (DRC, fills, exports, autoroute's board side) until
  the server restarts.

## The history suite can't run as written: old server code is fetched without auth

- **What:** `scripts/history-test.sh` (`bench`) fetches an earlier commit's server code from
  `codeload.github.com` without credentials, which answers 404 for this private repository
  (`curl: (22) The requested URL returned error: 404`, exit 2). With the old code put in place by hand
  (`git archive <rev> server` into `build/history/legacy-<rev>/`), it passes. (`hosting-test.sh` had the same
  problem in its `migrate` step, which went with the repo model's clean slate, accounts phase 2.)
- **Repro:** `bash scripts/history-test.sh bench` on sentinel in a fresh checkout.
- **Why it matters:** the B1 history benchmark of the server's storage is silently out of reach of any gate.

## Project-sync's two-browser test can fail U4 and U5 on WebGPU

- **What:** `app/test/project-sync.mjs` on WebGPU (M11 e3b's gate, 2026-11-29): U4 ("a duplicated symbol: Update PCB
  adds its footprint") got an update report that renumbered C101, C104, ... and added no footprint, and U5 followed;
  Cairo passed 9/9 in the same run, and the whole suite passed 9/9 on both renderers on the next run.
- **Repro:** `scripts/project-sync-test.sh cairo webgpu` on sentinel under load (intermittent).
- **Why it matters:** an intermittent failure of a gate suite; the report reads as if another change reached the
  schematic first.

## The web core's font lookup has no aliases: missing fonts draw monospaced

- **What:** `web/font/fontconfig_web.cpp` takes an exact family name or the first font of its index
  (FreeMono, by file name). A board's outline text in a font that isn't among the pinned ones (an Altium
  or Eagle board's "Arial") is drawn with FreeMono's glyphs, and a converted board's cached glyph
  outlines (`render_cache`) are FreeMono's too. `kicad-cli` with Fontconfig picks a proportional
  substitute.
- **Repro:** convert `qa/data/pcbnew/plugins/altium/HiFive/HiFive1.B01.PcbDoc` and compare the
  silkscreen "DIGITAL" / "GND" texts' `render_cache` with kicad-cli's import of the same file
  (`scripts/convert/suite.sh` leaves render caches out of that comparison).
- **Why it matters:** text widths and looks differ from desktop KiCad wherever a font is missing, and a
  converted board carries those glyphs.

## The toolchain images install from the live apt archive, not their dated snapshot

- **What:** the Dockerfile's `toolchain` stage, `docker/emsdk.Dockerfile` and `docker/native.Dockerfile` run
  `apt-get update --snapshot` but `apt-get install` without it, so the install takes the live archive's
  lists (`apt-cache policy` shows only `archive.ubuntu.com`). The image's `fonts`, `freerouting` and
  `runtime` stages were fixed (APT::Snapshot for every apt call, a bootstrap CA bundle: the commit after
  `d797ef9`); these were left because changing the `toolchain` stage rebuilds the cached dependency
  build (`deps`, `kicad-libs`), and the two images must stay identical to it.
- **Repro:** in the emsdk image, `apt-get update --snapshot 20261115T000000Z && apt-cache policy ninja-build`.
- **Why it matters:** a rebuild of those stages without cache isn't the dated package set, and fails
  when the Ubuntu mirror is down. Fix it with the next change that rebuilds the toolchain anyway.

## The server's DRC flags every official-library footprint as a library problem

- **What:** 2026-12-10, sentinel, pic_programmer uploaded as a zip (data-dir server, `--fplib` 10.0.8): the board
  page's DRC listed 63 `lib_footprint_issues` warnings ("The current configuration does not include the footprint
  library 'Capacitor_THT'", and the same for every other official library), while desktop KiCad 10's
  `kicad-cli pcb drc` on the same files reports 5 `lib_footprint_issues` warnings and 0 errors.
- **Repro:** `bash scripts/site-shots-test.sh webgpu` with the two `rule_severities` lines in `app/test/site-shots.mjs`
  removed; or upload `pic_programmer` and run DRC on the board page.
- **Why it matters:** a new user's first DRC on any real board is a wall of warnings that KiCad doesn't show.

## The auth schema is behind the API key plugin's options

- **What:** `bun run auth:schema` now changes `apikey`'s column defaults (`rate_limit_time_window` 86400000 ->
  3600000, `rate_limit_max` 10 -> 5000): `server/src/auth.ts` configures the plugin's rate limit, and the committed
  `server/src/db/auth-schema.ts` predates it. B5's 5a migration (`20261211035500_agent_review`) left it out.
- **Repro:** `cd server && bun run auth:schema && git diff src/db/auth-schema.ts`; then `bunx drizzle-kit generate`
  rebuilds the `apikey` table to change the defaults.
- **Why it matters:** the next schema change through `auth:schema` picks it up unasked, rebuilding `apikey` in an
  unrelated migration. The plugin sets the values on each key, so nothing behaves differently meanwhile.

## Update PCB's "not fully annotated" error doesn't name the symbols (in progress — annotation-references)

- **What:** Update PCB (the page, and `scripts/project/update-pcb.ts`) refuses a schematic that isn't fully
  annotated with KiCad's one-line "Updating PCB requires a fully annotated schematic." and no list of the
  references at fault. KiCad's `SCH_REFERENCE_LIST::CheckAnnotation` produces a message per problem, but
  `core-harness/src/sch_netlist.cpp` passes it an empty callback. A reference that doesn't end in a digit
  (Altium-style `J6_A`) counts as unannotated (`SCH_REFERENCE::Split`), which isn't obvious.
- **Repro:** a project whose schematic has a symbol with reference `J6_A` (or `J?`); run
  `node scripts/project/update-pcb.ts --project <url> --core <dir> --dry-run`, or Update PCB in the page.
- **Why it matters:** in a large imported schematic, nothing says which of hundreds of references to fix.
