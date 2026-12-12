# M4 results: layout tools

Plan and decisions: [plans/prototype.md](../../plans/prototype.md) (M4). Protocol additions:
[collab-protocol.md](../design/collab-protocol.md) ("Interactive tools"). Everything below ran on
`sentinel` (headless Chromium 156 in the Playwright 1.64.1 image, server on Node in the same container,
24 threads), KiCad master `4cf93977` with `patches/kicad/0001–0028` (0025–0027 are M3's WebGPU patches), on the ESP-XB2 head board
(KiCad 10.0 file, 65 footprints, 159 unrouted connections), the user's first target.

Reproduce: `bash scripts/router/smoke.sh` (core level) and `bash scripts/layout-test.sh` (two browsers,
then KiCad 10.0.8) after the wasm build ([README](README.md)).

## Increment 1: ratsnest and KiCad's router

### How routing is driven (decision)

KiCad's interactive router is `PNS::ROUTER` (walkaround, shove, optimizer, rules) behind
`ROUTER_TOOL`, a coroutine tool that waits for wx events. Two ways to run it in the browser core:

| | (a) `ROUTER_TOOL` on Emscripten fibers | (b) `PNS::ROUTER` driven per UI event (chosen) |
|---|---|---|
| Stack switching | Asyncify only: with our legacy Wasm exceptions it works (spike: 2 waits + a throw inside a fiber run correctly); with new Wasm EH `wasm-opt --asyncify` aborts; JSPI has no fibers (`Asyncify.State` undefined in `emscripten_fiber_swap`) | none |
| Core size (`kicad-web-core.wasm`) | **35.1 → 58.1 MB (+66%)**, gzip 11.2 → 16.5 MB (+47%), link 32 → 160 s, once a switch is reachable through a virtual call; every instrumented function (DRC, fill) also runs slower | +0.2 MB |
| Frame dependency | `ROUTER_TOOL` uses `frame()` 56 times (infobars, layer dialogs, canvas, undo block); the core has no `PCB_EDIT_FRAME` | none (KiCad patch 0028: `PNS::TOOL_BASE` without a frame) |
| Fidelity | the whole tool | the router itself unchanged; the event loop (`performRouting`, `handleLayerSwitch`, `updateSizesAfterRouterEvent`, `performDragging`, ~500 lines) ported call by call in `core-harness/src/router.cpp` |

Measured by `scripts/router/fiber-spike.sh` (relinks the real core with a fiber switch behind an
indirect call; without one Asyncify instruments nothing and the size doesn't move, which is how the
first attempt "measured" +0 bytes).

### Latency

| | median | p90 | max |
|---|---|---|---|
| Router step in the core per pointer move (Node, no rendering) | 0.5 ms | 3.3 ms | 6.1 ms |
| Router drag step in the core | 10.5 ms | 15 ms | 15 ms |
| Pointer move → router answer in the browser (includes waiting for the Worker's frame) | 23–37 ms | 33–53 ms | 36–67 ms |
| Route start / click (fix) / finish in the browser | 12–22 / 29–35 / 2–24 ms | | |
| Route committed → applied in Bob's core (peer) | 8 ms | 25 ms | 25 ms |

(Ranges: two runs of the same test.)

The browser round trip is dominated by the Cairo frame the Worker draws between router calls
(the board at 1400×900); moves are coalesced (one in flight, newest position wins), so the head
keeps up with the pointer. WebGPU (M3) shortens the frame.

### Two-browser test (`scripts/layout-test.sh`)

Alice and Bob on the ESP-XB2 head board, Alice driving with the mouse and keyboard. After every step
the boards of Alice, Bob and the server are byte-identical (KiCad's formatter).

| Step | Result |
|---|---|
| R1 Alice presses X, clicks a pad, moves along the ratsnest line, clicks the other pad | route on the pad's net; Bob sees the route in progress in Alice's colour (presence, the router's preview) and then the tracks; that connection leaves the ratsnest |
| R2 a route with V halfway (via placement, click), finished with a double click | via on the net, the route continues on B.Cu |
| R3 the same with "Shove" chosen in the routing panel | committed in shove mode |
| R4 Escape while routing | nothing committed, the route tool stays active |
| R5 Bob moves a footprint while Alice routes | held at Alice until her route commits, then both land |
| R6 Alice drags a track in the select tool | KiCad's drag 45° (the router re-creates the dragged segments) |
| R7 Alice: Ctrl+Z (the drag), Ctrl+Z (a route), Ctrl+Shift+Z | the board after the first undo equals the board before the drag; Bob follows each |
| R9 F (Attempt Finish) and Ctrl+E (Route From Other End) on nets with one unrouted connection (M4 follow-up) | F from a third of the way ends on the far pad; Ctrl+E half way keeps routing from the far pad and a click at the pointer finishes; each is one change at Bob and one undo step |
| R10 Shift+X and Shift+F on a selected pad (M4 follow-up) | Shift+X starts routing on the pad's unrouted end, a click on the far pad finishes and the Select tool is back; Shift+F has the router finish it (one it can't is left to the user, Esc ends that without a change); one undo step each, Bob has them |
| R8 Alice presses 6 and routes a differential pair pad to pad (M4 follow-up) | both nets at the pair's width and gap, fewer unrouted on each; Bob has both; X goes back to single tracks |

**Differential pairs** (M4 follow-up, 2026-12-12, `plans/m4-followups.md`): the router's diff pair mode
(`PNS_MODE_ROUTE_DIFF_PAIR`), key 6 or "Diff pair" in the routing panel. The pair's width and gap come from the net
class or board setup (pcbnew's `updateSizesAfterRouterEvent`), or a pair picked from board setup's list; a net
without a complement (`+`/`-`, `P`/`N`) is refused with the router's own reason. The router smoke routes one pair
pad to pad on the head board (both nets, their tracks, Node and the browser converge).

**On WebGPU** (2026-12-12, sentinel, SwiftShader): `RENDERER=webgpu scripts/layout-test.sh` passes every router step,
R1–R8 (the drag, R6, included), and the KiCad 10.0 round trip; only B3's box drag failed, the known WebGPU gesture
flake (ISSUES.md "The selection test is flaky on WebGPU").

Screenshots (`build/layout/e2e/` after a run; copies in `docs/build/img/`):

![Alice routing: KiCad's router preview in her core](img/m4-r1-routing-Alice.jpg)

![Bob's view of Alice's route in progress (presence)](img/m4-r1-routing-Bob.jpg)

### KiCad 10.0 round trip

The board downloaded "for KiCad 10.0" after the whole test loads, re-saves (`(version 20260206)`) and
runs DRC in KiCad 10.0.8's `kicad-cli` without errors. Diffed against the original (both re-saved by
KiCad 10.0.8), the diff is the edits: the new segments and via, the moved footprint (whose `fp_rect`
corners come back swapped: the known protobuf issue in `ISSUES.md`). DRC differences are the test's
routes themselves: new clearance/shorting markers against the **old zone fills** (the router lets
tracks cross other nets' pours; a refill clears them, increment 2), dangling ends of the route finished
in mid-air (R2), and courtyard/silk markers from the moved footprint.

### Core-level test (`scripts/router/smoke.sh`)

Three copies of the board in one Node core (server, Alice with a viewer, Bob): walkaround route pad to
pad (that connection leaves the ratsnest), a route with a via, a shove-mode route, a cancelled route
(no change), a router drag of a track; each shared through the server copy, all three saves identical
after each.

## Increment 2: zones

- **Draw** (zone tool, Z): KiCad's own polygon geometry manager (`POLYGON_GEOM_MANAGER`, 45° or free
  leader, / toggles), corners on the grid (Ctrl: off grid), Backspace removes a corner, a click on the
  first corner or a double click closes the outline (`ZONE_CREATE_HELPER::OnComplete`'s rules), Esc
  abandons it. The zone gets the settings in the zone panel and is created **filled** (as pcbnew's
  automatic refill). Collaborators see the outline being drawn (presence).
- **Settings** (zone panel; for the selected zone they apply at once and refill it): net, layer,
  priority, clearance, minimum width, pad connection, thermal relief gap and spoke width, fill mode,
  name. KiCad's `ZONE_SETTINGS` (`<<` from the zone, `ExportSetting` back).
- **Corners** (select tool on a selected zone): drag a corner, drag an edge's midpoint to add one,
  Delete over a corner removes it; the outline must not cross itself; the zone is refilled in the
  same commit.
- **Fills are derived data, shared as data** (report §3.4b): a fill is an edit of the zones' states,
  whose protobuf carries the filled polygons, so every copy ends up with the same fill bytes.
  - *Fill all* (B) / *Unfill* (Ctrl+B) run KiCad's `ZONE_FILLER` in the browser's core (instant).
  - *Fill on server* is a job pinned to a seq: the job worker fills a snapshot; if the board hasn't
    moved on, the zones' new states are applied as one op group from the server (journaled,
    broadcast); otherwise the job reruns on the newer snapshot (3 tries).

| ESP-XB2 head, 7 zones (Node, core level) | ms |
|---|---|
| draw → zone created and filled | 82 |
| fill all | 115 |
| fill on a job copy | 116 |
| server fill job, browser test (worker time) | 149 |

Two-browser steps (same test, after the routing steps; all converge):

| Step | Result |
|---|---|
| Z1 Alice presses Z, picks GND and B.Cu in the panel, clicks 4 corners and the first again | Bob sees the outline as it's drawn, then the filled zone (net, layer, 4 corners) |
| Z1m Alice selects the zone and turns F.Cu on too in the panel's layer chips (M4 follow-up) | Bob has the zone on F.Cu and B.Cu, filled; its banner shows both layers; turned back to B.Cu, the last layer can't be turned off |
| Z2 Alice selects the zone and drags a corner handle | new outline and fill at Bob |
| Z3 Alice sets the clearance to 0.5 mm in the panel | at Bob, refilled |
| Z4 Bob clicks "Fill on server" | job done at the seq it filled (7 zones, 149 ms), fills reach everyone |
| Z5 Alice presses B | same fills everywhere |
| Z7 Alice selects Z, presses Shift+C and draws a square inside it (M4 follow-up) | Bob has Z with a hole, refilled, one undo step; Esc back to Select; Ctrl+Z gives Z its outline back |
| Z8 Ctrl+Shift+K, Alice draws a rule area (M4 follow-up) | the panel turns to Rule area (keepout chips, no net or fill fields); Bob has a rule area keeping out tracks, vias and pads, not filled, one undo step; Ctrl+Z takes it away |
| Z6 Alice draws a second zone over Z (automatic refill on, the default) | Z refilled by Alice in the zone's own op group; one undo takes back both; the Copper Zones switch turns it off (remembered per browser) |

The KiCad 10.0 download after routing and zones loads, re-saves and runs DRC in KiCad 10.0.8
(`(version 20260206)`); unconnected items 159 → 107 (the new GND zone and the routes).

![Bob watching Alice draw a zone](img/m4-z1-drawing-Bob.jpg)

![Alice's view after the fills, the zone selected with its corner handles](img/m4-z5-filled-Alice.jpg)

Core-level: `bash scripts/zones/smoke.sh` (draw, settings, outline, crossing outline refused, fill,
unfill, a fill on a job copy, automatic refill (a zone over another, a deleted zone: exactly the zones on its
layer that meet it, merged into the edit's op group); three copies converge after each).

Missing: cutouts and holes drawing (holes are kept when editing corners), keepout/rule areas, multi-
layer zones from the panel (one layer at a time), hatch parameters.

**Automatic refill** (M4 follow-up, 2026-12-12, `plans/m4-followups.md`): pcbnew's "Automatically refill
zones". After each local edit the session hands the edit's ops back to the core
(`sharedcopper.zone.v1.RefillStale`, `ZoneRefillStale`), which finds the stale zones with pcbnew's rule
(`BOARD_COMMIT::propagateDamage`: the before-state and the item now, children on their own layers, copper
layers or every layer for board outlines, bounding boxes meeting; rule areas never), fills them, and merges
the fills into the edit's op group. Remote clients never fill; undo and redo don't refill (the group's
inverse restores the old fills). On by default, a per-browser switch in Copper Zones; edits that fill
themselves (zone draw and edits) except their zone, Fill all and Unfill skip it; autoroute results refill
too, history restores don't (they bring their own fills). ESP-XB2 head, 7 zones: a refill of two zones ~110 ms (Node).

## Increment 3: footprints from KiCad's libraries

- The server serves a pinned release of KiCad's official footprint libraries (`fplib.lock`:
  kicad-footprints **10.0.8**, archive sha256 pinned): 155 libraries, 15,468 footprints. At image
  build (`Dockerfile` stage `fplib`, cached) `scripts/fplib/bundle.mjs` writes one JSON bundle per
  library (190 MB in all, precompressed), a search index (3.9 MB: library, name, description,
  keywords, pad count, SMD/THT) and KiCad's global `fp-lib-table`. **Nothing is bundled into the
  wasm**; the browser fetches a library the first time one of its footprints is previewed or placed
  and writes it into the core's virtual filesystem as `/fplib/<Library>.pretty/*.kicad_mod`.
- Chooser (A, or "Footprint…"): search on every word (name, library, description, keywords), the
  preview is the core's own shapes (pads and graphics through KiCad's `TransformShapeToPolygon`,
  copper, silk, fab, courtyard), Place (or double click). The licence line under it links the
  release: *KiCad libraries 10.0.8, CC-BY-SA 4.0 with the KiCad libraries exception*.
- Placement: the footprint's outline follows the pointer on the grid (R rotates, F flips to the back,
  Esc cancels), a click places it as pcbnew's `PlaceFootprint` does (pads without nets, `LIB_ID`
  set, reference `REF**`), one op; collaborators see a box where it will land.
- Update from library (properties panel of a footprint): the footprint's `LIB_ID` must name one of
  the official libraries (the only ones the server has; a project-local library is reported as not
  available); KiCad's `BOARD::ExchangeFootprint` with the Update dialog's defaults (keep position,
  texts and fabrication attributes, reset clearance overrides and 3D models).

Two-browser steps (same test, after routing and zones; all converge, KiCad 10.0.8 round trip clean):

| Step | Result |
|---|---|
| F1 Alice presses A, searches "R_0603_1608Metric resistor" (2 of 15,468), previews, Place, R, click | Bob has `Resistor_SMD:R_0603_1608Metric` at the click, rotated 90° |
| F2 Alice selects R2 (`Resistor_SMD:R_0402_1005Metric`), "Update from library" | updated in place at Bob |

![The footprint chooser](img/m4-f1-chooser.jpg)

Missing: the user's own/project libraries (only the official set; a board's project libraries
aren't uploaded), 3D models, footprint filters from the schematic, a library browser by library
(search only), "change footprint" (exchange to another `LIB_ID`).

## Increment 4: editing basics

| | How | KiCad's |
|---|---|---|
| Grid | grid select in the routing panel (KiCad's PCB grid list, remembered per browser); moves, the router, zone corners and placements snap to it (Ctrl: off grid) | `APP_SETTINGS_BASE::DefaultGridSizeList`, the view's GAL grid |
| Rotate / flip | R (90° counter-clockwise), Shift+R (clockwise), F (other side), about a lone footprint's anchor or the selection's centre | `BOARD_ITEM::Rotate` / `Flip`, the editor's flip direction |
| Box selection | a left drag from empty space: left to right takes what is inside, right to left what it touches; Shift adds | `BOARD_ITEM::HitTest( BOX2I, contained )` |
| Copy / paste / duplicate | Ctrl+C, Ctrl+V at the pointer, Ctrl+D; new UUIDs, nets matched by name | `CLIPBOARD_IO` (KiCad's clipboard s-expression, also on the system clipboard, so it pastes into pcbnew and back) |
| Track / via properties | track panel: width; via diameter and drill | KiCad's property manager (`Width`, `Diameter`, `Hole`) |
| Undo / redo | Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z, per user (M2) | |
| Other keys | X route, Z zone, A add footprint, B fill, Ctrl+B unfill, V via, W width, / posture, +/- PgUp/PgDn layers, Delete, Esc, Home zoom to fit | pcbnew's defaults where they exist (Z for zones is ours: pcbnew has no single key) |

Two-browser steps (same test, after footprints; all converge):

| Step | Result |
|---|---|
| B1 grid 0.5 mm, Alice drags a footprint | it moves by multiples of 0.5 mm |
| B2r rotation angle 45° in the Selection Filter panel (M4 follow-up) | R turns the footprint 45°, Shift+R back; remembered in the browser; the inspector's buttons say ±45° |
| B4 Ctrl+V follows the pointer (M4 follow-up) | the copy follows the pointer, Bob doesn't have it yet; Esc takes it away; a click drops it as one add; Bob has it |
| B1p auto-pan (M4 follow-up) | the pointer at the canvas's edge pans nothing by itself; with M running it pans the view, the footprint follows past the old edge; Esc stops the panning and puts it back |
| B1k M, D from the keyboard (M4 follow-up) | M: the footprint follows the pointer, Esc puts it back, a click drops it (one undo step); D: the router's component drag, the tracks on its pads follow in the same op group, Ctrl+Z takes back both |
| B2 R, then F on the selected footprint | rotated 90°, then on B.Cu, at Bob |
| B3 a box drag from outside the board | selects what is inside |
| B4 Ctrl+C, pointer elsewhere, Ctrl+V; Ctrl+Z | a copy at the pointer at Bob; gone again after the undo |
| B5 track width 0.3 mm in the track panel | at Bob |

### What is missing (increment 1)

- Differential pairs, length tuning, "route selected", continue from end, breaking tracks; the
  router's own settings dialog (only mode, widths, vias and layer pair are exposed).
- The router's live DRC markers (KiCad's "highlight collisions" draws them in the view; here they show
  locally, collaborators see only the track preview).
- Footprint drag with the router (component dragger) and multi-item drags: footprints move as before.
- No auto-pan while routing near the canvas edge.
