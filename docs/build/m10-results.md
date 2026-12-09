# M10 results: schematic ↔ board, the rest of eeschema

Plan and decisions: [plans/parity.md](../../plans/parity.md) (M10). Collaboration design:
[collab-protocol.md](../design/collab-protocol.md). Everything below ran on `sentinel` (24 threads,
Ubuntu 26.04, Docker), checkout `~/build/KiCadWeb-563fe3c3` (M9's, reused), KiCad at the pinned commit
`4cf93977` with the patch series through 0063 (0069 from increment c on, 0072 from g on, 0076 from e on, 0080 from f
on; master's autoroute added 0073–0075 before e merged).

## Increment a: Update PCB from Schematic, Update Schematic from PCB

pcbnew's `BOARD_NETLIST_UPDATER` fed eeschema's own netlist (`NETLIST_EXPORTER_KICAD`, after
`ReadyToNetlist()`'s checks), and eeschema's `BACK_ANNOTATE` fed the board's netlist as pcbnew formats it,
both without their frames (KiCad patches 0057–0060) in `core-harness/src/sch_netlist.h` and
`project_sync.h`. Each update is one op group; the board's carries the schematic's seq it was computed
from (`source`, checked and journaled by the server). Library footprints come from the project's
`fp-lib-table` rows, else from the official libraries the page fetches. The pages show both dialogs as
dock panels with KiCad's options, its report and a dry-run preview.

### Core (`scripts/project-sync/smoke.sh`)

Three copies of each project (two clients and the server), the native and the wasm harness, 14 steps
(`scripts/project-sync/steps.json`): a dry run and Update PCB on the project as it came; schematic edits
on all three copies (a value, a footprint assignment, a new field, a duplicated symbol, Annotate with
Reset Existing, a deleted symbol); a preview and Update PCB with "Delete footprints with no symbols"; its
undo; Update PCB with "Remove footprint fields not found in symbols"; a footprint's value changed on the
board; Update Schematic from PCB (preview, apply, undo, apply); a last preview; Update Schematic with
"Re-link footprints". On pic_programmer, video, complex_hierarchy and kit-dev-coldfire-xilinx_5213 every
step converged (14/14 each; the boards equal but for ISSUES.md's rectangle corner order where the
updating copy keeps the library's) and native == wasm (reports, ops, canonical results, final files).
Update PCB's groups: 7 to 528 ops (every footprint the update touches). video's report has 161 errors on
every run: its schematic names footprints the pinned libraries no longer have
(`Resistor_SMD:R_1206_3216Metric_Pad1.30x1.75mm_HandSolder`), reported by KiCad's own messages.

What it took (Findings in the plan): footprint items exchanged took the UUIDs of old items in address
order on ties (patch 0061, native and wasm differed); an unlinked footprint's path was cleared outside the
commit (0062); and teardrop zones are saved without UUIDs, so every copy of a board named them
differently and the first update in a browser was rejected (`remove: no item with KIID …`): collaborative
saves now include them (0063).

### KiCad's own Update PCB on the same inputs (`scripts/project-sync/oracle.sh`)

kicad-cli has no Update PCB command, but the pristine pinned kicad-cli runs KiCad's IPC API headless
(`kicad-cli api-server`), whose `ImportNetlist` is KiCad's headless Update PCB (`HEADLESS_PCB_CONTEXT`,
the dialog's defaults). On each project, with a value and a footprint assignment changed in the
schematic first, the netlist from `kicad-cli sch export netlist` was imported through it (a stdlib NNG
client, messages encoded by `protoc` from KiCad's `.proto` files) and saved; ours ran the same update in
the native harness. Footprint by footprint (library id, value, side, position, rotation, fields, pad
nets, attributes), the boards are identical, and the report's counts agree:

| Project | Footprints | KiCad errors / warnings / new | Ours |
|---|---:|---|---|
| pic_programmer | 63 | 0 / 4 / 1 | 0 / 4 / 1 |
| video | 189 | 162 / 48 / 0 | 162 / 48 / 0 |
| complex_hierarchy | 68 | 0 / 2 / 67 | 0 / 2 / 67 |

### Two browsers (`scripts/project-sync-test.sh`, Cairo and WebGPU)

U1–U8 on complex_hierarchy in Split view, 9/9 on both renderers: F8 opens Update PCB from Schematic with
KiCad's seven options and defaults and a preview, nothing sent; a value changed on the schematic is one
board group journaled with `source {doc: "sch:<project>", seq}`, Bob's board has it; a footprint
assignment to `Resistor_SMD:R_0603_1608Metric` replaces the footprint (the library fetched by the page);
a duplicated symbol (Ctrl+D, Annotate with Reset Existing) adds its footprint, everyone's board equals
the server's; undo of the update is one step everywhere, redo brings it back; Bob's board value change
reaches Alice's schematic through Update Schematic from PCB (one schematic group); the severity chips
filter the report and option switches preview again; at phone width (390 px, touch) the panel from the
edit actions fits and a tap updates the board. The KiCad 10.0.8 round trip of the downloaded project:
the sheets re-save at 20260306 and ERC runs (exit 0), the board re-saves at 20260206 and DRC runs (exit 0).

### Size

`kicad-web-core.wasm` 47.93 → 48.48 MiB raw (+0.55), 9.29 → 9.38 MiB brotli (+0.09; quality 11,
window 24).

### Every existing suite

`scripts/compare/m10-all.sh` in `~/build/KiCadWeb-563fe3c3` on the increment's tree, 2026-11-25
6:30–8:21 AM PST (14:30–16:21Z): the M10 smoke, oracle and two-browser test, then everything `m9-all.sh`
runs (the M9 smoke and two-browser test, the project page, the schematic viewer, M7, M0, plot references,
the M1 app on both renderers, the M2–M6 smokes and browser tests, the service image and its deploy
test): 29 of 30 green at once. The board selection test failed one gesture step (S3), then another
alone on a rerun (S17), then passed: the flake ISSUES.md records, nothing this increment touches.

## Increment b: Assign Footprints (CvPcb)

CvPcb's model without its frame (`core-harness/src/cvpcb.h`, KiCad patches 0064–0066): the symbols are
the netlist eeschema sends CvPcb, read as CvPcb reads it (footprint filters, pin counts, sorted by
reference); the footprint list is KiCad's `FOOTPRINT_LIST`, filtered by `FOOTPRINT_FILTER` set up as
CvPcb's list box does (patch 0064 splits that out of the list box); Apply formats CvPcb's netlist and
hands it to eeschema's `AssignFootprints()` without the frame (0065): one op group. 0066 stages hiding
the Footprint field, which KiCad did outside the commit (undo did not show it again).

The footprint list needs each footprint's description, keywords and numbered pad count, which KiCad 10
gets by loading every library footprint. The official libraries' are computed once, by KiCad's reader
in the wasm core, when the image is built (`server/scripts/fp-info.mjs`, `/fplib/fp-info.json`: 15,468
footprints in 155 libraries, 3.6 MB, 223 KB brotli, 5.4 s); the project's own libraries are read in place.
A project table row that names an official library through `${KICAD10_FOOTPRINT_DIR}` is now that
official library (pic_programmer's rows were taken as missing project libraries before; Update PCB
uses the same lookup).

### Core (`scripts/cvpcb/smoke.sh`)

The footprint info from the wasm core equals the native harness's (`core-harness fplib info` on every
official library unpacked): 15,468 rows, the same descriptions, keywords and pad counts. Then the
project-sync smoke with `scripts/project-sync/steps-cvpcb.json` (15 steps: CvPcb's symbol list; the
footprint list unfiltered, by footprint filters, by filters and pin count, by pin count, by library
and search text, by search text alone; two assignments applied, one picked as the first footprint of
the symbol's filtered list; the other copy's symbol list; undo; an assignment deleted; three more;
Update PCB's preview and the update carrying them to the board; the list again) on pic_programmer,
video, complex_hierarchy and kit-dev-coldfire-xilinx_5213: 15/15 converged on each, native == wasm
(lists, ops, canonical results, final files). video's own table names 15 libraries through
`${KICAD6_FOOTPRINT_DIR}`, which KiCad 10 does not define: they hide the official libraries of the same
names and are reported missing, as in KiCad (13,202 footprints listed, 161 symbols' footprints unknown).

### Two browsers (`scripts/cvpcb-test.sh`, Cairo and WebGPU)

C1–C7 on complex_hierarchy, 8/8 on both renderers: the edit actions open the panel with CvPcb's symbol
list (68, sorted by reference), every footprint (15,478 with the project's) and the three filters off,
nothing sent; on a resistor the footprint filters (`R_*`), its pin count, and a library with search
text narrow the list as KiCad's filter does; a footprint's preview, and Assign Footprint (button and
double click) keeps the choice in the panel and moves on, nothing sent; Apply is one schematic op group
and Bob's schematic has both footprints; undo is one step everywhere, redo brings it back; Bob's panel
shows Alice's assignment and his Delete Footprint Assignment reaches hers; at phone width (390 px,
touch) the panel fits and taps pick and apply a footprint. The KiCad 10.0.8 round trip of the
downloaded project: the sheets re-save at 20260306 and ERC runs (exit 0).

### Size

`kicad-web-core.wasm` 48.48 → 48.54 MiB raw (+0.06), 9.38 → 9.39 MiB brotli (+0.01).

### Every existing suite

`scripts/compare/m10-all.sh` (now 32 suites, with `cvpcb-smoke` and `cvpcb`) on the increment merged with
master, 2026-11-25 10:22 AM–12:12 PM PST (18:22–20:12Z): 31 of 32 green at once, the board selection test
included, the image and its deploy test too (the image serves `fp-info.json` brotli-compressed, 15,468
footprints). The exchange test failed: master's `e165d85` had `collab/session.ts` import a value from
`delete-doc.ts` without an extension, which the exchange CLI (Node runs `session.ts`) cannot resolve
(`ERR_MODULE_NOT_FOUND`). Fixed in its own commit (`1ab9215`); exchange, the project page, the board
collaboration test and the Assign Footprints test then passed on the fix.

## Increment h: decoupling links on the schematic

The board's dashed capacitor → pin links ([plans/decoupling-links.md](../../plans/decoupling-links.md))
drawn over the schematic too, with no KiCad patch: `core-harness/src/sch_decoupling.h` (the schematic's
half, eeschema's headers: an overlay item on the viewer's `LAYER_UI_START + 3`, the links list) and the
board's half in `decoupling.cpp`, which resolves the schematic's claims as its own through a second
backend of the seam (`REFERENCE_DECOUPLING_SOURCE`: the capacitor symbols' `Decouples` fields first, the
footprints' as fallback). A claim without a pin ends where the board's link ends (the one-to-one matching
of small capacitors included); where the board does not have the part or pin yet, at the named pin, else
at the part's pin on the capacitor's non-ground net nearest the capacitor (eeschema's connection graph).
The page's Decoupling Links panel lists every link and switches the overlay; its pick tool (the
capacitor, then a pin or the part) sets the capacitor symbol's field as one op group, and Update PCB
carries it to the footprint.

### Core (`scripts/sch-decoupling/smoke.sh`)

The project-sync smoke with `scripts/project-sync/steps-decoupling.json` (15 steps: Update PCB; the
links; a part claimed for the board's first candidate, a part and its supply pin for the second, a pin
the part does not have for the third; a footprint-only claim on the board; undo; Update PCB carrying the
fields; a symbol's claim cleared, the footprint's taking over) on pic_programmer, video, complex_hierarchy
and kit-dev-coldfire-xilinx_5213: 15/15 converged on each, every copy lists the same links after every
step, native == wasm. The links show each way a pin is chosen: `C1->U4:5` nearest (pic_programmer),
`C50->U23:56` matched on the board (video), `C2->U3:1` named, `C4->U4:999` "has no pin", `C7->P3:32` from
the footprint's field. complex_hierarchy's C203 and C303 are one symbol on a sheet used twice: KiCad keeps
one set of fields for both instances, so "U301" fits one and "shares no supply net" with the other.

### Two browsers (`scripts/sch-decoupling-test.sh`, Cairo and WebGPU)

L1–L8 on pic_programmer, 9/9 on both renderers: the edit actions open Decoupling Links with the switch on,
nothing sent; the pick tool (a click on C1, then on U4's body) is one op group, both pages list C1 → U4
at its supply pin, and the line is drawn (1,008 amber pixels in the frame, none before); a click on a pin
names it (`U3:1`); undo is one step everywhere, redo brings it back; Bob's "U999" is listed on Alice's
page with its problem, and its row shows the capacitor's sheet and selects it; Update PCB carries the
fields to the footprints (the board's links have them); the switch hides the lines (0 amber pixels) and
shows them again, nothing sent; at phone width (390 px, touch) the panel fits and taps link a capacitor.
The KiCad 10.0.8 round trip of the downloaded project: the sheets re-save at 20260306 and ERC runs (exit 0).

### Size

`kicad-web-core.wasm` 48.54 → 48.60 MiB raw (+0.06); the image serves it as 10,262,031 bytes brotli (its
deploy test's `Content-Length`).

### Every existing suite

`scripts/compare/m10-all.sh` (now 34 suites, with `sch-decoupling-smoke` and `sch-decoupling`) on the
increment, 2026-11-25 1:38–3:32 PM PST (21:38–23:32Z): 33 of 34 green at once, the board selection test,
the image and its deploy test included. The schematic collaboration test failed one step on WebGPU, T3 (a
box drag from empty space, `"selected":0`), and passed 61/61 on both renderers on a rerun: the box-drag
flake ISSUES.md records for WebGPU (the layout test's B3 once did the same).


## Increment c: the Symbol Fields Table and BOM export

eeschema's `SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL` without its dialog (`core-harness/src/sch_fields_table.h`):
the dialog's columns, a BOM preset as the view, its scopes and actions, its edits kept in the model until
Apply (`ApplyData()` into one capturing commit: one op group). While open, the table follows every commit
as the dialog's schematic listener does (KiCad patch 0068 moves the dialog's two reference helpers next to
the model), so pending edits survive collaborators' edits and undo. The BOM is the Export tab's `Export()`
in the page, and kicad-cli's `sch export bom` / `sch export python-bom` on the server (patch 0067 moves
`JobExportBom()` and `JobExportPythonBom()` out of the jobs handler): `GET /api/projects/<id>/export/bom`
takes kicad-cli's options as query parameters, `/export/bom-xml` returns the XML the legacy BOM scripts read.
The project's own BOM presets are a document item (`bom-presets`), saved and deleted as edits.

### Core (`scripts/fields-table/smoke.sh`)

The project-sync smoke with `scripts/fields-table/steps.json` (23 steps: kicad-cli's BOM with its defaults,
the four built-in presets with the three format presets, its own fields, grouping and sort options, the
XML; the table opened; a pending edit on one copy while the other opens its own table, edits a group row's
value (every member), adds a field, sets DNP and Exclude from BOM, and applies; the first copy's table
after that; undo; the view's actions (grouping off, a sort, the filter, the sheet scope, a group row
expanded) and KiCad's refusals (a mandatory field renamed, the quantity grouped by); the first copy's
apply; a view preset and a format preset saved on different copies and used by a third; a built-in name
refused; undo; the exports again) on pic_programmer, video, complex_hierarchy and
kit-dev-coldfire-xilinx_5213: 23/23 converged on each, every copy exports the same text, native == wasm
(tables, ops, exports, final files). The tables: 56, 64, 23 and 51 rows for 66, 189, 70 and 165 symbols;
an Apply that adds a field is one group with every symbol (KiCad adds it to each).

KiCad's own exports on the same inputs: the pristine pinned kicad-cli's `sch export bom` with the same
options and `sch export python-bom`, on the projects as uploaded and on the server copy's final files,
equal every export the steps tagged (nine per project), but for two known differences: a package's units'
timestamps in the XML are in (unit, UUID) order in ours (patch 0043, M7), and on video and kit-dev-coldfire
the export sorted by value lists rows whose values compare equal but are written differently ("4.7K",
"4K7", "4,7K") by reference (patch 0069; stock KiCad leaves them in the standard library's sort order,
which made the wasm core's BOM differ from the native one's before the patch).

### Two browsers (`scripts/fields-table-test.sh`, Cairo and WebGPU)

F1–F8 on complex_hierarchy, 10/10 on both renderers: the edit actions open the table with the project's
stored view and KiCad's built-in presets, nothing sent; a preset chip, Group symbols off, a column header's
sort and the filter change the view, nothing sent; a group row's value, a DNP cell and a new MPN field are
edited (marked, nothing sent) while Bob's table has an edit of his own; Apply is one op group, Bob's
schematic and open table have Alice's values and his edit is still pending; undo is one step everywhere,
redo brings it back; a preset Alice saves is in the project file and on Bob's chips (one op), he applies and
deletes it, Alice's chips follow; the Export tab's TSV and CSV previews, Download BOM equals the preview and
the server's kicad-cli export with the same preset equals it too, the XML for BOM scripts downloads from
the server, an unknown preset is refused (422, KiCad's "BOM preset 'Nope' not found"); at phone width
(390 px, touch) the panel fits, taps edit a cell and apply it. The KiCad 10.0.8 round trip of the
downloaded project: the sheets re-save at 20260306 and ERC runs (exit 0).

### Size

`kicad-web-core.wasm` 48.60 MiB raw after h, 48.87 MiB on the increment merged with master (which brought
B3a's core changes too); the image serves it as 10,339,423 bytes brotli (10,262,031 after h).

### Every existing suite

`scripts/compare/m10-all.sh` (now 36 suites, with `fields-table-smoke` and `fields-table`) on the increment
merged with master, 2026-11-27 2:02–3:53 AM PST (10:02–11:53Z): 35 of 36 green at once, the image and its
deploy test included. The board selection test failed one step on the XB2 head copy (S3, then S16's lock
round trip, then S3 again) and passed on the fourth run: the flake ISSUES.md records, nothing this
increment touches.

## Increment g: symbol edits, variants, the rest of the annotation options

KiCad patches 0070 (`DIALOG_CHANGE_SYMBOLS`' matching, field list and `processSymbols()` moved unchanged into
`CHANGE_SYMBOLS`; the dialog runs it), 0071 (`SCH_EDIT_TOOL`'s Swap, Swap Pins, Swap Pin Labels, Swap Unit
Labels and `SetAttribute()` without a frame, on the caller's commit) and 0072 (Change Symbols walked the
symbols in address order: the report, and the numbers given when a prefix changes, differed between the
wasm and native cores; now reference order). `core-harness/src/sch_symbol_edits.h`: Change / Update Symbols
with the project's `sym-lib-table` first, then the official libraries the page fetched; a pin's alternate
function; design variants (`SCHEMATIC`'s own calls, the IPC API's checks) with the variant list a project item
(`variants`) and the variant shown each copy's own; Annotate's Reused Sheets choice a project item
(`annotation`). The Annotate panel had every other option of KiCad's dialog.

### Core (`scripts/sch-symbols/smoke.sh`)

The project-sync smoke with `scripts/sch-symbols/steps.json` (35 schematic steps and four project steps): two
variants added on different copies, a name differing only in case refused (KiCad's message), DNP set on a
selection in one copy's variant, exclude-from-BOM and -board in another's default, a variant renamed, copied
with a description, described, deleted and the delete undone; Swap (two symbols of one library), Swap Pins
(KiCad's preference off: nothing), Swap Pin Labels (video: done; elsewhere KiCad's refusal "Each selected pin
must have exactly one attached net label and no other pin connections."), Swap Unit Labels; Update Symbols
from Library on every symbol with the dialog's defaults and with resets (pic_programmer: 124 symbols, 3 and
123 changed), undone; Change Symbols on the selection, by reference to `Device:R`, by wildcard to a Tag-Connect
SWD connector (official libraries written as the page fetches them), a pin's alternate function set by one
copy and cleared by the other, a library that does not exist (KiCad's report); Annotate with each Reused
Sheets choice (complex_hierarchy: KiCad refuses the suffix numbering while both sheet instances have the same
suffix, its message kept); DNP in a third variant; then kicad-cli-option BOMs (`--variant` among them) and
Update PCB as a dry run. On pic_programmer, video, complex_hierarchy and kit-dev-coldfire-xilinx_5213: every
step converged, native == wasm (reports, ops, canonical results, final files), every copy lists the same
variants. Before 0072 the Update Symbols reports listed the symbols in different orders in the two cores.

KiCad's own BOM of the server copy's final files: the pristine pinned kicad-cli's `sch export bom` with the
same options (the Attributes preset, `--variant Assembly-2`, the DNP and exclude columns with `--variant
Assembly-1`) equals what the steps exported, on all four projects: KiCad reads our variants and their flags
from the files we save as it reads its own.

### Two browsers (`scripts/sch-symbols-test.sh`, Cairo and WebGPU)

G1–G8 on complex_hierarchy, 9/9 on both renderers: a variant added from the Design Variants panel is one op,
Bob lists it, Alice shows it while Bob shows the default (no op); the Properties panel's selection actions set
DNP on two capacitors for Alice's variant only (one group; Bob's copy has it in that variant, not in the
default; the switch checked); Swap from the selection's actions and Alt+S trade the two symbols' places and back
(a group each); Change Symbol from the selection's actions changes C103 to `Device:C` (the library fetched
first; KiCad's report line); Update Symbols from Library on every symbol is one group with 73 report lines,
undone in one step; a pin's function set from the Properties panel (C104 changed to the SWD connector, pin 2
SWDIO → TMS) is one group and Bob has it; Annotate's Reused Sheets choice is the `annotation` op in the
annotation's group and Bob's panel opens with it; at phone width (390 px, touch) the Design Variants and Update
Symbols panels fit and a tap shows a variant. The KiCad 10.0.8 round trip of the downloaded project (its
`.kicad_pro` lists the variant, its sheets carry the variant's DNP): the sheets re-save at 20260306 and ERC
runs (exit 0).

The first browser run found the project's own library missing (every symbol "*** symbol not found ***"):
KiCad expands `${KIPRJMOD}` from the process environment, which in a page names the board's directory; the
core now gives the schematic's own project directory (ISSUES.md has the footprint side).

### Size

`kicad-web-core.wasm` 49.07 MiB raw (51,459,023 bytes) on the increment merged with master (48.87 MiB after c);
the image serves it as 10,367,514 bytes brotli (10,339,423 after c).

### Every existing suite

`scripts/compare/m10-all.sh` (now 38 suites, with `sch-symbols-smoke` and `sch-symbols`) on the increment merged
with master (`bb923d2`, hosting phase 1 included), 2026-11-27 5:53–7:42 AM PST (13:53–15:42Z): 37 of 38 green
at once, the image and its deploy test included. sch-collab failed (`strict mode violation: locator('#sch-props
[role=switch]').filter({ hasText: 'Do not Populate' }) resolved to 2 elements`): with one symbol selected the
Properties panel showed the Attributes switches beside the symbol's own properties; they now show for several
items only, and sch-collab (61/61), sch-symbols (9/9) and its smoke passed on the fix, 7:43–7:47 AM PST
(15:43–15:47Z). The board selection test's flake (ISSUES.md) did not show this time.

Gemini 4 Neon review of the README sentence, the usage paragraph and the new UI text: took KiCad's own names
("Change Symbols" for the panel's mode, the Reused Sheets choices word for word, the attribute names in full),
the plural and Change-mode status lines, the variant panel's prompts and messages ("Edit Description…", "No
design variants yet.", "Enter a variant name.", the delete warning naming field values and attribute
overrides, "was removed or renamed"), and its fix of where Swap Unit Labels applies; kept the usage text as
one block, as the rest of that list is written.

## Increment d1: Schematic Setup (General and Electrical Rules pages)

No KiCad patch. `core-harness/src/sch_setup.h`: Formatting, Annotation (g's `annotation` item, now the whole
page), Field Name Templates, Violation Severity, Compare Symbol with Library and Pin Conflicts Map, each a
project item whose state is KiCad's JSON for the page's parameters, read and set through KiCad's own `PARAM`
objects of `SCHEMATIC_SETTINGS`, `ERC_SETTINGS` and `PROJECT_FILE`. A page's Apply is one op listing the JSON
pointers that changed (`props`, `complete`), so the server's per-property merge and per-user undo work on
settings: two people changing different values of one page both keep theirs. Annotate's order, numbering and
first number are now the project's (they join the annotation's group). d2 (Net Classes, Bus Alias Definitions,
Net Chains, Text Variables, Embedded Files) is next.

### Core (`scripts/sch-setup/smoke.sh`)

The project-sync smoke with `scripts/sch-setup/steps.json` (23 schematic steps): Formatting changed by both
clients (text size, label margin, junction size, connection grid, DNP markers; inter-sheet references shown
with a prefix and suffix), KiCad's refusals (a 10-mil connection grid: "Connection grid must be at least 25
mils."; a 2000-mil text size, out of its parameter's range), undo of one client's change (the other's values
stay) and redo; two clients changing Violation Severity at once from the same state, the server taking the
second as a per-value merge: both kept on every copy; an unknown severity refused; Pin Conflicts Map cells;
Compare Symbol with Library switches; Field Name Templates (KiCad's "already exists as a mandatory field." and
"already exists." refusals); the unit notation and pasted-sheet suffix; Annotate with Y order and sheet × 100
numbering (the `annotation` op in its group); ERC; undo and redo of the Annotation change. On pic_programmer,
video, complex_hierarchy and kit-dev-coldfire-xilinx_5213: 23/23 steps converged, native == wasm.

KiCad reading the result (`scripts/sch-setup/oracle.py`): the server copy's final project file holds all 101
values of the six pages as the last state, under KiCad's own keys, on all four projects; the pristine pinned
kicad-cli's ERC (`sch erc --format json --units mm --severity-all`) on the final files equals our core's
(`core-harness sch erc`), and differs from the original files' (the severities, the pin map and the coarser
connection grid took effect): pic_programmer 64 → 275 violations, video 184 → 2491, complex_hierarchy 70 → 187,
kit-dev-coldfire-xilinx_5213 59 → 975.

### Two browsers (`scripts/sch-setup-test.sh`, Cairo and WebGPU)

D1–D9 on complex_hierarchy, 10/10 on both renderers: Alice's Formatting changes (a chip and two entries) are
one op on `sch-formatting` listing exactly the three changed values, Bob's copy and panel have them and so does
the project file; a 10-mil connection grid is refused with KiCad's message and nothing is sent; Alice's
unapplied severity change is kept under Bob's applied one (she is told), then both values are in the project
file; undo of Alice's change puts back only her value; a field name template with white space asks KiCad's
question and is trimmed, "Value" is refused with KiCad's message; a Pin Conflicts Map cell cycles to a warning
and sets both halves; Compare Symbol with Library's switch; the unit notation ".1" is one op, and Annotate with
Y order puts the `annotation` op in its group (Bob's Setup follows); after a reload Bob's Setup shows the
server copy's settings; at phone width (390 px, touch) the panel and the pin map fit and a tap changes a page
(nothing sent before Apply). The KiCad 10.0.8 round trip of the downloaded project (its `.kicad_pro` has the
settings): the sheets re-save at 20260306 and ERC runs (exit 0, 46 violations).

### Size

`kicad-web-core.wasm` 49.12 MiB raw in the image (51,510,754 bytes; 51,459,023 after g); the image serves it as
10,384,045 bytes brotli (10,367,514 after g).

### Every existing suite

`scripts/compare/m10-all.sh` (now 40 suites, with `sch-setup-smoke` and `sch-setup`) on `75e01bc`, 2026-11-27
9:07–10:56 AM PST (17:07–18:56Z): 40 of 40 green at once, the image and its deploy test included; the board
selection test's flake (ISSUES.md) did not show. After merging master's B3c the Setup smoke, the Setup browser
test (with the reviewed copy) and the project test passed again.

Gemini 4 Neon review of the README sentence, the usage paragraph and the panel's own text: took KiCad's page
names in the README, the usage rewrite, "and" in the pin map cells' names (the map is symmetric, "to" read as a
direction), "Start after" for the first number, "Applied changes to <page>.", the error and status lines,
"no conflict" in the map's note, Move Up / Move Down; kept "Format" inside the Inter-sheet References group.

## Increment d2: Schematic Setup (Project and Schematic Data pages)

No KiCad patch. Five more project items (`core-harness/src/sch_setup.h`): `net-settings` (Net Classes and the
net chain classes: NET_SETTINGS' `classes`, keyed by name, `netclass_patterns`, `net_chain_classes`),
`bus-aliases`, `text-variables`, and two pieces of the root sheet file, `net-chains` and `embedded-files`. The
net settings and text variables are the board's too (`core-harness/src/project_pieces.h`): the same two pseudo
items on the board's document, the same change sent to both, the board's nets taking their classes again
(`SynchronizeNetsAndNetClasses()`).

### Core (`scripts/sch-setup/smoke.sh`)

The steps file now has 10 project-level steps before d1's schematic script and 22 more schematic steps in it.
Project level: a net class added with a pattern assignment and the Default's wire thickness and colour changed, on
the schematic and the board at once; KiCad's refusals ("Netclass name already in use." for `highspeed` against
`HighSpeed`, "The default net class is required."); text variables; undo of one client's change; every copy's
board holds what every copy's schematic holds (`piecesState`, three times). Schematic: bus aliases set, added to,
one refused ("Member net/alias name cannot be empty."), one removed and put back; two clients changing text
variables at once (both kept); an empty variable name refused; two files embedded (their bytes read back), "embed
fonts", one removed and put back; a potential net chain committed, given a net class and a colour, an invalid name
refused, renamed, a second committed and deleted. On pic_programmer, video, complex_hierarchy and
kit-dev-coldfire-xilinx_5213: 12/12 project steps and 45/45 schematic steps converged, native == wasm.

KiCad reading the result (`scripts/sch-setup/oracle.py`): the final project file holds all 152 values of the nine
`.kicad_pro` pages as the last state; the root sheet file holds the net chain and both embedded files and
`(embedded_fonts yes)`; the pristine kicad-cli's XML netlist (`sch export python-bom`) of the final files gives every
net the class ours does (pic_programmer 111 nets, 2 in `HighSpeed,Default`; video 588, 9; complex_hierarchy 52;
kit-dev-coldfire 278, 8: the new class's `*VCC*` / `*CLK*` patterns took effect), and its ERC equals ours.

Found on the way: the first runs had the schematic's project file without the net settings (the schematic's
save stored the ERC settings into the file but not `NET_SETTINGS`, a nested settings object of its own:
`SchProjectFileText()` now saves it too, as the board's did); the potential net chains came in another order
native vs wasm (which end an inferred chain starts from depends on the walk: the list now names the smaller
terminal first, and committing one matches either orientation; the committed chain keeps the given order, as
`resolveTerminals()` takes the saved references); KiCad writes an opaque colour as `rgb(r, g, b)`, not
`rgba(..., 1.000)` (`COLOR4D::ToCSSString()`), so the page stores colours that way.

### Two browsers (`scripts/sch-setup-test.sh`, Cairo and WebGPU)

D10–D16 added, 17/17 on both renderers: a net class added from the page (Add Net Class, named, wire thickness,
colour, an assignment) is one op on the schematic and one group on the board, Bob's panel, both pages' boards and
the project file have it; a name in use is refused with KiCad's message and two people changing different classes
both keep theirs, on the schematic and the board; Bob's text variable reaches the project file and the board, an
empty name is refused; Alice's bus alias reaches Bob and the file; two files embedded at once, Bob downloads one
(same bytes), removes the other and embeds fonts, the root sheet file holds them; a net chain made through the
core is renamed by Bob with a chain class and a colour (one group of two ops: the chain, its class), the class
reaches the board, an invalid name is refused; at phone width the Net Classes and Net Chains pages fit. The first
run found the eleven page chips squeezed into one row (each 19 px wide: a click on Formatting landed on Annotation):
they now wrap at their own width. KiCad 10.0.8 round trip: the sheets re-save at 20260306, ERC exit 0.

### Every existing suite

`scripts/compare/m10-all.sh` (40 suites; d2 extends `sch-setup-smoke` and `sch-setup`) on `52f024c1`, 2026-11-27
2:48–4:56 PM PST (22:48Z–00:56Z): 39 of 40 green at once, the image and its deploy test included; the project-sync
browser test failed U4 and U5 on WebGPU (the duplicated symbol's footprint not added), green on the rerun (ISSUES.md's
WebGPU flake). A first run on the commit before had found the sch-collab smoke's native and wasm project files
differ after Clear Annotation: the schematic's save had started writing the whole net settings, whose label
assignments the connectivity derives with net names that differ between the cores while the schematic is not
annotated. The save now writes only Net Classes' own parameters; that run's sch-collab smoke is green.

Gemini 4 Neon review of the README sentence, the usage paragraph and the five pages' text: took the colour error
("Color must be #rrggbb or rgb(r, g, b)."), "Saved to the schematic, but updating the board failed: …", the notes'
rewrites ("leave blank to inherit from Default", "Use ${NAME} in text or fields to insert its value.", "Removals and
Embed fonts take effect when you select Apply."), the usage rewrite (color, aliases, "immediately"), "schematic and
project settings" in the README, the net chains' empty state ("No net chains. Create net chains in desktop KiCad.")
and plurals, "in the chain", the quoted file name; kept KiCad's "Member net/alias name cannot be empty.".

## Increment e: Find / Find and Replace, the net navigator, sheet rename and page number

`core-harness/src/sch_find.h`: SCH_FIND_REPLACE_TOOL's model without the frame. A sheet's candidates are
nextMatch()'s (each item; a symbol's fields and pins, a sheet's fields and pins, a label's fields; by position), the
sheets in page order, each tested with KiCad's own `Matches()` on the dialog's SCH_SEARCH_DATA; the core returns
every match and the page steps through them as FindNext() does. Replace and Replace All are KiCad's `Replace()` in
one capturing commit each. The net navigator is RefreshNetNavigator()'s data with the tree's own item text (KiCad
patch 0076 makes `GetNetNavigatorItemText()` a function). Rename and Edit Page Number are the hierarchy pane's, on
the sheet symbol in its parent's file.

### Core (`scripts/sch-find/smoke.sh`)

28 schematic steps on pic_programmer, video, complex_hierarchy and kit-dev-coldfire-xilinx_5213, every step converged
and every copy listing the same matches, native == wasm: Find with each option (match case, whole words, regex, pins,
hidden fields, net names, the current sheet only); the net navigator's nets and GND's items; Replace of one match and
its undo; Replace All of the power symbols' GND values (and labels) with GND_A, undo, redo; Replace All of references
by regex, nothing without "Replace matches in reference designators" and every one with it, undone; a sub-sheet
renamed and renumbered (a page number with a space and a root rename refused), undo, redo; ERC. kicad-cli's XML
netlist of the final files has our nets and components on all four, with GND_A.

Found on the way: KiCad breaks position ties by the items' KIIDs, and a field's KIID is made at each load, so copies
listed fields at one place in different orders: ties go by the top item's KIID and the field's index or pin's KIID.
A reused sheet's reference fields keep the text of the instance last shown, so the copy that replaced references
described them with the old text: Find brings each sheet's references up to date first, as the frame does when it
shows a sheet (the save writes the ordinal instance's reference either way). The power symbols' values are hidden
fields in these demos: the steps search hidden fields.

### Two browsers (`scripts/sch-find-test.sh`, Cairo and WebGPU)

E1–E8 and the download, 9/9 on both renderers: Ctrl+F opens Find with the text focused, Find shows the first match on
its sheet selected, F3 the next ("Match 2 of 26."); the current sheet only, "Reached end of sheet."; Replace changes
the match shown (one group) and shows the next, undo; Replace All (one group, "Replaced N matches."), Bob finds the
new text, undo; references only with "Replace matches in reference designators"; the net navigator's wildcard filter,
GND's items by sheet, an item shown and selected, GND highlighted; a sub-sheet renamed and renumbered from the item
card (a group each), Alice's sheets follow, "7 b" refused; phone width. The first runs found Find's boxes in the
core's units (100 nm) where the page works in nm: the core now answers in nm, as the viewer does. KiCad 10.0.8 round
trip: the sheets re-save at 20260306, ERC exit 0.

### Every existing suite

`scripts/compare/m10-all.sh` (42 suites; e adds `sch-find-smoke` and `sch-find`) on `01ba6682`, 2026-11-27
8:00–9:38 PM PST (04:00Z–05:38Z): every schematic, project, app, collab, image and deploy suite green; the board
suites that need the test boards failed for want of the checkout's `.cache/testboards` (lost on sentinel during the
run, Findings), and project-sync failed U4/U5 on WebGPU (ISSUES.md's flake). With the test boards back, those 13
suites reran green, 9:38–10:04 PM PST (05:38Z–06:04Z). After merging master's autoroute (its KiCad patches took
0073–0075, the net navigator's became 0076) on `7a6d00b5`: sch-find-smoke, sch-find, sch-setup-smoke and the
autoroute smoke green.

## Increment f: plots and netlists as server jobs

`core-harness/src/sch_exports.h`: kicad-cli's `sch export pdf|svg|dxf|ps|png` and `sch export netlist`, as its
`doPerform()`s fill the jobs (its option names and defaults), run by KiCad's own `JobExportPlot()` /
`JobExportNetlist()`, which KiCad patch 0077 moves out of the jobs handler unchanged. The jobs write to scratch
folders whose files come back as data. The server runs them on a snapshot at the current seq:
`GET /api/projects/<id>/export/plot?format=…&<kicad-cli's options>` (one file as itself, one per sheet as a zip) and
`/export/netlist?format=…`; kicad-cli's refusals (HPGL, unknown options, a DPI out of range) are 422s with its
reason. The page has Plot and Export Netlist panels.

### Core (`scripts/sch-exports/smoke.sh`)

Two collaborative edits (Setup's formatting, a text variable) on pic_programmer, video, complex_hierarchy and
kit-dev-coldfire-xilinx_5213, then on the final files, loaded fresh as the server's job loads them, 15 exports each
(the eight netlist formats; SVG in color and black and white without the drawing sheet or background, DXF, PS, PDF
all pages and page 1 without property popups, PNG at 150 DPI): 60 exports, native == wasm byte for byte (but for
dates, the tool's version and the input path, and DXF numbers past nine digits) and both == the pristine kicad-cli's
in what they draw. Found on the way (KiCad patches 0078–0080): plots drew items of one type and layer in R-tree
order with `std::sort` ties, DXF block handles followed GCC's and Clang's argument evaluation orders, PDF bookmarks
were sorted with ties, and a SPICE model's port took whichever hierarchical label the walk met first; now KIID
order on every build. kicad-cli under `LC_ALL=C` writes "µ" as "?": the smoke runs it under `C.UTF-8`, as the core
runs.

### Two browsers (`scripts/sch-exports-test.sh`, Cairo and WebGPU)

X1–X6, 6/6 on both renderers: Plot All Pages as PDF (the server's schematic, a page per sheet, the project's name);
after Bob's edit, Plot All Pages as SVG (a zip of one SVG per sheet at the server's seq); Plot Current Page as PDF
without the drawing sheet (one page); Export Netlist in KiCad, KiCad XML, SPICE and OrcadPCB2 (named by format); the
endpoints' refusals as kicad-cli's (422 with the reason) and one PNG page as a PNG; both panels at phone width.

### Every existing suite

`scripts/compare/m10-all.sh` (44 suites; f adds `sch-exports-smoke` and `sch-exports`) on `faad0f2e`, 2026-11-27
10:50 PM PST – 2026-11-28 12:53 AM PST (06:50Z–08:53Z): 42 of 44 green at once, the image and its deploy test
included; sch-symbols failed G6 on WebGPU (ISSUES.md's flake) and the board selection test S3 (the box's Shift
adds, flaky before: M9 increment 5, M10 c). Rerun on the same snapshot: selection green, sch-symbols G6 again, then
green on its third run (12:53–12:59 AM PST, 08:53Z–08:59Z).
