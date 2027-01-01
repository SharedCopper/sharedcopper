# Arrow keys, grids, earlier views, and automatic placement (9e14)

Goal: the last of KiCad's core tools that had no counterpart here, found by a third look at its action lists.

## Decisions

- **Arrow keys** (`app/src/arrows.ts`, one class for the board, schematic, symbol, and footprint editors): they move the selection by a grid step (ten with Shift) from exactly where it is, so an item that is off the grid stays as far off it. The first press picks it up and 0.6 s without a press drops it: one change to undo. `Esc` puts it back; any other key, a click, or leaving the window drops it first. On a schematic the wires follow, as with a drag.
- While a tool is in use or something follows the pointer, they step the pointer (a small cross shows it) and `Enter` clicks there, as KiCad's do. With nothing selected they pan.
- The step is the grid of what is selected: the core tells it for schematics and symbols (`grid` in a selection's reply).
- **Item grids** are KiCad's grid overrides, for boards. The key is `Alt+N`: KiCad's `Ctrl+Shift+G` is Ungroup here.
- **The last two grids** (`Alt+4`) replace KiCad's two fast grids, with nothing to set up.
- **The schematic's grid** is for shapes and images. What connects stays on 50 mil and text on 10, as KiCad's settings have it.
- **Earlier views** (`Alt+Z`, `Alt+Shift+Z`): KiCad's Undo and Redo Last Zoom, for panning too. A view counts once it has rested 0.4 s, and each sheet has its own.
- **Auto-Place** is KiCad's placer (patch 0217 puts it in the web core), in the Arrange menu.
- Not built: KiCad's Delete tool, which deletes what is clicked. `Delete` already takes the item under the pointer.

## Steps

- [x] Arrow keys in the four editors
- [x] Item grids, the last two grids, the schematic's grid
- [x] Earlier views, in the drawing sheet editor and Gerber viewer too
- [x] Automatic placement
- [x] Guide, shortcut tables, tests (`arrow-keys`, new checks in `board-moves-smoke`)
- [x] Review of the texts
- [x] The gate on the build host (passed and merged 2026-12-31): Firefox, WebKit, WebGPU, the native build
