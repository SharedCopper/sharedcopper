# M6 results: placement tools and per-user view state

Plan and decisions: [plans/prototype.md](../../plans/prototype.md) (M6). Everything below ran on `sentinel`
(headless Chromium in the Playwright image, the server on Node in the same container, KiCad 10.0.8's
`kicad-cli` from the official image for the round trip), KiCad master `4cf93977` with
`patches/kicad/0001–0035`, on the ESP-XB2 head board (a KiCad 10.0 file) and KiCad's `vme-wren` demo.

Reproduce after the wasm and native builds ([README](README.md)):

```bash
bash scripts/placement/smoke.sh     # core level: native vs wasm, results recomputed from pcbnew's rules
bash scripts/placement-test.sh      # two browsers: menus, keys, dialogs, phone; convergence, undo, KiCad 10.0.8
bash scripts/viewstate-test.sh      # each user's view of a board
```

## How it works

The user asked: "where are the "align" features? what about polar options?" and "App should also
remember view preferences per user. I shouldn't have to hide a layer every time i open the document, and
that's independent from others' views".

**KiCad's code, split out of its GUI tools.** As for Change Footprints (patch 0031), each tool's non-GUI
part moves into a frameless file that the tool (and its dialog) now calls, so pcbnew runs the same code:

| Patch | New file | What it holds | Called by |
|---|---|---|---|
| 0034 | `pcbnew/tools/align_distribute_ops.{h,cpp}` | the align and distribute client filters, `AlignItems()` (pads move their footprint, locked items stay and are the target; target: a locked item, the one under the cursor if several, else the item under the cursor, else the outermost), `DistributeItems()` (by centres or with even gaps, `geometry/distribute.h`) | `ALIGN_DISTRIBUTE_TOOL` |
| 0035 | `pcbnew/tools/move_exact_ops.{h,cpp}` | `ROTATION_ANCHOR`, `ToPolarDeg()`/`FromPolar()`, Move Exactly's filter, default anchor and `MoveExactly()` (origins passed in) | `EDIT_TOOL::MoveExact`, `DIALOG_MOVE_EXACT`, `DIALOG_POSITION_RELATIVE` |
| 0035 | `pcbnew/tools/position_relative_ops.{h,cpp}` | the filter, the selection's anchor (top-left footprint, else pad, else item), `MoveSelectionBy()`, `PositionRelative()` | `POSITION_RELATIVE_TOOL` |
| 0035 | `pcbnew/tools/array_ops.{h,cpp}` | the filter, the array origin, the stacked-copies check, `CreateArray()` (copies or arrange, reannotation, pad numbering in the footprint editor) | `ARRAY_TOOL`, `DIALOG_CREATE_ARRAY` |
| 0035 | `pcbnew/tools/board_reannotate_ops.{h,cpp}` | `ReannotateDuplicateFootprints()` on a board | `BOARD_REANNOTATE_TOOL` |

**The core** (`core-harness/src/placement.{h,cpp}`) runs them on a capturing commit (`EditAlign`,
`EditDistribute`, `EditMoveExact`, `EditPositionRelative`, `EditCreateArray`), so each action is one op group
for the collaboration session and one undo step. What each takes from the selection is
`SelectionForAction()` with the tool's own client filter (new actions `align`, `distribute`, `moveExact`,
`positionRelative`, `createArray`): the clarification menu, the hover selection and locked items behave as
M5's edits do, and Distribute and Position Relative To stop when locked items were filtered out, as pcbnew's
do. The polar conversions (`edit.v1.Polar`) and the dialog's "current offset" (`PositionRelativeInfo`) are
KiCad's too. A capture fix came with it: an item KiCad stages but leaves unchanged (an align's target) is no
longer an op; it would have replaced the whole item over a collaborator's concurrent edit.

**The page**: an Arrange menu in the toolbar and pcbnew's Align/Distribute and Position submenus and Create
Array in the right-click menu (`PopupMenu` has submenus now: → opens, ← or Esc goes back; at phone width a
submenu opens in its parent's place with a back entry); dialogs for Move Exactly (Shift+M, Ctrl+M), Position
Relative To (Shift+P) and Create Array (Ctrl+T, Alt+T) built from segmented controls, switches, entries with
their units and an inline question for stacked copies; a canvas picker for reference items and points; the
status bar's X/Y, dx/dy/dist from the local origin (Space) and r/θ (its r·θ button).

![Align/Distribute in the right-click menu: the item under the cursor is the target](img/m6-p1-align-submenu.jpg)

![Move Exactly, polar entry, rotation about the item's anchor](img/m6-p5-move-exact.jpg)

![Create Array, pcbnew's board-editor options](img/m6-p7-create-array.jpg)

![Phone width, touch: the Arrange menu's submenu opens in place](img/m6-p3-phone-submenu.png)

**View state** (`app/src/viewstate.ts`): a `ViewStateStore` interface (`load`/`save` by user and board) with
one backend today, `BrowserViewStateStore` (localStorage, `sharedcopper.view.v1.<user>.<board>`, every
access in try/catch), and a controller that saves 300 ms after a change and when the page is hidden. It
holds what pcbnew keeps in `.kicad_prl` (visible layers and objects by KiCad's canonical names, object
opacities, inactive layers normal/dimmed/hidden, ratsnest on all or visible layers, the active layer, the
selection filter) and the page's own (renderer, collapsed panels, grid, the viewport's centre and zoom, the
polar display). It never goes over `/collab`. A server-side per-user store replaces the browser one once
there are accounts (noted in the code). The core's viewer takes pcbnew's display options
(`ViewerConfigure`: `opacity`, `highContrast` with `PCB_DRAW_PANEL_GAL::applyHighContrastLayer()`'s layer
set, `ratsnestMode`), shown in a new Display panel (collapsed until opened, so the layer list keeps its
room); every side panel collapses from its title.

![After a reload: B.Cu active, inactive layers dimmed, zones at 60 %, ratsnest on visible layers, Tracks off in the filter, Routing & Grid collapsed](img/m6-v2-view-restored.jpg)

## Deliberate differences from pcbnew

- **Keys**: pcbnew master's Move Exactly is Shift+M; Ctrl+M (asked for) works too. Create Array's Ctrl+T is
  kept by Chrome and Firefox for a new tab, so Alt+T opens it as well (Ctrl+T reaches the page only where the
  browser lets it, e.g. an installed app).
- **Menus**: pcbnew has no toolbar entry for align; the Arrange menu is added (and is the phone's way in, with
  no right click on touch). Create Array sits in the right-click menu directly (pcbnew: a "Create from
  Selection" submenu). The Position submenu holds Move Exactly and Position Relative To (not pcbnew's Move with
  Reference, Move Individually or Interactive Offset).
- **Status bar**: r/θ shows in addition to dx/dy/dist (pcbnew shows one or the other). The local origin is
  marked on the board once set; like pcbnew's, it is per page and not saved.
- **Create Array**: board-editor options only (pad numbering is pcbnew's footprint-editor option); more than
  10,000 items in one array is refused, so a typo cannot flood every collaborator. The stacked-copies
  question is inline ("Create anyway").
- **Distribute**: master's four actions (horizontally/vertically × by centres/with even gaps).
- **View state**: per user name in a browser profile (no accounts yet), not per project file; the left-drag
  preference stays per browser (pcbnew: an app setting, not `.kicad_prl`); pcbnew's layer presets, net
  colours and the Nets tab are not part of it (no UI for them yet). The old per-board filter key and the
  global grid key were dropped for the view state (a user's earlier grid and filter choices start over once).
- **Commit side effects**: an align that moves a footprint onto a via changes the via's net; KiCad's commit
  logs that (as pcbnew's undo does), so the op group holds the vias too (seen on vme-wren: 3 footprints and
  4 vias).

## Test results

All on sentinel, 2026-11-24 (UTC).

**Core level** (`scripts/placement/smoke.sh`), each board: 173 scripted steps, 32 placement actions, replayed
by the native and the wasm harness.

| | ESP-XB2 head | vme-wren |
|---|---|---|
| native == wasm at every step | yes (173) | yes (173) |
| Distribute ×4, then again with a locked item (stops: nothing moves) | recomputed exactly | recomputed exactly |
| Align ×6 (outermost), to the item under the cursor, to a locked item over the cursor, pads of three footprints | recomputed exactly | recomputed exactly |
| Move Exactly: Cartesian, polar 5 mm at 30°, 90° about the item / the local origin, 45° about the selection | as computed | as computed |
| Position Relative To an item, the grid origin (polar), a point, the local origin; with a locked item (stops) | offset after = the entry | same |
| Create Array: 3×2 grid, 2×2 centred with an offset, full circle of 4 rotated, stacked (refused, then confirmed), arrange | positions, angles, unique references | same |

Comparing native and wasm needed two masks, both outside our code: UUIDs that are not in the board file
(KiCad gives items without one a random one at load) and the 17th digit of a polar angle from `atan2`.

**Browser** (`scripts/placement-test.sh`), both boards, every step converged (Alice, Bob and the server
byte-identical) and every edit undone in one step back to the starting board:

| Step | ESP-XB2 head | vme-wren |
|---|---|---|
| P1 Align to Top from the right-click submenu (mouse): the right-clicked item is the target, one group | ok (3 ops) | ok (7 ops: 3 footprints, 4 vias) |
| P2 Distribute with Even Gaps from the Arrange menu, keyboard only (focus returns to the button) | ok | ok |
| P3 phone width, touch: submenu in place with "back", on screen, no sideways scroll; undo from the phone | ok | ok |
| P4 Move Exactly (Shift+M) by 1.27 mm, −100 mil | ok | ok |
| P5 Move Exactly from Position ▸, polar 5 mm at 30°, rotate 90° | ok | ok |
| P6 Position Relative To (Shift+P) an item picked on the board, (2, 3) mm | ok | ok |
| P7 Create Array (Ctrl+T) 3×2: 5 adds in one group, references unique, 6 selected | ok | ok |
| P8 circular array from the Arrange menu, centre picked, full circle of 4; stacked copies asked inline | ok | ok |
| P9 Space sets the local origin (on the grid); dx/dy/dist; r/θ with the r·θ button | ok | ok |
| P10 an array and a 45° exact move that stay, then the KiCad 10.0 download | ok | ok |

KiCad 10.0.8 round trip of XB2 head with P10's array and move: loads, re-saves (`(version 20260206)`), DRC
runs (98 violations / 160 unconnected vs the original's 91 / 159: the new copies overlap their neighbours).

**View state** (`scripts/viewstate-test.sh`, XB2 head): V1 Alice changes her view by mouse and keyboard
(layer, inactive layers, ratsnest, a zone opacity by keyboard, a filter chip, B.Cu active, a collapsed panel,
the grid, polar, a zoom and a pan, the Cairo renderer): the journal stays empty; V2 a reload brings all of it
back, in the page and in the core (viewer layers, selection tool filter, display options), the viewport
within 2 CSS px and 1 % zoom; V3 Bob in another browser has the defaults; V4 Carol in Alice's browser has her
own; V5 another board id has the defaults; V6 with `localStorage` throwing the page works and a reload forgets.

**Existing suites** (regression on the branch, 2026-11-24 ~2:05–2:20 UTC), all green:

| Suite | Result |
|---|---|
| `selection/smoke.sh` | native == wasm on 75 scripted events (XB2 head) and the 3201-step click grid (vme-wren); expectations hold |
| `router/smoke.sh`, `zones/smoke.sh`, `basics/smoke.sh`, `collab/smoke.sh` | green (protobuf fidelity as before) |
| `selection-test.sh` | S1–S16 green on XB2 head and vme-wren, final convergence |
| `layout-test.sh` | R1–B5 green, KiCad 10.0.8 round trip: re-save OK, `(version 20260206)`, DRC runs |
| `collab-test.sh` | green; `kicad-cli` re-save identical (`dd5bd7735b4d43b4`) |
| `exchange-test.sh` | X1–X3 green, KiCad 10.0.8 round trip OK |
| `zoom-test.sh` | 0 bad frames on XB2 head and vme-wren, Cairo and WebGPU |
| `app-test.sh` | 10/10 boards |

The M2 collaboration test's final board hash is `dd5bd7735b4d43b4`, no longer M5's `643ddc747e0702e8`: one
footprint ends 3.7 mm × 1.9 mm elsewhere. That comes from the UI overhaul on master (`91804a4`): its panels
changed the canvas size, so the test's pixel drags move the footprint by another distance. With this branch's
capture change turned off the hash is the same `dd5bd7735b4d43b4`, and `kicad-cli` re-saves the board
identically.

## Left over

- Pad numbering for arrays (footprint editor only in pcbnew; there is no footprint editor here).
- Move with Reference, Move Individually and Interactive Offset (pcbnew's other Position entries).
- The local origin is not drawn by the core (the page's overlay marks it) and is not shared or saved.
- View state lives in the browser until there are accounts; a server-side per-user store is the next step.
- pcbnew's layer presets, net colours and the Nets tab, which `.kicad_prl` also keeps.
