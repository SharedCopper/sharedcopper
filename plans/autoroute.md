# Autoroute: router seam, Freerouting and SharedCopper Router

## Goal

Autorouting in SharedCopper behind a router seam. Backend #1: the stock Freerouting release, run on
the server as a separate headless process. Backend #2 (2026-12-22): SharedCopper Router, our own native
Rust router (its own project), the same way. Freerouting stays, and stays the default. Driver: the ESP-XB2 board generator needs headless autorouting; its current path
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
  (passes, reroute, no optimizer), is an error. A run that names no router gets the server's first, Freerouting where
  it is set up.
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

7. Backend #2, on branch `router-backend-2`: done, except what waits on the router and on Cameron (Open questions).

## Findings / gotchas

- **KiCad master (`119b3188ce`, 2026-12-11) exports zones as `(wire (polygon ...) (type protect))`**, no longer as
  `(plane ...)`, and a rule area with a hole as a keepout with a `(window ...)`. A Specctra router that takes the first
  for solid copper, or skips the second, routes nothing on a board covered by a GND zone. Not worked around here: a
  router should read what KiCad writes.
- KiCad's DSN has no copper text, so a router can run tracks over it (esp-xb2-head: J2's "+"). Freerouting also gets
  the `.kicad_pcb`. Logged in `ISSUES.md`.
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
- [ ] A server gets the program (Open questions)

## ESP-XB2 hand-off (read-only look at `tools/autoroute.py`, 2026-11-27)

Its flags map onto `scripts/autoroute/route.ts`: `board -o out` → same; `--passes` → `--passes`;
`--threads` → `--threads` (local) / server's `AUTOROUTE_THREADS`; `--timeout` → `--time-limit`;
`--jar/--java` → `--local --jar --java` (+ `--core`). Not carried over: `--improvement-threshold`,
`--ignore-net-classes` (use `--nets`), `--rules`, `--fr-arg`. The generator should call
`node scripts/autoroute/route.ts <board> -o <out> --server <SharedCopper URL>` (no Java or KiCad
needed there). Telling that thread is Cameron's call.

## Open questions

1. How does app.sharedcopper.com get SharedCopper Router's program? Recommended: mounted into the container on the host,
   with `SHAREDCOPPER_ROUTER` naming it. The image is public, so the program does not go in it.

## Things not to do

- No SWIG `pcbnew`. No modified Freerouting. No posting upstream (Freerouting, KiCad) without
  approval of the exact post. No new page/panel without asking. Effort ≤ high for subagents.
