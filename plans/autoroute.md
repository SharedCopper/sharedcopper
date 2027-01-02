# Autoroute: router seam, Freerouting and SharedCopper Router

## Goal

Autorouting in SharedCopper behind a router seam. Backend #1: the stock Freerouting release, run on
the server as a separate headless process. Backend #2 (2026-12-22): SharedCopper Router, our own native
Rust router (its own project), the same way. Freerouting stays; SharedCopper Router is the default where a server has it (Cameron, 2026-12-30). Driver: the ESP-XB2 board generator needs headless autorouting; its current path
(`hardware/pcb/tools/autoroute.py`) uses SWIG `pcbnew`, which is forbidden.

Scope (from the brief):

1. Router interface in the core/server: board snapshot in, tracks and vias out, progress, cancel,
   options (passes, net selection, keep existing routes). Results land on the live board as one
   collaborator change everyone sees, undoable as a unit.
2. Backend #1: latest Freerouting 2.x, unmodified, in the server container on a current LTS JRE, as a
   separate headless process. GPL-3.0 as a separate process; SharedCopper stays AGPL-3.0.
3. Headless CLI path (like `scripts/exchange/`): route a `.kicad_pcb`, get the routed file back.
4. UI entry point in existing surfaces (toolbar action/menu + progress). New page or panel: ask first.

## Environment

- T3 worktree `autoroute-seam-b8ea8955f1fb61b5`, branch
  `autoroute-seam` (from master 9e99773).
- Builds and tests on sentinel via `rbuild`. Scratch outside rbuild trees:
  `sentinel:~/build/autoroute-scratch/` (test board copy, Freerouting jar, outputs).
- Oracle kicad-cli at the pin (4cf93977): `build/native/oracle-install` in sentinel tree `563fe3c3`
  (pristine source verified at the pin), run in `sharedcopper-native:e51e9dd4c67c`.
- Test board: `.cache/testboards/esp-xb2-head/` in the main checkout (git-ignored).
- Repo is private; `build.yml` runs on `ubuntu-latest` on push to master → paid CI. Ask before pushing.

## Decisions already made (don't re-ask)

- Router seam in SharedCopper; Freerouting jar as backend #1 (Cameron).
- SharedCopper Router as backend #2 over the same Specctra path (Cameron, 2026-12-22). `SHAREDCOPPER_ROUTER` names the
  program; unset, it is not offered. No fallback between routers: an unknown or missing one, or an option it lacks
  (passes, reroute, no optimizer), is an error. A run that names no router gets the server's first: SharedCopper Router
  where it is set up, else Freerouting (Cameron, 2026-12-30: "hell yeah!").
- SharedCopper Router is a separate, private project: its source is not published, and the public image does not have the
  program. This side is pushed once the router works on esp-xb2-head (Cameron, 2026-12-22). Its results stay out of this repo (`plans/private/autorouter/comparison.md`).
- Freerouting **v2.6.0** (latest, 2026-11-25), `freerouting-2.6.0.jar`, sha256
  `a2929fe37767a71d119f52ac99a1615a9aa2b0538742fa514ddafd72a7785729` (the release's checksum file
  lists only the CLI bundles; this is the hash of the downloaded release asset). Built by Temurin
  25.0.5 → run on **Temurin 25 JRE** (current LTS).
- CLI mode, not API-server mode: one process per job, cancel = kill the process, no listening port
  or auth surface, inputs/outputs are files in a per-job temp dir. Flags: `--gui.enabled=false
  --usage_and_diagnostic_data.disable_analytics=true --logging.file.enabled=false
  --user_data_path=<job dir>`.
- DSN export and SES import: KiCad's own `DSN::ExportBoardToSpecctraFile` /
  `DSN::ImportSpecctraSession` (free functions; the import takes a `COMMIT&`, so our op capture
  works), brought back into the headless core. No converter of our own.

- `POST /api/autoroute` needs no login, like the rest of the server's API, while the service is LAN
  only; one slot + a queue bounds CPU. Revisit when accounts arrive (Cameron, 2026-11-28).

## Design

Seam (server, `server/src/router/`): `Router` interface
`route(snapshot: {dsn, pro, pcb}, options, onProgress, signal) -> {ses, log, stats}`; backend
`FreeroutingRouter` spawns java, `SharedCopperRouter` (`sharedcopper.ts`) the native program, both through
`process.ts`. `Routers` holds what a server has and picks by the run's `router` option; a board's `welcome` and
`/health` (`autorouters`) list them, and the menu shows a choice only when there are two. The board side (DSN out, SES in → ops) is in the core and is
backend-independent: any router that speaks Specctra plugs in; a non-Specctra backend #2 would add
its own board-side conversion behind the same interface.

Flow on a live board (session job, like zone fill):
1. Snapshot at seq A → core exports DSN (options applied on the snapshot only: keep-existing locks
   the snapshot's tracks so they export as fixed; net selection maps unselected nets to an ignored
   net class).
2. Backend routes (progress messages broadcast, cancel by anyone? → by the requester).
3. SES imported onto a snapshot at the **current** seq B (cheap) → captured ops; removes limited to
   tracks/vias that existed at A (a collaborator's new tracks survive).
4. Ops go to the requesting client, which applies them as **its own group** (as History restore
   does: `applyHistory`), so everyone sees it and one Ctrl+Z undoes it. Stale → server re-imports
   onto the newer seq.

CLI: `scripts/autoroute/` — Node script, core in process (as `scripts/exchange/node-core.ts`),
same seam module, local `java`: `route.ts in.kicad_pcb -o out.kicad_pcb [--passes N] ...`.

## Metrics: does autorouting need a bigger machine?

The site routes on the machine it runs on (Cameron, 2026-12-27), and wants monitors and alerts that say whether a bigger
one would have helped (Cameron, same day). Using a bigger one stays parked (Cameron, 2026-12-10).

- **What is counted** (`server/src/metrics.ts`): every run, by either router, from the jobs queue or
  `POST /api/autoroute`; both go through `JobRunner.autoroute()`. Slots, runs waiting and running, the wait, the routing
  time by router and net bucket (1-50, 51-200, 201-500, 501+), how it ended, connections left, how long a cancelled run had
  waited or routed, and the router's peak memory (Linux). No board, user, org, or net names, in labels or logs.
- **How a run ended** (`outcome`: complete, left, failed, cancelled) is apart from `time_limit` (reached, not_reached).
  Neither router's result says why it stopped. Both start their clock after their process starts, so a process that ran at
  least as long as its limit reached it. A run still writing its result as the limit passes counts as reached too.
- **Where:** `METRICS_PORT`, its own listener, off unless set, never on the public port (`docs/deploy.md`, "Metrics").
- **Alerts,** over 7 days, and only from 10 runs up: more than 10% of a router's runs end at the time limit with
  connections left; 90th percentile of the wait over 1 minute, or of a router's routing time over 5 minutes. Also when the
  metrics stop arriving. SharedCopper Router's default limit is 5 minutes, so for it the routing-time alert is almost the
  same as "10% reach the limit"; Freerouting's is 15.
- **What an alert means:** a long wait says more slots (cores) help, whatever the router. The time limit and the routing
  time only say a run was slow here; the calibration says how much faster the bigger machine is.
- **Monitoring side** (scrape, dashboard, alert rules, push notifications): the private ops repo, live since
  2026-12-29 8:49 PM PST (2026-12-30 04:49Z).

**Calibration** (done 2026-12-30; a repeat needs Cameron's yes again, since it runs on the site's machine):

1. Three or four open benchmark boards, one per net bucket, already public. Never a user's board, on either machine.
2. Both machines run the same image and router builds, the same DSN files, `--threads`, and time limit: once with the
   site's own settings, once with a limit neither reaches, 3 runs each, one at a time, at a quiet hour, outside the site's
   queue so the runs stay out of its metrics.
3. Note for each: routing time, connections left, peak memory. The ratio of the medians, per bucket, is the speed-up.
4. Then "would have helped" is: the runs that reached the limit, or took over 5 minutes, times that ratio. The ratio with
   more threads on the bigger machine is a second number, since that is how it would be used.
5. Results go to `plans/private`.

## Plan / steps

1. Done: Specctra back into the headless core (patches 0073–0075), harness `AutorouteExportDsn` /
   `AutorouteImportSes` (`core-harness/src/autoroute.h`), CLI `core-harness dsn|ses`, embind
   `autorouteExportDsn|autorouteImportSes`. `scripts/autoroute/smoke.sh` passes natively.
2. Done: wasm build; smoke's wasm = native DSN check passes.
3. Server seam `server/src/router/` (router.ts, freerouting.ts, board-side.ts), session job, protocol,
   `POST /api/autoroute`; client `CollabSession.autoroute()`; UI `app/src/collab/autoroute.ts`
   (toolbar button beside DRC + Inspector health row). Done, e2e-tested.
4. Done: CLI `scripts/autoroute/route.ts` (`--server` or `--local`).
5. Done: Dockerfile: Temurin 25 JRE + pinned jar (`freerouting.lock`); env FREEROUTING_JAR, JAVA.
6. Done (2026-11-27): image built on sentinel; scripts/autoroute/image-check.sh routes esp-xb2-head through the container (492 added, 76 unconnected at 2 passes); deploy-test.sh passed. Tests: server job + browser e2e (two clients, progress, apply, undo, cancel), CLI on esp-xb2-head;
   docs (README, deploy.md), ESP-XB2 hand-off notes.

8. Board rules (current; Cameron, 2026-12-23 and 2026-12-25: yes): SharedCopper Router gets what a DSN leaves out. The
   core's export option `rules` (`core-harness/src/autoroute_rules.{h,cpp}`) reads them as KiCad's DRC engine does;
   `sharedcopper.ts` writes them as the router's `--constraints` file and `--min-via`. See "Board rules" below.
7. Backend #2, on branch `router-backend-2`: done, except what waits on the router and on Cameron (Open questions).

## Board rules

- Sent: differential pairs (KiCad's P/N and +/- names, sized as the interactive router does), length and skew rules,
  the smallest via diameter, each zone's clearance and minimum width, and rule areas without fills (footprints' too).
- Sent since 2026-12-30, for `build-6de937f` and later: Board Setup's limits (edge, hole, hole to hole, smallest via,
  spokes), rule areas and keepouts in place of the design's own, drawn copper, solder mask openings, pads' own clearances,
  joints, and shapes, zones' priorities and joints, custom rules' clearances, widths, and bans, barcodes, and layer depths.
- KiCad's engine answers for a track or a via of each net, inside and outside the areas the rules name
  (`autoroute_custom.cpp`): no parser of rule conditions here. Nets that no rule tells apart are asked about once.
- **Broken custom rules stop a run on either router**, naming the rule (Cameron, 2026-12-30: "for real use, throw an error
  normally. you can offer a flag or option to turn it into a warning"). The option is `skipBrokenRules`: a choice in the
  menu that is there only when the rules are broken and is not remembered, and `--skip-broken-rules`.
- The distance from a barcode is a design rule (Cameron, 2026-12-30: "this should be a design rule that can be
  customized"): KiCad's 1 mm, unless a custom `physical_clearance` rule with `A.Type == 'Barcode'` says otherwise.
- Rules it does not keep to (creepage, track angles, and the like) are warnings with the result, for everyone to see.
- KiCad's DRC of the routed demos, before and after: in the private results.
- The router refuses a name, layer, or zone that the design does not have, so only those are sent (a net without pins
  is not in KiCad's DSN network).
- Not sent, and the result's warnings say so: rules given as delays, skew without a maximum, skew between nets with
  different pad-to-die lengths, and rules that match no net's tracks (from-to paths, net chains).
- The engine reads the rules file with an empty line after each line, so its error lines are halved to get the file's.
- Stripping a board's tracks for a test leaves its teardrops (zones), which look like copper that joins: strip them too.
- **A server's router program must know every key of the file**: it refuses one it does not know. This version needs
  `build-fcfd043` or later (`hole` in a pad's `spokes`), so that pin goes to the ops repo first.
- A zone whose outline crosses itself is not in KiCad's DSN, so its settings are not sent. Its net is routed with tracks.

## Pin swaps

Goal: the schematic says ahead of time which pins may trade nets, SharedCopper Router picks the arrangement, and the board
and the schematic end up agreeing.

Decisions (Cameron, 2026-12-28: "sure" to the field, "yes" to building this side):

- The tag is an ordinary symbol field, `Swap`: `AA4 AB4; Y2 AC2` (groups by `;`, pin numbers by spaces), or `units`. No
  tokens of our own in KiCad's files (Cameron: extensions are backwards compatible or clearly marked).
- A tag is the advance yes: tagged swaps happen without asking, nothing else is ever swapped, and a wrong tag stops the
  run with an error.
- Freerouting gets none. No new panel or page.
- A chip with a pin plan (`plans/pin-planner.md`, step 4): its signals marked May Move go to the router as uses (`pins`
  in its constraints), each with the pins that can do the job. A `Swap` field on such a chip is limited to the same.

How it works:

- `core-harness/src/swap_tags.{h,cpp}` is the one place a tag is parsed. `sch_swap` turns tags into swaps by pad number
  and makes the schematic follow, `autoroute_swap` does the board's half (what the export offers, what the session's
  `was_is` moved), `project_swap` the two together.
- The page that starts a run asks its own core for the swaps and sends them as `AutorouteOptions.swaps`. The routes come
  back with `swapped`; the page puts them on the board, has the schematic follow (`project.v1.FollowSwaps`), and commits
  a group on each document. Any failure takes the board's half back.
- A swap with `uses` (`AutorouteSwap.uses`, from `app/src/collab/swapped-plans.ts`) travels the same way. The server
  sends it as `pins` instead of `swaps`, and `was_is` brings it back alike. KiCad's DSN has a net of its own on each
  unconnected pad (`unconnected-(…)`), which the router would take as not free: the export leaves those out.
- The two groups are a pair (`CollabSession.pairs`): undo and redo do both or refuse, and if the server refuses one half
  the other is taken back.
- A pin takes the place on the symbol of the pin whose net it got; a unit takes the other's letter. Wires and labels stay.
- KiCad names a net without a label after one of its pins, so such nets get new names, on the board too. The netlists
  before and after must pair up net by net, or the swap is refused.

Findings:

- KiCad's own Update Schematic from PCB cannot do this: it swaps only two pins that trade with each other (not three in a
  ring), needs eeschema's "allow unconstrained pin swaps", and otherwise changes labels.
- KiCad's session reader refuses a whole quoted pin in `was_is` (`"P3-2"`; it wants `"P3"-"2"`), so the list is taken out
  before KiCad reads the session, and read by `autoroute_swap`.
- A sheet keeps its own cached copy of a library symbol. Another page's copy of the schematic kept its cached one when a
  symbol came with moved pins, so the swap did not show there: `sch_collab.cpp`'s `samePinPlaces()` compares them.
- The property "Unit" sets the unit on the sheet its copy of the schematic shows, so a change of unit never travels as
  properties only (`complete`).
- A footprint also names its symbol's path and units. Both follow a unit swap, or Update PCB would still want changes.
- Left out, with a note in the Inspector: parts on sheets used more than once or shared with another project, and parts
  whose nets differ between board and schematic.

Tests: `scripts/project-sync/smoke.sh` with `STEPS=scripts/project-sync/swap` (the core), `server/test/router-test.ts`
(the options and the router's file), `scripts/pin-swap-test.sh` (two pages, with a stand-in router, and with the real one).

## Findings / gotchas

- **KiCad master (`119b3188ce`, 2026-12-11) exports zones as `(wire (polygon ...) (type protect))`**, no longer as
  `(plane ...)`, and a rule area with a hole as a keepout with a `(window ...)`. A Specctra router that takes the first
  for solid copper, or skips the second, routes nothing on a board covered by a GND zone. Not worked around here: a
  router should read what KiCad writes.
- KiCad's DSN has no copper text, so a router can run tracks over it (esp-xb2-head: J2's "+"). SharedCopper Router gets
  it as `copper`; Freerouting gets the `.kicad_pcb`.
- A DSN has only the classes' track widths, not the board's minimum: the export gives it beside the design
  (`minTrackWidth`), and SharedCopper Router gets it as `--min-width`.
- Freerouting on esp-xb2-head, 2026-12-22 (300 s limit, 8 threads, loaded host): unconnected 107 → 20, 72 vias, DRC
  violations 92 → 97 (+5 `starved_thermal`), 307 s. `scripts/autoroute/compare.sh` runs both routers and the DRC.

- Pinned KiCad master already has `kicad-cli pcb export specctra` (job `JobExportSpecctraDsn`) and
  an IPC `ImportSpecctraSession` handler. kicad-cli 10 has neither. So the oracle can check our DSN.
- Oracle DSN's first line embeds the output path: `(pcb "/home/.../head.dsn"`. Ours must not leak
  server paths: write to a path named after the board stem.
- `specctra_export.cpp` / `specctra_import.cpp` define `PCB_EDIT_FRAME::ExportSpecctraFile` /
  `ImportSpecctraSession` beside the free functions; those member wrappers must stay out of the
  core.
- FromSESSION removes every unlocked track and deletes all markers, then adds SES wires/vias.
- Freerouting under `docker --network none` logs log4j `UnknownHostException` for the hostname
  (harmless; the server container has a resolvable hostname).
- esp-xb2-head, 50 passes, sentinel: ~20–30 s per pass, stuck around 20–27 unrouted, 12 violations
  after 19 passes (board quality, not the pipeline).

- DSN export = `kicad-cli pcb export specctra` byte for byte (native) on esp-xb2-head, video,
  pic_programmer, kit-dev-coldfire-xilinx_5213, interf_u (smoke.sh, 2026-11-27).
- Round trip (routed demo → DSN → Freerouting 1 pass → import): video kept 8737 of 8740 tracks/vias;
  the 3 "gone" are 10–50 nm stub segments Freerouting drops. pic_programmer kept 376/376. No
  footprint moved (routes-only import, 0074). Additions = connections Freerouting routes itself.
- KiCad master writes footprint placement as `(transform (translate x y) ...)`, not `(at ...)`:
  compare boards only after both went through the same save.
- KiCad's DSN carries only net-class clearances; KiCad's DRC floors them at the board's minimum
  clearance (esp-xb2-head: class 0.10 mm, board 0.15 mm). Freerouting reads min track width from
  `.kicad_pro` but not min clearance → 126 clearance violations after routing. Export option
  `boardMinimums` (floors class clearance/width at Board Setup minimums for the router) → 2
  (pre-existing). The server/CLI always pass it; plain export stays oracle-equal.
- KiCad's export writes unlocked tracks as `protect` (router keeps them), locked as `fix` (omitted
  from the session): existing routes are kept either way; `keepExisting` makes them all `fix`.
- esp-xb2-head, 3 passes, 5 min cap: 488 tracks/vias added, unconnected 107 → 20 (DRC with refill),
  +5 starved_thermal. Freerouting peaks ~3.6 GB heap on it with the optimizer.
- The import does `DeleteMARKERs()` outside the commit: markers are detached and put back around it.
- Heredocs here mangle backslashes in Python string literals (
 became a newline): use Edit.

## Progress checklist

- [x] Freerouting v2.6.0 jar runs headless on Temurin 25 on an oracle DSN of esp-xb2-head
- [x] Specctra in core (native)
- [x] Specctra in core (wasm): DSN wasm = native on all 5 boards
- [x] DSN equal to oracle
- [x] SES round-trip
- [x] Server seam + backend
- [x] Session job + client apply + undo (scripts/autoroute-test.sh: 20/20, 2026-11-27)
- [x] CLI (--server and --local route esp-xb2-head)
- [x] UI (toolbar button + menu, Inspector row; tested through Playwright)
- [x] Docker image (built, image-check + deploy-test pass)
- [x] Tests, docs
- [x] Pushed to master 17770c4 (Cameron OK'd, 2026-11-27); CI run 46106450394 success 2026-11-27 9:12 PM PST (05:12Z), image ghcr.io/cinderblock/sharedcopper:17770c4…
- [x] Deploy: Renovate moved the ops pin (ops afb7986, 2026-11-28 2:12 PM PST); prod at 7e95adb,
  `/healthz` names Freerouting 2.6.0; esp-xb2-head through `POST /api/autoroute` (2 passes) 492
  added, 76 unconnected, as image-check
- [ ] Route esp-xb2-prog once it is placed
- [x] Backend #2: server, protocol, API, CLI, menu (2026-12-22; `server/test/router-test.ts`,
  `SHAREDCOPPER_ROUTER=... scripts/autoroute-test.sh`)
- [x] Both routers on esp-xb2-head through KiCad's export, import, and DRC (private results)
- [x] The router problems in the private results fixed (its own thread), compared again: works (2026-12-23)
- [x] Push this side (Cameron, 2026-12-22: "push when you think it's working")
- [x] app.sharedcopper.com gets the program: mounted on the host, not in the public image (Cameron, 2026-12-23: yes).
  Live 2026-12-28 8:35 PM PST (04:35Z): `/health` lists both routers
- [x] Autoroute metrics in the server (2026-12-27; `server/test/metrics-test.ts`, `jobs-test.ts` J10, `router-test.ts` S11
  to S13, `scripts/autoroute-test.sh`)
- [x] Scrape, dashboard, and alerts (Cameron, 2026-12-28: yes to the push). Live 2026-12-29 8:49 PM PST (04:49Z):
  Prometheus reads the metrics, all four alert rules evaluate and are quiet, the first heartbeat was accepted, and
  Grafana loaded the dashboard. No run has been counted yet
- [x] Calibration on both machines (Cameron, 2026-12-29: yes; run that night). Results and scripts:
  `plans/private/autorouter/calibration/`
- [x] Board rules (2026-12-28; `server/test/router-rules-test.ts`, the wasm core and the real router)
- [x] Pin swaps (2026-12-28; `scripts/pin-swap-test.sh`, both routers)
- [x] A router release that knows both, and its pin in ops (Cameron, 2026-12-28: yes): `build-5e2a921`
- [x] `build-6de937f` released and pinned in ops (Cameron, 2026-12-30: yes)
- [x] `build-c66d4a6` released and pinned in ops in place of `build-6de937f`, 2026-12-30 10:06 PM PST (2026-12-31 06:06Z).
  `52b9ceb` was never released: it refused designs whose thermal spokes are 2147 mm wide, which means as wide as the pad
- [x] The pinned router (`build-587417c`) and this version live, checked 2026-12-31 4:45 PM PST (2027-01-01 00:45Z): the
  program's sha256 in the running container is the pin's, and `/health` lists both routers at `fb3dc6aa`, which has `d7145877`
- [x] `build-fcfd043`: a pad's round hole sent where it reaches beyond the copper, no least number of spokes where the project
  ignores starved pads, and boards with a zone that crosses itself route, which two of the large public boards did not
  (`server/test/router-rules-test.ts` C47 to C51)
- [x] `build-fcfd043` live 2026-12-31 8:46 PM PST (2027-01-01 04:46Z)
- [x] A routed via keeps the router's hole where its net's class has another than Default: KiCad's session import leaves
  such a drill out (`server/test/router-rules-test.ts` C52). That was every `annular_width` and hole clearance error on
  the Pico 2 board and trashpandapaws
- [x] `scripts/pin-swap-test.sh` mixes the pins up before SharedCopper Router's run: `1442f0e` routes the demo as designed,
  without a via, and so had no reason to swap
- [x] `build-1442f0e` live 2026-12-31 9:32 PM PST (2027-01-01 05:32Z)
- [x] Pads that share a name each send what is their own (`81@1`, as KiCad's design numbers them), no longer only the
  first's (`server/test/router-rules-test.ts` C53 to C56). That was every `clearance` error on the Pico 2 board: 5, 5, and
  6 before, none in three runs after, with `build-1442f0e`. `interf_u` has no errors either, and nothing missing
- [ ] Next router release: `afb5d06` or later (a clearance error beside an `insideArea` rule area)
- [x] Holes and edges near pads as far as a track can end in the pad, arcs within 0.004 mm, and no pours over barcodes
  of copper: from router commit `52b9ceb` on, pours go where a rule area only forbids tracks and vias, so what they may not
  fill has to be in `no_pour` (`server/test/router-rules-test.ts` C30 to C32)
- [x] `build-587417c` released and pinned in ops in place of `build-c66d4a6`, 2026-12-31 (Cameron's standing yes, 2026-12-30);
  `b5f8a17` was never released
- [x] What `b5f8a17` and later can take, sent: the board's least clearance, nets with their own distance from the edge (slots and
  cutouts too), gaps between a track and a via alone, pairs' sizes per layer with a custom clearance between the two as
  the least gap, copper text letter by letter, and 0.1 mm from a via's hole to a pad of its own net that it is beside.
  An arc of the board's edge is sent wherever the design's pieces are more than 0.5 um from it, and the pieces of a drawn
  arc cover all of its copper (`server/test/router-rules-test.ts` C38 to C46)
- [x] Lines in the solder mask around a pad are for its net, not for none, which left the pad without a way out; a pad's own
  spokes are sent no wider than it is; and limits that a project leaves out are KiCad's own, as its engine reads the
  project (`server/test/router-rules-test.ts` C33 to C37)
- [x] More constraints, broken rules as errors, and warnings (2026-12-30; `server/test/router-rules-test.ts` C1 to C29,
  `server/test/router-test.ts` S11 to S16, `scripts/autoroute-test.sh` step 7)

## ESP-XB2 hand-off (read-only look at `tools/autoroute.py`, 2026-11-27)

Its flags map onto `scripts/autoroute/route.ts`: `board -o out` → same; `--passes` → `--passes`;
`--threads` → `--threads` (local) / server's `AUTOROUTE_THREADS`; `--timeout` → `--time-limit`;
`--jar/--java` → `--local --jar --java` (+ `--core`). Not carried over: `--improvement-threshold`,
`--ignore-net-classes` (use `--nets`), `--rules`, `--fr-arg`. The generator should call
`node scripts/autoroute/route.ts <board> -o <out> --server <SharedCopper URL>` (no Java or KiCad
needed there). Telling that thread is Cameron's call.

## Open questions

None. Using a bigger machine stays parked until an alert says the site needs one.

## A new SharedCopper Router version on the live site

Better versions can always ship (Cameron, 2026-12-30: "yes. you can always ship if you've got improvements"): that covers
the release and its pin in ops, nothing else there. The release's token is a secret of the ops repo (reads that one repo
only, expires 2027-12-28).

1. The build passes `scripts/pin-swap-test.sh`, `scripts/autoroute-test.sh`, and `router-rules-test.ts`; then the release.
2. The ops change: the release's `tag` and `sha256`. Never go back to `build-d04fba6`: it rejects the board rules.

## Things not to do

- No SWIG `pcbnew`. No modified Freerouting. No posting upstream (Freerouting, KiCad) without
  approval of the exact post. No new page/panel without asking. Effort ≤ high for subagents.
