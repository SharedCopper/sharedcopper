# M5 results: selection as pcbnew does it

Plan and decisions: [plans/prototype.md](../../plans/prototype.md) (M5). Everything below ran on
`sentinel` (headless Chromium in the Playwright image, server on Node in the same container), KiCad
master `4cf93977` with `patches/kicad/0001–0030`, on the ESP-XB2 head board (KiCad 10.0 file, the
board the user tried) and KiCad's `vme-wren` demo (dense: 4 copper layers, many small parts).

Reproduce after the wasm and native builds ([README](README.md)):

```bash
bash scripts/selection/smoke.sh     # core level: native vs wasm, and pcbnew's expected answers
bash scripts/selection-test.sh      # two browsers, mouse and keyboard, XB2 head and vme-wren
```

## How it works

The select tool no longer decides anything in TypeScript. KiCad's own `PCB_SELECTION_TOOL` is
registered in the board's tool manager in the browser's core and asked once per UI event, the way
its `Main()` loop handles each mouse event (`core-harness/src/selection.cpp`, the same approach as the
router in M4):

| UI event | KiCad code that answers it |
|---|---|
| click | `ClickAt()` → `selectPoint()`: `GENERAL_COLLECTOR` with `GENERAL_COLLECTORS_GUIDE`, `Selectable()`, the selection filter (`FilterCollectedItems`/`itemPassesFilter`), `FilterCollectorForHierarchy`, `FilterCollectorForFootprints`, `GuessSelectionCandidates` |
| modifiers | `SELECTION_TOOL::setModifiersState()` (Shift add, Ctrl+Shift remove, Ctrl toggle, Alt skip heuristics except on Windows; Cmd for Ctrl on macOS as wx maps it) |
| long press (500 ms), Alt-click, an ambiguous click | the clarification step of `selectPoint()`: the page shows the menu, the answer replays the event with the choice (`doSelectionMenu()`'s entries, Select All, Show More Choices) |
| drag start | `DragStartAction()`: box, move, or the router's drag 45° (`input.mouse_left`, `m_TrackDragAction`) |
| box | `UpdateSelectionArea()` per move, `FinishSelectionArea()` → `SelectMultiple()`/`CollectMultiple()` |
| Esc | `ClearSelection()`, then the net highlight (`m_ESCClearsNetHighlight`) |
| double click | `DoubleClickAt()` (enter a group, else properties) |
| R, F, Delete, Ctrl+C, Ctrl+D, a move | `RequestSelection()` with `EDIT_TOOL`'s client filters (free pads, locked items, hierarchy); with nothing selected, the item under the pointer (hover selection, cleared after the edit) |

KiCad patch **0029** makes the tool work without an edit frame (active layer, display options and
editor settings from the view and the tool manager; locked items filtered as the board editor does;
`RequestSelection()` picks under the cursor directly) and splits `Main()`'s per-event steps into
public calls that `Main()` itself now uses, so pcbnew and the core run the same code. The
clarification menu and the selection filter's flash are handlers a frameless host sets. Patch
**0030** leaves the editor-only references (filter dialog, constraint badges, inspection tool) out of
the headless core so the tool links.

The selection lives in the core tool (pcbnew's look: selected items drawn in the selection overlay),
mirrored to the page as KIIDs. It is local to each browser; presence still shows the others'
selections. Items a remote edit replaces (a footprint is a remove and an add) come back selected by
KIID; items that go are dropped by `BOARD_COMMIT::Push()`, which finds the tool.

Removed: the hand-written hit test (`ViewerHitTest`'s layer-order heuristics), `ListInBox`,
`ViewerSetSelection`, and the TypeScript selection logic in `app/src/collab/tools.ts`.
`viewer.v1.HitTest` (the M1 viewer's pick, tests) now answers with the selection tool's first
candidate.

## What matches pcbnew

- Click: pad, footprint text, or the footprint body as KiCad's heuristics pick them; empty space
  clears; a click whose items the filter took clears too and flashes the filter boxes that took them.
- Shift / Ctrl+Shift / Ctrl, Alt (Linux, macOS), Cmd on macOS.
- Box: left to right inside, right to left touching (the direction as KiCad latches it), Shift or Ctrl
  adds (Ctrl toggles), Ctrl+Shift removes; the box takes whole footprints, not their children (only
  pads when nothing else is left); groups as one; drawn in `SELECTION_AREA`'s colours.
- Clarification menu: KiCad's item descriptions, 1–9, A, M, brightening the entry under the pointer.
- Selection filter: KiCad 10.0's boxes (All items, Locked items, Footprints, Text, Tracks, Vias, Pads,
  Graphics, Zones, Rule Areas, Dimensions, Points, Other items), "Only …" on a right click, the flash.
  Defaults as pcbnew opens a project without a `.kicad_prl`: everything on, locked items too.
- Drag: pcbnew's default "drag selected" (an unselected item gives a box), and its other two choices
  in the Selection panel; tracks and a via drag with the router; pads drag their footprint; footprint
  fields and texts move on their own; locked items don't move ("Selection contains locked items").
- R on a pad rotates its footprint, Delete on a pad first selects its footprint (a second Delete
  deletes it), R/F/Delete with nothing selected act on the item under the pointer.
- Esc, then the net highlight; ` highlights the net under the pointer; double click opens properties.

## Deliberate differences

- **Pinned master, not 10.0.8.** The core is KiCad master `4cf93977`; `git diff 10.0.8 4cf93977` over
  the selection tool, `SELECTION_TOOL`, the collectors and the defaults shows the same modifier logic,
  defaults and filter semantics. Master adds grid items, drill charts and maps, constraint badges and
  generator children that select on their own (none on these boards); the filter panel shows 10.0.8's
  boxes (no "Grid Items"). One heuristic input differs: master computes the item area as
  `GetCoverageArea(accuracy)` where 10.0.8 calls `FOOTPRINT::GetCoverageArea(item, collector)`.
- **The oracle is the native build of the same code**, not a running pcbnew: pcbnew's selection needs
  its GUI, and the SWIG module is off limits. The native harness replays every scripted event and must
  answer exactly as the wasm core does.
- Alt-click: in the browser the platform decides, as KiCad's build does (no Alt disambiguation on
  Windows).
- The properties "dialog" of a double click is the page's properties panel (its first field gets the
  focus).
- The selection box is drawn by the page overlay in `SELECTION_AREA`'s colours rather than by the core
  (a core frame per pointer move would be slow on Cairo).
- No "Override locks" toggle yet: locked items never move or change, as pcbnew with the override off.
- Added: the layer list tints the layers the selected items are on (each item's own layer, as
  `GetLayer()` gives it: a footprint's side, a field's silkscreen or fab layer); pcbnew's Appearance
  panel has no such cue. Browser step S14.
- Not done (out of scope): select connected / net, cross-probing, lasso selection, high-contrast mode
  in the UI, and pcbnew's 300 ms "drag after a held press" on macOS.

## Test results

All on sentinel, 2026-11-22 (UTC 03:30–04:50).

**Core level** (`scripts/selection/smoke.sh`): the planner found U2 (pad, body and reference text to
click) and C14 on the XB2 head board (no locked footprint offered a clean body point) and wrote 75
selection events with pcbnew's expected answers.

| | Result |
|---|---|
| native vs wasm, 75 scripted events on XB2 head | identical answers at every step |
| expectations (click, modifiers, Esc, window/crossing/Shift/Ctrl+Shift boxes, drag start under each left-drag setting, long click and choice, Alt on Linux vs Windows, filter off/only/nothing with the rejected boxes, rotate and delete of a pad, hover move, double click) | all hold |
| a footprint replaced by a remote edit stays selected (Embind) | ok |
| native vs wasm, 40 × 40 click grid over vme-wren (candidates and the click's selection: 3201 steps) | identical |

**Browser** (`scripts/selection-test.sh`, two Chromium clients, the mouse and keyboard), S1–S13 green
on both boards, every edit converged (Alice, Bob, server byte-identical): click (pad, body,
reference, empty), Shift/Ctrl+Shift/Ctrl, boxes both ways and Shift, the long-press menu (pointer
brightens, click, digit, A, Esc), Alt-click, the filter chips (type off, All items mixed/on/off,
Only pads by right click, the flash), Esc then the net highlight, drag selected vs drag any, double
click to the properties, presence, R and Delete on a pad, and at 390 px wide (no sideways scroll, the
menu inside the board).

![The clarification menu after a long press on a pad of U2](img/m5-s4-menu-Alice.png)

![The selection filter with every type off: a click on U2 flashes the boxes that took it](img/m5-s6-filter-flash-Alice.png)

**Existing suites**, after the change:

| Suite | Result |
|---|---|
| M0 corpus (`scripts/compare/m0-suite.sh`) | byte identity and DRC tables identical to the M4 checkout's |
| M1 app test (`scripts/app-test.sh`) | 10/10 boards |
| M2 two-browser test (`scripts/collab-test.sh`) | all steps; `kicad-cli` re-save identical, same final hash `643ddc747e0702e8` |
| M4 layout test (`scripts/layout-test.sh`) | R1–R7, Z1–Z5, F1–F2, B1–B5 green; KiCad 10.0.8 loads, re-saves (`20260206`) and runs DRC on the download |
| router, zones, basics, collab smokes | green (basics' box now through the selection tool) |

The M2, M4 and deploy tests now click a footprint before dragging it (pcbnew's default left drag),
and click a footprint's body (not a pad) before editing its Reference/Value. `scripts/deploy-test.sh`
(the container image) was not rerun.
