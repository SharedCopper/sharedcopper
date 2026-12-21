# M12 b: the symbol editor, and a library as a live document

Status (2026-12-20): **increment 1 in progress**, on branch `m12-b` (KiCad branch `m12b-web`). Nothing has been built
or tested yet: sentinel has 32 GB free, and heavy builds wait for 100 GB.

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
  the files' text and, for each symbol, its KIID, unit count (a file loses empty trailing units), and its items' KIIDs
  keyed by a hash of the item's state. Two items with the same state are interchangeable, so the pairing is never
  ambiguous. A state with no id is an error, not a new id: silently new ids would split the copies.
- **Undo** is the session's: a user's own groups as inverse ops.
- **A library KiCad can't read completely can't be edited.** KiCad refuses to save one, since that would lose the
  symbols it skipped. The editor shows KiCad's message.

### 2. The project's file follows the document

- **There is no Save button.** The document writes the project's library file through a's import path:
  - 20 seconds after the last edit, and at least every 5 minutes during steady editing;
  - when the document closes;
  - before anything reads project files: a download, a git fetch or push, a mirror sync, an import, or a job.
- That write is an import record, so `filesAt()`, the library caches in open pages, and quotas work as they do now.
- **Git:** today an import is a commit of its own. These records join the surrounding edits' commit (30-minute gap),
  so an hour in the editor isn't 100 commits.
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

Its own page, `/<org>/<repo>/-/symbols/<library path>` (`?symbol=<name>`): a symbol list on the left, the canvas, and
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

- [ ] KiCad patch 0143: what the core needs from the parser and writer (public one-item write)
- [ ] Core `sym_library.{h,cpp}`: the document, with a CLI script op for native tests
- [ ] Core: a symbol in the schematic's viewer (`SCH_VIEWER`), on Cairo and WebGPU
- [ ] Bindings (`embind_sch.cpp`), Worker calls (`protocol.ts`, `core.worker.ts`), server core (`core.ts`)
- [ ] Server: `LibraryModel`, `library-docs.ts` (open, write out, take in a changed file), access and quotas
- [ ] Server: writing out before downloads, git, mirrors, imports, and jobs; `git-plan.ts` joins the records
- [ ] Page: `/-/symbols/`, the list, the canvas, the four edits, history
- [ ] Tests: native == wasm; KiCad's CLI reads the file and saves it unchanged; two clients on Cairo and WebGPU; a crash
      between a journal write and a file write; an import onto an open library; git commits
- [ ] `gate-map.txt`, `docs/upstream/README.md`, `docs/design/collab-protocol.md`, the guide
- [ ] Gemini review of the text and screenshots; tiered gate; merge; watch Build image

## Findings

- **KiCad's file drops an empty trailing unit**: the parser counts units from the drawings (`SetUnitCount( m_unit )`),
  so a new unit C with nothing in it is gone on the next load. The unit count is therefore in the save. KiCad's own
  editor loses it too, so the exported file still does.
- **Groups can't be saved in a symbol**: `saveSymbolDrawItem()` ends in `UNIMPLEMENTED_FOR` for one, though the selection
  tool can enter groups. The symbol editor here has no Group action.
- **A derived symbol stores only its fields, keywords, filters, pin maps, and embedded files.** Its flags come from the
  parent, and the writer drops any set on it.
- **The writer orders items by unit, type, position, and content**, with KIIDs only breaking ties, so every copy
  writes the same file.
- `scripts/export-kicad-patches.sh` exports branch `web`, which the main checkout holds. Here, run its `format-patch`
  command by hand with `m12b-web`.

## Open questions

None for the user yet.

## Not to do

- No heavy build on sentinel under 100 GB free, and nothing deleted there that isn't this thread's.
- No c, d, e, or f. "Save as copy", the library browsers, and Edit in Library from the schematic are d's.
- No merge of user-facing text before its Gemini review.
