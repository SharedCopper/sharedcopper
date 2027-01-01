# Roadmap push: build everything that's approved and not built

Status (2026-12-31): **Three landings are on `master`.** The first: M12, M13, M14, M17, M16's dialogs, items 9a to 9c4, P6, P2, P5, and B8. The second: B6, B1's and B3's leftovers, B9, B10, the catalog's themes and libraries, 9d1, and 9d2. The third (2026-12-31, `5a86b073`): M18 with Python plugins, windows made with wxPython, and the project's files; M15, the simulator; the PCB Calculator; items 9d3 to 9e16; keys that can be changed; the pin planner ([pin-planner.md](pin-planner.md), from its own thread). **The fourth is written, and its gate is next** (branch `t3/sharedcopper-build-out-the-rest-of-the`): `kicad-cli` for Python plugins, and items 9f and 9g.

## Goal

Cameron, 2026-12-28: "can we start a new one to push forward and not be settled until we've implemented all the things we want to implement". So this work goes on, one increment after another, until nothing in the scope is unbuilt. The scope is [parity.md](parity.md)'s ("Roadmap after M9", the P track, and the B track), whose decisions already approve every parity item (M10 to M18, P2, P5, P6). Items marked **needs yes** there aren't approved.

This file says what is left, in what order, and what the code showed. The details of an item stay in its own plan.

## Decisions (don't re-ask)

- Feel comes first (Cameron, 2026-12-28): "most important thing is that if feels "right". like a fancy modern web app. and we can do that better with our own UI layer". KiCad guides behavior, not looks. New UI uses `app/src/icons.ts`, `app/src/tooltip.ts`, and the tool pointers.
- The gate is parity.md's "Gate". `master` may be pushed without asking, after a fetch and rebase, never forced. Merged with a green build counts as done.
- **Share the build host** (Cameron, 2026-12-28): "also work with the other threads" and don't compete for the build host. This thread goes last there, queues nothing while others use it, and checks what it can locally first (below).
- Not this thread's: autorouting, pin swaps, and board rules for the router; the router itself; bring-your-own inference (on hold); tool pointers and icons.

## Order and state

Checked against the code on 2026-12-28.

1. **M12 d: library browsers, Save as copy, Edit in Library, the footprint chooser for symbols.** Merged.
2. **M12 e: design blocks.** Merged, with the groups they sit on. Steps below.
3. **M12 f: organizations' libraries.** Merged. Steps below.
4. **Issues that people using the site meet** ([ISSUES.md](../ISSUES.md)): the phone-width header, contrast, the focus outline, and the wall of library warnings in a first DRC are written. Left: the page crash in the history test, which happens only in the Linux test container (four runs on Windows were fine). The test now prints the crash's code.
5. **M13: the 3D viewer.** The view, Render Image, and Export 3D are merged. So are a footprint's models, and presence. Steps below.
6. **M14: the Gerber viewer.** Merged. Steps below.
7. **M17: imports.** Merged. Steps below.
8. **M16: utilities.** Merged. The PCB Calculator goes on M18.
9. **KiCad's own tools that no milestone names.** 9a to 9d2 are merged; 9d3 to 9e16 are written. For example: shapes, text boxes, tables, images, align and lock on sheets; barcodes, unroute, swap, fillet, and shape editing on boards. They come with "parity" and are cheap, since the code is KiCad's. The list is in the private checklist (`Tier: core`, `SC: gap`); read the code first, since some of its lines are stale (Zone Manager, courtyards, and board Cleanup Graphics exist).
10. **P6: project lifecycle.** Merged.
11. **P2: sharing.** Merged. The comment role goes with B2.
12. **P5: browsers and devices.** Merged; a measured first load is left. Steps below.
13. **M18: plugins.** The design is written, and its sandbox was tried in three browsers: [m18-plugins.md](m18-plugins.md). The questions are answered: it merges once its tests pass on the build host (Cameron, 2026-12-30). Steps a to e are written: the box, panels with the PCB Calculator, the design API, layers over the canvas and checks, and installing one. So is g, the simulator ([m15-simulator.md](m15-simulator.md)). f (Python) and h (KiCad's catalog: themes, libraries, and plugins) are written too, and so are f2 (the project's files) and i, the stand-in for wxPython (Cameron, 2026-12-30: "sure"). `kicad-cli` for Python plugins is written, for the fourth landing. 15 of the catalog's 35 plugins do their work here.
14. **B track without "needs yes":** B6 continuous checks ([b6-continuous-checks.md](b6-continuous-checks.md)), B8 follow mode, soft locks, and offline editing, B9 remote compute ([b9-remote-compute.md](b9-remote-compute.md)), B10 placement links ([b10-placement-links.md](b10-placement-links.md)), and what was left of B1 ([history-everywhere.md](history-everywhere.md)) and B3 ([merge-files.md](merge-files.md)). All merged.
15. **KiCad's jobsets** (M11 g left them for later): written, [jobsets.md](jobsets.md). Merged with the third landing.

Why M12 e and f come before M13: they build on the library documents while those are fresh.

## M12 d

### What people get

- **d1. A footprint chooser wherever a footprint is named, and Edit in Library.** A symbol's Footprint field on a sheet, in Symbol Properties, and in a pin map gets a Choose button: the chooser's list and preview, narrowed by the symbol's footprint filters and pin count as KiCad's is. A placed symbol or footprint opens in its library's editor from the panel, the menu, and KiCad's Ctrl+Shift+E.
- **d2. Save a Copy.** Any part in a library that is only for looking at, or any other, goes into a library of the project's or one's own, under a free name; or into a new library, which there was no way to make so far except by uploading one.
- **d3. Update back.** From the library's editor, the sheet or the board it was opened from takes the changed part, for that item or all of its copies. After Save a Copy, the placed part can change to the copy.
- **d4. The library browsers.** KiCad's symbol and footprint viewers: every library in one list, search over all of them, the part on the canvas, and from there Edit and Save a Copy.

### Decisions in d

- **The footprint chooser is one component**, used by Add Footprint, Change Footprint, and the fields.
- **Save a Copy is an edit on the library's document, made by the server**, not a replaced file: it shows live to whoever has the library open, and it is in its history.
- **The browser is the library page without a session**, at `/<repo>/-/symbols[/<project's directory>]` (`app/src/library/browse.ts`). KiCad separates viewing and editing the same way. The core opens only the part picked, with its parents, so moving through the list doesn't wait for whole libraries.
- **An update back is the design's own edit** (`app/src/placed.ts`). The library's page asks, on a channel between the browser's tabs, who has the part placed; an open board or sheet answers, and does the update with KiCad's own exchange code and the dialog's defaults. So it is one undo there, everyone there sees it, and view-only people can't. Which item a page was opened from is in its address (`for=`).
- **A symbol's units are one part.** Changing one unit alone to a copy would split the part between two library symbols.
- **Editing only the placed copy** (KiCad's Ctrl+E: the board's own footprint, or the sheet's own symbol, without its library) isn't in d. It needs the editor on a board's item instead of a library document. It is under item 9 above.

### Steps

- [x] d1
- [x] d2
- [x] d3
- [x] d4
- [x] The guide, and a Gemini 4 Neon review (its changes are in `924130d6`)
- [x] Every step of `library-loop` passes on the new core (2026-12-28, Cairo)
- [x] The tiered gate, merge

## M12 e: design blocks

A design block is a named piece of a design that can be placed again: a sheet's items, a board's layout, or both, with a description, keywords, and fields. KiCad keeps it as a folder, `<library>.kicad_blocks/<name>.kicad_block/`, with `<name>.kicad_sch`, `<name>.kicad_pcb`, and `<name>.json`; the libraries are in `design-block-lib-table`. A placed block is a **group** that carries the block's library ID.

### What the code showed (2026-12-28)

- A board's groups are ops already (M11 h), and KiCad's selection enters one on a double click, but nothing here makes, changes, or takes apart a group, on a board or on a sheet. The private checklist has groups as `Tier: core`, a gap; ISSUES.md has "Groups and generated items don't copy".
- On sheets groups aren't ops: `sch_collab.cpp` refuses them ("groups are not supported by the schematic ops yet"), and removing a group's member drops the group.
- Pasting that follows the pointer exists on both sides (`EditPasteDrag`, `SchClipboardPaste`), and placing a block is that with the block's file as the source.
- `Apply Design Block Layout` is `MULTICHANNEL_TOOL::RepeatLayout()` underneath. Patch 0162 moves its matching and copying into `repeat_layout.cpp`, free of the tool, so Multichannel's Repeat Layout can build on it later. The block is read beside the board, not appended to it and taken away again.
- Blocks are chosen in a dialog like the symbol and footprint choosers, not in KiCad's docked panel. A sheet placed from a block is linked to it (by a group around it) only when the block has a layout, since the link is for nothing else.

### Steps

- [x] e1. Groups on a board: Group, Ungroup, Add to Group, Remove from Group, enter and leave, the name, and copy and paste of groups (closes the ISSUES.md entry)
- [x] e2. Groups on a sheet: as ops first, then the same actions
- [x] e3. Design block libraries: the third library table, in the same dialog, resolver, and storage as the other two
- [x] e4. The Design Blocks panel in both editors: search, preview, place (as a group, as loose items, or on a sheet as a sheet), save the selection or the whole sheet or board as a block, update a block, its properties, delete it
- [x] e5. A placed block's layout: Apply Design Block Layout on a board's group, and its link through Update PCB
- [x] The guide, and a Gemini review
- [x] The gate, merge: passed 2026-12-30

## M12 f: organizations' libraries

A shared organization has library tables and libraries of its own, for every project in it, like a user's for every project they open.

### Decisions in f

- **Precedence: the project's, the organization's, the user's own, KiCad's.** Each replaces the rows after it that have the same nickname, also when it's turned off, as KiCad's project table does to the global one. What a team shares is the same for everyone in it, whatever they keep for themselves.
- **Only a shared organization has them.** In a person's own space the user's own libraries already do this.
- **Read by everyone with a role in the organization or in one of its folders, changed by its editors and owners.** Someone who works in one folder needs the libraries that its projects use. A public project doesn't make them public.
- **No new page:** a tab in Manage Libraries, between This Project and All My Projects, in any project of the organization. A library's own page is `/<org>/-/symbols/<name>`, as a user's is under `/settings/`.
- **The same code as a user's** (`server/src/owned-libs.ts`, `owned-library-docs.ts`; `OwnedLibraries` in `app/src/libraries.ts`), with the owner's kind. Files are at `${SHAREDCOPPER_ORG_LIBS}`, and count toward the organization's storage.
- **Changes are live:** the server tells every open document of the organization's projects (`libraries`), and each page reads what changed.
- **DRC reads them,** since its result is the same for everyone in the organization. A user's own stay out of it, as before.

### Steps

- [x] Written: core, server, page, guide, and tests (`scripts/library-tables/smoke.sh` case `org`, `server/test/owned-libs-test.ts`, `drc-libraries-test.ts`, `app/test/org-libraries.mjs`)
- [x] What the published core can run passes on this machine (2026-12-28): the tab, saving and its conflict, who may do what, the library's page with two people, Save a Copy
- [x] The core built (on this machine), and every step on it
- [x] A Gemini review
- [x] The gate, merge: passed 2026-12-30

## M13: the 3D viewer

### Decisions in M13

- **The core sends exact shapes, and the page draws them.** parity.md left open how KiCad's 3D canvas gets to the browser. Its OpenGL renderer uses the fixed pipeline and the stencil buffer, which neither WebGL2 nor WebGPU has. What it draws, though, is worked out before that on the CPU (`BOARD_ADAPTER`): each layer's polygons, the holes, the heights, and the colors of the stackup. So the core sends those as meshes (`core-harness/src/board_scene.h`), and the page draws them with three.js, with its own camera and look. Nothing of KiCad's renderer is ported.
- **Solid geometry instead of stencil tricks:** holes are cut out of every layer, so a cut edge, a slot, or a barrel looks right from any angle.
- **Parts by instance:** a model is loaded once, and drawn as many times as it's placed.
- **Models are converted on the server, once, and kept:** KiCad's library models by their path at the pinned commit, a project's own by their content. The same loaders as KiCad's (`kicad-web-models`), written as GLB.
- **Where it is:** a third view, beside Board and Schematic, and beside the board in Split. For a board alone, Board and 3D. Alt+3 as in KiCad. No new page.
- **Live:** an edit by anyone shows in 3D a moment later. Selecting a part in one view selects it in the other.
- three.js loads only when 3D is opened.
- **Render Image runs in the page's own core**, the raytracer stepped in slices so that the page stays live, with no work for the server. It is made at twice the size and scaled down, instead of with KiCad's own anti-aliasing, up to 24 MP and 8192 px; larger ones (4K) are made at their size with it.
- **Export 3D loads the core with OpenCASCADE only when it's used** (decided 2026-12-07 in [pcb-3d-export-b3d3.md](pcb-3d-export-b3d3.md)), in a worker of its own. Closing the dialog ends the worker: a file with all the copper takes up to 2 GB, and wasm memory never shrinks.
- **What goes in a file is kept apart for exact formats and for meshes:** STEP, BREP, and XAO start with the board's body and parts; the meshes (GLB, STL, 3D PDF, PLY, and U3D) also with copper, silkscreen, and mask. VRML is left for later (item 9): KiCad's exporter for it triangulates with GLU, which a browser doesn't have (`web/stubs/GLU_stub.c`). IDF too: nothing in the way, only not done.
- **The STEP file next to a VRML model is always taken** (kicad-cli's `--subst-models`), without a switch. A VRML model without one goes in mesh formats only, and the dialog says which parts that is.

### Steps

- [x] a. The core's scene of a board (`boardScene`), with a native smoke against KiCad's demos
- [x] b. Models as GLB, made by the server's job worker, and the page's way to them; a project's own, and those inside a board
- [x] c. The view: camera, standard views, perspective and orthographic, layers, model filters, selection, live updates, touch
- [x] d. Copy, Save, and Render Image: KiCad's raytracer from the current camera, to a PNG
- [x] e. Export 3D: STEP, GLB, STL, 3D PDF, PLY, U3D, BREP, and XAO, from the ⋯ menu and the 3D view
- [x] f. A footprint's list of models, with offset, rotation, and scale, shown in 3D: a page of Footprint Properties, and **3D Models…** for a part on a board. KiCad's library is searched like its footprints
- [x] g. Others' presence in 3D: pointers, selections, moves, and routes in progress. A pointer in 3D is on the others' boards too
- [x] The guide for a to e, and a Gemini review of a to c
- [x] A Gemini review of d and e
- [x] A Gemini review of f
- [x] The gate, merge (a to e first, then f and g): passed 2026-12-30

## M14: the Gerber viewer

### Decisions in M14

- **KiCad's gerbview, compiled from its own sources, in a module of its own** (`kicad-web-gerber`): its Gerber, Excellon, and job file readers, its painter, its export to a board, and its image and comparison tools. A Gerber viewer has nothing to do with the board's core, and its layers are one global list in KiCad, so it gets its own worker, loaded only on this page. No KiCad patch: the sources are listed in `core-harness/CMakeLists.txt`, and its windows aren't among them.
- **A page of its own, `/gerbers`** (the roadmap item is an application of its own in KiCad). Files are opened in the browser and **never uploaded**, so it works without an account. Drop files or a zip anywhere on it, or choose them.
- **From a board**: Fabrication Outputs has Open in Gerber Viewer, which makes the board's Gerbers and drill files and shows them.
- **Layers keep an id** when they are moved, and their color, visibility, and place when a file of the same name is opened again.
- **Colors**: a layer that says what it is (X2's `FileFunction`, a job file, KiCad's or a known tool's file names) gets the board editor's color for it. Others get gerbview's palette.
- **Highlight** a net, a part, an aperture function, or a D-code: what matches keeps its color, and the rest dims, on every layer.
- **Measuring** snaps to what's drawn: centers, and ends of lines.
- **Compared with `kicad-cli`**: `gerber info`, `gerber convert png`, and `gerber diff` run the same code natively, so the test needs no native harness of its own.

### Steps

- [x] a. The module: open files, zips, and job files; layers; the canvas. `core-harness/test/gerber-smoke.mjs` passes on this machine; its comparison with `kicad-cli` waits for the build host
- [x] b. The page: open, layers, camera, display modes. The canvas loop is shared with the board's worker, not copied
- [x] c. Inspect, highlight, lists of nets, parts, and D-codes, messages of the readers, measure
- [x] d. From a board, export to a board, save as PNG, compare two layers
- [x] The guide, a browser test (`app/test/gerbers.mjs`, `scripts/gerbers-test.sh`: all of it passes on this machine with Cairo, and with WebGPU in the installed Chrome), and a step in the gate
- [x] A Gemini review (with M13 g's one new line in the guide)
- [x] The gate, merge: passed 2026-12-30

## M17: imports

### Decisions in M17

- **Whole projects of other tools, schematic and board together**, with KiCad's own importers: the ones `kicad-cli sch import` and `kicad-cli import` have. The board converter (one board file) is there already and stays.
- **The import module gets eeschema's importers.** Patch 0087 took other tools' readers out of the editors' modules; they go in an object library of their own (`eeschema_core_importers`), which only the import module and the native harness link, and `SCH_IO_MGR::FindPlugin` asks it when it's there. The editors' modules don't grow.
- **OrCAD and PADS Logic come along**, without the libraries for WMF and EMF pictures embedded in them. KiCad's importers already warn about a picture they can't draw and go on. Database libraries stay out.
- **The rules are the desktop's** (`kicad/import_proj.cpp`): which files belong together, the schematic first, then the board, whose nets take the schematic's names. Our driver (`core-harness/src/import_project.cpp`) follows them without a window. Where the desktop asks which board (EasyEDA Pro), the module answers with the choices and the page asks.
- **What comes out**: a project when there's a schematic, a board alone otherwise, as now.
- **Several files, a folder, or a zip** of another tool's project, dropped where projects are uploaded. No new page.
- **Older KiCad projects** (`.pro`, `.sch` with `-cache.lib`, a legacy `.brd` or `.kicad_pcb`) are converted the same way. Where nothing names a library (before KiCad 5), the symbols and footprints get one of the project's own, and the board's footprints are linked to the symbols by reference. Libraries of KiCad's own drop out of the project's tables, since the site has them.

### Steps

- [x] a. Patches 0168 to 0170 (importers apart; the schematic import job on its own; both jobs take a source project's libraries and netlist, and the footprints are linked to their symbols), the driver, `importProject()` in the module, `core-harness import`
- [x] b. The home page and the server: files, folders, and zips; which board; the report of what didn't come along
- [x] c. Older KiCad projects (`import_kicad.cpp`, `UpgradeSchematic()`)
- [x] The guide, tests (against `kicad-cli import`), a step in the gate, and a Gemini review
- [x] d. DipTrace, checked against the files' own lists of nets (patches 0198 and 0199). KiCad's schematic reader kept 36 of 99 nets of `z80_board` whole and 6 of 113 of `re-arm_pub`; now all are. Its board reader dropped six parts on three of KiCad's eight sample boards. `import-nets.mjs` compares the nets in the conversion suite, and `z80_board`'s schematic and board agree now, but for four small differences that are in the source files. Schematics in the older format 31 (`pppp.dch`) came in without pins and wires; they are whole now too.
- [x] The gate, merge: passed 2026-12-30

## M16: utilities

What the code showed (2026-12-29): KiCad's `master` has no separate Image Converter any more. Import Graphics reads images too (black and white at a threshold, then traced: `BITMAP_IMPORT_PLUGIN`), in boards, footprints, symbols, schematics, and drawing sheets, and an image already on a board or sheet has Convert Image to Outlines. So the Image Converter here is our Import Graphics, not a new page. A project already downloads as a zip and a zip uploads as a project: that is KiCad's Archive and Unarchive.

### Decisions in M16

- The image's preview is what will be traced, drawn by KiCad's own code in the importer module, and it follows the slider while it moves.
- Threshold and Invert colors show only for an image; the DXF settings show only for a DXF. KiCad greys them out.
- Templates come from KiCad's own template library, at the version the build pins, beside the symbols and footprints. "Template" is a third choice under Start from on the New repository page.
- The PCB Calculator waits for M18.
- **Drawing sheets (f).** KiCad has one drawing sheet per program. Here every open document has its own (`core-harness/src/drawing_sheets.h`), and looking a document up or drawing it makes its sheet KiCad's. A page's settings are one piece per document (`board-page`, `sch-page`), merged per property like the setup pages, so a title someone else changes meanwhile isn't lost.
- Choosing one of KiCad's drawing sheets, or a file from the computer, embeds it in the board or schematic in the same edit: one undo, it works for a board alone, and it travels with the file. The project's own `.kicad_wks` files are listed too and stay files.
- The project's `.kicad_wks` files go into the folder of each open board in the browser, and beside the board's snapshot in the server's DRC and plots. An import of only those files doesn't reload open pages.
- KiCad's drawing sheets come from the same pinned template release as the project templates. One drawn for a paper size sets the paper with it.
- **The drawing sheet editor (g).** A project's `.kicad_wks` file is a live document, like a library file: edits are ops, so several people can edit it, with history and undo, and it is written to the project's file, which open boards and schematics then show. The core half is `core-harness/src/wks_document.h`.
- An item's state is JSON, not KiCad's text: its keys merge one by one, so two people can change an item's text and its position at once. Page defaults and margins are one more item, `sheet-setup`.
- Its page is `/<repo>/-/drawing-sheets/<path>`. The canvas is SVG drawn from the shapes the core returns (KiCad's own text layout and repeats), so hover, selection, and dragging stay in the page.
- Page Settings opens it: Edit for a project's drawing sheet, and Save a Copy for any other, which makes the one shown a file of the project first. A board without a project has neither: its sheet is embedded. The editor starts with the page (paper and title block) that Page Settings has; after that it's kept in the browser, per drawing sheet.
- KiCad's "Export to other sheets" boxes are a toggle on each field, shown only when the schematic has several sheets.

### Steps

- [x] a. Images in Import Graphics, on boards and in footprints: threshold, invert, preview, and a size whose ratio can be unlocked
- [x] b. Import Graphics in the symbol editor and on schematics
- [x] c. Convert Image to Outlines, for an image on a board or a sheet
- [x] d. New from template
- [x] e. Archive and unarchive: check that the zip holds the whole project, and that KiCad's own archive uploads
- [x] f. A project's own drawing sheet shows in its editors and exports, and is chosen in page settings
- [x] g. The drawing sheet editor: core (`drawing-sheet-smoke.mjs`), page (`app/test/drawing-sheet.mjs`), and the way in from Page Settings
- [x] The guide (`drawing-sheets.md`), tests, and gate steps (`drawing-sheet-smoke`, `drawing-sheet`)
- [x] A Gemini review of all of M16. Taken: buttons that stay in view on long dialogs, tabs on a phone, "All sheets" over its column, plainer texts and errors, the origin marked on the page. Not taken: that DRC doesn't read the drawing sheet (it does: it looks for variables with no value)
- [x] The gate, merge: passed 2026-12-30

## Item 9: KiCad's own tools that no milestone names

In increments, each its own commit. What is in them comes from reading the code against the private checklist.

- **9a, drawing on sheets:** rectangles, circles, ellipses, arcs, curves, polygons, text boxes, tables, and images (also dropped or pasted); points to drag on shapes, sheets, images, text boxes, and tables; Table Properties.
- **9b1, commands on sheets:** align, align to grid, justify, change type, increment, autoplace fields, lock, break and slice wires, select connection, sheet pins, table rows and columns with CSV, Paste Special, copy as text, select all, and repeat last item.
- **9b2, the rest on sheets:** rule areas, placing one sheet pin, unfold bus, lasso, assign net class, links, datasheet (`D`), keys for a symbol's reference, value, and footprint (`U`, `V`, `F`), hidden pins and fields.
- **9c1, boards, change what is selected:** mirror, swap, shape modification, polygons, zones, rule areas, lines, tracks, arcs, and outsets from a selection, unroute, break and fillet tracks, change track layer, delete a full track, and the Select menu (connection, net, net chain, unconnected, same sheet).
- **9c2, boards, with the pointer:** pack and move (`P`), move and copy with a reference point, move one by one, offset and trim or extend, get and move a footprint (`T`), take unconnected footprints along (`Shift+O`), the lasso, the 90° mode for zones, barcodes, and a table of corners.
- **9c3, boards, the view:** flip the board view, layer presets and viewports, outline modes (`K`), and how zones are shown.
- **9c4, boards, the rest:** stackup, characteristics, and drill tables, append a board, settings from another board, repeat layout, geographical reannotation, and the rest of the zone and teardrop tools. Also what M13 left: VRML and IDF export, bounding boxes, and missing model markers.

- **9d1, boards, by properties:** Find by Properties and by expression, keep or deselect one kind of what is selected, and Match Properties.
- **9d2, files between tools:** Compare with File (board, schematic), Specctra DSN export and SES import, Import Netlist, footprint association files (`.cmp`), and the footprint report (`.rpt`).
- **9d3, libraries:** bulk edit symbol library links, compare a placed symbol or footprint with its library, and pinned libraries.
- **9d4, small ones:** the ratsnest of the selected parts, Duplicate and Increment on boards, crosshair styles, keys for the side bars' controls (`plans/keyboard-shortcuts.md`; it replaces the "customizable shortcuts" that were here), bus syntax help, and a symbol per variant.

- **9d4, state (2026-12-30):** built: the ratsnest of the selection (a third choice of **Ratsnest** in the Display panel), the crosshair (full-window or 45°, beside Tool pointers), the side bars' keys, help on bus names and markup, and a symbol per variant. Duplicate and Increment needs nothing: on a board KiCad's action only numbers pads, which the footprint editor has.
- **9e, KiCad actions that are still missing** (found by comparing KiCad's action list with the guide and the app, `pcb_actions.cpp` and `sch_actions.cpp`):
  - [x] e1, board: Remove Unused Pads, Swap Layers, Global Deletions, Embed 3D Models (2026-12-30; `bulk_edit.cpp`, `bulk-edit-dialogs.ts`, `embed-models.ts`). The dialogs count before they change anything. Two models of one name that differ get two names; KiCad takes the first one for both
  - [x] e2, board: microvia stacks. Place Microvia Stacks (presets from Board Setup, or its dialog), Properties, Create Microvia Stack; KiCad patches 0204 (a stack's API message lost its via size and place) and 0205 (the tool without a frame). `via-stack-smoke` 44/44 on three boards, `via-stack` 8/8 on Chromium; not yet: Firefox, WebKit, WebGPU, the native build, KiCad's qa. The Interactive Offset Tool is there already (Set Offset Between Points)
  - [x] e2b (2026-12-30): a microvia stack while routing (`Ctrl+Shift+V`, or Place Microvia Stack in the route's menu): the route goes on from the stack's other layer. Not for differential pairs: only one of the pair's two vias would become a stack. `via-stack` 10/10 on Chromium
  - [x] e3, board: microwave shapes (gap, stub, arc stub, polygon, inductor; 2026-12-30). KiCad patches 0206 (the shapes without the frame) and 0207 (the polygon was empty once placed, its Size fields did nothing, an arc stub stopped short of its angle, net ties). Found on the way: in Split, a board tool chosen in the toolbar left the keys with the schematic, so `R` didn't turn a part being placed (`views.ts`). Not run: Firefox, WebKit, WebGPU, native build, KiCad's own tests.
  - [x] e4 (2026-12-30): **Increment References** in the Annotate Schematic panel (`SchIncrementAnnotations()`; it says first what changes and which new references are taken), **Download This Sheet** in the empty sheet's menu, and `Tab` / `Shift+Tab` through the highlighted net's items (also **Next Item** and **Previous Item** in the item card). Going to an item no longer zooms in until a pin fills the screen. Was: (Autoplace All Sheet Pins and Cleanup Sheet Pins are there already): Increment Annotations From, Save Current Sheet Copy As, Next and Previous Net Item
  - [x] e5, schematic: what is shown (directive labels, alternate pin icons, simulation marks, ERC errors, warnings, and exclusions beside the hidden pins and fields), and Copy as Image (KiCad's PNG plot of the sheet on the clipboard). `sheet-drawing` D22 and D23, `sch-exports` 8/8 on Chromium; not yet: Firefox, WebKit, WebGPU. ERC exclusions are now hidden at first, as in KiCad
  - [x] e6, Rescue Symbols and Remap Legacy Library Symbols: nothing to build. They are for schematics from KiCad 5 and earlier; the import already takes the cache's symbols and gives those without a library one of the project's own
  - Second look at KiCad's action list (2026-12-30), checked against the guide and the app. Still missing, in this order:
    - ✅ e7: a design's parts as a library (Export Symbols, Export Footprints): Save Symbols to Library and Save Footprints to Library on the ⋯ menu; the parts can be linked to the new library
    - ✅ e8 (2026-12-30): net chains in the schematic and on the board: a panel with the chains and the ones that could be made, create between two parts or pins, highlight, take a net out, other ends, and on the board the same highlight and ends. Taking a net out makes the chain smaller, or deletes it when one net is left (KiCad leaves it as it was). KiCad patch 0208 (a net chain's end pads). `net-chains-smoke` 95/95, `net-chains` 11/11
    - ✅ e9 (2026-12-30): design blocks: Place Linked Block, Update Linked Block, and Update Design Block from the selection, the sheet, or the board. `design-blocks` 12/12
    - ✅ e10 (2026-12-30): next and previous violation (`F4`, `Shift+F4`; the board's or the sheet's, whichever was clicked last), the grid and drill origins (set, move, reset; shared with everyone), and the last net again (`~`). The ratsnest of one part is there already (Ratsnest: selected). Migrate 3D Models isn't needed: a `.wrl` name finds its `.step` file. Left out: a symbol or footprint as SVG (Copy as Image and the plots cover it)
    - Not run yet for e2b and e8 to e10: Firefox, WebKit, WebGPU, the native build, KiCad's own tests for 0208, `router-smoke` (its board is on the build host)
    - ✅ e11a (2026-12-30): Rebuild on tuning patterns, via stitching, and microvia stacks; Update All Tuning Patterns; Rebuild Patterns and Stitching on the ⋯ menu. A request for each pattern, so the view stays alive on a large board (about 0.35 s each on the largest demo, 89 patterns), then one undo step. `via-stack-smoke` 52/52 on two boards, `generator-edit` 5/5 on Chromium; not yet: Firefox, WebKit, WebGPU
    - ✅ e11b (2026-12-30): sub-grids (KiCad's grid items): Place Sub-Grid on the Draw menu, their properties, handles, and layer switch; what is drawn, routed, moved, and placed snaps to them, and footprints turn with them. KiCad patches 0209 (copying them), 0210 (a footprint's shapes at odd angles came out as polygons, 1 nm off, over the API; this was so for every 45° part), and 0211 (the tool without a frame). `sub-grid-smoke` 26/26, `sub-grid` on Chromium
    - ✅ e12 (2026-12-30): the board's grid can be seen (Off, Dots, Lines, or Crosses in the Display panel; off at first), and custom grid sizes, across and down, for boards and footprints. `sub-grid` V1 and V2, `footprint-editor` P7
    - Not run yet for e11b and e12: Firefox, WebKit, WebGPU, the native build, KiCad's own tests for 0209 to 0211
    - ✅ e13 (2026-12-31): Router Settings (KiCad's twelve switches, kept in the browser), Optimize Tracks, and Spread Tracks with its gap and a card that says what to click. KiCad patch 0216 (a spread with no room changes nothing). `router-tracks-smoke` 28/28, `router-tracks` 9/9 on Chromium; not yet: Firefox, WebKit, WebGPU
    - ✅ e14 (2026-12-31): the arrow keys in every editor, item grids, the last two grids, a schematic grid, earlier views, and automatic placement ([plan](arrow-keys-and-grids.md)). KiCad patch 0217. `arrow-keys` 13/13 on Chromium, `board-moves-smoke` 62/62
    - ✅ e15 (2026-12-31): the color theme of a plot, for boards and sheets: KiCad's two, SharedCopper's, and one's own from the account (jobsets take KiCad's only, as desktop KiCad runs them too). `themes` T11 on Chromium
    - ✅ e16 (2026-12-31): Assign Footprints reads equivalence files (`.equ`), and a violation of DRC or ERC has the fix that KiCad suggests: in its `⋯` menu on the board, a button on the sheet. `cvpcb` 10/10 and `checks` K11 on Chromium
    - Firefox and WebGPU here, on a real GPU (2026-12-31): 34 browser tests each. Found and fixed: many items changed again before the server has the first change took a commit for each item and could end the page (`offline` O11); Fit or another sheet pressed while a followed view is on its way did nothing (`follow` W4); a schematic's plot couldn't be added to a jobset (e15's). The rest was the tests' own
  - **9f: what a last look at KiCad's menus found missing** (2026-12-31), in the fourth landing:
    - ✅ f1: design variants on a board: the panel, the variant shown in the canvas, the properties, 3D, Fabrication Outputs, Export 3D, and the Gerber viewer. `board-variants` 7/7 on Chromium, `board-commands-smoke` 187/187, `library-links-smoke` 124/124. In a project they are the schematic's, and Update PCB brings them over; both editors show the same one. What a part has in a variant travels as a property of its own (`Variant: <name>`), so undoing it leaves everyone else's edits alone. Gemini review: nearly all taken, among them the variant's name in the status bar; not: leaving out unpopulated parts by default in Export 3D (KiCad keeps them)
    - ✅ f2a: the board's Footprint Fields Table with its BOM. One table for both editors (`app/src/fields/panel.ts`; the core's `fields_table.h`), a small part per document. Everyone's changes show while yours wait; a row selects its footprints; the presets are a piece of the board's project file. Both tables now open in a wide column with the settings beside the rows, the first column stays in view, and a phone can edit a cell (before, the second tap opened the editor and closed it). `board-fields-smoke` 47/47, `board-fields` 9/9, `fields-table` 10/10. Reviewed by Gemini (four texts changed, pinned column, the variant named over the table).
    - ✅ f2b: the same table for a symbol library and a footprint library, and to look at and export for libraries one can't change. A derived symbol shows its parent's values in gray italics until it has its own; Related Symbols Only follows the symbol shown; presets belong to the account. Unlike KiCad's: a new field starts hidden on the drawing, and the export has every row (KiCad leaves out what is excluded from the BOM). KiCad patch 0220 (attributes of derived symbols are the root's: files don't store others). `library-fields-smoke` 60/60, `library-fields` 12/12, `library-editor` 39/39, `footprint-editor` 41/41, `library-loop` 24/24 on Chromium; not yet: Firefox, WebKit, WebGPU. Gemini review: taken, among them the table before its settings on phones and the whole table in the export; not: hiding the part's details while the table is open.
    - Found on the way: two people's edits at one moment could lose one of them, because each made the same teardrop again and the server refused the second whole. The page now makes a refused edit again without what is gone (`bb239589`; in landing 3).
    - ✅ f3: the Footprint Wizard in a footprint library: eleven kinds of package, their sizes, a live picture from KiCad's engine with the size being edited marked on it, and one undoable edit to add it. Built in (`app/src/library/wizard/`), because there is nothing of KiCad's to run: the one wizard that comes with KiCad 11 so far (`pcbnew/python/wizards/qfp/qfp.py`) is an empty file with an import. Plugins with the scope `footprint_wizard` follow when KiCad 11 and kicad-python have something that runs. KiCad's Footprint Checker finds nothing in any of the eleven. `footprint-wizard` 7/7 on Chromium, Firefox, and WebGPU
    - ✅ f4a: Repair Board and Repair Footprint: KiCad replaces IDs that several items share when it opens a board, and its menu item does the same again. Boards here kept them, though every edit names its item by ID (ten of KiCad's own demo boards have some). A board document now starts with one ID each (`BoardReplaceDuplicateKiids()`), derived from the old one so that the same file always gives the same board; `duplicate-kiids-smoke`. Nothing is left for a menu item to do. Boards uploaded before this keep theirs
    - ✅ f4b: "Labels on copper" in the Display panel (pad numbers, nets on pads, nets on tracks), and "Pad numbers" in the footprint editor's layers; `saved-views` S7 and S8, `footprint-editor` G10
    - ✅ f4c: "Subtract solder mask from silkscreen" for Gerbers and plots; `pcb-exports` F8
    - ✅ f4d: Track Skew, the relative skew of a differential pair, or of two tracks: the tracks tinted by skew along them, with the value under the pointer. KiCad's tool (`DIFF_PHASE_SKEW_TOOL`) ends with a click; ours stays on while the pair is tuned, and needs no pad marked as the source. `pcb-skew-smoke` 18/18, `track-skew` (Chromium, Firefox, WebGPU). On three of KiCad's demo boards 196 of 200 pairs work (the other four have tracks that don't join at their ends), in 0.02–0.4 s each. Patches 0221–0223
    - ✅ f4e: Compare Library with File, for symbol and footprint libraries, on the library's page (KiCad's `SYM_LIB_DIFFER` and `FP_LIB_DIFFER`): what differs in groups, both drawings to one scale, and the properties that changed. KiCad's takes a file and lets parts be taken from it; ours only compares (parts are taken with copy and paste, or by adding the file's library), also takes a folder, a `.zip`, or single footprints, follows edits by others, and works for who may only view. The file stays in the browser. `lib-compare-smoke` 19/19, `library-compare` 9/9 (Chromium, Firefox)
    - ✅ f4f: Find Symbols, KiCad's Footprint Users: the symbols of the libraries used here that can use a footprint, by a footprint filter, the Footprint field, or a pin map. Beside a footprint in the footprint editor and the footprint browser, for viewers too. The ones with as many pins come first; a search, a drawing, and why each is listed. KiCad's own symbols come from a new served index (`uses.json`, 173 KB compressed, read only by this dialog), which `symbol-uses-smoke` checks against KiCad's reading of all 22,911 symbols. `find-symbols` 7/7. On the way: KiCad's `tusb564.kicad_sym` holds a symbol named `TUSB564`, which the chooser listed by the file's name and couldn't place; symbols are now named by what's in the file
  - **9g: the last small gaps** (2026-12-31), from going through the feature checklist once more against what is built. Everything else on it is there, waits for a yes (below), or is for a command line rather than a web app. In the fourth landing:
    - Found on the way: two people who drew overlapping wires at the same moment each kept both, but a page opened later (and the server, after a restart) had only one, because KiCad's loader tidies up every file. An edit of the other wire then went missing there. A file that this engine saved is now loaded as it is (KiCad patch 0224, `sch-commands-smoke`)
    - Found on the way: an item pressed, held still for half a second, and then dragged stayed where it was, in the board, the schematic, and the libraries: KiCad's long click took the drag too. It goes on now, as in desktop KiCad, unless the menu of overlapping items came up (`footprint-editor` P2, `library-editor` P2, `sch-collab` T3)
    - ✅ g1: several labels at once: one per line in Add Label, placed click by click. `sch-collab` D3b and D10
    - ✅ g2: a new project from a Git repository (GitHub, GitLab, Codeberg, or any other host over https), with a branch and a token for a private one, and a choice when a repository or a `.zip` has several projects. The server fetches with `git` (`server/src/git-fetch.ts`): the latest files only, no redirects, no private addresses, size and time limits, three at a time; the token goes to that one fetch and isn't kept. `git-start`
    - ✅ g3: Delete Items, KiCad's Interactive Delete, in all five editors: what a click would take is bright, a footprint or a group goes as a whole, a locked item stays, and it stays on until Esc. `delete-items`
    - ✅ g4: Export Image for a library's symbol or footprint: SVG, PNG, or the clipboard. `part-image`
    - On Chromium (2026-12-31): `git-start` 7/7, `delete-items` 9/9, `part-image` 4/4, `library-editor` 39/39, `sch-collab` 65/65. Gemini review: nearly all taken
  - Found on the way, on `master` too: an edit made in a schematic while a design variant was shown didn't reach anybody else (`library-links-smoke` "variant edits")
  - Found on the way: in Split, a click in one of the board's panels gave the keys to the schematic
  - Found on the way: an ERC marker of another instance of a shared sheet kept a pointer to a closed canvas, so the server's next report could stop the engine after a look at an earlier version (KiCad patch 0218, `sch-commands-smoke`). A library saved by somebody while a page was opening its project made the page load again (`project-files` F11)
  - Found on the way: `layout`'s R5s and R6 failed now and then because the routes come out a little different each time and none of the long ones could be clicked; the test now takes shorter tracks too. A right-click on a selected pad under a track picked the track; it keeps the pad now, as KiCad does. In Split, a schematic panel had room for two lines; it gets half of the side bar's height now
  - Found on the way: an ERC run and then a deleted sheet (by anyone) broke the engine in every page that had the markers ("null function", "memory access out of bounds"): the markers pointed at the freed sheet. Fixed in `sch_erc.cpp` `SchErcForgetSheets()`; `sch-commands-smoke` checks it

Pin and gate swaps belong to the router's thread. Not started without a yes, because they are larger or new surfaces: translations, customizable toolbars, example projects, and a graphical rule editor.

### Decisions in 9a

- eeschema's own tools run one event at a time, as in the symbol editor (KiCad patches 0148 and 0149): `EE_GRAPHIC_TOOL` for shapes and text boxes, `SCH_POINT_EDITOR` for points. They push their commits themselves, so patch 0172 lets the host say what kind of commit that is, and ours records the ops. Tables and images are drawn by `SCH_DRAWING_TOOLS`, which gets host steps like the ones it has for sheets (patch 0173).
- Shapes don't hold back others' edits while they're drawn: each click is an edit of its own turn. Tables and images do, as sheets and symbols do.
- The shapes share one toolbar button with a menu: with a button each, the row was longer than most screens.
- A right-click menu came with 9a, because adding and removing corners needs one. It has what the Properties panel offers for the selection, the moves and turns, and the clipboard.
- A table's points are on its cells, as in KiCad: a column's width and a row's height.
- The points of what is selected are part of the selection's reply, so they are never out of date.

### Steps in 9a

- [x] KiCad patches 0172 and 0173
- [x] The core: tools, points, Table Properties; the symbol editor and boards on the same code
- [x] The page: tools, hints, pointers, dialogs, images dropped and pasted
- [x] Guide, shortcuts, browser test (`sheet-drawing`), a core test (`sch-shapes-smoke`), gate steps
- [x] Gemini review
- [x] The gate, merge: passed 2026-12-30

### Decisions in 9b1

- The core runs eeschema's own handlers (patch 0175) and says which commands would do something, so the right-click menu has only what applies. Repeat Last Item is the frame's in KiCad, so ours is written after it (`sch_commands.cpp`).
- Align goes to the item right-clicked (or the locked one), as KiCad's does. From the right dock's buttons nothing is under the pointer, so it goes to the outermost item.
- eeschema has no Distribute, so neither do sheets here.
- Paste Special is a small menu at the pointer instead of a dialog. `Ctrl+Shift+V` waits for the browser's paste event, so there is no permission question.
- Removing unmatched sheet pins doesn't ask first: it can be undone.
- Someone who only watches gets the commands that change nothing: select connection, rows, columns, all; copy as text; a table's CSV.
- Repeat Last Item is `Insert` (`F1` on a Mac), KiCad's keys.

### Steps in 9b1

- [x] KiCad patches 0174 and 0175; the core's commands
- [x] The page: menu, keys, align buttons
- [x] Guide, shortcuts, browser steps (`sheet-drawing` D12 to D16), a core test (`sch-commands-smoke`), gate step
- [x] Gemini review. Taken: a hint with Cancel while a key's move goes on, a Paste Special menu that says what each choice does, icons for every command, Break and Slice next to the moves, plainer names, guide wording. Not taken: another word for a symbol's "Reference" field (it is the field's name in the file)
- [x] The gate, merge: passed 2026-12-30

### Decisions in 9b2

- No tool for clicking items away one by one: `Delete` already deletes the item under the pointer, the right-click menu has Delete, and on a phone you select, then delete.
- The lasso is a way for the Select tool to drag, so it stays on after another tool ends. Clockwise takes what is inside, counterclockwise what it touches, as in KiCad.
- Unfold Bus is in the bus's menu, with its nets, instead of a tool that then asks for one.
- Assign Net Class writes Schematic Setup's assignments, through the same code, so the board gets them too.
- Hidden pins and fields are this browser's setting, not the project's: nobody else sees them.
- A link opens in a new tab without access to ours; a link to a sheet shows the sheet; a datasheet kept in the schematic is downloaded.
- A rule area follows the 90° mode (KiCad draws it at 45° then). That mode closed a polygon over its own sides, on boards too: patch 0177.
- A menu in a dialog may reach past the dialog's edge (`PopupMenu` keeps it in the window), so it no longer covers its own button.

### Steps in 9b2

- [x] KiCad patches 0176 and 0177; the core's commands, links, lasso
- [x] The page: tools, menu, keys, the net class dialog, View
- [x] Guide, shortcuts, browser steps (`sheet-drawing` D17 to D22), more of `sch-commands-smoke`, gate map
- [x] Gemini review. Taken: a hint for the lasso with what each direction selects, only Cancel until an unfolded label is placed, the sheet pin's name in its hint, the View button pressed while something hidden shows, a tidier net class dialog, wording. Not taken: a scroll cue for the toolbar (its edge fades already)
- [x] The gate, merge: passed 2026-12-30

### Decisions in 9c1

- The work of KiCad's edit and conversion tools moved into functions that take the items and a commit (patch 0178), and the selection tool runs its own actions as host steps (patch 0179). The core says which commands fit the selection, by KiCad's own conditions, so the right-click menu has only those.
- The same commands are in the footprint editor, without what only a board has.
- Create Zone and Create Rule Area ask for the outline and the zone's settings in one dialog, where KiCad shows two. A new zone starts with the net the selected items share.
- Locked originals stay when "Delete the originals" is on, and the status line says so.
- `Ctrl++` and `Ctrl+-`, KiCad's keys for a track's layer, zoom the page in a browser. **Move to Layer** is in the menu instead.
- `Backspace` on selected tracks is Unroute Segment, as in KiCad. On anything else it deletes.

### Steps in 9c1

- [x] KiCad patches 0178 and 0179; the core's commands
- [x] The page: menus, dialogs, keys, the footprint editor
- [x] Guide, shortcuts, browser tests (`board-commands`, `footprint-editor` G7), a core test (`board-commands-smoke`), gate steps
- [x] Gemini review: applied, except lowercase "from" in "Route Selected From Other End" (KiCad's name, used elsewhere too)
- [x] The gate, merge: passed 2026-12-30

### Decisions in 9c2a: ways to move

- The pointer's position goes to the core, and KiCad's own grid helper says where the move lands (`core-harness/src/move_aim.h`). Before, the page rounded the offset to the grid itself, so nothing could snap to a pad.
- `Shift` is KiCad's "no snapping to items", and `Ctrl` its "no grid", on boards and in the footprint editor.
- **Snap to** (Pads, Tracks, Graphics, All layers, Alignment guides) starts all off on a board, as in KiCad: the grid is what a board is laid out on, and guides can take a part off it. In the footprint editor, pads and graphics start on.
- KiCad's guides did nothing for footprints unless graphics were magnetic too: patch 0180.
- Move Individually goes in the order the items were selected. `Tab` skips one, and `Esc` stops.

### Steps in 9c2a

- [x] The core: aiming a move, Pack, Grab Nearest Unconnected, a picked point, Mirror about a line, Copy with Reference; patch 0180
- [x] The page: Move menu, notes on what the next click does, Get and Move Footprint, Set Offset Between Points, Snap to
- [x] Guide, shortcuts, a core test (`board-moves-smoke`), a browser test (`board-moves`), gate steps
- [x] Gemini review. All 15 points taken: the footprint list was unstyled on boards, "All layers" is off until something snaps, the first picked point is marked, clearer prompts and guide wording
- [x] The gate (with 9c1's), merge: passed 2026-12-30

### Decisions in 9c2b: shapes, zones, and barcodes

- Trim Shape and Extend Line or Arc are KiCad's own (patch 0181). They work on what the pointer is over, not on the selection, so starting one clears it. They are in the Draw menu and, with a shape selected, under Modify Shapes.
- **Line angles** (45°, 90°, or any) are one setting for lines, polygons, zones, and rule areas, in the board and the footprint editor, on the tool's note and with `/` or `Shift+Space`. The default is 45°: the guide always said so, zones did it, and lines on boards drew free. KiCad's own setting also holds every edit handle to those angles (a rectangle's corner then has 8 directions to go), with nothing on screen to say so. Here handles stay free (`FREE_ANGLES` in `point_edit.cpp`).
- KiCad gives each horizontal or vertical line a constraint while an angle mode is on, because there the mode is chosen. Here 45° is the default, so a drawn line's end could no longer be dragged off its axis. Such lines stay free (patch 0183); lines that start on a line's end are still tied to it.
- **Barcodes**: Add Barcode is one click and a dialog, with the barcode drawn as you type; a new one is a 10 mm QR code, and the next starts as the last one was.
- **Corners** are a table under Properties, not KiCad's separate pane: it is where the item's other numbers are.
- The lasso is a selection tool of its own beside Select, as on sheets. A drag that starts within KiCad's 20 pixels of a selected item moves that item, lasso or not.

### Steps in 9c2b

- [x] Trim Shape, Extend Line or Arc; patch 0181
- [x] Lasso on boards
- [x] The 90° mode for zones, and for lines and polygons
- [x] Barcodes; patch 0182 (a barcode's change by the API, or by someone else, kept only its knockout and lock)
- [x] Lines drawn at the default 45° get no horizontal or vertical constraint of their own; patch 0183
- [x] A table of a shape's corners
- [x] Copy as text, increment
- [x] Guide, tests
- [x] Gemini review. 17 points taken; not "…" on Add Barcode, a tool whose first step is a click
- [x] The gate (with 9c1's), merge: passed 2026-12-30

### Decisions in 9c3: how a board is shown

- **Presets and viewports are the project's**, as in KiCad (`board.layer_presets` and `board.viewports` in the project file): everyone has them, and saving or deleting one is an edit that can be undone. What is shown, flipped, or drawn as outlines is each person's own (view state).
- **All, Front, and Back** are KiCad's All Layers, Front Layers, and Back Layers presets, so Back flips the view too. KiCad's own presets leave tracks, pads, and other objects as they are, and bring back what a project's preset changed. "Inner Copper Layers" is offered only on a board that has some.
- A preset that hides the active copper layer picks one that shows.
- In a flipped view everything goes by what is seen: rotation, Align to Left and Right, boxes, and the lasso. The status bar says "Flipped view" and turns it back.
- KiCad's quick switchers (Ctrl+Tab, Shift+Tab) are left out: browsers keep the first, and the second moves the focus.
- The right dock scrolls when its panels need more than the window's height. Before, the Layers list was squeezed to nothing.

### Steps in 9c3

- [x] The core: presets, viewports (`saved_views.cpp`), flip, outlines, zone display
- [x] The page: Layers and Display panels, menus, `K`, the footprint editor's Flip View and outlines
- [x] Guide, shortcuts, unit test, a core test (`saved-views-smoke`), a browser test (`saved-views`), `footprint-editor` G10, gate steps
- [x] Gemini review. All 14 points taken, some in other words
- [x] The gate (with 9c1's), merge: passed 2026-12-30

### Decisions in 9c4: the rest of the board editor

- **Tables that follow the board send no edits of their own.** A stackup table's and a drill chart's cells are worked out from the board on every copy, with ids that come from the table and the row, so all copies stay the same. Only placing one or changing its properties is an edit.
- Board Characteristics is an ordinary table, made once (KiCad's too).
- All of them go on a layer for drawings or comments, never on copper or silkscreen by accident, and that layer is shown.
- **Drill symbols are kept when holes change**, KiCad's default. The edit that brings a new kind of hole to a board with a drill chart or map records its symbol in the same undo step.
- KiCad's Drill Groups dialog is "Drill Symbols" here, as choosing them is what it's for. What makes a group stays in Board Setup > Drill Chart, with a button that leads there.
- **Reannotate by Position takes the schematic along**, on by default, as one undo step of both. KiCad leaves that to Update Schematic from PCB. Nets without a label are named after a pin, so the board's nets take the schematic's new names in the same step (`project_nets.h`, shared with pin swaps).
- Its dialog lists the new references as the choices change, in place of KiCad's report. A reference that only the schematic uses isn't given out.
- **Append Board** takes one of the person's other boards or a file (converted first if another tool made it), and follows the pointer like a paste. Layers it needs are added in the same undo step. Nets with the same name join, automatic ones stay apart. References stay, and the dialog names the ones both boards use.
- **Settings from another board** shows how much of each group differs before anything changes, where KiCad only fills the pages of Board Setup. It is one undo step for the board and the schematic. Layers, stackup, and finish go together, and what a missing layer would delete is said first. A board without its project file or rules file only turns those groups off.
- Zone tools, thieving, and placement rule areas were already there.
- **Repeat Layout's dialog sits beside the board and dims nothing** (`look-around.ts`): the board shows the copies as a preview, on this page only, and can be moved and zoomed meanwhile. Collaborators get one edit at the end. Circuits go by their sheets' names.
- Edit Teardrops was there but for the highlighted net, which it now starts with.
- **VRML and IDF are KiCad's own exporters**, only in the module with OpenCASCADE that Export 3D loads. IDF's two files come in one zip. VRML's choice of parts works by hiding the other models on the worker's copy.
- GLU's tessellator, which VRML needs, is built from Mesa's sources (`build_glu` in `scripts/wasm/deps.sh`) and replaces the stub.
- **A block stands where a part's 3D model is missing**, on by default and left out of saved images. KiCad shows nothing there. Bounding boxes are KiCad's, off by default.
- Overlapping courtyards always show during a move, as in KiCad.

### Steps in 9c4

- [x] a: board characteristics, stackup table, drill chart, drill map, drill symbols: core, page, guide, a core test (`board-tables-smoke`), a browser test (`board-tables`), gate steps
- [x] a: Gemini review. 12 of 13 points taken as they are, one in other words
- [x] b1: Reannotate by Position (KiCad patch 0184): core, dialog, guide, a core test (`board-reannotate-smoke`), a browser test (`board-reannotate`), gate steps
- [x] b1: Gemini review
- [x] b2: append a board: core (`BoardAppendPreview`, `EditAppendDrag`), dialog, guide, a core test (`board-append-smoke`), a browser test (`board-append`), gate steps
- [x] b3: settings from another board: core (`BoardProjectPiecesSet`), dialog, guide, a core test (in `saved-views-smoke`), a browser test (`import-settings`), a gate step
- [x] b2, b3: Gemini review of both dialogs
- [x] c: Repeat Layout (KiCad patches 0185, 0186, 0190): core, dialog, guide, a core test (`repeat-layout-smoke`), a browser test (`repeat-layout`), gate steps
- [x] d: Edit Teardrops starts with the highlighted net
- [x] e: VRML and IDF export (KiCad patches 0187 to 0189, 0191; `export-3d-smoke`, `view3d` D15), bounding boxes and missing model blocks (`view3d` D18), courtyard conflicts during moves (`board-moves` V11, `board-moves-smoke`)
- [x] c, e: Gemini review. All 15 points taken
- [x] The gate (with 9c1's), merge: passed 2026-12-30

### Decisions in 9d1

- Find by Properties is two more ways to search in the Find panel, not a dialog: **Text**, **Properties**, **Expression**. KiCad's dialog has the same two behind tabs, and its list of properties is the same as in the Properties panel.
- The count comes before the click: the button says how many items match while the search is being made. An expression with a function (other than `getField()`) is only checked while it is typed, since a function may look at the whole board for each item.
- Filter Selected Items is no dialog either. The inspector counts each kind of what is selected; a click keeps only that kind, and its `×` deselects it. The same for locked items.
- Match Properties is a tool that stays on, with KiCad's own catalog of what may go where (`tools/match_properties.h`). Each click, and each box, is one undo step. What is copied is the browser's choice, as it is a preference in pcbnew.
- A property that expressions have no form for is left out when a search becomes an expression, and the panel says which. These are numbers without a unit, optional overrides, custom properties, and yes/no values that some of the items don't have.

### Decisions in 9d2

- **Compare with File…** is one entry in the `⋯` menu for the board and the schematic. What was chosen says which of the two it is about, and a zip can be about both. The history shows the result as it shows a version's comparison, so there is no new surface.
- The server finds the difference (`DocSession.compareFile()`), as for versions. Items are the same when their ids are. Wires, junctions, and no-connects that only got new ids are matched by place, as imports do.
- A sheet file is matched by name, then by its own id, which it keeps when it's renamed. A file that is neither is refused, not guessed.
- Anyone signed in who can view the design can compare. Without an account it's refused, since the server has to read a file of theirs.
- **Import Netlist…** goes through the code behind Update PCB from Schematic (`core-harness/src/board_netlist.cpp`), so both report the same changes. The page reads the file, and the browser's core makes the edit, as with other board edits. Parts are matched by ID, or by reference when no ID in the file is on the board.
- **Import Specctra Session…** goes through the autorouter's session import. An autorouter run from SharedCopper still changes only tracks and vias; a file's session also moves parts, as KiCad's does.
- DSN, footprint report, and footprint associations are entries in Fabrication Outputs. The `.cmp` import is a button in Assign Footprints, which shows its assignments as picks before anything is applied.
- Found on the way: KiCad's netlist parser never ended on a file that was cut off halfway (patch 0203).

### Steps in 9d2

- [x] Compare with File: server, page, guide, a unit test, a browser test (`compare-file`)
- [x] Specctra: DSN export, SES import
- [x] Import Netlist
- [x] Footprint association files (`.cmp`)
- [x] Footprint report (`.rpt`)
- [x] Core test (`board-files-smoke`), browser tests (`board-files`, `cvpcb` C8), guide, gate steps
- [x] Gemini review. 16 points, nearly all taken. Not: listing the `.txt` and `.asc` netlist extensions in the guide
- [x] The gate, merge: passed 2026-12-31

### Decisions in 9d3

- **Edit Library Links is the third action of the Change Symbols panel**, not a dialog of its own: it asks the same question (which library symbol) for all symbols at once.
- **Compare with Library shows both drawings at one scale**, and `/` puts one in the other's place: a small change is easier to see as a jump than side by side.
- Nearly every placed symbol has a value and a footprint of its own, so when only fields differ, the dialog says that the drawing and pins match.
- **Pins are personal** (KiCad keeps them with the user's settings too), beside the ones a project's `.kicad_pro` has.
- Found on the way, both on `master` since M12 d: Update Symbols from Library made no edit that others got when only the drawing had changed, and undoing Change Symbols lost the old drawing when no other symbol used it. A symbol's state took its definition from the sheet file as it was after the edit. Now it has its own, and a group that covers every symbol of a definition replaces it (`core-harness/src/sch_collab.cpp`).

### Steps in 9d3

- [x] a: Edit Library Links; b: Compare with Library: core, page, guide, a core test (`library-links-smoke`), a browser test (`library-links`), a unit test, gate steps
- [x] c: Pinned libraries: the choosers, the library browsers, and Assign Footprints; browser tests (`library-loop` K1 to K3)
- [x] Gemini review. 16 points, all taken, some in other words
- [x] The gate, merge: passed and merged 2026-12-31

### Steps in 9d1

- [x] Core (`properties_tools`), page, guide, a core test (`find-properties-smoke`: every property of every kind of item, and the expression each search makes, on whole boards), a browser test (`find-properties`), gate steps
- [x] The Properties panel lists the choices again (see Findings); `item-properties` I15
- [x] Gemini review. Nearly all of its 18 points taken. Not: "Couldn't reach …" (the rest of the app says "can't be reached")
- [x] The gate, merge: passed 2026-12-31

## P6: project lifecycle

### Decisions

- **Make a Copy** is on the project's `⋯` menu for anyone signed in who can see the project, so it also serves as a fork of a public one. It opens New repository with the copy as what to start from, where the name, the organization, and the folder are chosen. A copy takes everything as it is now, live edits and the repository's other files included, without the history.
- A copy with another name renames what KiCad's own project Save As renames: the files named after the project, the project's name in the sheets' instances, and the root sheet's name on the board's footprints. Libraries keep their names, so that nothing that points at them breaks.
- **Project Files** is a page of its own, `/<repo>/-/files[/<folder>]`, reached from the `⋯` menu and the repository's settings. `repo-model.md` planned the file browser at `/-/tree/<ref>`, but that shows what a commit has, and its address for the default branch already leads to the project. This page shows the project as it is now.
- KiCad files open in their editors, other files in a new tab. Everything downloads, KiCad documents in the format of the Export button's default (KiCad 10).
- **Files that aren't KiCad's** (README.md, firmware, datasheets) stay in the repository and nowhere else, as `repo-model.md` has it: adding or deleting one on the page is a commit by that person. `repo-model.md` also planned a staging area for them, for when git runs in a container of its own. That comes with the container.
- KiCad files go through the import that Update Files uses, with its check of what would change.
- Sheets, the board, and the project file can't be deleted here: they go when the design stops using them.
- Renaming or moving a single file isn't offered: tables and footprints refer to them by path.
- **A project without a board gets one from the empty PCB pane, and a board alone gets a schematic** from its `⋯` menu. Both keep what was there, history included.

### Steps

- [x] a: git side: list, add, delete, and copy the repository's other files (`FileGitBridge`), checks in `git-overlay-test`
- [x] b: Make a Copy: server (`copy-project.ts`, `copyApi`), New repository (`/new?copy=`), menu, guide, checks in `project` (P22), `access-test`, and `git-overlay-test`
- [x] c: Project Files: server, page (`pages/files.ts`, `pages/file-list.ts`), guide, tests (`project-files`, unit `file-list`). A project file exactly as downloaded no longer counts as a change of settings, in Update Files too
- [x] d: add a board or a schematic: server (`newBoard`, `addSchematic`; an import or a push may add the board), page (`new-board.ts`), guide, tests (`other-half`)
- [x] Gemini review of all of it. Taken: row actions that always show, a first board named as the PCB it is, a button to choose a board, focus on a dialog's main button, contrast, titles that follow the choice on New repository, plainer errors, guide gaps
- [x] The gate, merge: passed 2026-12-30

## P2: sharing one project

### Decisions

- A project has **members of its own**, viewers and editors, on the pattern of folder members: the role reaches that project alone and only ever raises what someone has already. Its owners stay the organization's and folders' owners.
- An **invite link** makes people members. It has a role, an end (or none), and a number of people (or no limit). Only a hash of its code is kept, so it is shown once.
- Opening a link changes nothing, so a chat's preview doesn't use it up; joining takes a click and a sign-in. Whoever has that access already goes straight to the project. A link for viewers never lowers an editor.
- Revoking a link leaves the people who joined. They are removed one by one, and their open pages stop.
- The Share dialog has all of it, for the project's owners. Members see only their own role, and can leave.
- An editor of one project may read its organization's libraries, since the project uses them. A viewer may not.
- The comment role comes with B2.

### Answered

- On a server where sign-up is by invitation, a project's invite link doesn't let someone new make an account (Cameron, 2026-12-29: "No"). Sign-up stays with the server's admins.

### Steps

- [x] Server: tables, access, routes (`repo-share.ts`), checks in `access-test`
- [x] The Share dialog (`share-people.ts`) and the link's page (`pages/join.ts`), guide, a browser test (`sharing`)
- [x] Gemini review: the people first and the addresses last, a newcomer on an invite-only server told what they need, plainer errors, the dialog closes when access ends
- [x] The gate, merge: passed 2026-12-30

## P5: touch, Safari and Firefox, load time

### Steps

- [x] a. Look around, select, move, and draw by touch, on the board, the schematic, the libraries, the Gerbers, and the drawing sheet (`app/test/touch.mjs`, gate step `touch`; KiCad patch 0193)
- [x] b. Edit by touch: a bar at the bottom of the canvas with what needs a key (Rotate, Flip, Delete, Cancel, Finish), and adding to a selection (`app/src/touch-bar.ts`); one panel at a time on a phone (`app/src/phone-panes.ts`); hints that say what a finger does (`app/src/fingers.ts`)
- [x] c. Safari and Firefox: the library and drawing sheet suites with Playwright's WebKit and Firefox (gate step `browsers`), the modules' memory, the clipboard, and iPhone fields. The board's and the schematic's suites have run in Chromium only
- [x] d1. Size: the board module without eeschema, and the dead weight below
- [ ] d2. Measure the first load with the gate's build, then the phase 0 benchmark (results in `plans/private/`)
  - Sizes (2026-12-31, the gate's optimized build, brotli as the server sends it): a board on its own 8.3 MB of engine (37.3 MB unpacked), a project or a library 10.6 MB (50.5 MB), Gerbers 4.0 MB (16.7 MB); the page's own code 0.41 MB for the editors, 0.26 MB for a library, 0.13 MB for Gerbers. At 50 Mbit/s the engine is 1.3 to 1.7 s of a first visit, and comes from the browser's cache after that
  - Left: seconds until the first frame, on a quiet machine, for small, medium, and large boards
  - Two small drawing differences in Firefox only, in tests on Windows: `sheet-drawing` D7 and `view3d` D14
- [x] Guide and Gemini review
- [x] The gate, and merge: passed 2026-12-30

### Decisions

- **One place reads the fingers**: `app/src/touch.ts`, for `BoardView` (board, schematic, libraries, Gerbers) and `SheetView` (the drawing sheet). A mouse or a pen keeps its path. The 3D viewer has its own already.
- **Two fingers always move and zoom the view**, also in the middle of a tool or an edit, about the middle of the fingers. When one is lifted the other goes on moving the view.
- **With the Select tool, a drag moves the view**, unless it starts on something selected: that moves the item. A tap is a click. So nothing moves that wasn't picked first, whatever Left drag is set to.
- **Holding a finger still** for 450 ms opens the context menu when it's lifted, and draws a selection box when it moves on instead.
- **With a drawing tool, a drag aims**: the preview follows a crosshair above the finger, which the finger would hide otherwise, and lifting it clicks there. A tap clicks where it is. The same goes for something that follows the pointer after Move, Paste, or Duplicate.
- Tools with a drag of their own (Measure, Renumber Pads) keep it.
- **A double tap** is a double click. Where there is no tool it zooms in.
- **A finger reaches further than a mouse**: KiCad finds items within 5 device pixels, less than 2 CSS pixels on a phone. The reach is 5 CSS pixels for a mouse and 16 for a finger, in the core (`KIGFX::PointerReach()`), so clicks, handles, and the choice among several items agree.
- The view glides on after a flick. A touch that stops it is not a tap.
- **The bar's buttons press the keys**, so each editor has one place that says what R or Esc does. It shows while fingers are in use, and goes when a mouse is.
- **On a phone the canvas has the screen, and one panel at a time opens under it**, from a bar with a button for each panel. It starts folded, opens and folds with a tap or by dragging the bar, and each page remembers it on that device. A panel that something asks for (Properties, DRC) opens; a selection only changes which panel shows when one is open already. Desktop layouts are as they were.
- **Hints follow the pointer**: "Tap" for "Click", no key names, "Touch and hold" for "Right-click", as soon as a finger touches the page (`tapText()`), so each text is written once.
- **The page makes the modules' memory** (`app/src/module-memory.ts`): up to 4 GB as they are built, and 2 GB, 1 GB, or 512 MB where a browser refuses that. An iPhone sets aside a shared memory's whole maximum when it is made (WebKit bug 255103).
- **Paste comes from the browser's paste event** in every editor, so no browser has to ask. A copy starts its clipboard write as the key is pressed, which Safari requires. Duplicate leaves the clipboard alone.
- **iPhones and iPads get 16 px fields** (`app/src/ios.css`): a smaller one zooms the page in when it's tapped, and an editor has no way back out. Pinching still zooms everything but the canvases.
- **`kicad-web-board` links nothing of eeschema.** The board's code reaches the schematic through `HEADLESS_FACES` only; what an instance without a schematic can't do says so. The build fails if that changes (`core-harness/no-eeschema.cmake`), and the gate runs the board's core tests on it (`board-module-smoke`).
- **A footprint library's page keeps the full core**, though the board module would nearly do: most people come to it from a project, which has the full core in the browser's cache already.
- **Every editor's tools are one row on a phone**, which scrolls: the schematic's join the page's own buttons in the top bar, and a library's or a drawing sheet's view settings follow its tools.
- **A finger that stays on a button sees its name** (`attachTooltip()`), and then doesn't press it. The routing buttons have their names under them, as icons alone don't say enough there.
- **Select More** makes a tap add to the selection or take away, as Ctrl+click does, until the selection is cleared or a tool starts.

## B8: together

### Steps

- [x] a. Follow mode (`app/src/collab/follow.ts`, `app/test/follow.mjs`, gate step `follow`), in every editor
- [x] b. Offline: edits made offline survive a closed or crashed tab (`app/src/collab/unsent.ts`, `app/test/offline.mjs`, gate step `offline`), and an edit that others got in the way of is made again on the document as it is (`collabRedo()` in the core)
- [x] c. Soft locks: an area that somebody reserves, and whatever somebody is moving (`app/src/collab/areas.ts`, `app/test/areas.mjs`, gate step `areas`)
- [x] Guide (`docs/guide/together.md`), Gemini review
- [x] The gate, merge: passed 2026-12-30

### Decisions

- **A click on somebody's circle follows them.** It ends the way it does in other tools for working together: by moving the view, a press on the canvas, or Esc. Selecting something on the panels doesn't end it.
- **The follower sees all of what the other sees**, so a phone zooms out to hold a wide screen's view.
- **A person is a page, not a session.** A project's page is on two documents (its board and its schematic), so each page has a random id that both presences carry.
- **Two people who follow each other stand still.** Otherwise each view would grow to hold the other's, without end.
- In the 3D view nobody is followed: the follower is told, and keeps the board.
- **What waits is sent without asking**, on top of what others did, as this page's own edits: undo takes them back. The home page lists documents with waiting edits, as nobody else can see that they exist.
- **A reserved area asks, it doesn't lock.** A change in it is taken back with one button to make it after all (Edit Anyway), so nobody has to wait for somebody who left a tab open. The server doesn't check areas: they are presence, and end with the page.
- **An item is in an area when its middle is.** Only changes to what is selected (or under the pointer) are asked about, not new items, nor commands for the whole document.
- **A move doesn't begin** on what somebody keeps; other drags (a track with the router, a corner) spring back when they end, with the same button.
- **Opening a document offline isn't part of this.** It needs the app and the document kept in the browser (a service worker). A tab that is open goes on working.

## Findings

- **Board Setup dropped what was typed while Apply was under way**, silently: the panel took its whole draft as applied. That was the test that failed a different step each run. It is on the site today; fixed on this branch.
- **`Z` drew a rule area** after one had been selected, since the panel's settings stayed that rule area's. Fixed on this branch.
- **`E` right after a click did nothing** while what was clicked was on its way. Fixed on this branch.
- **An offline edit near a teardrop was refused whole** when somebody else had touched the same part: both had replaced the teardrop, and the second removal found nothing. Zone fills were resent as they were on the old board. It is on the site today; fixed on this branch by making such edits again.
- **A flick on a busy phone didn't glide**, as its speed came from when the page heard of the finger's moves, not from when they happened (`touch` F1 under load).

- **Firefox has all the editors need** (isolation, shared memory, a canvas in a Worker, WebGPU): the library and drawing sheet tests pass in it (`--browser firefox`). Playwright's WebKit for Windows has no `OffscreenCanvas`, which Safari has, so it can't run the editors here; its WebKit for Linux, in the test image, does. The server sends COEP `require-corp`, so Safari's missing `credentialless` doesn't matter.
- **Any test runs in another browser** with `BROWSER=firefox node --import ./app/test/other-browser.mjs app/test/<test>.mjs …`. Firefox gives a page whole pixels for the pointer where Chromium gives fractions, so a click that a test aims between two things can hit the other one: `project` P6 (a symbol's value beside it), `pcb-drawing` D9, and `layout` R5s and R6 fail there for that alone.
- **WebKit 27.2** (Linux, the test image's) passes the library, footprint, symbol, and drawing sheet tests. The one failure was a race: a reply saying what's selected cleared the drag that others see, until the pointer moved again. Fixed in the symbol editor.
- **What the modules carried without using it:** KiCad's tables of simulator model parameters were 3.4 MB of code (one template instance for each combination of text lengths), its icon list 1.4 MB, its OpenGL canvas 0.5 MB, and the board module had 228 objects of eeschema.
- KiCad's canvas keeps the middle of the view when its size changes. Moving the view for a panel that opens does it twice.
- **Undoing Group with the group selected left its members marked as selected**, hidden and impossible to select. It is on the site today; fixed on this branch (`SelectionReleaseGroup` when an edit removes a group).
- **Looking up an id that isn't on the board scans all of it**, so an edit that adds many items took their number times the board's size: on a large board, Repeat Layout took 5.9 s and applying it on another copy 14.6 s. With `ITEM_LOOKUP_SCOPE` (KiCad patch 0186) it is about 1 s and 0.3 s. Every large edit and undo gains.
- **Properties with choices were shown as plain text** (layer, net, pad shape, footprint type, font: the live site has it, too). KiCad keeps two lists: `GetChoices( item )` for a property whose choices depend on the item, and `Choices()` for all others. Ours asked only for the first, so a net was a number to type. No test had looked at one. Fixed with 9d1; agents' `set_properties` takes a layer or a net by its name now, as its description says.
- KiCad's Find by Properties makes expressions that its evaluator refuses (`A.Locked == true`: `Unrecognized item 'true'`), and a length such as `1.001mm` never equals a property (patch 0202).
- KiCad's own bugs found in 9c4, fixed by patches and listed in `docs/upstream/README.md`: the IDF export's user origin in the wrong unit (0188), Update Linked Layouts losing the link (0190), IDF files' month one too low (0191).
- The gate's `library-tables` and `project-sync` failures were the checks' own: a design block may be older than the project, and Update PCB has had eight switches since M12 e.
- The first whole-branch gate (`all1`, on `b0899f3a`, so M12 e/f, M13, M14, M17, M16, 9a, and 9b) found gaps in the checks themselves: `convert` compared schematics byte for byte, though KiCad's importers order them by memory address (now `canon-project.py`); its DipTrace sample loses connections in KiCad's importer (`ISSUES.md`); `import-graphics` has the same order question in one DXF; the board setup oracle didn't know the page settings piece; `library-tables` expected design block libraries in the wrong order.
- **A page applied each of its own board edits a second time when the server sent them back.** An item's state names its board's id, which was random on every copy, so the echo never matched. A small edit cost little; placing a 9,000-item board took over a minute and crashed pages. Every board now has the same fixed id (`nameBoard()` in `harness.cpp`), and the page skips an echo that matches what it has. Schematics never had this.
- Zones pasted or placed with their fills weren't connected until a refill: their triangles are made now too (`TriangulateFills()`).
- The gate's `sch-collab` failed T2 and T9 with software WebGPU only: fixed waits after a click and a tap. Both wait for the selection now.
- The gate's `pcb-drawing` found a real one: each tool limited what it tells the others to every 30 ms and dropped what came in between, so the last position of a cursor, a drag, or a shape could stay unsent. The limit is the session's now (`CollabSession.presence()`), which always sends the last state, and the end of something at once.
- **Another copy of a board showed connections as unrouted after a zone was refilled** (39 on KiCad's `pic_programmer` demo): a fill arrives as outlines, and KiCad finds what it joins through its triangles, which only reading a file made. Also after an undo. It is older than this branch. `collabApply` now makes them; `board-reannotate-smoke` compares the copies' unrouted connections.
- KiCad's 90° angle mode doesn't reach its edit handles: `Is45Limited()` is true for it too, and `PCB_POINT_EDITOR` asks `Is45Limited() ? 45.0 : 90.0`. It doesn't matter here, as handles stay free.
- KiCad's snap-line manager also offers the line of a shown alignment guide as a point to snap to, above the alignments themselves. A move at any angle clears its directions, as `EDIT_TOOL` does.
- Five core tests counted a failed check as passed when its details had `ok: true` in them (collab, mcad, router, tuning, zones). Fixed; none had hidden a failure.
- A push is refused when a commit in it adds a private name, plans included: check `git diff` for them before a commit.
- The native harness didn't start on the build host twice (`all2`, `all3`), as KiCad doesn't export the view presets' names from kicommon: patch 0192 exports them, and `build-native.sh` starts the harness once, so the build fails instead of every step after it.
- Undo of a net class change on the schematic leaves the board's copy as it was. It was so before Assign Net Class: `ISSUES.md`.

- A right-click on one via of a stitched area took the whole area: M12 e's groups treated the area as an ordinary group. Fixed before it was merged (`selection.cpp`); the `via-stitch` test caught it.

- **WebGPU works headless on this machine** in the installed Chrome (`channel: "chrome"`, `--enable-unsafe-webgpu`), not in Playwright's headless shell. `gerbers.mjs` takes `--channel chrome`.
- A Zoom to Fit right after a panel came or went fitted the canvas's old size. `BoardView.fit()` now tells the Worker the size first; the board editor has it too.
- KiCad's reader ignores a chosen drill format when the file's header gives the units, so Drill File Format is offered only for what a file leaves out.
- `parity.md` says M12 f needs P1; accounts, organizations, and folders are there.
- `upstream/kicad` in this worktree starts at KiCad's own `master`, not at the patched branch. Patches go on the branch `m12e-web` (0195 is the last patch).

- An edit in a library's editor reaches the project's files about 20 seconds later. `GET /api/projects/<id>/library/files?path=` writes it first, so an update back never takes the old part.
- **Checks without the build host:** the published core, fonts, and a few libraries, downloaded to `.cache/live`, run any step that doesn't need new core code, headless on this machine: `node app/test/library-loop.mjs --server server/src/main.ts --core .cache/live/core --fonts .cache/live/fonts --symlib .cache/live/symlib --fplib .cache/live/fplib --app app/dist --demos upstream/kicad/demos --out .cache/out/x --only 'U1|U2' --port 8781`, with `PLAYWRIGHT_DIR` set. Two at a time on different ports is fine.
- **A page can only use the threads its pool was made with** (`PTHREAD_POOL_SIZE_STRICT=2`), where node starts more as they're asked for. OpenCASCADE's own pool takes one per processor besides KiCad's, and then waited forever for threads that never started: a GLB with copper hung the page. `pcb_exports_3d.cpp` now caps it at KiCad's count, and the module's pool has room for both.
- **"Page crashed" from Playwright can be the test's own time limit** ending the browser. The step was waiting for a download while the dialog said what was wrong. The 3D test now fails with the dialog's text.

- **KiCad's dialogs turn a 3D model the other way than its files do:** what is typed as -90° is stored as 90. The 3D Models page does the same, so its numbers are KiCad's.
- The names in KiCad's 3D model library come from a partial `git fetch` of the pinned commit's trees (about 1 s, 7,256 models), kept in the data folder. The forge's own API has 100 names a page.

## Open questions for Cameron

1. **WebAssembly's new exception handling** (the open issue): switch now, or wait? Tried on 2026-12-31: one option when a module is linked (`-sBINARYEN_EXTRA_PASSES=--translate-to-exnref`) converts it, with none of the dependencies built again. `kicad-web-core` then passes the jobs' tests on two projects at the same speed, 4% smaller as a file and 2% larger to download. But it needs Chrome 137, Firefox 131, or Safari 18.4 (spring 2025), and today's engine starts in browsers from 2022. The server needs Node 26, or a flag on Node 24. *Recommendation: wait until a browser names a date, since it's a day's work then, and nobody loses the site before that.*
2. **The pin planner's later steps** ([pin-planner.md](pin-planner.md): a routed board's pins back into the plan, the router's part, more chips, modules from other people): should this work build them after the third landing? *Recommendation: yes, more chips first, since "for all chips" was the wish.*

## Things not to do

- Nothing on the build host from 2026-12-31 12:15 AM to 7:00 AM PST (08:15-15:00Z).
- Deploys are the ops repo's Renovate bump, which works again (it deployed SharedCopper on 2026-12-31). Don't change the pin by hand without asking. The third landing has been live since 2027-01-01 12:57 AM PST (08:57Z), and `7de9b166` (nearly every STM32 in the pin planner) since 1:08 AM PST (09:08Z). Cameron, 2027-01-01: "i want all our new features live", so the fourth landing is deployed by hand too, once its gate and its build pass: change SharedCopper's pin in the ops repo, from a worktree of its own.
- No strategy, and nothing from the private checklist's comparisons, in this repo.
- No comments or review tools (B2) without a yes: a new surface.
