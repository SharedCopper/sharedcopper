# M4 follow-ups

## Goal

Work through `plans/prototype.md` M4 item 5 (the M4 follow-ups), ordered by value to a user laying out a board, one
at a time, each tested and committed on its own. Low priority (Cameron, 2026-12-12: "all sound reasonable. these can
be low priority").

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\SharedCopper\m4-followups-8de8f51073f2eed4`, branch `m4-followups`.
- Sentinel tree `~/build/SharedCopper-9a6ba827` (rbuild). `.cache/testboards` and `.cache/downloads` seeded from
  `…-603bc109`. Wasm core: `bash scripts/core-image.sh` (Docker cache: only core-harness rebuilds; a KiCad patch
  rebuilds KiCad's library stage).
- Tests: `scripts/layout-test.sh` (two browsers; `RENDERER=webgpu`), core smokes `scripts/{router,zones,basics}/smoke.sh`.

## Decisions already made (don't re-ask)

- Skip "deploy: the LAN instance": the sentinel instance is being retired (`plans/retire-sentinel-instance.md`);
  app.sharedcopper.com is the only instance.
- Push `master` and deploy without asking (project CLAUDE.md); rebase onto `origin/master` before each push, never
  force-push.

- KiCad patches: edit on branch `m4-web` of `upstream/kicad` (pin `4cf93977` + `patches/kicad/*` applied; the
  worktree's own `HEAD` there was upstream master, not the series), export with the format-patch line of
  `scripts/export-kicad-patches.sh` against `m4-web` (the script hard-codes branch `web`, checked out in the main
  checkout and stale).
- Auto refill (Claude, 2026-12-12): on by default, a per-browser toggle in the Copper Zones card (pcbnew's
  "Automatically refill zones" is off by default there; stale fills are the M4 finding that made this an item). The
  editing client fills the zones its edit touched (pcbnew's `BOARD_COMMIT::propagateDamage` rule) and sends the fills
  in the same op group, so one undo takes back both and remote clients don't fill.

## Order (by value to someone laying out a board)

Audit 2026-12-12: change footprint is done (context menu, inspector); the router on WebGPU is done in practice
(layout test green on WebGPU 2026-11-24, `prototype.md` bug fixes) and only lacks a line in `m4-results.md`.

1. [x] Automatic refill after edits that touch pours: every local edit, one op group, toggle in Copper Zones.
       Zones smoke, layout test (Z6 new; all green, KiCad 10.0.8 round trip), autoroute test (its group carries
       the refilled zone; undo byte for byte) on sentinel 2026-12-12.
2. [x] Differential pairs (PNS diff pair mode, key 6, width/gap from the net class / board setup). Router smoke
       (one pair pad to pad), layout test R8 on Cairo and WebGPU, sentinel 2026-12-12.
3. [x] D (drag with the router, footprints included: `DM_COMPONENT`) and M (move) keys. Router smoke (footprint drag:
       Esc, drop with tracks following; tracks by kiid), layout test B1k, sentinel 2026-12-12.
4. [x] Rotation angle setting: pcbnew's is a user preference (`PCBNEW_SETTINGS::m_RotationAngle`, Editing Options), so
       per browser (localStorage), chips 90/45/15/5/1° under Left drag; R / Shift+R, menus, inspector, placement.
       Layout test B2r, sentinel 2026-12-12.
5. [x] Paste follows the pointer until the click (Ctrl+V and Ctrl+D, as pcbnew's paste + move in one commit): the core
       holds the paste's ops in the drag (`EditPasteDrag`), the drop merges the move in (one add per item), Esc
       removes the copy and nothing is sent. Basics smoke, layout test B4, sentinel 2026-12-12.
6. [x] Auto-pan while routing and dragging near the canvas edge: tools say when an interactive edit runs
       (`ToolHandler.autoPan()`: route, move/router drag/box/point drag, zone and shape drawing, placement); the view
       pans while the pointer is in the edge margin and replays the pointer to the tool each frame
       (`WX_VIEW_CONTROLS::handleAutoPanning`). The pointer is tracked on the host, not the canvas: a pan's
       CSS transform moves the canvas out from under an edge pointer until its frame lands (pointerleave after one
       step). Layout test B1p, sentinel 2026-12-12.
7. [x] Continue from end of track (pcbnew's Route From Other End, Ctrl+E), with Attempt Finish (F) beside it (the
       router's `ContinueFromEnd` / `Finish`; what route selected, item 8, runs per connection). Both in the
       routing context menu. The route's commits merge into one op group as before. Router smoke step 9, layout
       test R9, sentinel 2026-12-12.
8. [x] Route selected: pcbnew's Route Selected (Shift+X), From Other End (Shift+E), and Attempt Finish Selected
       (Shift+F). The core runs the sequence (`RouteSelected` / `Next` / `Skip`, ROUTER_TOOL::RouteSelected's
       anchors read again each step, visited ones remembered); attempt-finish routes in a row come back as one op
       group before a route the user takes (pcbnew's undo grouping), Esc ends it, Cancel Current Item skips. Router
       smoke step 10, layout test R10, sentinel 2026-12-12.
9. [x] Multi-layer zones: the zone panel's Layer select became layer chips (one or more on, the last can't go), for new
       zones and the selected one; the zone banner shows all its layers (item info's `layers`). Layout test Z1m,
       sentinel 2026-12-12.
10. [x] Zone cutouts and rule areas: Shift+C on a selected zone (and its context menu) draws cutouts
        (`ZONE_CREATE_HELPER::performZoneCutout`, except the first piece keeps the zone's KIID: a modify, not pcbnew's
        remove + add of a copy with the same KIID); Ctrl+Shift+K draws rule areas, with the zone panel's Kind and Keep
        out chips (settings `ruleArea`, `keepout`). Entering the zone tool clears the selection (pcbnew's DrawZone).
        Zones smoke steps 7 and 8, layout tests Z7 and Z8, sentinel 2026-12-12.
11. [x] Project libraries in the footprint chooser and Change Footprint: the core's `projectFootprintCatalog` (the
        project's fp-lib-table, read again on each open) lists them first, marked "project"; a project library hides the
        official one of its nickname; preview and placement use the project table first (`cvpcbLibraryDir`), exchange
        already did. The `${KIPRJMOD}` entry was fixed by 52f4f43. Needs the project's schematic open (a project page
        always opens it). project-libs smoke (six demos, catalog and preview) and project-sync test U9, sentinel
        2026-12-12.
12. [ ] Length tuning (single, diff pair, skew): tuning patterns are `PCB_GENERATOR`s, which aren't collaboration ops
    yet (ISSUES.md "Groups and generators"): that comes first. In two commits:
    - [x] 12a groups and generators as ops: `collabApply` creates them (generators by type, as the API), sets their
      members after the op group's other items are staged (members added by the same group are found in the commit),
      never regenerates (what a generator made arrives as its own ops); a freed group's members are unlinked; Delete
      takes a group's contents and a generator's members (pcbnew's DeleteItems). A modify's property probe skips them
      (a copy shares the live members, and a generator's Net and Width setters rewrote every member's net). KiCad
      patch 0108: a tuning pattern's base lines, every target (64-bit) and last regeneration through the API.
      `scripts/collab/groups-smoke.sh` 22 of 22, router, zones and basics smokes green, sentinel 2026-12-12.
    - [ ] 12b the tuning tools (pcbnew's Tune Length / Diff Pair Length / Skew, GENERATOR_TOOL) in the router.
13. [x] Router on WebGPU: `RENDERER=webgpu scripts/layout-test.sh` 2026-12-12, R1–R8 green (B3 the known
    flake), recorded in `m4-results.md`.

## Findings / gotchas

- A cloned PCB_GROUP / PCB_GENERATOR shares the live members: property setters on the clone change them
  (the tuning pattern's Net set every diff pair member to the first one's net: "/DDR4-PS.CK_P" tracks saved as
  "/DDR4-PS.CK_N" on the server only).
- vme-wren loads with new UUIDs for duplicate ones on every load: copies of it compared in a test must all be
  loaded from one save (as pages load the server's).
- `pcbIUScale.IUToNm()` takes an `int`: a 64-bit length through it wraps (1 km came back as -727.38 mm).
- The KiCad checkout here (`upstream/kicad`, branch m4-web) is rebuilt from `patches/kicad` with `git am`; a new
  patch is exported alone with `format-patch --start-number` (`web` is checked out in the main checkout).
- The worktree's files are CRLF (`core.autocrlf`): scratch substitution scripts must match `\r\n`
  (scratchpad `sub.py` converts). A `cat >>` append adds LF lines: normalize after.
- ESP-XB2 head has 7 zones, board-wide pours on several layers: every footprint meets some zone, and the head
  board has no top-level graphics off copper (silk is inside footprints). Refill tests count the zones that
  should go stale (layer + bounding box) rather than expecting one.
- A refill whose fill comes out the same produces no op (the capture drops unchanged states): a lower-priority
  zone of the same net drawn over Z doesn't change Z's fill. The smoke draws the second zone on another net at a
  higher priority so Z's fill really changes.
- `core-image.sh` on a fresh sentinel tree is fully cached (Docker), ~5 min after a core-harness change.
- Automatic refill changes pixel baselines: R6's "track stays drawn" shot compares the board under the track
  before and after a drop, and the drop now refills the pour around the moved track (drawn 40/108 < 0.4).
  R6 hides the Zones view layer for its shots (`setViewLayer` in `stage-pixels.mjs`).
- Layout test steps run in Node: `document` only exists inside `ev()` callbacks (`ReferenceError: document is
  not defined`).
- Moving any rotated or flipped footprint (mouse move too, not just the router's) leaves the mover's copy with the
  library's `fp_rect` corner order and the others swapped (`(start -0.91 0.46)` vs `(start -0.91 -0.46)`): the known
  ISSUES.md "Protobuf round trip" entry (owned by issues-sweep). The op is "Position X" only, "complete". Router
  smoke and layout B1k compare boards with rect corners normalized, as `cvpcb.mjs` / `project-sync.mjs` do. Front
  footprints at 0° on the head board have no tracks the component drag carries.
- `core-image.sh` failures don't stop an `rbuild` chain that greps its output: the smoke then runs the old core
  (embind ignores the extra argument). Check the build's exit before trusting a smoke.

## Progress
