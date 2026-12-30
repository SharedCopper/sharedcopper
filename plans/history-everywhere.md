# History for schematics, one item's history, and starting from a version

What B1 left over ([parity.md](parity.md) "B1", [history-b1b.md](history-b1b.md)): the server has every document's history and one engine for restoring, reverting, replaying, and comparing, but only the board's page has the panel. Not part of M18, so it can merge before it.

## Goal

1. **The schematic has the same History panel as the board**: the list, names, a version shown in place of the live sheets (and all of its sheets to move through), restore, revert, replay, compare, and the changes drawn on the sheets.
2. **The history of one item**: "who changed this part, and when", from the part itself, on boards and sheets.
3. **Start from a version**: a new project that begins as this one was at a version, with a way back for what is changed there.

## Decisions (don't re-ask)

- **One panel, not two.** The dock's History section is the board's or the schematic's: that of the canvas on screen. Side by side it stays the one it was, and a switch under its heading says which that is and picks the other (following the pointer from canvas to canvas would swap the list under the user's eyes). Two sections of the same name would be a puzzle.
- **One class** (`HistoryPanel`) with a `HistorySubject`: what a board and a schematic do differently (their address on the server, opening and drawing a version, the check afterwards, what a row's menu adds). The MCAD and proposals panels go on using the board's.
- **A schematic's change is on a sheet.** The changes are listed by sheet, a click on one goes there, the sheet tree marks the sheets with changes, and "Zoom to changes" goes on to the next sheet with changes when this one has been seen.
- **The check afterwards is ERC** for a schematic, as it is DRC for a board; only what involves the changed items is shown.
- **One item's history is a filter on the same list** (`GET .../history?item=<kiid>`), not another panel. While it is on, a version's restore is that item's.
- **A version's schematic is loaded beside the live one** in the page's core, with the project's other files as they are now (libraries aren't versioned with the sheets).

## Steps

- [x] a. The schematic's History: core (an item's place and name, the changes drawn, a second schematic on the canvas), server (a version's sheets), the panel
- [x] b. One item's history, on boards and sheets: "Show History" in the canvas's menu
- [ ] c. A new project from a version, and bringing its changes back
- [ ] Copy review, guide, gate (`history`, `sch-history`, `project`, `sch-collab`, `mcad-panel`, `proposals-panel`)

## Findings

- The engine works on schematics already (`DocSession.planHistory`, `restoreOps`, `/api/projects/<id>/schematic/history`), but its answer says nothing a person can use: `SchematicModel.info()` had only the item's type, with no box, name, or sheet.
- The history said "Edited 1 item", or wrongly "Changed ERC exclusions", for most changes of settings: only a few pseudo items had names. `server/src/history.ts` `SETTINGS` has them all now.
- `CollabSession.viewing` refuses an edit made while a version is shown, whatever asks for it. Before, the board's page only switched its tools off, so a panel or a dialog that was still open could change the live board under a version.
- A schematic's version keeps the project's other files as they are now, so a symbol from a project library that changed since is still drawn as it was: the sheet has its own copy.
- Someone who may only view a project couldn't go from sheet to sheet with the keys (Page Up, Page Down, Alt+Backspace): all keys were off, those included. Fixed with this.
- The journal keeps an item's state after each change, not what changed. `server/src/item-history.ts` compares it with the item's state before (the previous version that touched it, or the upload), with KiCad's own property names and units (`item_changes.h`). Which versions touched an item is an index in memory, read from the journal the first time somebody asks. A zone's refills aren't listed.
- "Restore Selection to Version…" with only a symbol's field selected on a sheet restored nothing: an op names the symbol. The server now takes a part for its item.
- Tests on this machine: `sch-history` 11/11 with b (9/9 before), `project` 26/26, `history` up to its operations (17 of 17 checks; the rest needs the build host's data). The MCAD and proposals panels' tests run on the build host.
