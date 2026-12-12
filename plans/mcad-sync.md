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
- SolidWorks versions: Quasar's plus the previous year's; more as needed or opportunistically (user, 2026-12-08).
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
3. [~] Page: the MCAD panel (`docs/design/mcad-panel.md`, design approved): built on branch `mcad-panel`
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
4. [~] SolidWorks add-in on Quasar (branch `mcad-solidworks`, checkout `C:\Users\camer\git\SharedCopper` on
       Quasar; user, 2026-12-12: low priority). Design in "Step 4: the add-in" below.
   - [x] 4a. Skeleton: `mcad/solidworks/` solution, core library (IDX reader and writer, design model, diff, HTTP
         client, sync state), its tests against the server's own messages, and the server's reader on the add-in's
         proposals (`server/test/mcad-addin-test.ts`). 2026-12-12: core tests 19 pass (with the ProSTEP samples,
         including the SolidWorks one: C1 at 51.43°, U1 on the bottom); the server reads the add-in's proposal and
         answer as meant (16 pass).
   - [~] 4b. Server: an "api" peer reads its own messages (`GET /mcad/<peer>/messages[/<n>]` with its link code), to
         fetch the answers to its proposals. Done, typechecked; the panel test's new step ("the peer reads the
         answer with its link code") not yet run on sentinel.
   - [~] 4c. Add-in: connect (server URL, board, peer, link code), pull a baseline into a new assembly (board part,
         one part per package, placed), headless test harness on SolidWorks 2026 and 2025.
         - [x] Backend `SwBoard` (`ICadBoard`): build, read back, update and revert in place.
               `tests/SharedCopper.SolidWorks.Check` runs it against a real SolidWorks on a hidden desktop:
               2026-12-12 SolidWorks 2026 (34.2.1): 29 pass. SolidWorks 2025 (33.5) on Quasar isn't activated: it
               stops at "SOLIDWORKS Product Activation" (`swactwiz`), so it's untested (open question 1).
         - [ ] The add-in itself (xCAD): commands (link, get baseline, send changes, check answers, review
               SharedCopper's proposals), task pane, sync state in the assembly, link code under DPAPI.
   - [ ] 4d. Push placement and outline changes; take ECAD proposals (review, apply, answer).
   - [ ] 4e. Copper areas and keepouts both ways; read-only copper as one part per layer.
   - [ ] 4f. In-place updates that keep mates (outline sketch edited, not redrawn; components moved, not replaced).
   - [x] 4g. Bottom-side check with an asymmetric part at 0, 90 and 30 degrees (required, decision above). The
         check moves every component to 0, 90 and 30 degrees on each side and requires each corner of the
         (asymmetric, chamfered) package outline, placed by IDX's matrix, to be a corner of the body as SolidWorks
         places it (its own MathPoint × Transform2): passes on 2026.
   - [ ] 4h. A real round trip against app.sharedcopper.com with a test project.
5. [x] Docs: deploy.md (API, "MCAD sync"), README, main.ts header.

## Step 4: the add-in (Claude, 2026-12-12; not yet reviewed by the user)

- **Two projects and a seam.** `SharedCopper.Mcad` (netstandard2.0): IDX in and out, a neutral MCAD-side design
  model (IDX frame: mm, Y up, z = 0 the board's bottom face), the diff that turns the CAD's state into changes, the
  HTTP client, and the sync state. Nothing in it knows SolidWorks. `SharedCopper.SolidWorks` (net48, xCAD.NET): the
  `ICadBoard` seam's one backend, which builds the design into documents and reads it back, plus the commands and
  task pane. Another MCAD tool would be a second backend of the same seam.
- **Frame.** The board lies on the Top Plane: SolidWorks (X, Y, Z) = IDX (x, z, -y), a proper rotation, so a top
  view shows the board as SharedCopper does. A sketch on the Top Plane has sketch (x, y) = IDX (x, y).
- **Documents.** `<board>.SLDASM` holds `PCB.SLDPRT` (one Top Plane sketch, "Board outline": the outline,
  its cutouts and the drilled holes that aren't vias, extruded as "Board"), `Packages/<name>.SLDPRT`, one part per
  package (its STEP model when found: not yet; else its outline extruded to its height), `Copper.SLDPRT`
  (a feature per copper area: a sketch and a thin extrude at its layer's z), `Keepouts.SLDPRT` (a feature per
  keepout). Components are inserted fixed-free (no mates of ours) so the ME can drag or mate them.
- **Identity.** Each object's IDX key and tuple live in the sync state; the SolidWorks object (component,
  feature) is found by its persistent reference id, so renames and reorders keep the link. The sync state (server,
  board, peer, what the peer last accepted) is stored in the assembly (third-party storage); the link code is not:
  it goes in the user's profile, encrypted with DPAPI.
- **Reading back.** Placement from each component's transform (it must stay flat on a face: a tilt is refused
  in the add-in, not sent). The outline from the board body's top face (so fillets and cuts the ME adds count),
  minus the loops that are drilled holes. Copper areas and keepouts from their features' sketches.
- **Wire.** Proposals as the server writes them: one transaction per object, NewItem = the known tuple at
  Sequence+1 with PredecessorItem, full items, traditional hierarchy plus `geometryType`. New copper areas and
  keepouts get the add-in's own SystemScope (`SOLIDWORKS`) and a GUID Number.

## Findings / gotchas

- (add-in) SolidWorks sketches only on the active document: on a new document made invisible
  (`DocumentVisible(false, …)`) `InsertSketch` opens nothing ("no sketch opened"). `SwModel.Activate` makes each
  document active; `ActivateDoc3` error 2 is `swDocNeedsRebuildWarning`, a warning.
- (add-in) An edge's `GetCurveParams3` U range isn't in the curve's parameters: `ICurve.Evaluate2` at its middle
  gave a point 7.65 mm off the arc. `SwModel.MidPoint` takes the two points of the circle halfway between the
  ends and keeps the one `IEdge.GetClosestPointOn` puts on the edge.
- (add-in) Tests keep SolidWorks off the screen by running on a hidden desktop (`--hidden`, `HiddenDesktop.cs`):
  SolidWorks started by the check (xCAD `Hidden | Silent`) inherits it, whatever windows it would show.
  `Process.GetProcessById(...).ExitCode` throws for a process this one didn't start: wait on the
  `CreateProcess` handle.

- (add-in) The release's samples aren't well-formed namespaced XML: the layers sample declares `xmlns:3dpart` (a
  prefix may not start with a digit) and the copper samples use `xsi:` undeclared. The add-in's reader strips
  prefixes and declarations from tags before parsing (`IdxDocument.LocalNames`), as the server's parser ignores them.
- (add-in) .NET 10+ SDKs refuse VSTest for xUnit v3: `global.json` opts into Microsoft.Testing.Platform, and tests
  run with `dotnet test --project <dir>`.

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

## Open questions

(earlier 1 and 2 answered above)

1. SolidWorks 2025 on Quasar isn't activated, so the backend is tested on 2026 only. Recommendation: activate
   2025 (Help > Licenses > Activate) if the add-in should support it, else support 2026 and later and drop
   2025 from 4c.

## Things not to do

- Don't let MCAD edit tracks, vias, or pads (IDX convention); don't create nets from MCAD (nets come from the
  schematic).
- Don't copy GPL IDX code from JunctionEDA or KiCad's MR; implement from the spec.
- Don't commit modified ProSTEP XSDs (licence: unchanged redistribution only).
- Don't enable Actions or deploy.
