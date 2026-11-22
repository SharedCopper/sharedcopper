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

### What is missing (increment 1)

- Differential pairs, length tuning, "route selected", continue from end, breaking tracks; the
  router's own settings dialog (only mode, widths, vias and layer pair are exposed).
- The router's live DRC markers (KiCad's "highlight collisions" draws them in the view; here they show
  locally, collaborators see only the track preview).
- Footprint drag with the router (component dragger) and multi-item drags: footprints move as before.
- No auto-pan while routing near the canvas edge.
