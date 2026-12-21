# MCAD sync: two-way ECAD-MCAD collaboration with SolidWorks

## Goal

Two-way sync between a SharedCopper board and SolidWorks, like Altium 365's MCAD CoDesigner, **plus copper shapes
defined in SolidWorks** (user, 2026-12-08: "I want to be able to have copper shapes defined in solidworks too").
Either side proposes changes; the other side reviews them and accepts or rejects each one.

What syncs:

- Board outline, cutouts, and round holes (Edge.Cuts), thickness and stackup (read-only from MCAD for now).
- Component placement (move, rotate, flip) with each component's outline and 3D model.
- Drilled holes (pads and vias), read-only from MCAD.
- Copper: zones and copper regions are editable both ways (outline, layer, net); tracks, vias, and pads go to MCAD
  as geometry and are read-only there, as IDX's guidelines say (§6.8).
- Keepouts (KiCad rule areas): editable both ways.

## Environment

- Worktree `.claude/worktrees/mcad-sync`, branch `mcad-sync` (from master `495b463`).
- Builds and core tests on sentinel through `rbuild` (`docs/build/README.md`).
- SolidWorks runs only on Quasar: the add-in is built, run, and tested there (a T3 thread on Quasar).
- IDX 4.5 spec: free download, unchanged redistribution only
  (`https://www.prostep.org/fileadmin/prod-download/PSI5_IDXv4.5_release.zip`, linked from
  https://www.ecad-mcad.org/). Recommendations, Implementation Guidelines, 13 XSDs, `EDMDService.wsdl`, samples.

## Decisions already made (don't re-ask)

- Build it (user, 2026-12-08: "get started on implementing").
- Copper defined in SolidWorks syncs to the board (user, same message).
- IDX is the add-in's wire format (user, 2026-12-08: "I have no problem with IDX").
- SolidWorks versions: tested on Quasar's (2026) only. Older ones aren't tested or blocked; the add-in records enough
  to fix what breaks there, and sends it to us when the user approves (user, 2026-12-17: "i'm happy to not test old
  versions. can we include enough debug so if people try it on old versions and something breaks we have enough to fix
  it? maybe even report directly to our servers (with user approval)?"). Replaces "plus the previous year's"
  (2026-12-08).
- The MCAD review panel on the board page: yes, designed with Neon's help for UI/UX (user, 2026-12-08:
  "yes. get Neon's help for UI/UX design").
- Merge to master (user, 2026-12-08: "yes").
- Fix arcs lost in MCAD copper areas with holes (user, 2026-12-08: "can we fix this?").
- The bottom-side angle mapping must be checked with an asymmetric part in SolidWorks (user, 2026-12-08: "make
  sure we check this"): a required step of the add-in's tests, not optional.

## Design (Claude, 2026-12-08; not yet reviewed by the user)

Three layers, each with a seam:

1. **Board side, in the core** (`core-harness/src/mcad.{h,cpp}`, the autorouter's pattern): `McadExport` gives the
   board's mechanical and copper geometry as one neutral JSON model (KiCad coordinates, arcs kept, each item's
   KIID and fingerprint); `McadApply` takes changes (`place`, `outline`, `copper`, `keepout`, `remove`) and makes
   them one capturing commit: one op group, one undo step, nothing format-specific.
2. **Exchange, on the server** (`server/src/mcad/`): the format seam `McadFormat` (neutral model ↔ a tool's
   messages) with one real backend, **IDX 4.5** (EDMD): baselines (`SendInformation`), change proposals
   (`SendChanges`, `NewItem` + `PredecessorItem`), and accept/reject responses. The exchange state per board
   (what each MCAD peer last saw: item fingerprints by KIID, IDX identifiers and sequences) is metadata in the
   Db. MCAD proposals land as a plan the board's users review (accept/reject per change), then go in through
   `McadApply` as one group, as autoroute's results do. ECAD changes go out as IDX change proposals computed by
   diffing the model now against what the peer last accepted.
3. **SolidWorks add-in** (`mcad/solidworks/`, C#, .NET Framework 4.8 as SolidWorks requires, xCAD.NET): talks to
   the server over HTTPS (IDX messages), builds the board as a part (outline sketch extrude, cut extrudes, holes),
   copper as bodies per layer, components as an assembly with their STEP models, keepouts as surfaces; review
   panel in a task pane. The add-in also reads SolidWorks-drawn copper (a body or sketch region tagged with a
   layer and net) and sends it as IDX copper areas.

Why IDX on our own add-in's wire and not a private JSON protocol: it's the industry standard (ProSTEP), the spec
covers every object we sync including copper areas (`COPPER_AREA`, `LAYER_OTHERSIGNAL`), and it makes the server
speak to other IDX tools (NX, Creo, Cadence-side tools) and the add-in reusable. CircuitWorks reads IDX 3.0 only
and treats copper as import-only, so CircuitWorks alone can't do SolidWorks-drawn copper: the add-in is required.

## Plan / steps

1. [x] Core: `mcad.{h,cpp}`, CLI `core-harness mcad export|apply`, Embind `mcadExport|mcadApply`.
       `scripts/mcad/test.sh` passes on sentinel (2026-12-08): three KiCad demos, every op kind, three copies
       converge, native == wasm export.
2. [x] Server: `server/src/mcad/` (`format.ts` seam, `diff.ts`, `exchange.ts`, `api.ts`, IDX backend `idx.ts`
       with `idx-4.5` and `idx-3.0`), Db tables (migration `20261208222722_mcad_peers`), job-worker kinds.
       Tests pass: `server/test/mcad-idx-test.ts` (69: spec samples, round trips, bottom side, answers,
       determinism) and `server/test/mcad-test.ts` (18: baseline, pull, answers, a peer's proposal applied as
       one group, restart). Reference for the add-in: `docs/design/idx-reference.md`.
   Not yet: the HTTP API (`api.ts`) has no test of its own; no real IDX tool has read our files yet.
3. [x] Page: the MCAD panel (`docs/design/mcad-panel.md`, design approved): on master, built on branch `mcad-panel`
       (2026-12-08). Server: per-change deltas, KIIDs and box in the summary (`mcad/lines.ts`); merged review per peer
       with "superseded" answers; preview plans through `DocSession.planOps` (History's plan machinery); the ME's
       comment (IDX header Description); "mcad" notices to the board's pages; per-peer link codes (SHA-256 kept,
       migration `20261208235227_mcad_peer_tokens`). Page: `app/src/collab/mcad-panel.ts`, toolbar badge, board
       menu "Link MCAD tool…"; Apply is one group of the page's (it names the gid, `CollabSession.adopt` puts it on
       its undo stack). Tests on sentinel: `server/test/mcad-test.ts` 38 pass; `scripts/mcad/panel-test.sh` 22
       steps (now 24) pass (link code, IDX proposals over HTTP, merged card on two pages, stale skip, Preview, Apply 1 ·
       reject 1, the other page's notice, Ctrl+Z, Reject all, sync log, Unlink, phone width).
       Neon's review of the build: all 12 fixes and the copy applied (toolbar no longer collides at
       1280px; the test checks it).
4. [x] SolidWorks add-in (`mcad/solidworks/`, built on BlackHole while Quasar slept; README there):
       skeleton loads, pings and unloads in a hidden SolidWorks 2026 SP4.1; baseline import (board part,
       components, copper per layer and net, read-only copper, keepouts, holes); proposals pass the server's
       `readProposal` (12 checks) and the server's proposal applies (16 items); server link 10/10 against a
       stand-in using the server's IDX code. **Bottom-side check passes** at 0°, 30° and 90° against KiCad's
       STEP export (`mcad/solidworks/test/bottom-side/`).
       Left: the task pane on screen, a run against a real server, STEP models for components, SolidWorks
       2025, and in-place updates that keep mates.
       Installed 2026-12-13 (Release build of cb03425, `register.ps1`, load at startup): Quasar (Cameron,
       SolidWorks 2026 SP2.1) and BlackHole (ChrisTacklind, SolidWorks 2026 SP4.1); hidden smoke test passes on
       both. BlackHole still has a stale machine-wide COM class from the first Debug build (harmless; removing it
       needs an admin click there).
   - [x] BlackHole updated 2026-12-20 to 00b6bda: files match the build, loads at startup. The old build had
         load at startup off, and no board was ever linked there (no `links.xml`). Chris's own SolidWorks loaded
         it at 6:40 PM PST: pane started, no errors in the log or Windows events. That stands in for the hidden
         smoke test, which never got an idle window with SolidWorks closed; not run there: `Ping` and unload.
5. [x] Docs: deploy.md (API, "MCAD sync"), README, main.ts header.
6. [x] **Live sync** (user, 2026-12-14: "yes, build the live sync. mates are important."): changes cross in
       seconds, both ways, without pressing push or pull. Contract (both sides build to this):
   - **Server, `GET /mcad/<peer>/events`** (link code, or the page's access): server-sent events, `text/event-stream`.
     - `hello` `{seq, model, waiting}`: the board's seq, the seq of the peer's model, the peer's unanswered proposals.
     - `board` `{seq}`: the board changed; at most one a second (coalesced). The peer pulls (`204` = nothing it shows).
     - `answer` `{n, accepted, rejected}`: the peer's proposal `n` was answered (page or auto-apply).
     - `unlinked` `{}`: the peer was deleted; the stream ends and the add-in stops.
     - A `: ping` comment every 20 s (Cloudflare and proxies drop idle streams).
     On reconnect the add-in pulls once; no replay.
   - **Auto-apply what MCAD owns:** a peer's change to an item that peer created (a copper area or keepout drawn in
     SolidWorks) applies at once as one group, answered yes, and the page gets the usual notice. Anything else
     (placement, outline, an ECAD item's copper) waits for review as now. Per-peer switch, on by default, in the
     MCAD panel's peer row.
   - **Add-in** (Quasar thread): a "Live" switch in the task pane (on once linked); an SSE client that reconnects
     with backoff; on `board` it pulls and applies **in place when SolidWorks is idle** (no command, sketch or
     drag in progress), else shows "Board changed" with Apply. On save and on rebuild, wait 2 s for edits to settle,
     diff against the model, and send a proposal if anything changed.
   - **In place, keeping mates (the prerequisite):** each item keeps one identity (KIID ↔ feature, sketch entity,
     body, component) across updates; outline sketch entities are matched and edited, not deleted and redrawn;
     components move by their transform; only removed items are deleted. A component that mates hold in place
     doesn't move: its ECAD move is answered no, with the reason. Test in a hidden SolidWorks: an assembly mated to
     board edges, faces, holes and component faces keeps every mate (no mate errors) through an outline change, a
     component move, a hole move, and a copper change.
   - [x] Server events, auto-apply and the panel switch (noook, 2026-12-14): `mcad-test.ts` 53 pass (14 new: hello,
         events routed only with the code, board events at most once a second, auto-apply of the peer's own area and
         of a new one, a mixed proposal waits whole, switched off waits, the stream over HTTP through `unlinked`);
         `panel-test.sh` 26 pass (the event stream through the real server; the switch, on by default, off on both
         pages and stored). Ownership: `boards/<id>/mcad/<peer>/owned.json` (object keys the peer created). The switch
         reads "Auto-apply copper and keepouts created in SolidWorks" (Neon's review: a setting, not a button).
   - [x] Add-in in place + live ([Quasar thread](t3-thread://v2/35f7f37f-3b51-41f3-a593-17e73d49c301/mcp:d52adf56-b834-4e6b-841a-3c0f5d2e8287),
         2026-12-14, SolidWorks 2026 SP2.1, all in a hidden, muted SolidWorks):
     - In place, keeping mates: `Sync/SketchEdit.cs` matches each sketch loop to its new loop and moves its points;
       holes keep their own sketch entities in the holes cut (`Entry.Segments`); components move by transform; a
       component mates hold is answered no ("U2 is held in place by mates in SolidWorks (U2 locked)"), and its holes
       with it. `test/mates-test.ts` 16/16: seven mates (board side face, top face, front top edge, hole h1, U1's top
       face, U2 locked) kept through an outline change (10 of 10 sketch entities kept), U1's move, hole h1's move
       (1 of 1) and a zone change (9 of 9).
     - Live: `Net/EventStream.cs` (SSE, backoff 1 s doubling to 60 s, a minute's silence is a dead stream; stops on
       `unlinked`, 401, 403, 404), `Sync/LiveSync.cs` (pull on hello and board; apply when idle, else "Board
       changed" + Apply; answers taken on `answer`; a rebuild or save sends after 2 s of quiet, owned copper and
       keepouts as their own proposal), the task pane's Live switch (per link, on this computer). `test/live-test.ts`
       20/20 against `mock-server.ts`'s stream: hello pulls once, a board event applied and answered, held while busy
       until Apply, a move sent 3.7 s after its rebuild and its answer taken, a save with nothing changed sends nothing,
       copper + move as two proposals (the copper applied at once), reconnect after a drop pulls once, unlink stops
       and forgets the code. `link-test.ts` (the manual Send splits the same way) and `mates-test.ts` pass.
   - [x] Server follow-ups from the add-in's report (noook, 2026-12-14; `mcad-test.ts` 60 pass, 7 new):
     - A refused change is remembered (`boards/<id>/mcad/<peer>/refused.json`: key -> the change as refused) and left
       out of pulls while the board's object is as refused, so a live add-in isn't asked again at every board change.
       The board changing it again offers it again; so does `pull?again=1`.
     - A link code for an unlinked peer gets `410` ("this link was removed on SharedCopper: link the board again")
       instead of falling through to the board's access (401 private, 404 public). An `scp_` API key never counts.
     - Found while testing it: an answer to our proposal never accepted an object with the peer's identifier (a
       copper area or keepout the peer made): IDX answers are stubs (identifier + Accept), and `readAnswerIdx` mapped
       only our own identifiers to object keys, so the board's version of the peer's areas was re-offered on every
       pull. Answers now also carry acceptance by identifier (`Answer.byIdentifier`), matched against the identifier
       each object was offered under.
   - [x] Add-in: the Pull button sends `pull?again=1`; treat `410` as unlinked (forget the code, say so). (Quasar,
         2026-12-14, 53a04f3: a 410 on any call forgets the code; on `/events` it ends live sync like `unlinked`.
         The mock server remembers refusals and answers 410 after an unlink; mates-test 18, live-test 20, link-test
         10, all pass.)
   - [x] End to end on Quasar against app.sharedcopper.com (2026-12-14, 8:05–8:35 PM PST (04:05–04:35Z), server
         07dd12af, add-in 4ec34e2; `test/e2e-live.ts`, 22 checks, all pass). Test board "mcu-hil-carrier" (131
         footprints, 703 pads, 28 holes), linked by Cameron; J1 and J2 (100-pin connectors) as the moved parts.
         Covered: link and import; six mates (side, top, top edge, hole, component); pull; J2 moved in SolidWorks,
         reviewed and applied on the board, answer taken live; J1 moved on the board, applied live in place, every
         mate kept; a new copper area auto-applied; a mixed proposal (copper + a move) waited for review; with
         Auto-apply off a copper change waited; everything put back (J1, J2, the area deleted, Auto-apply on); the
         board's footprints and shapes as before; unlink stopped live sync and forgot the code. Left on the board:
         its history of these edits, each undone, and nothing else. The link Cameron made is gone (the unlink step).
         Two earlier runs were cut off by T3 restarts before their clean-up, each leaving the test's copper area (a
         4 mm F.Cu polygon): deleted by hand (board seq 5 and 11). Start it detached from the agent's shell.
7. [x] **Stretch: KiCad desktop as a peer: the seam** (user, 2026-12-14: "can we make this plugin work, or at least possibly
       work, with kicad directly (via a plugin there too)?"). The add-in's server link becomes a seam (`IEcadLink`)
       with SharedCopper as its one backend now; a KiCad plugin (IPC API, `kicad-python`, KiCad 10) runs a local
       companion that serves the same `/mcad/<peer>/…` calls on loopback, reusing `server/src/mcad/` and the core:
       it reads the open board over IPC and applies accepted changes as one IPC commit (one undo step in KiCad).
       **The plugin is deferred** (user, 2026-12-16: "defer the KiCad plugin. I just want our architecture to support
       it"). Now: only the seam.
   - [x] Add-in (Quasar, 2026-12-17): every server call goes through `IEcadLink` (`src/Ecad/IEcadLink.cs`: baseline,
         pull, answer, propose, messages, events, report settings and report, and whether the link is remembered and
         live), with `SharedCopperLink` its one backend. `EcadLinks` picks the backend from the link's address; URLs,
         link codes and HTTP are internal to `src/Ecad/`.
   - [x] Server (noook, 2026-12-16, b333a9d): `McadExchange` takes only interfaces, so a loopback companion could
         host it: `McadDocs` (open a board as a `McadDoc`: seq, name, snapshot, plan, apply as one group, changes
         since), `McadDb` (the peer, message and identifier rows), `BlobStore`, and `McadBoardSide` (the core's export
         and apply). The server passes `docHostDocs(host)`, `MetaDb`, its blobs and `jobs.mcad`. A KiCad companion
         would implement `McadDoc` over the IPC API (apply = one commit, one undo step), keep SQLite and a folder, run
         the core in process, and serve `mcadApi` on loopback. Comment at the top of `exchange.ts`.
8. [x] **Speed: a real board in SolidWorks as fast as Altium's** (user, 2026-12-16: "critical to get speed down. One
       body/part per component seems to work. maybe we have options to simplify areas of the board? But Altium can
       do it... we should be able to as well"). It was: 131 footprints, 703 pads took about 15 minutes to import (each pad
       its own sketch and extrude), and a 100-pin connector's move was 101 in-place edits (88 s).
       Targets on mcu-hil-carrier: import under 1 minute; a footprint move under 2 s; a board edit live under 5 s.
   - [x] Built (Quasar, 2026-12-17; `src/Sync/SwBoard.Copper.cs`). Seconds, in a hidden SolidWorks 2026 on Quasar,
         the add-in in process as from the pane (`test/bench.ts`, `SwHarness bench`). Synthetic: 131 footprints, 703
         pads, two 100-pin connectors. Real: mcu-hil-carrier, rebuilt from an assembly imported before.

         | | Synthetic, before | after | Real, after | Synthetic + 3000 tracks, after | Target |
         |---|---|---|---|---|---|
         | Import | 333 | 16.1 | 15.7 | 39.1 | 60 |
         | A 100-pin connector moved (101 changes) | 55.3 | 1.2 | 1.2 | 2.3 | 2 |
         | Board edit (a part and a zone's corner) | 22.5 | 2.0 | 1.0 | 4.5 | 5 |
         | One pad resized | 20.2 | 2.8 | 2.8 | 5.3 | 5 |

         "About 15 minutes" and 88 s were timed from another process, which is slower again (Findings). These leave out
         the network, and live sync's own wait before it pulls.
   - [x] Pads are in their component's part, so a footprint's move is one transform. Components of one package share
         the part until their pads differ; then one gets its own copy, its mates kept. The server already names each
         pad's component (`PIN_NUMBER=<ref>.<pad>`).
   - [x] The rest (tracks, vias, fills, pads without a component) is in one part, `<name>-copper.SLDPRT`, a flat sheet
         body per item. **Not one body per layer, as planned**: SolidWorks keeps no body made of separate pieces, and one
         sketch per layer failed at 431 pads. Sheets instead of solids: 703 go in in 1.3 s, against 23 s, they don't
         show up as interference, and a change replaces only its own.
   - [x] Copper areas and keepouts stay separate, editable sketches.
   - [x] **Copper to show** (None, Pads only, All), at import and per board; words reviewed by Neon.
   - [x] Boards imported by an earlier add-in: the next change redraws their pads, tracks and fills, once (32 s on
         mcu-hil-carrier, then 1.4 s a change), and the pane says so. Mates on that old copper break; all others hold
         (checked on the real assembly from 2026-12-14). The old state doesn't say whose pad is whose, so a component's
         pads join its part when the board next sends them.
   - [x] roundtrip, link-test, live-test, mates-test, report-test and the new `copper-test.ts` pass.
   - [x] The prod e2e again (Quasar, 2026-12-17 8:23–8:26 PM PST (04:23–04:26Z), server and add-in d9e5027;
         `test/e2e-live.ts`, 22 checks, all pass) on mcu-hil-carrier, linked by Cameron. The whole run took 3.5 minutes
         (34 minutes of import alone before). Live, through the harness from another process (slower than the pane):
         import 60 s from the link (the add-in's own steps 49 s, copper 33 s of it); J1's move from the board, event to
         applied in SolidWorks (101 changes), 3.6 s, and 3.7 s back, every mate kept; a new copper area from SolidWorks,
         drawn to applied on the board, 5.1 s (2 s of it the settle wait), and its deletion 5.4 s. Put back as before:
         J1, J2, the area deleted, Auto-apply on, the board's footprints, zones and shapes as they were; unlink
         removed the link.
9. [x] **Problem reports** (user, 2026-12-17, above; how: `mcad/solidworks/README.md` "Problem reports").
   - [x] Server: `GET|POST /mcad/<peer>/report` with the link code puts a report in the server's feedback (`feedback.ts`
         `peerReport`), read at `/admin/feedback` under the tool's name; 10 an hour per tool; a copy for the developers
         when the user asks, without naming who linked the tool. `server/test/feedback-test.ts` 11 pass.
   - [x] Add-in: steps, failures (with SolidWorks' own messages) and crashes (`Diagnostics.cs`), the report
         (`Report.cs`), the pane's form (`Ui/ReportForm.cs`; copy reviewed by Neon), a status that fails no longer
         leaves the pane at "Working…". `tools/report.ps1` for an add-in that doesn't load.
   - [x] `test/report-test.ts` without SolidWorks: all pass against the server's own route.
   - [x] `test/report-test.ts` with a baseline, in a hidden SolidWorks 2026: all pass; link-test, live-test and
         mates-test still pass. An edit in place that SolidWorks can't rebuild throws nothing (a zone crossing itself:
         error 72), so `SwBoard.Rebuild` now logs what What's Wrong lists in the board part.
   - [x] Reinstalled on Quasar (2026-12-17); `SwHarness smoke` loads it.
   - [x] `IEcadLink` (step 7) takes `ReportSettings` and `Report` too.

## Findings / gotchas

- IDX 4.5 (2020-09-01) is current; XSD namespace still `http://www.prostep.org/ecad-mcad/edmd/4.0/...`.
  Identifiers are SystemScope + Number + Version + Revision + Sequence; SystemScope is the creating system's and
  never changes; Sequence goes up on each change.
- IDX copper: `COPPER_AREA`, `COPPER_PAD`, `COPPER_TRACE`, `VIA`, `FILLED_VIA` shape types. Guidelines §6.8:
  copper areas are collaborative ("closed polyline-arcs with cutouts, like the board"); traces "non-modifiable in
  the MCAD system" by convention. A "copper baseline" may be sent apart from the design baseline (§3.1.2.1).
- No MCAD tool exports MCAD-drawn copper: CircuitWorks (IDX ≤ 3.0; in every SolidWorks edition from 2025) imports
  copper only; Altium CoDesigner's docs: "Copper regions cannot be defined in MCAD" (its protocol is not IDX).
- Altium's in-place update ("Smart Sketch Update") redraws only changed sketch segments, but an outline change
  regenerates every edge ID, so mates on edges can break: aim higher (match edges, keep their sketch entities).
- SolidWorks add-ins: .NET Framework 4.8 + COM; no official .NET 8 support found (2025-09 forum request
  unanswered). xCAD.NET (MIT) is maintained: 0.8.3 stable supports SolidWorks 2026. Interop DLLs from the
  install's `api\redist`. WebView2 in a task pane needs an explicit `userDataFolder` (default is beside the host
  exe, under Program Files).
- KiCad has no IDX yet: MR !2341 (draft, baseline import only, `pcbnew/idx/kidx/` schema layer, GPL), milestone
  11.0. JunctionEDA/junction (GPL-3.0) has IDX in TypeScript and Python without copper: study only.
- Core: `GetBoardPolygonOutlines(…, aAllowUseArcsInPolygons=true)` keeps arcs; walk chains as the STEP exporter
  does (`step_pcb_model.cpp`, `NextShape`/`IsArcStart`). Zone outlines hold corners only (`ClearArcs()`).
  `ZONE::SetOutline` takes a raw pointer and leaks the old one: assign `*zone->Outline()` instead.
- KiCad fractures a `PCB_SHAPE` polygon that has holes (`EDA_SHAPE::SetPolyShape` calls `Fracture()`: a board
  file's `gr_poly` holds one outline). Upstream `Fracture()` and `Unfracture()` work on bare vertices and drop
  arcs; KiCad patch 0102 puts them back (each stretch along a given arc's vertices gets that arc or a piece of it;
  `Unfracture()` joins the pieces a bridge cut), so `regionsOfFractured()` unfractures every set. Smoke: "region
  with a hole keeps its arcs", "ring cut by its bridge comes back as two half circles", both also through save and
  load. A piece too flat to stay an arc when read back (`SHAPE_LINE_CHAIN::Append`) stays corners, or the copies
  would diverge.
- Bottom-side footprints: KiCad mirrors a footprint's items about its local X axis and adds 180 degrees for a
  left-right flip (`FOOTPRINT::Flip`), so the IDX matrix is `R(theta) * diag(1,-1)` with KiCad's angle as is.
- A moved footprint's pads (copper) and holes change too: an ECAD move offers them all; MCAD may not edit them.
- Rotated footprints' `fp_rect` corners come back swapped through ops (ISSUES.md "Protobuf round trip"): the
  smoke compares with corners normalised.
- `node:sqlite` returns `max()` as a BigInt: wrap raw `sql` aggregates in `Number()`.
- `in_image` passes only listed env vars into the container: `in_image playwright env VAR=... node ...`.
- Undo for a group the server applies (MCAD Apply): the client's undo stack holds only its own groups, and a
  server group (clientId "server") arrives without capture. The page names the group id in the answer and
  `CollabSession.adopt(gid)` applies that group with capture when it arrives.
- Phone layout: the right dock is a 240px scrolling sheet; a dock section with `min-height: 0` and its own
  scrolling body shrinks to its heading there (the card measured 0 high). On phones the section is `flex: 0 0 auto`
  and the dock scrolls.
- A peer change's id in IDX is JSON with ":" in it: review keys `"<n>:<id>"` split at the first colon only.
- The add-in fetches the board's answers with `GET /mcad/<peer>/messages[/<n>]`, so its link code authorizes those
  too (with the code only; without it the GET is the page's, under the board's access).
- SolidWorks won't create an add-in registered from a folder with dots in its path (the T3 scratch path):
  `register.ps1` copies the build to `%LOCALAPPDATA%\SharedCopper\SolidWorks\addin` first. Per-user COM
  registration is enough; xCAD must not be the COM class's base (SolidWorks' own newer interop wins), and
  WebView2 types stay out of the add-in class's signatures.

- Redrawing a sketch whole (the add-in before step 6) breaks every mate on its edges: after the outline redraw,
  "A on the right side: error 48" (`swFeatureErrorMateBroken` = 48) on 4 of 7 mates, and the hole's peg lost its
  face. Moving the sketch points in place kept all 7.
- The board outline's corners are merged sketch points (11 points for 7 lines, an arc and a circle; 0 relations):
  setting one corner moves both of its segments.
- Moving an arc's points drags its neighbours (the solver translates attached lines): a loop that changes has every
  point set, arc centre and radius first, then the ends. The solver leaves ~1e-6 mm ("(100, -28.000001)~90"), so
  arcs compare by their midpoints, not their sweep in degrees. A track's 180° caps (unjoined) never settle in place
  ("in place gave … ~174.308"): such a body is redrawn, logged (read-only appearance bodies only so far).
- SolidWorks moves a Lock-mated component wherever it is told (`Transform2` or `IDragOperator`) and re-solves the
  Lock around the new place (U2 sent to (72, -55.5) landed at (73.02, -61.26); drag: `DragCorrected` true, no
  mate error). So "held by mates" is read first: fixed or fully constrained (`GetConstrainedStatus` 3) is held;
  under-constrained (2) is moved, solved and put back if it didn't land.
- `GetConstrainedStatus` is `swUnknownConstraint` (1) in an assembly just opened, until it is rebuilt (U1 with only a
  free lid mated to it was refused as held until the add-in rebuilt first).
- Persistent references aren't byte-for-byte the same in another session (every mate's reference "changed"
  across harness runs): compare them with `IModelDocExtension.IsSamePersistentID`.
- `ISketchSegment.GetID` is unique per segment type only (a line and an arc both "0,1"): keyed `type:id0:id1`.
- Opening a board (`SwBoard.Open`) activates its assembly. Following the active document from the task pane would
  bounce a person out of the board part's window, so the pane and live sync put the active document back after
  (`SwBoard.KeepActive`) and ignore the activations they cause.
- `ISldWorks.GetRunningCommandInfo` in a SolidWorks doing nothing gives no command ("idle check: idle" in
  live-test), so it's usable as the "a command is running" test; an open sketch is `SketchManager.ActiveSketch`.
- COM ignores per-user classes in an elevated process: from an elevated shell the smoke test said "LoadAddIn: 0,
  loaded=False" and `CreateInstance` of the add-in's CLSID "80040154 Class not registered", for the old build too,
  while the HKCU registration was complete. Started through `explorer.exe` (the desktop's token) it loads, pings
  and unloads (2026-12-14, the live sync build). `runas /trustlevel:0x20000` wasn't enough (same 80040154).
- Contract (fixed, 270c58c and 53a04f3): a peer deleted while the add-in wasn't listening got the page's 401 or
  404; now 410, which the add-in takes as unlinked.
- Contract (fixed, 270c58c and 53a04f3): a refused ECAD change came back in every pull, so a component held by
  mates was refused again on every `board` event. The server now leaves it out; the Pull button asks again.
- Fixed in step 8: a real board was slow to import: 131 footprints and 703 pads (each its own sketch and body) took 34
  minutes; about 15 with the tree and view paused (`SwBoard.Quiet`).
- Fixed in step 8 (still true of copper areas and keepouts, which are sketches): a footprint moved on the board is one change per pad too (a 100-pin connector: "101 accepted"). Each pad's
  in-place edit took 8.3 s, so live sync spent 14 minutes on one move: leaving a sketch with
  `InsertSketch(true)` rebuilds every feature after it (5.3 s on this part), `EditSketch` redrew the tree and
  view (0.7 s), and finding the feature walked the whole tree (0.4 s). Leaving with `InsertSketch(false)` (each
  apply rebuilds once at the end), pausing the tree and view, and finding features by name: 0.93 s a pad, 88 s for the connector's move. Turning the sketch's automatic solve off while
  setting points saved only 0.2 s more: not worth the solver risk.
- SolidWorks calls from another process, or from another thread of SolidWorks, are 20 to 200 times slower than on its
  own thread. Harness times say nothing about what a person waits; `SwHarness bench` has the add-in time itself on
  SolidWorks' thread (`AddIn.OnSolidWorksThread`).
- `ReplaceComponents2` with the part a component already shows fails ("You cannot replace a component with another of
  the same name"), and it renames the component after the new part; mates hold where the new part has the same faces
  (a saved copy does, a new package's part may not). A component's new package is therefore tried after its move: one
  that mates hold keeps its part and place.
- A copper area without a net reaches the board as a filled `PCB_SHAPE` on its layer, not a `ZONE`.
- With server 07dd12af, each copper area SolidWorks sent came back once as the board's change ("Applied the
  board's changes: 1 accepted" after every auto-applied send): the answer-by-identifier bug fixed in 3d77c38,
  not yet deployed then. Harmless (applied in place), 20 s each.
- Some of this test board's parts sit off its outline (R44 at 174.71, 184.43 on a 100–140 × 100–155 board), so
  a centroid of the parts isn't on the board.

- The add-in embeds one SolidWorks release's interfaces (`SwApiRedist`; on Quasar 2025's, 33.5.0.53). On an older
  SolidWorks a method its interface doesn't have yet is a call past the end of the vtable: an access violation that can
  take SolidWorks down, not an exception. Hence the crash file (`Diagnostics.Running`), and the interop's version in
  each report.
- `MultipartFormDataContent.Add(content, name, fileName)` with a quoted file name also writes `filename*` with the quotes
  encoded in it, which the server read as the name ("_sharedcopper-report.zip_"): set `ContentDisposition` by hand.

## Open questions

(none open; 1 and 2 answered above)

## Things not to do

- Don't let MCAD edit tracks, vias, or pads (IDX convention); don't create nets from MCAD (nets come from the
  schematic).
- Don't copy GPL IDX code from JunctionEDA or KiCad's MR; implement from the spec.
- Don't commit modified ProSTEP XSDs (licence: unchanged redistribution only).
- Don't enable Actions or deploy.
