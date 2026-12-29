# Roadmap push: build everything that's approved and not built

Status (2026-12-28): **M12 d is being built.** Branch `t3/sharedcopper-build-out-the-rest-of-the`; each increment merges to `master` on its own.

## Goal

Cameron, 2026-12-28: "can we start a new one to push forward and not be settled until we've implemented all the things we want to implement". So this work goes on, one increment after another, until nothing in the scope is unbuilt. The scope is [parity.md](parity.md)'s ("Roadmap after M9", the P track, and the B track), whose decisions already approve every parity item (M10 to M18, P2, P5, P6). Items marked **needs yes** there aren't approved.

**Added by Cameron, 2026-12-30: keys for the side bars' controls** ([keyboard-shortcuts.md](keyboard-shortcuts.md)). One key toggles or cycles each switch and choice, the key is shown faintly on the control, a key press highlights what it changed, and keys can be changed. Approved; build it when its turn comes. It takes the place of "customizable shortcuts" in item 9d4.

This file says what is left, in what order, and what the code showed. The details of an item stay in its own plan.

## Decisions (don't re-ask)

- Feel comes first (Cameron, 2026-12-28): "most important thing is that if feels "right". like a fancy modern web app. and we can do that better with our own UI layer". KiCad guides behavior, not looks. New UI uses `app/src/icons.ts`, `app/src/tooltip.ts`, and the tool pointers.
- The gate is parity.md's "Gate". `master` may be pushed without asking, after a fetch and rebase, never forced. Merged with a green build counts as done.
- **Share the build host** (Cameron, 2026-12-28): "also work with the other threads" and don't compete for the build host. This thread goes last there, queues nothing while others use it, and checks what it can locally first (below).
- Not this thread's: autorouting, pin swaps, and board rules for the router; the router itself; bring-your-own inference (on hold); tool pointers and icons.

## Order and state

Checked against the code on 2026-12-28.

1. **M12 d: library browsers, Save as copy, Edit in Library, the footprint chooser for symbols.** Not started before this thread. Steps below.
2. **M12 e: design blocks.** They sit on groups, which our editors can't make yet, so groups come first. Steps below.
3. **M12 f: organizations' libraries.** Steps below.
4. **Issues that people using the site meet** ([ISSUES.md](../ISSUES.md)): the phone-width header, contrast, the focus outline, and the wall of library warnings in a first DRC are written. Left: the page crash in the history test, which happens only in the Linux test container (four runs on Windows were fine). The test now prints the crash's code.
5. **M13: the 3D viewer.** The models module, the pinned models, and the server's 3D exports exist. Left: the canvas in the page, and Export 3D there.
6. **M14: the Gerber viewer.** Nothing yet.
7. **M17: imports.** Boards of other tools convert (`server/src/convert.ts`, `app/src/convert-formats.ts`). Left: schematics and whole projects, and older formats KiCad reads.
8. **M16: utilities.** Nothing yet: Image Converter, the drawing sheet editor, New from template, archive and unarchive. The PCB Calculator goes on M18.
9. **KiCad's own tools that no milestone names.** For example: shapes, text boxes, tables, images, align and lock on sheets; barcodes, unroute, swap, fillet, and shape editing on boards. They come with "parity" and are cheap, since the code is KiCad's. The list is in the private checklist (`Tier: core`, `SC: gap`); read the code first, since some of its lines are stale (Zone Manager, courtyards, and board Cleanup Graphics exist).
10. **P6: project lifecycle.** A new empty project, rename, move, and delete exist. Left: duplicate, a file browser, and adding or removing single files.
11. **P2: sharing.** Public and private repositories, organization and folder roles, and inviting someone by handle exist. Left: invite links to a project (expiry, uses, list, revoke). The comment role goes with B2.
12. **P5: browsers and devices.** Nothing in the canvas handles touch gestures yet. Safari and Firefox haven't been tried on a real machine.
13. **M18: plugins.** The design of the sandbox and its limits needs Cameron's yes: write the design before it is next in line. Then M15 (the simulator) and M16's calculator as first-party plugins.
14. **B track without "needs yes":** B6 continuous checks, B8 follow mode, soft locks, and offline editing, B9 remote compute, B10 more suggesters, and what's left of B1 (the schematic's History panel, per-item history, branching) and B3 (merging a push that isn't on the tip).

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

- [ ] e1. Groups on a board: Group, Ungroup, Add to Group, Remove from Group, enter and leave, the name, and copy and paste of groups (closes the ISSUES.md entry)
- [ ] e2. Groups on a sheet: as ops first, then the same actions
- [ ] e3. Design block libraries: the third library table, in the same dialog, resolver, and storage as the other two
- [ ] e4. The Design Blocks panel in both editors: search, preview, place (as a group, as loose items, or on a sheet as a sheet), save the selection or the whole sheet or board as a block, update a block, its properties, delete it
- [ ] e5. A placed block's layout: Apply Design Block Layout on a board's group, and its link through Update PCB
- [ ] The guide, a Gemini review, the gate, merge. e1 and e2 merge on their own, since groups are useful without blocks.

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
- [ ] The core built, and every step on it
- [ ] A Gemini review, the gate, merge

## M13: the 3D viewer

### Decisions in M13

- **The core sends exact shapes, and the page draws them.** parity.md left open how KiCad's 3D canvas gets to the browser. Its OpenGL renderer uses the fixed pipeline and the stencil buffer, which neither WebGL2 nor WebGPU has. What it draws, though, is worked out before that on the CPU (`BOARD_ADAPTER`): each layer's polygons, the holes, the heights, and the colors of the stackup. So the core sends those as meshes (`core-harness/src/board_scene.h`), and the page draws them with three.js, with its own camera and look. Nothing of KiCad's renderer is ported.
- **Solid geometry instead of stencil tricks:** holes are cut out of every layer, so a cut edge, a slot, or a barrel looks right from any angle.
- **Parts by instance:** a model is loaded once, and drawn as many times as it's placed.
- **Models are converted on the server, once, and kept:** KiCad's library models by their path at the pinned commit, a project's own by their content. The same loaders as KiCad's (`kicad-web-models`), written as GLB.
- **Where it is:** a third view, beside Board and Schematic, and beside the board in Split. For a board alone, Board and 3D. Alt+3 as in KiCad. No new page.
- **Live:** an edit by anyone shows in 3D a moment later. Selecting a part in one view selects it in the other.
- three.js loads only when 3D is opened.

### Steps

- [ ] a. The core's scene of a board (`boardScene`), with a native smoke against KiCad's demos
- [ ] b. Models as GLB, made by the server's job worker, and the page's way to them
- [ ] c. The view: camera, standard views, perspective and orthographic, layers, model filters, selection, live updates, touch
- [ ] d. Render Image: KiCad's raytracer from the current camera, to a PNG
- [ ] e. Export 3D: STEP, STL, GLB, VRML, and the others, from the board's Export dialog
- [ ] f. The footprint properties' list of models, with offset, rotation, and scale, shown in 3D
- [ ] g. Others' presence in 3D
- [ ] The guide, a Gemini review, the gate, merge (a to c first, then d to g)

## Findings

- `parity.md` says M12 f needs P1; accounts, organizations, and folders are there.
- `upstream/kicad` in this worktree starts at KiCad's own `master`, not at the patched branch. Patches go on a branch from `m12c-web` (0159 is the last patch).

- An edit in a library's editor reaches the project's files about 20 seconds later. `GET /api/projects/<id>/library/files?path=` writes it first, so an update back never takes the old part.
- **Checks without the build host:** the published core, fonts, and a few libraries, downloaded to `.cache/live`, run any step that doesn't need new core code, headless on this machine: `node app/test/library-loop.mjs --server server/src/main.ts --core .cache/live/core --fonts .cache/live/fonts --symlib .cache/live/symlib --fplib .cache/live/fplib --app app/dist --demos upstream/kicad/demos --out .cache/out/x --only 'U1|U2' --port 8781`, with `PLAYWRIGHT_DIR` set. Two at a time on different ports is fine.

## Open questions for Cameron

None yet. Collected here, and asked together:

## Things not to do

- Nothing on the build host from 2026-12-30 2:15 AM to 7:00 AM PST (10:15-15:00Z).
- Don't switch the ops repo's Renovate workflow back on. If something should be live before that, ask.
- No strategy, and nothing from the private checklist's comparisons, in this repo.
- No comments or review tools (B2) without a yes: a new surface.
