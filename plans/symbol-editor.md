# M12 b: the symbol editor, and a library as a live document

Status (2026-12-21): **increments 1 and 2 (pins) are merged to `master`; 3 (drawing), 4 (properties, derived symbols), and 5
(users' own libraries) are built** on `m12-b3`, `m12-b4`, and `m12-b5` (local, stacked, in the worktree `m12-b-next`; KiCad
branch `m12b-web3`), and merge after one gate on the last of them. Runs go through `rbuild`; while a gate runs in a
worktree's checkout on sentinel, no other `rbuild` from that worktree, since that would replace the gate's files.

## Goal

eeschema's symbol editor in the page, on KiCad's own code: pins and the pin table, units, body styles, fields,
graphics, and derived symbols. A library is a collaborative document like a board or a schematic: live edits, presence,
per-user undo, and history. [parity.md](parity.md) M12 has the scope. a (the library tables) is in
[library-tables.md](library-tables.md). c wants the same shell and document for footprints. d (convert, "Save as
copy"), e, and f come later.

## What exists (checked in the code, 2026-12-20)

- **Library tables, the choosers, and library files (a).** `LIBRARIES` (core `lib_tables.h`) finds a nickname's file and
  scope. The page keeps project and user library files in its core (`app/src/libraries.ts`) and refreshes them when
  someone imports new ones. A save replaces whole files, and `expect` refuses one made on an old version.
- **The editor pattern.** eeschema's tools run without a frame or an event loop, one UI event per call
  (`sch_selection.cpp`). `SCH_TOOL_BASE::HostAttach()` and the `tool*()` helpers stand in for `SCH_EDIT_FRAME`. Nothing
  stands in for `SYMBOL_EDIT_FRAME` yet.
- **The symbol editor's code is already compiled into the web core** (`tools/symbol_editor_*`, `symbol_editor/*`), but
  nothing calls it. Its dialogs aren't compiled: the pin table's and Symbol Properties' logic has to move out of them.
- **Reusable from M9 and M10:** selection, move, clipboard, the property panel (`sch_properties.cpp` over
  `PROPERTY_MANAGER`), and the sheet's text and shape tools.
- **The document machinery is generic** (`DocModel`, `DocSession`, `LocalDocHost`; `CollabSession` in the page): seq,
  journal, checkpoints, rebase, undo, presence, and history. It knows two kinds, `board` and `schematic`.

## Decisions

Mine, within M12's pre-approval, unless marked.

### 1. The library document

- **One document per library**, not part of the schematic's. A library can then be opened alone, and user libraries, f's
  team libraries, and c's footprint libraries can use the same shape. Its id is `lib:<project id>/<path in the
  project>`: a `.kicad_sym` file, or a `.kicad_symdir` folder. Access is the repo's.
- **An edit is a group of item ops**, as in the other documents. Items:
  - **A symbol**: its name, parent, flags, units, body styles, keywords, filters, pin maps, and embedded files. It
    merges per property, so two people can change the keywords and the unit count at once.
  - **A field, pin, shape, text, or text box**: one item each, with its symbol as the op's `parent`.
  - A symbol's add or remove carries its items (`files`, as a sheet's op carries its file), so undoing a delete brings
    back all of it. Removing a parent symbol removes its derived symbols, as KiCad does, and undo brings them back too.
- **States are KiCad's s-expression**, written by KiCad's library writer and read by its parser. An item's state is a
  symbol holding only that item, which carries its unit and body style.
- **Item ids live in the canonical save, not in the file.** KiCad's library files hold no UUIDs. The save is JSON with
  the files' text and, for each symbol, its KIID, its items' KIIDs keyed by a hash of the item's state, and its fields'
  ordinals (a file keeps only their order). Two items with the same state are interchangeable, so the pairing is never
  ambiguous. A state with no id is an error, not a new id: silently new ids would split the copies.
- **Undo** is the session's: a user's own groups as inverse ops.
- **A library KiCad can't read completely can't be edited.** KiCad refuses to save one, since that would lose the
  symbols it skipped. The editor shows KiCad's message.

### 2. The project's file follows the document

- **There is no Save button.** The document writes the project's library file through a's import path:
  - 20 seconds after the last edit, and at least every 5 minutes during steady editing;
  - before a download, a git fetch or push, a mirror sync, or an import of library files;
  - after a restart, if the last run stopped before writing. (Stopping doesn't wait for it: the edits are in the
    document's journal.)
- **A check started within those 20 seconds sees the earlier file** (ERC's library comparison, and the choosers in open
  schematics). That is what KiCad does with a library that hasn't been saved.
- **The file is written for KiCad 10** (`SymLibExport()`, on KiCad's own downgrade code, as `kicad-cli sym downgrade`)
  whenever that loses nothing, so a download, git, and a mirror hold a file that released KiCad opens. A library that
  uses something newer is written in this KiCad's format, and the editor names the feature. Git passes the file through
  as it is, like every library file.
- That write is an import record, so `filesAt()`, the library caches in open pages, and quotas work as they do now.
- **Git:** today an import is a commit of its own. These records join the surrounding edits' commit (30-minute gap),
  so an hour in the editor isn't 100 commits. A write-out has one author: whoever made most of its edits.
- **An import, push, or Manage Symbol Libraries save that changes the file** becomes one group on the document. The
  document writes out first; then the new file is compared with it, and only the differences are applied. Symbols are
  matched by name. Items are matched by identical state, then fields by name and pins by unit, body style, and number.
  Whatever is left is removed and added.
- **After a crash**, opening the document compares three things: its content, the project's file, and the file it last
  wrote. If only the document moved on, it writes. If the file changed, the file's differences come in as a group. The
  history keeps what was there before.

### 3. Open schematics keep their own copy

As in KiCad: a placed symbol is the schematic's embedded copy until someone runs Update Symbols from Library. An edit in
the library refreshes only the libraries (choosers, previews, and the update panel). There is no good reason to differ:
a library edit that silently rewired open schematics would be worse than KiCad.

### 4. Official libraries are read-only

The editor opens an official library's symbol to look at: units, body styles, pins, and properties all show, and nothing
can be changed. The bar says "KiCad library: read-only". d adds "Save as copy" there.
Until then, a copy can be made by pasting the symbol into a project library (increment 3's clipboard).

### 5. Where it is

Its own page, `/<org>/<repo>/-/symbols/<library path>` (`?symbol=<name>`), or
`/settings/symbols/<name>` for a user's own: a symbol list on the left, the canvas, and
the properties on the right. It isn't a pane of the schematic, because a user's or team's library has no schematic. It
opens from Manage Symbol Libraries. d adds Edit in Library from the schematic.

### 6. Editing happens on the document, not on a buffer

KiCad edits a buffered copy until Save. Here the tools edit the document's own `LIB_SYMBOL`, so other people's changes
appear while you work. The core compares the symbol's item states before and after each step, which gives the ops
whatever undo call the KiCad tool makes (some use a commit, some `saveCopyInUndoList`). A cancelled move restores the
states from before it.

### 7. Seams for c

The server's library document (opening, ids, writing out, imports, git) and the page shell take a library kind and name
no symbol. What is symbol-only stays in the core model and the tools. c adds a model and tools, not a second design.

## Increments (each merges alone)

1. **The document and a viewer.** Core: open, apply, state, save. Server: `LibraryModel`, opening, writing out, imports,
   git. Page: the symbol list, the canvas (unit and body style switch), and these edits: new, duplicate, rename, and
   delete a symbol. Undo, presence, and history. Official libraries open read-only.
2. **Pins.** Selection, move, rotate, mirror, delete, and align in the symbol; Add Pin; the pin's properties;
   Synchronized Pins Mode; the pin table (edit, group, sort, add, delete, CSV import and export).
3. **Graphics, fields, and the clipboard.** Lines, rectangles, circles, arcs, beziers, text, and text boxes; the point
   editor; fields on the canvas; copy, cut, paste, and duplicate, across symbols and libraries.
4. **Symbol properties, units, body styles, and derived symbols.** Symbol Properties (fields table, flags, filters,
   keywords, pin maps, jumper groups, embedded files); add, name, and remove units; body styles; derive, change parent,
   and flatten; Update Symbol Fields; the Symbol Checker.
5. **User libraries.** A user's own libraries as documents (`ulib:<user>/<path>`, open to their owner only), and opening
   the editor on a library from the symbol chooser. (Edit in Library from the schematic, and updating back, are d's.)

## Steps for increment 1


- [x] KiCad patch 0143: the library writer without a file, and for one item
- [x] Core `sym_library.{h,cpp}`: the document, with a CLI script op for native tests (`sym_edit_script.cpp`,
      `core-harness lib edit`, `lib export`)
- [x] Core: a symbol in the schematic's viewer (`sym_viewer.h`, in `sch_viewer.cpp`), on Cairo and WebGPU
- [x] Bindings (`embind_sch.cpp`), server core (`core.ts`)
- [x] Server: `SymbolLibraryModel`, `library-docs.ts`, and `projects.ts` (open, write out, take in a changed file);
      access by the project's repo
- [x] Server: writing out before downloads, git, mirrors, and imports; `git-plan.ts` joins the records (tested)

- [x] Worker calls (`protocol.ts`, `core.worker.ts`)
- [x] Page (`app/library.html`, `app/src/library/`): `/-/symbols/`, the list, the canvas, the four edits, and history
      (its versions and Restore; no preview of an old version yet); Open in Manage Symbol Libraries
- [x] `library-editor-smoke` (`scripts/library-editor/`): native == wasm; the pinned kicad-cli and KiCad 10.0.8 read each
      library and write the same files
- [x] `library-editor` (`app/test/library-editor.mjs`): two people and a viewer, on Cairo and WebGPU
- [x] `m10-all.sh`, `gate-map.txt`, `docs/upstream/README.md`, `docs/design/collab-protocol.md`, `docs/build/README.md`,
      the guide

Run, each with 100 GB free on sentinel (`df -h /`):

1. [x] Native and wasm builds; `scripts/library-editor/smoke.sh`; `scripts/library-editor-test.sh cairo webgpu`
2. [x] Gemini review of the page's text and screenshots, and the guide's section, in one request, while the gate runs
       (`build/library-editor-test/cairo/`: `page`, `open-link`, `new`, `delete`, `history`, `kicad`, `missing`, `deleted`,
       and `phone`.png)
3. [x] The gate. For this increment `gate-steps.py` picks every step: patch 0143 changes KiCad's library writer
4. [x] Merge to `master` (merge it into `m12-b` first), and watch Build image

Decided: kept versions of a library file aren't thinned yet. A write-out keeps one, 20 s after the last edit (every 5
minutes in unbroken work), so an hour of steady editing keeps some 40 copies: 2 MB for a 50 KB library, 40 MB for a 1 MB
one, against the storage quota. If that shows up in real use, "Library edits" records that no git commit uses can go,
since the document's own journal has every version.

## Steps for increment 2 (pins)

- [x] KiCad patches 0144 and 0145: the selection, move, edit, and pin tools on `SYMBOL_EDIT_HOST` in place of
      `SYMBOL_EDIT_FRAME`; 0146: the pin table's model out of its dialog (`pin_table.cpp`); 0147: no dialog handlers in
      the web core
- [x] Core: `sym_tools.{h,cpp}` (one UI event per call; an edit's ops come from comparing the symbol's states) and
      `sym_pin_table.{h,cpp}`
- [x] Page: `symbol-tools.ts`, `pin-dialog.ts`, `item-panel.ts`, `pin-table.ts`; the property rows and the menu button
      taken out of the schematic's inspector for both; presence (cursor, selection, drag) per unit and body style
- [x] `library-editor-smoke` with tool and pin table steps; `library-editor` P1 to P7
- [x] The guide's Edit pins and Pin table; `gate-map.txt`; `docs/design/collab-protocol.md`
- [x] Gemini review, the gate, merge, Build image. The gate's 84 steps passed on 2026-12-21; the
      review's changes came after it, so `library-editor-smoke`, `library-editor`, and `sch-symbols` ran again on them

Decided: Draw Pins stays on for the next pin until Esc, as KiCad's tool does; a change in the panel also syncs the other
units; the pin table's OK merges cell by cell onto the pins as they are then, so someone else's edits stay.

## Steps for increment 3 (graphics, fields, and the clipboard)

- [x] KiCad patches 0148 to 0150: the shape, text, and anchor tools, the point editor, and the clipboard on
      `SYMBOL_EDIT_HOST`. KiCad's `EE_GRAPHIC_TOOL` and `SCH_POINT_EDITOR` serve both editors, so the split is there and
      not in `SYMBOL_EDITOR_DRAWING_TOOLS` alone
- [x] Core: `sym_drawing.cpp`, and whole symbols on the clipboard in `sym_library.cpp`
- [x] Page: `symbol-bar.ts`, `text-dialog.ts`, the right-click menu, View and the grid; `clipboard.ts`,
      `shortcut-key.ts`, and `arc-modes.ts` taken out of the sheet and board editors for all three
- [x] The guide, and the symbol editor's section in `shortcuts.md` and its overlay (`?` on the library page)
- [ ] `library-editor-smoke` with drawing, point, and clipboard steps; `library-editor` G1 to G7
- [ ] Gemini review, the gate, merge, Build image

Not in it: Import Graphics (SVG and DXF), which neither the sheets nor the symbol editor have; it belongs with both at
once. Sheets have no shape tools or point editor on the page yet either, but the split tools are ready for them.

## Steps for increment 4 (Symbol Properties, units, body styles, and derived symbols)

- [x] Core: `sym_properties.{h,cpp}` (KiCad's Symbol Properties, Update Symbol Fields, Flatten, and Symbol Checker on a
      library's symbol, with no dialog), and derived symbols and parents in `sym_library.cpp`
- [x] Page: `symbol-properties.ts`, `symbol-checks.ts`, and `combo.ts` (a choice by typing part of its name); a kind's own
      actions in the editor (`PartKind.actions`), which c's footprints can use too
- [x] The guide's Symbol Properties and Derived symbols; `gate-map.txt`
- [ ] `library-editor-smoke` with properties steps; `library-editor` S1 to S5
- [ ] Gemini review, the gate, merge, Build image

Not in it: Edit Simulation Model (the schematic doesn't have it either), a footprint picker in the pin map and the
Footprint field, and field name templates (Schematic Setup's).

## Steps for increment 5 (users' own libraries)

- [x] Server: `user-library-docs.ts` (`ulib:<user>/<path>`, open to that user alone; written out before their files are
      listed or saved; a replaced file comes in as a group; history), on `library-session.ts`, which projects use too
- [x] Page: `/settings/symbols/<name>`; other tabs' choosers read the libraries again 3 s after an edit
- [x] **Open** for one's own libraries in Manage Symbol Libraries, and **Open in Symbol Editor** in Add Symbol
- [x] The guide, `docs/design/collab-protocol.md`, `docs/deploy.md`, `gate-map.txt`; ids in `library-docs-test.ts`
- [ ] `library-editor` U1 to U3
- [ ] Gemini review, the gate, merge, Build image

## Findings

- **A box selection crashed in a library symbol**: `SCH_SELECTION_TOOL` read the frame's rule area settings there. Patch
  0144 asks for the frame first.
- **KiCad's own habits the page follows:** nothing stays selected after Convert Stacked Pins; a CSV import that replaces
  the pins puts them in all units; with Sync Pins on, a new pin's copies in other units get numbers like `9-UB`.
- **KiCad's double click opens the properties dialog from its event loop**, so without a frame it only selects. The core's
  reply says `"action": "properties"` instead, and the page opens the dialog.
- **KiCad fits a new symbol to its fields' text**, a single "U" across the canvas, with no room to place a pin. The
  viewer uses KiCad's empty drawing area (50 x 30 mm) until something is drawn.
- **`setTransitions()` keeps every handler alive in the wasm link**, with the dialogs it opens. Natively lld leaves them
  unresolved, and the program then fails at start (`undefined symbol: _ZTV27DIALOG_UPDATE_SYMBOL_FIELDS`). Guard those
  handlers with `KICAD_WEB_CORE`, as `sch_edit_tool.cpp` does.
- **Increment 1's gate.** First run (`67f7e15b`, from 2026-12-20 10:00 PM PST): 12 steps failed, one of them
  `convert-test` C6 (master's, in ISSUES.md). The rest were tests that read the page before the result was there with
  sentinel's load at 25 to 29 (`0480c4c5`), or a fixture the fresh tree lacked: `.cache/testboards/esp-xb2-head`
  (copied from the main checkout) and `esp-xb2-import` (`scripts/testboards/esp-xb2-import.sh`). Second run
  (`c7f68f00`, 2026-12-21 2:29-4:49 AM PST, 10:29-12:49Z), every step but `convert`: all green but `library-editor` (a
  button's new name in the test) and `layout` Z7. Both fixed in `ec4cf839` and green on Cairo and WebGPU at 4:53 AM PST.
- **`layout` Z7 was a real race on the page, not a slow host**: Shift+C read the selection before the click's selection
  had come back from the core, so Add Zone Cutout did nothing. It waits for `tool.settledSelection()` now.
- **KiCad 10.0.8 writes a library a little differently from the pinned KiCad**: it leaves out units with nothing in them,
  and puts a unit's equal-looking items (the two arcs of `Circulator_Left_3Port`) in another order. `check.py` leaves
  both out of the comparison, and the version line.
- **A GAL has its options' values only after `NotifyChanged()`**: until then its grid is lines, not eeschema's dots.
- **KiCad no longer escapes `/` in a symbol's name** (`CTX_LIBID`); only the old format did (`{slash}`).
- **sentinel's free space swings by 200 GB within an hour** (apitorrent's CI): check `df` right before a long run.
- **An empty unit survives a save**: `GetUnitDrawItems()` writes every unit and body style a symbol has, drawn in or not,
  and the parser counts them.
- **The pinned KiCad writes library format 20261106, which released KiCad can't open.** Git converts sheets and boards
  to KiCad 10, but passed library files through as they are (`tree()` in `git-source.ts`), which was right while they
  were only ever imported.
- **KiCad's writer takes a symbol for a derived one only while its parent is alive** (`IsRoot()`), not by the parent's
  name. A state parsed alone needs a stand-in parent, or it is written as a base symbol.
- **An arc's text isn't stable**: its middle point is worked out again on each load. A captured arc is written and read
  until the text settles, so every copy has the same one.
- **KiCad's canvas draws the grid and axes itself** (`EDA_DRAW_PANEL_GAL`), so the web canvases never had them. The symbol
  viewer asks for them (`GPU_CANVAS::SetDrawGrid()`, `DrawGrid()` on Cairo), because a symbol is placed by its origin.
- **A type check needs no build tree**: the core image (`sharedcopper-core:local`) holds KiCad's sources,
  `compile_commands.json`, and emsdk. Copying the changed files over them in a throwaway container and running each file's
  own command with `-fsyntax-only` takes 25 seconds and writes nothing.
- **Groups can't be saved in a symbol**: `saveSymbolDrawItem()` ends in `UNIMPLEMENTED_FOR` for one, though the selection
  tool can enter groups. The symbol editor here has no Group action.
- **A derived symbol stores only its fields, keywords, filters, pin maps, and embedded files.** Its flags come from the
  parent, and the writer drops any set on it.
- **The writer orders items by unit, type, position, and content**, with KIIDs only breaking ties, so every copy
  writes the same file.
- `scripts/export-kicad-patches.sh` exports branch `web`, which the main checkout holds. Here:
  `scripts/export-kicad-patches.sh upstream/kicad m12b-web`.

- **A gate-map rule for a dialog must come before `{name}-dialog.ts`**: the first match wins.

## Open questions

None for the user yet.

## Not to do

- No heavy build on sentinel under 100 GB free, and nothing deleted there that isn't this thread's.
- No c, d, e, or f. "Save as copy", the library browsers, and Edit in Library from the schematic are d's.
- No merge of user-facing text before its Gemini review.
