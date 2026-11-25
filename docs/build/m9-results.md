# M9 results: collaborative schematic editing

Plan and decisions: [plans/parity.md](../../plans/parity.md) (M9). Collaboration design:
[collab-protocol.md](../design/collab-protocol.md) ("Schematics"). Everything below ran on `sentinel`
(24 threads, Ubuntu 26.04, Docker), checkout `~/build/KiCadWeb-563fe3c3`, KiCad at the pinned commit
`4cf93977` with the patch series through 0046.

## Increment 1: schematic edits as collaboration ops

A project's whole sheet hierarchy is one collaborative document on the server (`sch:<project id>`):
one sequence, one journal, snapshots, as a board. Edits are captured from eeschema's own `SCH_COMMIT`
(its connection clean-up included) and applied as the IPC API's schematic handlers apply items.

### Item state fidelity (`scripts/sch-collab/smoke.sh`)

Every top-level item of every sheet file of the M7 corpus (21 schematics, 23,265 items), round-tripped
through each encoding and compared as KiCad's s-expression of the item. Native and wasm agree on every
count.

| Class | protobuf identical | s-expression identical |
|---|---:|---:|
| SCH_LINE | 11,453 / 11,453 | 11,453 / 11,453 |
| SCH_LABEL | 3,868 / 3,868 | 3,868 / 3,868 |
| SCH_SYMBOL | **0 / 2,823** | 2,823 / 2,823 |
| SCH_JUNCTION | 2,280 / 2,280 | 2,280 / 2,280 |
| SCH_BUS_WIRE_ENTRY | 1,278 / 1,278 | 1,278 / 1,278 |
| SCH_NO_CONNECT | 859 / 859 | 859 / 859 |
| SCH_HIERLABEL | 445 / 445 | 445 / 445 |
| SCH_TEXT | 91 / 91 | 91 / 91 |
| SCH_SHEET | **0 / 77** | 77 / 77 |
| SCH_TEXTBOX | 44 / 44 | 44 / 44 |
| SCH_SHAPE | 25 / 25 | 25 / 25 |
| SCH_GLOBALLABEL | 11 / 11 | 11 / 11 |
| SCH_BITMAP | 5 / 5 | 5 / 5 |
| SCH_DIRECTIVE_LABEL, SCH_RULE_AREA, SCH_TABLE | 4 / 4 | 4 / 4 |
| SCH_GROUP | 0 / 2 | 0 / 2 (not ops yet) |
| **All** | 20,363 / 23,265 | 23,263 / 23,265 |

**Decision:** the IPC-API protobuf for every type except symbols and sheet symbols, which use KiCad's
s-expression item format (the clipboard's, with the symbol's library definition). The protobuf of a
symbol (`SchematicSymbolInstance`) and of a sheet (`SheetSymbol`) describes one placement:
`SCH_SYMBOL::Serialize` writes no instances (references and units per sheet path) and the definition
without pins, `SCH_SHEET::Serialize` no page numbers; a symbol in a shared sheet file has several.
Where the protobuf of a symbol differs first: the symbol as a whole (2,420), its properties (206),
`lib_id` (129), units (50). Groups are not ops yet (as on the board).

### The apply path

On every corpus schematic, as a document starts (duplicate KIIDs replaced, saved, loaded again):
every top-level item set to its own state in one remote apply, then every item but the sheets removed
and added back: **all 21 save byte-identically to the save before** (23,265 items).

Found on the way (all fixed): symbols re-added from their state were filed under a new library name
(`TL072CD_1`) when the state's library definition differed from the sheet file's cached one in what
`LIB_SYMBOL::operator==` compares (an empty field); a symbol now takes the cached definition as loading
the file links it. vme-wren has two items with the same KIID in different files (KiCad resolves the
first): a document now starts with eeschema's `SCH_SCREENS::ReplaceDuplicateTimeStamps()`. KiCad's save
of the multichannel and vme-wren demos is not a fixed point (the first save writes an empty
`Field42` property into some library symbols, which the next load drops): a document now starts from
the second save.

### Scripted edits, three copies (`core-harness sch edit`, native and wasm)

Two clients and the server on complex_hierarchy, video, pic_programmer and multichannel_mixer: moves of
symbols, wires, no-connects, labels and a sheet, deletes of a junction, a wire and a symbol, property
edits (a label's text, a symbol's value), undo and redo as the app's session inverts groups. Every step
converged (all three copies' sheet files identical); native and wasm made the same ops and the same
files. eeschema's clean-up travels with the edit: a wire moved in multichannel_mixer became five ops
(the wire, the wires it merged with, two junctions removed).

### Two browsers (`scripts/sch-collab-test.sh`, Cairo and WebGPU)

C1–C10 green on both renderers: both pages load the server's sheets byte-identically; a move on the
shared sheet, a delete (with clean-up), a rename; concurrent edits of one symbol merged per property;
an edit of a deleted wire rejected and rolled back; per-user undo/redo; a late joiner; the zip
download equal to the server's and every page's sheet files.

### KiCad 10.0.8 round trip

The edited project downloaded for KiCad 10.0 (KiCad's own schematic export, `kicad-cli sch downgrade`'s
code: KiCad patch 0046 moves it out of the jobs handler) loads in KiCad 10.0.8, re-saves at the same
file version (`20260306`), and runs ERC (53 violations, exit 0). The re-save differs from the export only
in `generator_version` and in empty unit sub-symbols (`(symbol "HT_1_1")`) KiCad 10's writer leaves out
(4 and 6 lines).

### Size

`kicad-web-core.wasm` 46.01 → 46.51 MiB raw (+0.50), 8.93 → 9.02 MiB brotli (+0.09; quality 11,
window 24).

### Every existing suite (`scripts/compare/m9-all.sh`)

All 27 green on increment 1's tree, 2026-11-24 12:31 PM–2:22 PM PST (20:31–22:22Z): the M9 smoke and
two-browser test, the project page, the M8 schematic viewer, M7 (schematic engine), M0 (board engine),
plot references, the M1 app (Cairo, WebGPU), the M2–M6 smokes (collab, router, zones, basics, selection,
placement) and browser tests (collab on both renderers, layout, selection, placement, view state, zoom,
GPU, decoupling, exchange), the service image and its deploy test.

## Increment 2: selection, move, drag, rotate, mirror, delete

eeschema's own `SCH_SELECTION_TOOL`, `SCH_MOVE_TOOL`, `SCH_EDIT_TOOL` and `SCH_LINE_WIRE_BUS_TOOL` run in
the core without a frame or an event loop, one UI event per call (`core-harness/src/sch_selection.h`;
KiCad patches 0047–0051, checkout `~/build/KiCadWeb-m9inc2`). Their edits go through the capturing
commit of increment 1, so what travels is eeschema's result, its clean-up included.

### Core (`scripts/sch-collab/smoke.sh`)

The three-copy script now edits through the tools as a user would: the item's sheet shown, zoomed in
on it, selected with the selection tool, then Move or Drag (two pointer steps and a drop), Rotate,
Mirror or Delete; plus a grid of 14 × 14 clicks over every sheet through the selection tool. On
complex_hierarchy, video, pic_programmer and multichannel_mixer: every step converged (22/22, 22/22,
22/22, 19/19), and native and wasm made the same selections, the same ops (32, 133, 62, 45) and the
same files. Fidelity and the apply path as in increment 1.

What it took (Findings in the plan): wasm-ld found the tools' dialog handlers live (patch 0049 leaves
them out of the core); a 100 mil move at a whole-sheet zoom snapped back onto the wire's neighbours
(the magnetic snap's range is in pixels: the script and the page's test hooks zoom in first); deleting
a junction lost the merged wire (eeschema adds a copy with the old KIID before removing the old line:
the capture now decides each KIID by before and after); and a sheet drag gave different wires in
native and wasm after 17 earlier steps, from sets ordered by address in the move tool (0050) and
ties in the clean-up's `std::sort` (0051).

### Two browsers (`scripts/sch-collab-test.sh`, Cairo and WebGPU)

C1–C10 and T1–T9 green on both renderers (38 checks): a click selects and Esc clears; dragging a
selected symbol drags it with its wires (the symbol and two wires in one group); a box from empty
paper selects what is inside; R, X, Delete, Ctrl+Z and Ctrl+Y; M follows the pointer and a click drops
it (500 mil); a long press where a symbol and its field overlap opens the clarification menu
("Symbol RV201 [POT]", "Field Value '4,7K'", Select All) and 1 picks the symbol; everything converged
byte-identically; with Symbols off in the selection filter a click no longer takes the symbol; and at
phone width (390 px, touch) a tap selects, through the clarification menu where the tap is ambiguous,
with no horizontal scrolling. The KiCad 10.0.8 round trip of the edited project as before (ERC 58
violations, exit 0, after more edits).

The test's own check counted a step whose result was `undefined` as passed (`s.ok !== false`); it is
strict now, and T2/T5 look the moved symbol up among all items.

### Every existing suite

All 27 green on the increment's tree (`scripts/compare/m9-all.sh`), 2026-11-24 3:19–4:55 PM PST
(23:19–00:55Z). The first run caught two regressions in the M8 project test, fixed: a click on a
symbol's centre now meets eeschema's clarification menu when a field overlaps (the test picks the
symbol from it), and view changes while the schematic attaches no longer overwrite the saved viewport.

### Size

`kicad-web-core.wasm` 46.51 → 47.32 MiB raw (+0.81), 9.02 → 9.17 MiB brotli (+0.15).

## Increment 3: wires, buses, labels, junctions, no-connect flags

eeschema's own drawing tools run in the core one UI event per call, as the selection tools of
increment 2: `SCH_LINE_WIRE_BUS_TOOL` (wires, buses, graphic lines) and `SCH_DRAWING_TOOLS` (no-connect
flags, junctions, wire-to-bus entries, local, global and hierarchical labels, net class directives,
text) (`core-harness/src/sch_drawing.h`; KiCad patch 0052 splits their loops into steps a host drives).
Where the corners go in each line mode, where a wire ends (a pin, a junction, a label, another wire),
which junctions appear and which wires are broken or merged are eeschema's code, and what a wire chain
stages travels as one op group. A label takes its name from the wire's driving label as eeschema's
does, or from the app's label dialog (text, shape, net class) where eeschema opens its own. R, X and Y
now also turn items while they move (the edit tool on the move's commit, as eeschema's move loop
passes those keys on). Checkout `~/build/KiCadWeb-563fe3c3`, the series through 0052.

### Core (`scripts/sch-collab/smoke.sh`)

The three-copy script gained 17 steps through the drawing tools on each project: a wire ended on
another wire's middle (eeschema's junction and the broken wire: five ops on video, pic_programmer and
multichannel_mixer; on complex_hierarchy the new wire merged with the one it met), wires ended by a
double click and by End, a bus, a local label turned before the click, global, hierarchical and net
class labels with shapes, a no-connect flag placed and removed by a second click, a junction refused
where nothing joins, text, graphic lines, a bus entry turned before the click, a move with R pressed
halfway (the symbol's angle 0 → 90), undo and redo of them. Every step converged on all four projects
(39/39, 36/36, 39/39, 39/39), and native and wasm made the same ops (50, 66, 83, 154) and the same files.
Fidelity and the apply path as before.

The first run crashed in both builds as a wire was started (`RuntimeError: table index is out of
bounds` in wasm, a segfault natively): the corner computation looks for a sheet pin at the wire's start
through the edit frame's screen (`getSheetPin`), which the core has none of; 0052 now uses the tool's
frameless screen there too.

### Two browsers (`scripts/sch-collab-test.sh`, Cairo and WebGPU)

D1–D14 on top of increment 2's steps: W from the pointer with clicks for corners and a double click to
end; a wire ending on a wire's middle (junction added, wire broken); L with the label dialog, R before
the click; Ctrl+L with the Output shape; H; Q placing and removing a flag; J refused where nothing joins
and placed at a T; B ended with End; the Bus Entry tool from the toolbar, turned first; T; a click on a
free wire end starting a wire (eeschema's automatic start); R during a move; everything converged
byte-identically; and at phone width (390 px, touch) the Wire tool from the toolbar, taps for the
corners and Finish from the hint line, with no horizontal scrolling. The KiCad 10.0.8 round trip of the
edited project: re-saved at the same file version (20260306), ERC 83 violations, exit 0.

The test's first runs found two problems, fixed: Enter on a shape chip of the label dialog "clicked"
the chip instead of submitting (Enter now submits from anywhere in the dialog), and the checks read the
server's files before the edit had reached it (they now wait for the server's seq).

### Size

`kicad-web-core.wasm` 47.32 → 47.36 MiB raw (+0.04), 9.17 → 9.18 MiB brotli (+0.01).

### Every existing suite

`scripts/compare/m9-all.sh` on the increment's tree, 2026-11-24 6:03–7:51 PM PST (02:03–03:51Z): 26 of
27 green; the exchange test failed on a regression already on master (the collaboration session's new
reconnect hooks used `window` and `document`, which the Change Footprints CLI under Node lacks), fixed;
the exchange test and the M9 two-browser test (Cairo and WebGPU) then green on the final tree.

## Increment 4: symbols from the libraries, the Properties panel

KiCad's official symbol libraries at a pinned release (`symlib.lock`: kicad-symbols 10.0.8, 223
libraries, 22,911 symbols) are bundled per library with a search index (`scripts/symlib/`) and served
at `/symlib/`; the browser writes a library into the core's filesystem once, as a `.kicad_symdir`, and
KiCad's own library plugin loads the symbol (`core-harness/src/sch_symbols.h`). eeschema's chooser
(A; P for power symbols) searches the index and previews the unit with eeschema's own SVG plot of it;
the pick is placed with `PlaceSymbol()`'s own steps (KiCad patch 0053): annotated on every instance of
the sheet, fields autoplaced, R/X/Y before the click, wires trimmed and junctions added at the click,
then the next unit or another copy in hand. The Properties panel lists an item's properties as
KiCad's Properties panel does (KiCad's property system, its group and display order) plus a symbol's
or sheet's fields, and every change is one op group; it stands in for the properties dialogs the core
leaves out. Built and tested in the second checkout `~/build/KiCadWeb-m9inc2`.

### Core (`scripts/sch-collab/smoke.sh`)

The three-copy script gained nine steps: Device:R placed and turned before the click (annotated R49
on video, at 90°), power:GND (`#PWR01`), LM358 with Place All Units (three clicks, units 1, 2 and 3 of
one reference), a symbol's Footprint field, a new MPN field, Do not Populate set by its property name,
undo and redo. Every step converged on all four projects (48/48, 45/45, 48/48, 48/48), and native and
wasm made the same ops (61, 77, 94, 165) and the same files; the Properties panel's list for each edited
symbol is the same in both builds.

Found on the way: the Properties panel's list came out in another order natively than in wasm (the
same 22 properties): KiCad's property manager keeps them in a hash map. They are now in KiCad's group
and display order, as its panel shows them. The script sent only the last click's group of a
multi-unit placement to the server (copies diverged after LM358): it sends every click's.

### Two browsers (`scripts/sch-collab-test.sh`, Cairo and WebGPU)

S1–S7 on top of increment 3's steps: A opens the chooser (search "Device:R resistor", the preview
drawn), the symbol follows the pointer, R turns it, a click places it annotated; P lists power symbols
only and places GND; the Symbol tool with Place All Units places LM358's three units one click each;
the Properties panel sets a symbol's value, Do not Populate, its Footprint field and a new field;
a global label's shape and a label's text from the panel; Ctrl+Z undoes a panel edit in one step; at
phone width (390 px, touch) the Symbol tool, the chooser fitting the screen, a tap placing a capacitor.
40/40 on both renderers; the KiCad 10.0.8 round trip of the edited project: re-saved at the same file
version, ERC 114 violations, exit 0.

The first browser runs found: each click of a multi-unit placement was committed in the core but only
the last one's group was sent (Alice had three units, the server one): every click's group now goes
out as it is made, and the session holds others' edits again for the next unit; R before the click
could reach an item other than the one in hand once others' edits had re-selected by KIID (the item
in hand is selected again first); the chooser kept the last search. Test fixes: the Properties panel
is read once it shows the item selected; the phone tap's symbol is one whose centre is not a pin end
(there eeschema starts a wire, correctly).

### Size

`kicad-web-core.wasm` 47.36 → 47.48 MiB raw (+0.12), 9.18 → 9.22 MiB brotli (+0.04). The symbol
libraries are not in the core: 303 MB of bundles on the server (the largest library, MCU_ST_STM32H7,
20 MB raw, 1.1 MB gzip), fetched one library at a time; the image's `/app/symlib` is 323 MB with the
precompressed index, the image 1.12 GB.

### Every existing suite

All 27 green on the increment's tree (`scripts/compare/m9-all.sh` in `~/build/KiCadWeb-563fe3c3`),
2026-11-24 8:03–9:41 PM PST (04:03–05:41Z), the service image built with its new `symlib` stage.

## Increment 5: copy and paste, annotation, hierarchical sheets

eeschema's own code without its frame (KiCad patches 0054–0056): annotation
(`AnnotateSchematicSymbols()`, `DeleteSchematicAnnotation()`, `CheckSchematicAnnotation()`: the edit
frame's methods call them), the clipboard (`SCH_PASTE_OPS`: `doCopy()`'s text and `Paste()`'s work
before the move, with what the frame did in a `SCH_PASTE_HOST`), and Draw Sheet's steps
(`HostSheet*`, `InitSheetScreen()`). In the core: `sch_clipboard.h` (Copy, Cut, Paste, Duplicate; the
paste follows the pointer as the move tool's and a click drops it), `sch_hierarchy.h` (Annotate with
the dialog's options, Clear Annotation, Sync Sheet Pins' lists and actions) and the "sheet" drawing
tool with the sheet dialog's checks.

Two things the paste did outside its commit are staged now (patch 0055, with or without a frame): the
instances it gives a shared sheet's symbols and sheets, and those it prunes. Without that the copy
that pasted a sheet differed from the others (`ampli_ht.kicad_sch: a!s=b`, the first run). New KIIDs
are handed out in KIID order, not the R-tree's, so both builds give the same ones.

**Sheet files travel with sheet ops**: a sheet's `add` carries the files it brings that the hierarchy
did not have (`files`: path → the file as KiCad saves it), its `remove` the files that leave with it,
and ops of items in those files are left out (the files hold them). A new sheet, a sheet pasted with
its contents and an undone delete arrive whole on every copy; a late joiner's catch-up gets them from
the sheet's state.

### Core (`scripts/sch-collab/smoke.sh`)

26 more steps on each project: copy and paste on the same sheet and onto another, duplicate, cut and
paste (a wire, a sheet with its file), Annotate (reset, by Y), Clear Annotation, Annotate again, undo; a
sheet with a new file, a sheet linked to a file the hierarchy has (its symbols' instances for the new
path), a sheet pasted (a shared file), Sync Sheet Pins (a pin for a new label, Use Pin Name, Remove Pin,
Remove Label), undo and redo. Every step converged on all four projects (74/74, 71/71, 74/74, 74/74),
and native and wasm made the same ops (450, 415, 497, 1,426) and the same files.

One native/wasm difference on the way was not ours: annotation's message "Updated 100µF from C1 to
C6." came out empty in wasm. musl cannot convert a non-ASCII character in the "C" locale, through
which wx formats text; the core now runs with `LC_CTYPE` "C.UTF-8".

### Two browsers (`scripts/sch-collab-test.sh`, Cairo and WebGPU)

K1–K6, N1–N2 and H1–H4 on top of increment 4's steps: Ctrl+C puts KiCad's clipboard text on the
system clipboard and Ctrl+V on another sheet pastes it, following the pointer until a click; Ctrl+X
cuts a wire and Ctrl+V pastes it; Ctrl+D duplicates; Esc drops a paste in progress; the clipboard
pastes into another project; at phone width, Duplicate from the edit actions and a tap. The Annotate
panel (Reset Existing, Sort by Y) renumbers, lists eeschema's messages and undoes in one step; Clear
Annotation and Annotate again. S draws a sheet (two clicks, the sheet dialog, a new file: Bob's sheet
tree lists it); a sheet linked to a file the project has, after eeschema's question (the inline Link
button); Sync Sheet Pins lists a new hierarchical label and adds its pin; Bob deletes the new sheet
(its file goes) and undoes it (the sheet and its file come back, label included). 52/52 on both
renderers; the KiCad 10.0.8 round trip: three sheet files re-saved at the same file version, ERC exit 0.

The test's first runs found test errors only: drop clicks 1,000 px off the canvas at 1 mil a pixel,
and K5 counting symbols when the clipboard held K2's wire.

### Size

`kicad-web-core.wasm` 47.48 → 47.80 MiB raw (+0.32), 9.22 → 9.26 MiB brotli (+0.04).

### Every existing suite

`scripts/compare/m9-all.sh` in `~/build/KiCadWeb-563fe3c3` on the increment's tree, 2026-11-25
12:05–2:04 AM PST (08:05–10:04Z): 26 of 27 green in the run, image and deploy test included. The
board selection test's S3 (Shift+box, `"shiftAdds":false`) failed on Cairo and passed on a rerun alone:
the flake ISSUES.md records for WebGPU, nothing this increment changes.

## Increment 6: ERC

eeschema's `ERC_TESTER` with the project's settings and severities (`core-harness/src/sch_erc.h`), run
on the page's copy (instant, this copy) or as the server's `erc` job on the live document at its seq
(the shared result, kept for joiners). Markers are eeschema's `SCH_MARKER`s on their sheets: a server
report carries each one's protobuf and the page rebuilds it. Exclusions are the project file's
`erc.erc_exclusions`, as KiCad stores them, carried as one document item (`erc-exclusions`): excluding a
violation is an edit everyone gets, undoable, and the schematic's save now includes the `.kicad_pro`.

### Core (`scripts/sch-collab/smoke.sh`)

10 more steps on each project: ERC on one copy, exclude a violation with a comment, the other client
shows the first one's report (same violations, descriptions and markers), a second exclusion, undo and
redo of it, ERC on the other copy, restore an exclusion. Every step converged on all four projects
(84/84, 81/81, 84/84, 84/84), native and wasm made the same ops (454, 380, 521, 1,430) and the same
files, `.kicad_pro` included. (multichannel_mixer's earlier steps make other ops than increment 5's:
new items get other KIIDs, which changes annotation's order and what a later paste carries.)

### Two browsers (`scripts/sch-collab-test.sh`, Cairo and WebGPU)

E1–E7 on top of increment 5's steps: Run ERC lists the violations by severity with markers on the
sheets; a violation on another sheet switches to it, centred on the marker; Exclude with a comment is one
edit that Bob's page and the server's `.kicad_pro` have; Run on Server reports at the document's seq
and both pages show its markers; an edit marks the result outdated; undo removes the exclusion
everywhere and redo brings it back; at phone width, the panel and a tap that goes to the violation's
sheet. 59/59 on both renderers. The KiCad 10.0.8 round trip runs KiCad's ERC on the download: exit 0,
the test's exclusion still excluded (`excluded=1`; `MIN_ERC_EXCLUDED` in
`scripts/compare/sch-v10-check.sh`).

### Size

`kicad-web-core.wasm` 47.80 → 47.93 MiB raw (+0.13), 9.26 → 9.29 MiB brotli (+0.03).

### With it: M/G's clarification menu, De Morgan in the chooser

M or G over a spot where items overlap opens eeschema's clarification menu (as a click does) and the
item picked moves or drags (`SchMoveChoose()`); before, nothing happened. The chooser offers a symbol's
body styles beside its units (De Morgan's Standard and Alternate), previewed and placed. Core: the
edit script's `moveChoose` looks for the first item position where M asks, picks a candidate and moves
it, then drags another (found on complex_hierarchy and pic_programmer, where it picked a symbol and its
value field; none within 400 items on the other two), and places a 74LS00 with its Alternate body: every
step converged (88/88, 83/83, 88/88, 86/86), native and wasm made the same ops (464, 382, 525, 1,432)
and files. Browsers: M1 (the menu at an ambiguous spot, the item picked moves) and
S8 (Standard / Alternate offered, the preview changes, `(body_style 2)` saved), 61/61 on Cairo and WebGPU;
the KiCad 10.0.8 round trip loads and re-saves the file with it.

### Every existing suite

All 27 green at once on the increment's tree with the two extras (`scripts/compare/m9-all.sh` in
`~/build/KiCadWeb-563fe3c3`), 2026-11-25 2:15–3:51 AM PST (10:15–11:51Z), image and deploy test
included.
