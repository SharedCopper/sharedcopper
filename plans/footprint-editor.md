# M12 c: the footprint editor, and footprint libraries as live documents

Status (2026-12-21): **increment 1 is built and in its gate; increment 2 is being built.** Thread: M12c: footprint editor.

## Goal

pcbnew's footprint editor in the page, on KiCad's own code: pads and padstacks, graphics, fields, footprint
properties, and 3D model offsets. A footprint library is a collaborative document like b's symbol libraries: live
edits, presence, per-user undo, and history. [parity.md](parity.md) M12 has the scope;
[symbol-editor.md](symbol-editor.md) is b, whose shell and server side this reuses.

Out of scope: d (library browsers, "Save as copy", Edit in Library), e, f, a 3D preview (M13), and footprint wizards
that are Python.

## What exists (checked in the code, 2026-12-21)

- **Server.** `library-docs.ts`, `library-session.ts`, `owned-library-docs.ts`, and `projects.ts` open, write out,
  import, and journal a library by path. They name no symbol except `new SymbolLibraryModel` and `LIBRARY_KINDS`.
- **Page.** `library/editor.ts` takes a `PartKind`; `history.ts`, `menu-pick.ts`, `combo.ts`, and `property-rows.ts` name
  no symbol. `library/main.ts` is symbols' throughout and has to be split by kind.
- **Core.** pcbnew's selection, move, drawing, point editor, pad dialog, and item property tools already run without a
  frame, one UI event per call, on a board's handle. The board editor's page tools (`collab/tools.ts`,
  `collab/drawing.ts`, `pad-dialog.ts`) call them by that handle.
- **KiCad's footprint editor is a board**: `BOARD_USE::FPHOLDER` with one footprint in it. `IsFootprintHolder()` is asked
  in some 40 places; the tools also have `m_isFootprintEditor`, set by the frame and so never set here.
- KiCad's downgrade code has a pass for one footprint file (`DowngradeFootprintFileToTemp()`).

## Decisions

Mine, within the task's pre-approval, unless marked. Everything in symbol-editor.md's Decisions holds here too, except
where this says otherwise.

### 1. A `.pretty` is one document, and one file per footprint

- **One document per `.pretty` folder** (`lib:<project>/<path>.pretty`, `ulib:<user>/libs/<name>.pretty`). A document per
  file would give a library no history or undo of its own, and a rename would be two documents. A `.kicad_mod` outside a
  `.pretty` isn't a library: KiCad can't open one either.
- **Saving writes only the files whose footprint changed.** A symbol library is written whole. A footprint library must
  not be: one moved pad would rewrite every file into another KiCad version's format, in git and on every fork. Before a
  write-out, each file is read as KiCad reads it and compared with the document; where they say the same, the file keeps
  its bytes. This compares contents, so it needs no record of what changed, and an undone edit leaves no trace.
- **Each file is written for KiCad 10 on its own.** Only a footprint that uses something newer is in this KiCad's format,
  and only that one is named.
- **The file's name is the footprint's**, as KiCad has it (the name inside the file is ignored). A rename is one file
  removed and one added, which git shows as a rename. Two names that differ only in case are refused for a new name or a
  rename: Windows and macOS can't hold both files.
- **A library keeps at least one footprint.** A project's file list, and git, have no empty folders, so deleting the last
  one would make the library itself disappear from under its table row. The core refuses it.
- **Imports and pushes** bring in whole files. Footprints are matched by name, so a file renamed elsewhere is a removal
  and an addition, as with symbols.
- **History** is the library's, not a file's. Git has the per-file view.

### 2. Items and their ids

- **A footprint** (parent ""): everything KiCad's file has outside its items: description, keywords, attributes,
  clearances, layers, net ties, jumpers, 3D models, embedded files. Merged per property.
- **Each field, pad, shape, text, text box, table, barcode, dimension, zone, group, point, image, and constraint** is an
  item whose parent is the footprint.
- **Ids come from the file.** Unlike symbols, `.kicad_mod` files hold the items' UUIDs, so the canonical save is the
  files plus each footprint's own id. But footprints made by copying files share UUIDs. The document needs them unique,
  so a repeated one gets a new id when the library first opens. The file on disk isn't touched until that footprint is
  edited.
- **3D models and the extruded body** are properties of the footprint, not items: KiCad's models have no ids and are a
  list in order.
- **States are KiCad's s-expression**: a footprint holding only that item, with the file format's version in it.

### 3. The footprint shown sits on a board

The core puts the shown footprint on an `FPHOLDER` board with an ordinary board handle. The viewer, selection, move,
drawing, point editor, and property dialogs then work on it unchanged, and so do the page's tools. The document owns the
footprint; the board borrows it. Edits are captured by comparing the footprint's items before and after, as in b.

The harness sets the tools' `m_isFootprintEditor` from `IsFootprintHolder()` where it registers them (increment 2), so
KiCad needs no patch for it.

### 4. Where it is

`/<org>/<repo>/-/footprints/<library path>` (`?footprint=<name>`), `?kicad=<name>` for one of KiCad's, and
`/settings/footprints/<name>` for one's own. It opens from Manage Footprint Libraries. Same page as symbols
(`library.html`), with the kind's own tools loaded when it opens.

### 5. KiCad's own rules that carry over

- New asks for a name; the footprint starts as KiCad's does: Reference `REF**` on silkscreen, Value on fab.
- Duplicate and paste name the copy `<name>_copy` until it is unique.
- A rename changes the Value field where it was the old name.
- Official libraries are read-only.

## Increments (each merges alone)

1. **The document and a viewer.** New, duplicate, rename, delete; undo, presence, history; official libraries
   read-only.
2. **Pads.** Selection, move, rotate, flip, delete, and the clipboard; Add Pad; Pad Properties with padstacks; Copy,
   Paste, and Push Pad Properties; Renumber Pads; the pad table; the grid and the Measure Tool.
3. **Graphics and fields.** The layers (which are shown, and the active one: nothing in 2 needs one); the drawing tools
   and the point editor; text and fields; the anchor; Edit Pad as Graphic Shapes.
4. **Footprint properties and 3D models.** Footprint Properties (general, clearances, layers, net ties, models with their
   offsets, embedded files); the Footprint Checker; Cleanup Graphics.
5. **Users' own libraries.**

## Steps for increment 1

- [x] KiCad patch 0153: format one field of a footprint
- [x] Core `fp_library.{h,cpp}`: load, load like, save, export (unchanged files kept), apply, state, edit
- [x] Core: the holder board, and capture on it
- [x] CLI script op (`core-harness fplib edit`, `fplib export`), bindings, server core
- [x] Server: `FootprintLibraryModel`, `LIBRARY_KINDS`, write-outs of changed files only
- [x] Worker calls; `library/main.ts` split by kind; the footprint kind; URLs and routes; Open in Manage Footprint
      Libraries
- [x] `footprint-editor-smoke` and `footprint-editor` (browser) green; they are in `m10-all.sh` and `gate-map.txt`
- [x] The guide, `docs/design/collab-protocol.md`, `docs/build/README.md`, `docs/upstream/README.md`
- [x] Gemini review; the **full** suite on `c83acdbf`, 2026-12-21 11:38 PM to 2026-12-22 12:20 PM PST (with a stop for
      apitorrent's benchmarks from 3:54 AM): green but convert-test C6 (master's); `board-setup` (WebGPU, the known
      wait) and `sch-decoupling` L5 (a fixed wait, fixed in `97f214bf`) red once, green alone. Merged as `c83acdbf`
- [x] Build image; production runs it (2026-12-22)

## Steps for increment 2

- [x] Core `fp_pads.{h,cpp}`: the pad tools, the pad table, Renumber Pads; KiCad patches 0154 to 0157
- [x] Core: selection, moves, Pad Properties, and the clipboard inside a footprint; native scripts on 17 libraries
- [x] Page: `footprint-tools.ts`, `pad-table.ts` (one grid with the pin table: `part-table.ts`), `renumber-pads.ts`
- [x] Browser tests P1 to P7 in `footprint-editor.mjs`; `library-editor` still green
- [x] The guide and the shortcuts; Gemini review; the full suite (below); merge

## Steps for increment 3

- [x] Core: the drawing tools, points, the anchor, and Edit Pad as Graphic Shapes in a footprint; KiCad patches 0158 and
      0159; rule areas (`zones.cpp`); native scripts on 17 libraries
- [x] Page: the toolbar (`footprint-tools.ts`), the layers panel (`layers.ts`), the dialogs, Ctrl+E
- [x] Browser tests G1 to G6 in `footprint-editor.mjs`
- [x] The guide and the shortcuts; Gemini review; the full suite (below); merge

## Steps for increment 4

- [x] Core `fp_properties.{h,cpp}`: Footprint Properties, the Footprint Checker, Cleanup Graphics; native scripts
- [x] Page: `footprint-properties.ts`, `footprint-checks.ts`; what it shares with Symbol Properties is in
      `properties-parts.ts`
- [x] Browser tests D1 to D5 in `footprint-editor.mjs`; `library-editor` S1 to S5 still green
- [x] The guide; Gemini review; the full suite (below); merge

## Decisions in increment 4

- **OK sends only what was changed**, as Symbol Properties does, so someone else's change of another value stays. KiCad
  writes every value back.
- **A field's text that is too thick for its size is refused.** KiCad's dialog says so and makes it thinner on its own.
- **The Footprint Checker is a list beside the canvas**, not a dialog, and it checks again after every change. Its
  severities are KiCad's defaults: a library has no board setup to change them in. Exclusions aren't kept, as in KiCad.
- **Whether a 3D model's file exists isn't said.** The path is on the computer of whoever opens the board, which a
  browser can't see.
- **A model's preview is M13's**, and so is exporting an extruded body as a STEP file, which that dialog also offers.
- **Cleanup Graphics is for footprints only here.** The board's own is not part of this milestone.

## Decisions in increment 3

- **No automatic constraints in a footprint.** KiCad's footprint editor adds them while drawing, and a footprint with
  one is written in a format that KiCad 10 can't open. The constraint tools follow once the format is released.
- **No barcodes yet:** the board has no barcode tool either. They come to both together.
- **Points are included** (Place Point), though the board's Draw menu doesn't have them.
- **A pad edited as shapes is each person's own mode**, as KiCad's is a window's. Its shapes are ordinary graphics
  meanwhile, which others see. It ends by Finish Pad Edit (which another footprint picked does first), by an undo of its
  start, or when someone else deletes the pad or gives it a shape. If the page closes, the graphics stay; Ctrl+E twice
  takes them in.
- **Rule areas** can be on any layer, as in KiCad's dialog; "Inner layers" stands for all of them while the footprint has
  no copper layers of its own. No placement areas in a footprint: there is nothing to place.
- **The active layer and which layers are shown** are the page's, not saved.

## Decisions in increment 2

- **What goes where on paste.** Items (KiCad's `(kicad_pcb` or `(footprint "clipboard:` text) go on the canvas; a whole
  footprint goes into the library, as KiCad's library tree and canvas divide it.
- **Duplicate and Increment gives each pad a number of its own.** KiCad gives all of them the same one, since none is in
  the footprint while it counts. An upstream bug candidate, without a patch.
- **A pasted field whose name the footprint has is left out**, and Duplicate leaves out all fields: a footprint has one of
  each.
- **No lock key**: KiCad's footprint editor has none. Push Pad Properties doesn't offer Identical Footprints there either.
- **Renumber Pads** ends with one edit when another tool starts, as in KiCad. A drag numbers pads in the order the pointer
  meets them. The step is at least 1, and the first number at least 0.
- **The pad table** refuses a size of 0. OK merges with what others changed meanwhile, as the pin table does.
- **OK in Pad Properties applies only what was changed in it** (on boards too). KiCad writes every control back, which
  with two people undoes the other's change.

## Increment 5, and one gate for 2 to 5

- Users' own libraries open as documents since increment 1 (`ulib:`, `/settings/footprints/<name>.pretty`), and other tabs'
  Add Footprint reads them again after an edit. Added: **Open in Footprint Editor** in Add Footprint, and tests T14 (that
  link and the reread) and T17 (files changed another way, History, removed).
- [x] T14 and T17 on both renderers
- **Increments 2 to 5 share one gate, the full suite**, as b's 3 to 5 did: `gate-steps.py` picks about 85 of its 89 steps
  for each of them, about three hours of sentinel every time.
- [x] The full suite on `26e7feeb`, 2026-12-22 12:21 to 3:07 PM PST (20:21-23:07Z): green but convert-test C6 (master's),
      `footprint-editor-smoke`, and `footprint-editor`; both fixed (`1373972f`, `67a3dea2`), and green on `67e0134d` with
      `library-editor-smoke`, `library-editor`, `image`, and `deploy` by 3:33 PM PST (23:33Z)
- [x] Merged

## Left for d

- **Save as copy** of a footprint of KiCad's: by hand it's Copy there and Paste Footprint in one's own library today. The
  core takes a footprint's text (`{op: "paste"}`), under a free name.
- **Edit in Library** from a board or a sheet, and updating back. The pages' addresses come from `libraryPages()`
  (`app/src/main.ts`); Add Footprint's link and the symbol chooser's use them.
- **The library browsers**, and **the footprint chooser for symbols** (a symbol's Footprint field and the pin map take its
  name as text).
- Not d's: barcodes and constraint tools (with the board's), and the 3D preview and an extruded body's STEP file (M13).

## Findings

- `sch-collab.mjs` has about 100 fixed waits. Fixing them isn't small, so its ISSUES.md entry stays.
- The pinned KiCad writes `.kicad_mod` files as `(kicad_footprint_lib (version 20261031) … (footprint …))`, which KiCad 10
  can't open. Every write-out goes through the downgrade writer unless that loses something.
- `PCB_IO_KICAD_SEXPR::Format()` writes nothing for a field ("handled in the footprint formatter"), hence patch 0153.
- KiCad writes a text by whether it is in a footprint: the item of a state parsed on its own came out as `gr_text`, which
  no footprint can hold ("Expecting at, descr, … Got 'gr_text'"). A state's item needs a parent whenever it is written.
- Old files have items without UUIDs, and each KiCad gives those random ones, so the smoke compares such files without
  UUIDs, sorted, and checks that every UUID the file did have is kept.
- KiCad 10.0.8 can't open a footprint that 10.0 can't hold (`metadata.pretty`: "Unable to load library"): it stays in
  the newer format on purpose, and the page names it.
- A quick loop on sentinel: a copy of the native tree in `~/ephemeral/SharedCopper/m12c/tree`, mounted at the checkout's
  path (about 20 s for a change, 25 s for the scripts). Long runs there use `rbuild --detach`: a T3 restart stopped one
  that wasn't.
- Gemini 4 Neon on the guide and messages (2026-12-21): most taken. Not taken: sending people to desktop KiCad to edit
  a footprint's inside, which comes back as a `_copy`.
- Gemini 4 Neon on the pad tools' text and screens (2026-12-21): most taken. Not taken: hiding the hole rows, renaming
  copper layers, and the like, which are KiCad's; a line naming the source pad in Push Pad Properties; right-aligned
  numbers in the table; Ctrl in the Measure Tool's hint.
- The properties panel put the text of the focused entry back after every change, so leaving the entry sent the old
  value again, over someone else's. Only text that is still being typed is kept now.
- **An undo lost a pad's own shape.** An op said by its properties ("complete") was checked in one direction only: Pad
  Shape set to Rectangle gives the new pad, but set back to Custom it gives one with no shapes (`(primitives)`), since
  those are no property. `itemChange()` checks both directions now.
- **Native and wasm named an arc's change differently**: its angle is worked out from its points, and the last digit isn't
  the same in both. A number that changes by less than 1e-9 is no change now.
- A test alone (`--only`) and the whole run aren't the same library: earlier steps rename Chip.
- **Place Reference Images opened a second file picker** (boards too): the answer to a move that was still on its way
  asked for the image again once the first picker had closed.
- The hint over the canvas's lower edge takes clicks: a test's points stay above it. Within 24 px of the edge the view
  also pans while something follows the pointer, and the click then lands beside the canvas's old place.
- The footprint editor's tools scroll in one row on a phone; the symbol editor's still wrap (its last tool was out of
  sight otherwise).
- Gemini 4 Neon on increments 3 to 5 (2026-12-22): most taken. Not taken: rewording KiCad's own messages; a color picker
  for the extruded body; what is the whole app's (the unit after an entry with another unit in it, pickers without an
  arrow, the panel under the list on a phone).
- A pad's handle is grabbed only once the pointer is known to be on it: a test waits for `pointEditor.hovered`.

- `DOCKER_CONFIG` pointing at a folder of one's own hides the buildx plugin, and the gate's image builds then fail
  ("BuildKit is enabled but the buildx component is missing"): link `cli-plugins` into that folder.
- sentinel's `tail` is uutils': `tail -15 a b` is refused, `tail -n 15 a b` isn't.
- The WebAssembly core can be built incrementally in the ephemeral tree too, mounted at the gate tree's path with a copy
  of its `build/wasm` and emcache, so a page can be tried while a gate runs.

## Things not to do

- Nothing on sentinel from 2026-12-23 4:00 AM PST (12:00Z) until apitorrent's benchmarks end, about noon PST (20:00Z)
  at the latest (a second night; the first was 2026-12-22). `ssh sentinel 'systemctl show user.slice -p AllowedCPUs'` prints an empty value once they have.
- Don't start a heavy build there with less than 100 GB free.
