# Tool pointers

## Goal

The pointer over a canvas shows what the active tool will do there, in every editor (board, schematic, symbol, and footprint). User (2026-12-28): "only if we can replace the native pointer... it's no good with both pointers I think. give users choice", "I like our distinct modern look", and "most important thing is that if feels "right". like a fancy modern web app. and we can do that better with our own UI layer".

**Status: on by default in the board, schematic, symbol, and footprint editors.** User (2026-12-28): "Land it. On by default. Ours. Yes, keep going. Make it all visually consistent and optimal. Change a lot if you like." The pointers, the four editors' toolbars, the menus, and the other pages now share one set of icons.

## Decisions

- **One pointer, always.** The drawn pointer is the system's own, through the CSS `cursor` property. Nothing is drawn on the canvas to follow the mouse. Where a browser can't do that well, the setting isn't offered and the system's pointers stay.
- **Our own drawings**, not KiCad's images (`app/src/pointers/art.ts`). KiCad guides *when* a pointer appears. Two families, each with one hotspot, so the point aimed with never shifts: the toolbar's Select arrow with a small badge, and a crosshair with the tool's toolbar icon beside it. White on the dark canvas, dark on the light one, each with a halo.
- **13 pointers.** A tool whose item is already in hand (a via, a part, a placed label) shows the plain crosshair: the item says the rest.
- **The page picks the pointer** (`app/src/pointers/when.ts`), not the core. KiCad sets its pointers inside interactive loops that our one-event-at-a-time ports don't run, so using the core's choice needs more KiCad patches and a core rebuild. The page already knows the tool, what it holds, and the keys, and a trip through the Worker would delay a key's change. No KiCad patch changes.
- **Drawn at build time** to PNGs at 1x, 1.5x, 2x, and 3x (`app/pointer-plugin.ts`), loaded after the editor, and only when the setting is on (114 kB compressed).
- **The setting** is a switch, "Tool pointers", with the canvas themes: the settings popover's Appearance, and Appearance in /settings. It is saved with them, per account, and is on by default (also for accounts from before it). Off is exactly what the editors did before.

### One look

- **One source for every icon:** `app/src/icons.ts`. A 16×16 grid, one 1.5 line with round ends, one color, no font letters. Solid is a point, a tint is an area of copper, dashes are what isn't there itself. One thing has one icon in every editor. `app/test/unit/icons.test.ts` checks the rules.
- **A tool's pointer has the drawing on its button**, at the same size: `art.ts` takes it from that file.
- **Icons are 16 CSS pixels everywhere.** They were 11 to 16, which blurred them on a normal screen. HTML pages name an icon (`<svg data-icon="undo">`) and `app/icon-plugin.ts` draws it at build time.
- **No colors in the icons.** KiCad's wire green and bus blue were nearly invisible on the dark toolbar.
- **The tool in use looks the same in every bar** (tinted, accent border), also with the mouse over it. The schematic's and symbol's bars have groups now, in the same order as before.
- **A design review was taken in** (2026-12-28): power is a ground symbol, global and hierarchical labels differ more, the tool in use stands out more, and the drawing beside a pointer sits further from its point. Not taken: a double line for the bus (the schematic draws one thick line), another net class flag (it matches the one on the schematic), and a dashed rule area (too busy at 16 pixels).
- **The toolbar has our own tooltips**, not the browser's. A label that is hidden for space is still the button's name.

## When each appears

- Selecting: arrow. Shift adds, Ctrl toggles, Ctrl+Shift removes. A selection box keeps the keys it began with (either key adds, both remove).
- Moving items (M, D, paste, a drag), or over a shape's or zone's handle: arrow with the move badge.
- Route, zone (and via stitching areas), draw (shapes, schematic lines, sheets), text (text, text boxes, tables, labels), measure (and dimensions), wire, bus: crosshair with that icon.
- Everything that places or picks a point: plain crosshair.
- Panning with a drag: the system's closed hand.

Where this leaves KiCad's choices, and why:

- No "move" just for hovering over the selection: the page knows only the selection's boxes, so it would promise a move over empty space inside a zone's box.
- Box selection has no pointer of its own for inside or touching: the box's color already says which, right at the pointer.
- A handle shows "move" (KiCad keeps the arrow there): it says a press will drag it.

## Findings

- **The recursion suspected in patch 0047 is already fixed** later in the series: 0049 (`setCursor()`) and 0144 (`refreshCanvas()`).
- **The real pointer, read from the display server** on Linux with headed browsers on a virtual display and the real app:
  - Chromium 156: one image change per key or tool, 30–90 ms on a loaded machine, first use included. None while the mouse moves or while a held item pans the view at the edge. 32×32 at 1x and 64×64 at 2x, hotspots right at both.
  - Firefox 157: the same, once the images are decoded beforehand. Without that, a pointer's first use with the mouse still didn't show until the mouse moved, so `pointer.ts` decodes them all first.
  - WebKitGTK 27.2: right at 1x. At 2x the image is 64×64 but the hotspot stays at its 1x place, so WebKit on Linux isn't offered the setting.
- **A modifier's own key event can lie.** Firefox missed 4 of 24 changes and WebKit 12 of 24 with the mouse still: the event's `shiftKey` was still the old state. `modsAfterKey()` reads the key's name too: 0 of 40 missed in each.
- **iPhone and iPad:** Safari there has no cursor hotspots (MDN's compatibility data), so they aren't offered it. Nor is any device without a mouse or trackpad.
- **Not tested on real hardware:** Windows and macOS, so also Safari on a Mac.
- **An operating system's own pointer size and color don't apply to a drawn pointer.** That is a reason to keep the off switch.
- **KiCad's images**, if ever wanted: several come from Inkscape (GPL-2.0-or-later), the rest are under KiCad's GPL-3.0-or-later (`resources/bitmaps_png/cursors/README.md`). Both fit our AGPL-3.0 with attribution. None are used here.
- **Plain http on a LAN address can't run the editor** (no secure context, so no `SharedArrayBuffer`): try a local copy on `localhost`.

- **A stage with a toolbar in it must not get the layer under the canvas** (`#stage::before`): in the library editors it covered the toolbar and took its clicks. Fixed the same day (dbb89d5c); the library editors' tests now check the pointer and the toolbar in one page.
- **Esc right after starting a drawing tool left it running in the core** (an old race the WebKit run showed). `PcbDrawingTool.tool` is now the tool asked for, so the pointer also changes once, not twice.

## Checks

- `app/test/unit/pointers.test.ts`: which pointer for every state, and the images' sizes, margins, and hotspots.
- Step K1 of `scripts/library-editor-test.sh` and `scripts/footprint-editor-test.sh`: the library editors' tools, keys, moves, and handles.
- `scripts/tool-pointers-test.sh`: the computed `cursor` under the mouse through the tools, keys, gestures, both themes, and the setting, in Chromium, Firefox, and WebKit. All steps passed (2026-12-28).

## Steps

1. [x] Drawings, build plugin, choice of pointer, setting, tests
2. [x] Real pointer checked in three engines
3. [x] The user decided: land it, on by default, our own set, and go on
4. [x] A review of the setting's wording and the guide's text
5. [x] Land the board and schematic editors' pointers
6. [x] The symbol and footprint editors
7. [x] One look: pointers and toolbar icons from one source, in all four editors
8. [ ] A look on Windows and on a Mac (Chrome and Safari)

## Open questions

None.

## Not to do

- No second pointer or crosshair of ours at the snapped point. Collaborators' arrows stay as they are.
- No KiCad button icons or menu bar.
