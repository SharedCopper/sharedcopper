# Issues

Known problems that aren't being worked on right now. Claim an entry (`in progress — <thread/branch>`)
before starting on it; remove it or mark it fixed with the commit hash when done.

## The site header is wider than a phone: the convert test's C6 fails

- **What:** since the UX overhaul (`5610b03`), at 390 px wide the new-repository page scrolls sideways by 7 px: the
  header's Repositories, Organizations and Guide links, the feedback button and the avatar don't fit, and the avatar is
  cut off. `scripts/convert-test.sh` fails C6 ("the choice fits: overflow 7") on master; seen in the M11 h and M11 b
  gates (2026-12-17).
- **Repro:** `bash scripts/convert-test.sh` on sentinel; the step's screenshot is `build/convert-test/choice-phone.png`.
- **Why it matters:** every page with this header scrolls sideways on a phone, and the gate's convert step stays red.

## The import test's store and flow steps fail on the fixture its script makes

- **What:** `scripts/testboards/esp-xb2-import.sh` with its default commit (`9e93807`) puts only the schematic and the
  symbol library in `new/`. `import-test.sh store` and `flow` also expect `esp-xb2-head.kicad_pro` and `Castellated_1x1`
  there: "import: one schematic version and one board version {"schematic":1}", and what follows from it (2026-12-21).
- **Repro:** make the fixture with that script in a tree without one, then `bash scripts/import-test.sh store flow`.
- **Why it matters:** a fresh tree on sentinel can't run these two steps; they passed only with the older, hand-made fixture.

## The routes test's quota check for moving a repo fails

- **What:** `server/test/routes-test.ts`, "quotas: making a repo private, or moving one into an org, needs room there",
  expects `"quota-b" uses 0 B of 300 B of storage, and this needs 400 B: …` and gets `"quota-b" uses 400 B of 300 B of
  storage: delete something to make room …`. The move is refused either way (master `876f0407`, 2026-12-27).
- **Repro:** `cd server && node --test test/routes-test.ts`.
- **Why it matters:** the file is always red, so a new failure in it is easy to miss.

## Groups and generated items don't copy

- **What:** `Ctrl+C` with a group (or a tuning pattern or via stitch area) selected is refused ("copy: no editable
  item …"), and a paste of pcbnew's clipboard that holds a group places its members without the group
  (`EditCopy` and `EditPaste`, `core-harness/src/basics.cpp`). pcbnew copies and pastes the group itself.
- **Repro:** group two lines, select the group, `Ctrl+C`, `Ctrl+V`; or copy a group in desktop pcbnew and paste it on
  the board page.
- **Why it matters:** repeated blocks are often groups; the copy has to be grouped again by hand.

## A dimension's end click can land where the next click is (Cairo, quick clicks)

- **What:** in the first run of the drawing e2e's D15 (2026-12-16, Cairo only), Draw Aligned Dimensions with three
  quick clicks (start, end 16 mm right, then the height 8 mm back and 4 mm up), each a Playwright move then click
  with no wait between, made a diagonal dimension from the start to the third click's point, height 0 (bbox 11.4 by
  4.9 mm, "0.4 in"), in one group. WebGPU drew the expected 16 mm dimension. Waiting for the drawing tool to go idle
  after each click made Cairo right too.
- **Repro:** in `app/test/pcb-drawing.mjs` D15, drop the `idle(alice)` waits between the clicks and run
  `scripts/pcb-drawing-test.sh cairo` on sentinel; the step's screenshot is `dimension.png`.
- **Why it matters:** a person clicking quickly while the page is busy rendering could get a different shape than
  they clicked; the other drawing tools' tests (D1-D14) click the same way without waits and pass.

## The image build still fetches from hosts that aren't ours

- **What:** after the issues sweep (2026-12-12) the image builds without the apt snapshots or the pinned downloads'
  upstream hosts, but a build without cache still fetches KiCad's source from GitLab (`scripts/fetch-kicad.sh`),
  wxWidgets by git from GitHub (`scripts/wasm/deps.sh`), the `node`, `oven/bun` and Temurin images from Docker Hub
  (Dockerfile), and the web app's and server's packages from npm (`bun install` in the `web` and `server-deps`
  stages). A changed base (`docker/base/`) also fetches from Docker Hub, crates.io (naga) and GitHub (emdawnwebgpu).
- **Repro:** `grep -n '^FROM\|bun install' Dockerfile`; `cat kicad.lock`; `grep _REPO scripts/wasm/versions.sh`.
- **Why it matters:** Cloudflare is the only allowed third party besides GitHub, which hosts the repo, CI and our
  ghcr mirror (Cameron, 2026-12-12). Any of these being down stops a build that needs it.

## sentinel's saved ghcr.io login is refused, so builds there can't pull the base images

- **What:** on sentinel, `docker manifest inspect ghcr.io/sharedcopper/sharedcopper:base-toolchain-d6c5e6cb9b31`
  answers `denied: denied`; `scripts/core-image.sh` fails with `failed to fetch oauth token: denied: denied`. The
  same image pulls anonymously (`curl https://ghcr.io/token?scope=repository:sharedcopper/sharedcopper:pull` gives a
  token), and `~/.docker/config.json` there has a ghcr.io entry.
- **Reproduce:** `rbuild -- 'bash scripts/core-image.sh'`. Works with `DOCKER_CONFIG` set to a directory holding only
  `{}` and links to `~/.docker/cli-plugins` and `~/.docker/buildx`.
- **Why it matters:** every docker build on sentinel that starts from a ghcr.io base fails until the login is fixed
  or removed (a change on sentinel: Cameron's call).

## The server exited silently once during the git remote test on Windows

- **Priority:** low. Production is Linux; Windows stays supported, but with little time spent on it (Cameron,
  2026-12-12). Act on it only if it happens again.
- **What:** 2026-11-27 (hosting phase 1 branch, core with the virtual-filesystem fix), noook: one run of
  `server/test/git-test.ts` of six failed with `TypeError: fetch failed` at step 5: the server process had ended
  with nothing in its stdout or stderr (the core's own log was off), right after the import's commit was made.
  The other five runs (four with `SHAREDCOPPER_CORE_LOG=1`) and every run on sentinel passed.
- **Not reproduced since** (issues-sweep, 2026-12-12): six more Windows runs and one on sentinel, 46 of 46 each. It
  now can't end without a word: a core's abort or exit() is always logged (`server/src/core-log.ts`), the server logs
  an exit it wasn't asked for with its code, and git-test fails with the server's exit code and signal (on Windows an
  NTSTATUS such as 0xc0000005 means node.exe itself crashed). The next occurrence says which it was.
- **Repro:** `bash scripts/testboards/esp-xb2-import.sh <ESP-XB2 checkout>` makes the fixture, then
  `node server/test/git-test.ts --core <dir> --fonts <dir> --fixture .cache/testboards/esp-xb2-import --out <dir>` on
  Windows repeatedly.
- **Why it matters:** a server that ends without a word loses every open page's connection and says nothing about why.

## The account pages test failed once at A14 with `fetch failed`

- **What:** 2026-12-20, 10:01 PM PST (2026-12-21 06:01Z), sentinel: one run of `scripts/accounts-test.sh` stopped after
  A13 with `FAIL test run {"error":"TypeError: fetch failed"}` (18/19). The server's log had no error of its own. The
  next run of the same tree passed, 32/32.
- **Repro:** `bash scripts/accounts-test.sh` repeatedly (one failure in two runs so far).
- **Why it matters:** the suite goes red for a reason unrelated to the change under test, and skips A14 to B12.

## vme-wren: the wasm core's DRC varies run to run and differs from native

- **What:** with `MaximumThreads=8` the wasm core gave two distinct DRC reports for vme-wren in three runs (native:
  one, equal to `kicad-cli` with the determinism patches). At one thread wasm is stable but still differs from
  native: four track-length violations name a via instead of a track as their second item, one net's length differs
  (17.6744 vs 17.6987 mm), a connection-width violation lists its two vias in the other order, and two
  diff-pair-uncoupled violations name other items. Counts match. Found by the issues sweep (2026-12-12), after patch
  0104 made the other boards' markers agree; the old "lists its two items in the opposite order from kicad-cli"
  entry was likely the same thing seen from the native side, which now matches kicad-cli.
- **Repro:** `bash scripts/compare/drc-repeat.sh vme-wren 3 8` and `... vme-wren 2 1` on sentinel after the builds
  in `docs/build/README.md` (`WITH_CLI=1 scripts/core-image.sh` gives the wasm CLI); reports in `build/drc-repeat/`.
- **Why it matters:** remote compute needs the same answer wherever a job runs, and a report that changes between
  two runs of the same board looks like a change to collaborators.

## The history test's page crashes partway

- **What:** the `webgpu` step of `scripts/history-test.sh` stops with `page.evaluate: Target crashed` in all five runs on
  sentinel (2026-12-18, 2:34–2:38 PM PST (22:34–22:38Z)), two of them on plain master `e5b0e8b`. It gets 27 to 32 steps
  in, during the B1b operations (revert, replay, and the DRC report after them), at a different call each time. The
  `cairo` step ran to the end that day. Since then it crashes with `cairo` too, at the same steps: in 9 of 11 runs of
  `56a5f4fe` with the pic_programmer board (2026-12-28, 5:51–6:02 PM PST (2026-12-29 01:51–02:02Z), build host loaded).
- **Repro:** `rbuild -- bash scripts/history-test.sh webgpu` (needs the `bench` and `ops` steps' output in
  `build/history/` first).
- **Why it matters:** the history checks after that point don't run, and a person's page might crash the same way.

## History browser test: B1b revert skips a zone too since zones refill automatically

- **What:** `app/test/history.mjs` (cairo, 2026-12-12 on sentinel, after `a8344e6` "Zones refill automatically"):
  "B1b revert: the item a later version changed is flagged and skipped" fails: the plan skips 2 items, not 1. The
  second is the GND zone on the bottom layer, "changed later in version 17 by Bob": the edits that make versions 16
  and 17 now carry the zone's refill. The other 38 browser steps pass, as do the bench (26/26) and ops (39/39) steps.
- **Repro:** `bash scripts/history-test.sh bench ops cairo` on sentinel.
- **Why it matters:** a revert now reports a refilled zone as a conflict with whoever's edit last refilled it, and
  the suite fails on it.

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

## Selection test S16 failed once, unexplained

- **What:** `selection-test.sh` S16 failed once on Cairo (2026-11-27): `timed out in Bob waiting for
  ... i.locked === false` after the L key. The fixes for the test's other flaky steps
  (`plans/selection-test-race.md`) don't explain it, and it wasn't seen in 20 runs (10 Cairo, 10 WebGPU)
  on 2026-12-17.
- **Repro:** none known; rerun `scripts/selection-test.sh` and look for S16.
- **Why it matters:** a red step that goes green on the rerun hides a real regression the same way.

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

## The server's DRC flags every official-library footprint as a library problem

- **What:** 2026-12-10, sentinel, pic_programmer uploaded as a zip (data-dir server, `--fplib` 10.0.8): the board
  page's DRC listed 63 `lib_footprint_issues` warnings ("The current configuration does not include the footprint
  library 'Capacitor_THT'", and the same for every other official library), while desktop KiCad 10's
  `kicad-cli pcb drc` on the same files reports 5 `lib_footprint_issues` warnings and 0 errors.
- **Repro:** `bash scripts/site-shots-test.sh webgpu` with the two `rule_severities` lines in `app/test/site-shots.mjs`
  removed; or upload `pic_programmer` and run DRC on the board page.
- **Why it matters:** a new user's first DRC on any real board is a wall of warnings that KiCad doesn't show.

## The placement test reads the journal mid-write on vme-wren

- **What:** 2026-12-15 (M11 a4+a5 gate, `m10-all.sh`, sentinel tree `8dcf0a9a`, 12:00 PM PST (20:00Z)): the
  placement test passed every step on its first board, then stopped at `start` on vme-wren: `SyntaxError:
  Unterminated string in JSON at position 2097152` from `journal()` (`app/test/placement.mjs:111`). The journal's
  line ends at exactly 2 MiB.
- **Repro:** `bash scripts/placement-test.sh` on sentinel; seen once.
- **Why it matters:** the placement step fails without testing anything on vme-wren, so a red run there says
  nothing about placement.

## A footprint drag in the layout test's B1 sent nothing after F1 placed elsewhere

- **What:** 2026-12-12 (m4-followups, item 10): with Z7 and Z8 added before F1, F1's footprint landed at another spot
  (it places at the view's centre, which those steps had moved). B1 then clicked a pad of it (the hit test said the
  footprint was under the pointer; the click selected another item, `22b9329e…`) and dragged 70 px: no edit was made
  at all, on Alice's copy either. Putting the views back before F1 made B1 pass again.
- **Repro:** in `app/test/layout.mjs`, zoom Alice's and Bob's views to the right of zone Z (12 mm across) before F1,
  then `scripts/layout-test.sh`: B1 times out waiting for Bob.
- **Why it matters:** a drag from a pad that silently does nothing is what a user would see too, if the geometry there
  is what stops it.

## The auth schema is behind the API key plugin's options

- **What:** `bun run auth:schema` now changes `apikey`'s column defaults (`rate_limit_time_window` 86400000 ->
  3600000, `rate_limit_max` 10 -> 5000): `server/src/auth.ts` configures the plugin's rate limit, and the committed
  `server/src/db/auth-schema.ts` predates it. B5's 5a migration (`20261211035500_agent_review`) left it out.
- **Repro:** `cd server && bun run auth:schema && git diff src/db/auth-schema.ts`; then `bunx drizzle-kit generate`
  rebuilds the `apikey` table to change the defaults.
- **Why it matters:** the next schema change through `auth:schema` picks it up unasked, rebuilding `apikey` in an
  unrelated migration. The plugin sets the values on each key, so nothing behaves differently meanwhile.

## History names an edit by the zone refill it carried

- **What:** 2026-12-12, pic_programmer with "Refill zones after edits" on (since a8344e6). Alex changed R20's value
  (a through-hole part on the bottom pour). The pour's refill joined the edit's version, and History listed that
  version as "zone" instead of the footprint edit. Comparing an earlier version with live then counted the pour as
  changed, and Zoom to changes framed the whole board.
- **Repro:** `app/test/site-shots.mjs` scene (c) without its `autofill(false)` around the R20 edit
  (`result.versions`, `result.compare`); or on the demo, change R20's value and look at History.
- **Why it matters:** the History entry hides what the person did, and a compare's zoom loses the actual change.

## Board Setup's two-browser test fails a different step each run

- **What:** 2026-12-16 (M11 c4 gate, sentinel tree `df2b7d74`, the same build twice): the first run failed B19 on
  WebGPU (`failedChecks: ["mask", "download"]`: Board Finish / Solder Mask/Paste values missing from Alice's page
  and the downloaded board) with Cairo 23/23; the rerun 8 minutes later stopped on Cairo after B9 (`locator.click:
  Timeout 30000ms exceeded` waiting for `#board-setup .dlg-actions .primary-btn` "Apply", which stayed disabled) with
  WebGPU 23/23.
- **Repro:** `bash scripts/board-setup-test.sh cairo webgpu` on sentinel, a few times (intermittent).
- **Why it matters:** a full-suite gate goes red for reasons unrelated to the change under test.

## The schematic collaboration test fails a different step each run on WebGPU, on a busy host

- **What:** 2026-12-21 (M12 b's gate, sentinel at a load of 15 to 25): `sch-collab.mjs` on WebGPU failed D7, then E2 and
  E7's Run ERC (no report in 60 s), then T2 and T9, and then passed 61/61. Cairo passed all four runs. D7 waits for the
  drawn view since; the others still read the page after a fixed 300 to 600 ms.
- **Repro:** `scripts/compare/m10-all.sh sch-collab` on sentinel a few times while something else builds.
- **Why it matters:** a gate can't tell this from a real break, and each red costs a rerun.

## Orange buttons, links, and the lighter avatars miss the contrast minimum

- **What:** 2026-12-21 (M12 c's screens review): white on `--accent` (`#c96428`), as in `.primary-btn` and the chosen
  segmented control, is 3.93:1, and `--accent` text on `--panel-elev` is 3.74:1; white initials on the `#f08c00` avatar
  are 2.6:1. WCAG AA asks for 4.5:1. `--accent-strong` (`#b4531c`) gives 5.01:1 with white.
- **Repro:** any page with a filled button; two people on a board until one gets the amber avatar.
- **Why it matters:** the main buttons and people's initials are hard to read for some.

## A focused text field has almost no outline

- **What:** 2026-12-21 (M12 c's screens review): `input:focus` in `app/src/style.css` takes the browser's outline away and
  draws a 14 % shadow, under the 3:1 that WCAG asks of a focus mark. Plain buttons, links, and `<summary>` have only the
  browser's own ring.
- **Repro:** tab through a dialog on any page.
- **Why it matters:** someone who works by keyboard can lose their place.

## Import Graphics leaves out an SVG's text in the browser

- **What:** 2026-12-16 (M11 c5b): KiCad's `qa/data/cli/basic_test/basic_test.svg` imports 3307 items in the native
  core and 2969 in the browser's importer module and the wasm CLI: the 338 polygons of its 76 `<text>` elements are
  missing. KiCad's nanosvg draws SVG text through Fontconfig, and the web build's stand-in
  (`web/stubs/fontconfig_stub.c`) matches no font. The import says so in its warnings ("The file's text was not
  imported. ...").
- **Repro:** `core-harness import-graphics basic_test.svg '{"scale":1,"layerMode":"current","layer":17}' out.txt`,
  native and `node core-harness.js` (wasm), on sentinel; count `(gr_poly` in each `out.txt`.
- **Why it matters:** a logo or label drawn as SVG text comes in without its text, where desktop KiCad draws it.

## Autorouters can run tracks over copper text

- **What:** text on a copper layer is not in the design an autorouter gets (KiCad's Specctra export), so tracks and vias
  can land on it.
- **Repro:** export the ESP-XB2 head test copy as a Specctra DSN: the "+" beside J2 is copper text on both sides of the
  board, and the design has nothing there.
- **Why it matters:** the routes have to be fixed by hand, and copper text can short two nets.
