# M11 results: the rest of pcbnew

Plan and decisions: [plans/parity.md](../../plans/parity.md) (M11). Everything below ran on `sentinel` (24 threads,
Ubuntu 26.04, Docker), checkout `563fe3c3` (M9's, reused), KiCad at the pinned commit `4cf93977`
with the patch series through 0083.

## Increment g: fabrication outputs as server jobs

`core-harness/src/pcb_exports.h`: kicad-cli's `pcb export <command>` in the core for Gerbers, drill files, component
placement, the BOM, IPC-2581, ODB++, IPC-D-356, GenCAD, HyperLynx, SVG, DXF, PDF, PostScript and PNG plots, board
statistics and the stackup (HPGL is refused as kicad-cli refuses it). Unlike M10 f, the options are not re-read by
our code: kicad-cli's own command objects (`kicad/cli/command_pcb_export_*.cpp`, `command_export_bom.cpp`) are built
into the core, parse a JSON of options turned into kicad-cli's argument list, and send their job through the
headless KIWAY; the pcbnew kiface's `HandleJob()` runs it with `PCB_EXPORT_JOBS`, which KiCad patch 0081 moves
unchanged out of `PCBNEW_JOBS_HANDLER`, on the loaded board, with the job's temp output directory (a jobset's) set
to a scratch folder whose files come back as data: every file has kicad-cli's own name. The server runs them on a
snapshot at the current seq: `GET /api/boards/<id>/export/<command>?<kicad-cli's options>` (one file as itself,
several as a zip; kicad-cli's refusals are 422s with its reason, taken from what it prints). The board editor has
Fabrication Outputs… in its ⋯ menu.

### Core (`scripts/pcb-exports/smoke.sh`)

On pic_programmer, video, complex_hierarchy, kit-dev-coldfire-xilinx_5213, StickHub, CM5_MINIMA_3 and
tinytapeout-demo, loaded fresh as the server's job loads its snapshot, 29 exports each (`scripts/pcb-exports/
exports.json`: Gerbers with the defaults, with the board's plot settings and with a layer list and kicad-cli's
switches; drill files as Excellon, Gerber X2 with a Gerber map, Excellon in inches with separate PTH/NPTH files, a PDF
map and a report, and with an SVG map; positions as ASCII, CSV and Gerber; IPC-2581 C and B compressed in inches;
ODB++ zipped and as a folder; IPC-D-356; GenCAD; HyperLynx; SVG a file per layer and one black and white file without
the drawing sheet; DXF; PDF multipage and with the border; PostScript; PNG at 150 DPI; statistics as a report and as
JSON; the stackup as CSV and JSON; the BOM): 203 exports, the same files by name and exit code on the pristine kicad-cli,
the native harness and the wasm harness, native == wasm byte for byte (but for what carries the time, the tool's
version and the input's path, and DXF numbers past nine digits) and both == kicad-cli in what they draw or list
(`scripts/lib/export_compare.py`, now shared with M10 f's schematic oracle). Found on the way (KiCad patches 0082–0084):
ODB++ looked up 3D models for component heights through the 3D model cache the web core does not have (both cores
aborted); GenCAD chose shared pad shapes, via numbers and device parts by `std::sort` ties and addresses, and
`PADSTACK::Compare()` answered a bool for different layer sets (no ordering), so libc++ and libstdc++ wrote different
files; the stackup's JSON read a colour's name through the GUI toolkit (wasm had no colour database at all: every named
colour black; GTK reads names as CSS) and now as KiCad's preset. Compared with kicad-cli without what those change:
ODB++ components without `.comp_height` (kicad-cli finds the demos' 3D models: the heights wait for M13's model
cache), GenCAD outside the pad and padstack definitions with pad and via names unnumbered and devices without their
part, the stackup's layers without their colours.

### Two browsers (`scripts/pcb-exports-test.sh`, Cairo and WebGPU)

F1–F7, 7/7 on both renderers: Gerbers with the board's plot settings from the ⋯ menu's Fabrication Outputs… (a zip of
a Gerber X2 file per plotted layer and the job file, named after the board, at the server's seq; the dialog closes);
Drill Files as Excellon with a PDF map and a report (a zip of the three); after Bob moves a footprint, Alice's
Component Placement as CSV in mm has it where Bob put it, at the seq of Bob's move; IPC-2581 (XML), ODB++ (a zip),
IPC-D-356 and board statistics (JSON) download as themselves; Plot as one PDF with a page per layer, and SVG as a file
per layer in a zip; the endpoint's refusals as kicad-cli's (HPGL's "no longer supported", an unknown option, a choice
kicad-cli lacks: 422; an unknown export: 404) and a refusal shown in the dialog (an unknown layer); at phone width (390
px, touch) the dialog fits.

### Size

`kicad-web-core.wasm` 51.59 MiB raw (54,097,009 bytes), 9.94 MiB brotli (quality 11, window 24): g links kicad-cli's
command objects and the exporters nothing called before (IPC-2581, ODB++, GenCAD, HyperLynx, the board BOM, the
statistics and stackup reports).

### Every existing suite

`scripts/compare/m10-all.sh` (46 suites; g adds `pcb-exports-smoke` and `pcb-exports`) on `89c0f35a`, 2026-11-28
4:01–6:32 AM PST (12:01Z–14:32Z): 43 of 46 green at once, the image and its deploy test included. The project page test
failed P20 on g's own change: its editor menu now starts with Fabrication Outputs…, and the test clicked the first
item to delete a board; it now picks Delete board… by name and expects the new menu (green on the rerun). sch-symbols
failed G6 on WebGPU (ISSUES.md's flake; green on its second run) and the board selection test S3 on vme-wren (the box
selections, flaky before: M9 increment 5, M10 c, M10 f), which failed four runs in a row and passed on the fifth
(2026-11-28 6:51–6:55 AM PST, 14:51Z–14:55Z), on the final app (the ⋯ button these pages showed before g, its screenshots
the same in failing and passing runs).

## Increment e1: Board Setup's Net Classes and Text Variables

No KiCad patch. pcbnew's Board Setup (`app/src/collab/board-setup.ts`), a card at the top of the board editor's left
panel opened from the ⋯ menu's Board Setup…, with its first two pages: Net Classes (pcbnew's columns: clearance,
track width, via and µvia sizes and holes, diff pair width and gap, PCB colour; the pattern assignments) and Text
Variables. Both are the pieces of the project file the schematic shares (M10 d2, `core-harness/src/project_pieces.h`):
Apply is one group on the board's session and, in a project, the same change to the schematic's (the reverse of
d2), as KiCad's two editors read one `.kicad_pro`. Schematic Setup and Board Setup now share one panel
(`app/src/setup/panel.ts`: pages, drafts, Apply of the changed pointers, Revert, Reset to Defaults, someone else's
change taken in under unapplied ones, the two shared pages with each editor's columns). The core refuses a Default
class without its sizes (KiCad's grid won't leave them empty) and returns KiCad's defaults for Reset to Defaults;
the Default's colours are read only in both editors, as KiCad's grid.

Also in this increment: a job worker whose wasm core aborts is replaced (`server/src/jobs.ts`; ISSUES.md's entry
from g): the aborting job fails, the jobs queued behind it run on a new worker, and a worker thread that dies fails
its own jobs. `server/test/jobs-test.ts` (a stand-in worker, J1–J7) is `m10-all.sh`'s `jobs` step.

### Core (`scripts/board-setup/smoke.sh`)

`scripts/project-sync/smoke.sh` with `scripts/board-setup/steps.json` on three copies of pic_programmer, video,
complex_hierarchy and kit-dev-coldfire-xilinx_5213, native and wasm: the Default's clearance, track width and via
size changed, a class added with pcbnew's columns and two pattern assignments, a text variable, a change and its
undo, each on the board and then the same change on the schematic; KiCad's refusals the same on both (a class
name in use, case aside; the Default's clearance removed; a clearance over 500 mm). 13/13 steps converged on every
project, every copy's board holds what its schematic holds, native == wasm (DRC included). KiCad reading the result
(`scripts/board-setup/oracle.py`): both copies of the project file hold the last state, and the pristine kicad-cli's
DRC on the saved board with the board's project file equals our core's DRC run as the server's job runs it (the
same two files loaded fresh), and differs from kicad-cli's on the original files (pic_programmer 503 violations,
+445 clearance; video, complex_hierarchy and kit-dev-coldfire at KiCad's limit of 499 clearance violations, which
are compared by count since DRC_ENGINE keeps the first ones its threads find).

Found on the way: DRC on a live board of the project-sync script reports nothing (0 violations where `core-harness
drc` on the same file reports 58). The product never runs DRC on a live board (the server's job loads a snapshot),
so the step runs it as the job does; M11 f (DRC panel, clearance resolution) looks at it first. The demos already
have classes (pic_programmer `POWER`, video `pwr`, complex_hierarchy's `power` on its supplies, which comes first in
a net's effective class), so the tests use `HighCurrent` and a pattern over the sheets' nets.

### Two browsers (`scripts/board-setup-test.sh`, Cairo and WebGPU)

B1–B8, 8/8 on both renderers, on complex_hierarchy as a project and pic_programmer alone: the ⋯ menu's Board Setup…
opens on Net Classes with pcbnew's columns in mm, the Default's values and its colour read only; a class added from
the page (clearance, track width, PCB colour, an assignment) is one group on the board and one on the schematic,
Bob's Board Setup and Schematic Setup panels, both pages' copies and the project file have it, and the nets take the
class; the server's DRC job names the class in a clearance violation; the Default's clearance left empty, a name in
use and a clearance over 500 mm are refused with KiCad's messages and nothing is sent; Bob's applied change arrives
under Alice's unapplied one (she is told) and both are kept; Bob's text variable reaches the project download; on a
board alone the change is the board's own project file and the page says nothing of a schematic; at phone width the
panel fits. The first run had the panel in the right dock, which is clipped: its long Net Classes page overlapped
there (clicks landed on its own heading), so it moved to the left panel, which scrolls.

### Size

`kicad-web-core.wasm` 51.59 MiB raw (54,099,664 bytes, +2,655).

### Every existing suite

`scripts/compare/m10-all.sh` (49 suites; e1 adds `jobs`, `board-setup-smoke` and `board-setup`) on the e1 tree,
2026-11-28 9:47 AM–12:22 PM PST (17:47Z–20:22Z): 47 of 49 green at once, the image and its deploy test included.
The two failures were the known flakes: sch-symbols G6 on WebGPU (ISSUES.md) and the board selection test S3 on
vme-wren (the box selections, M11 g and before). After the last app change (a hidden Board Setup reads again only
when opened), board-setup, sch-symbols, project and selection all passed on one run (12:28–12:36 PM PST,
20:28Z–20:36Z).

## Increment e2a: Board Setup's design-settings pages, and the board's settings in downloads

No KiCad patch. Board Setup gains Defaults and Formatting (Text & Graphics), and Constraints, Pre-defined Sizes,
Zones, Teardrops, Length-tuning Patterns and Violation Severity (Design Rules). Each is a piece of the board's
project file (`core-harness/src/board_setup.h`), read and set through `BOARD_DESIGN_SETTINGS`' own PARAM objects,
with KiCad's panels' checks and the parameters' ranges; Apply is one op group on the board (`props`, `complete`,
undoable), and the live board takes it as a loaded project's (`projectFileLoaded()`: DRC engine, presets).

The project download and git commits now write one `.kicad_pro` with both documents' settings (the decision in
plans/parity.md): the schematic's copy with the `board`, `pcbnew`, `tuning_profiles` and `component_class_settings`
sections from the board's (`project_file.h` `ProjectFileWithBoard()`, KiCad's formatting; for KiCad 10/9 the board's
sections go into the export before the downgrade, `SchExportOlder`'s `aBoardProject`). Before, a board-only setting
(e1's pages were shared ones) would have stayed on the server.

Also, both ISSUES entries from e1: a lossy or blocked KiCad 10 download is listed in the page with Download Anyway /
Cancel (or Close) instead of `alert()`/`confirm()` (`app/src/collab/export-report.ts`), and a board uploaded alone
with its project file downloads it (⋯ Download Project File; `GET /api/boards/<id>/project-file`, downgraded by
KiCad's `DowngradeProjectFileJson()`).

Found on the way:
- The pinned KiCad's teardrop parameter load only ever turns curved edges on (`td_curve_segcount` 0 leaves them), so a
  set turns them off first.
- The sync script's board and schematic share one PROJECT (one directory), so its `drc` step must save every copy, and
  the merged project file is also checked against the file as opened (a copy without the board's changes, as the
  server's schematic document is).

### Core (`scripts/board-setup/smoke.sh`)

The e1 steps, then board-only ones on the same four projects (native and wasm, three copies each): severities, sizes
(given unsorted with an empty row; KiCad's normalized lists), zones, teardrops (curved edges on, then off), tuning,
defaults, formatting, constraints, an undo, and the refusals (a severity "maybe", a via hole larger than its via, a
pair without a gap, a zone minimum width of 1 um, a zone clearance of 30 mm, a teardrop ratio of 150 %, a silk text
thickness over a quarter of its size, a constraint clearance of 30 mm, an approximation error of 10 nm). All steps
converge, native == wasm. The board's project file holds every page's state; the merged download file (and the merge
into the opened file) has the board sections of the board's copy and the rest as it was; the pristine kicad-cli's DRC
on the saved board with that file equals ours and differs from its DRC on the original files.

### Two browsers (`scripts/board-setup-test.sh`, Cairo and WebGPU)

B1-B8 (e1) and B9-B14: Pre-defined Sizes (one board group, none on the schematic; sorted; in the download; undo and
redo); a value of each of Constraints, Zones, Teardrops, Tuning, Defaults and Formatting reaching the other page and
the download, and the refusals; Violation Severity's Clearance set to Ignore and the server's DRC reporting none; the
KiCad 10.0 download with the board's settings; a board alone's project file download (nightly and KiCad 10.0); the
export report in the page (with the server's compat answer replaced: Cancel downloads nothing, Download Anyway
downloads with `force=1`, blocked offers only Close, no native dialog); the long pages at phone width.

### Size

`kicad-web-core.wasm` 51.67 MiB raw (54,176,173 bytes, +76,509).

### Every existing suite

`scripts/compare/m10-all.sh` (49 suites) on `4c7e710`, 2026-11-28 1:35-4:10 PM PST (21:35Z-00:10Z): 47 of 49 green
at once, the image and its deploy test included. Two failed on e2a's own changes, fixed in `e070256`:
sch-collab's C9 (the download's `.kicad_pro` replaced the schematic's `board` section with the board's never-saved
upload, dropping the defaults KiCad's save had added: the merge now overlays the board's values key by key) and the
project page's P20 (a board alone's menu now has Download Project File). On `e070256`, 4:10-4:29 PM PST
(00:10Z-00:29Z), sch-collab-smoke, sch-collab, project, board-setup-smoke, board-setup, sch-setup, cvpcb and
fields-table all passed.

## Increment e2b: Custom Rules

No KiCad patch. Board Setup's Custom Rules page edits the board's `.kicad_dru` with KiCad's Check Rule Syntax
(`PANEL_SETUP_RULES`' parser and plausibility checks; a message with a line takes the cursor there). Before, a
project's custom rules were kept with its files and downloaded, but no server job or page ran them. The rules now
live in the board document's project file (`sharedcopper.design_rules`, `core-harness/src/design_rules.h`), so
every load of the board writes `<board>.kicad_dru` for KiCad: the server's DRC, fills, exports and autoroute run
them. Downloads, git commits and a board alone's project download take the key out and write `<name>.kicad_dru`
(`server/src/rules.ts`). A project made before takes its `.kicad_dru` when its board opens; an imported or removed
`.kicad_dru` is a board op, and an imported `.kicad_pro` keeps the board's rules. A board import now conflicts with
any later change of a Board Setup page.

Found on the way: KiCad's parser reports an error to its reporter (a link with line and column) rather than throwing.

### Tests

`scripts/board-setup/smoke.sh`: the custom rules step (a `hole_size` rule on vias) and a refusal; native == wasm, the
rules in the board's project file, kicad-cli's DRC with the `.kicad_dru` and the stripped `.kicad_pro` equals ours (6
to 199 violations of the rule on the boards with vias). `scripts/board-setup-test.sh` B15-B16 on Cairo and WebGPU:
an error with its line; the applied rule on the other page; the server's DRC reporting it; both downloads'
`.kicad_dru` and `.kicad_pro`; an Update Files of a new `.kicad_dru` becoming the board's.

### Every existing suite

`scripts/compare/m10-all.sh` (49 suites) on `5baf72e`, 2026-11-28 4:40-7:23 PM PST (00:40Z-03:23Z): 48 of 49 green at once, the image and its deploy test included. The board selection test failed S17 (a selected track's drawn pixels), on a rerun S3 (the box selections), then S17, and passed 36/36 on the next run (ISSUES.md's flake: S3 and S17 before e2).

## Increment e3a: Board Setup's board-file pages

No KiCad patch. Board Setup gains Board Editor Layers, Physical Stackup, Board Finish and Drill Chart (Board
Stackup) and Solder Mask/Paste; Formatting its dashed line ratios and Zones its hatch offsets. Their settings are in
the board file, so they are new pieces of the board document (`core-harness/src/board_file_setup.h`): our JSON of
KiCad's objects, set through KiCad's own calls (`BOARD_STACKUP`, `BOARD::SetEnabledLayers()`, the drill symbol
profile, `PCB_PLOT_PARAMS`), each state canonical (what KiCad's save and load give back: an unspecified dielectric
material's values are the loader's, so a copy that applied the ops and one that loaded the saved file agree). The
stackup's copper layer count is the stackup piece's; changing it or a layer reports every board-file piece that
changed. Fewer layers remove what was on them, by `BOARD::RemoveAllItemsOnLayer()`'s rules through the edit's commit
(through holes given every inner layer, as the panel does): one group, one undo step. A copy applying a group also
removes what is left on the layers it disables, and refuses a track or blind via on a copper layer the board does not
have. The page asks first with the counts (`sharedcopper.boardsetup.v1.Removals`), and an imported board's stackup and
layers are now compared and applied (`server/src/model.ts`), where before only items were.

### Core (`scripts/board-setup/smoke.sh`)

The e2 steps, then board-file ones on the same four projects (native and wasm, three copies each, 59 steps on
complex_hierarchy): layer names, types and a user layer; four, six and two copper layers (on video, two removes 608
tracks and both inner zones in the step's group, and undo brings them back); stackup thickness, material,
dielectric sublayers, colour and impedance control; technical layers off (video's Dwgs.User shapes and dimensions
removed, undone); finish and via protection; mask and paste; drill chart; dashed lines; hatch offsets; and KiCad's
refusals (a name in use, "signal", a mandatory layer off, three copper layers, a negative thickness, a paste ratio
of -200 %, and others). Every step converges, native == wasm; the board saved and loaded fresh holds every
board-file page's state as the editing copy; the pristine kicad-cli's own save of our board has the same
`general`, `layers` and `setup` sections (each differing from the original's), and its DRC equals ours.

### Two browsers (`scripts/board-setup-test.sh`, Cairo and WebGPU)

B1-B16 and B17-B20, 20/20 on both renderers: layer names, types and a user layer in Alice's layer list and the
downloaded board; four copper layers with a thickness, KiCad's FR408-HR and a blue mask (the new rows shown before
Apply; Alice's layers and routing layer choices follow; undo to two and redo to four); finish, mask and paste,
drill chart, dashed lines and hatch offsets reaching the download; on KiCad's video demo alone, two copper layers
ask before deleting In1 and In2's items (Cancel sends nothing), delete them in one group, and undo brings them back.

### Size

`kicad-web-core.wasm` 48.80 MiB raw (51,175,812 bytes) with core-size's cut merged.

### Every existing suite

`scripts/compare/m10-all.sh` on `ce3e979` (e3a with master's core-size increment), 2026-11-29 12:53-3:30 AM PST
(08:53Z-11:30Z): every suite but `image` and `deploy` at once except the board selection test's S3 flake (box
selections, as before), green on its rerun; the image and its deploy test after, under the shared lock.

## Increment e3b: Tuning Profiles, Microvia Stacks, Component Classes, Embedded Files

No KiCad patch. Board Setup gains Microvia Stacks, Tuning Profiles, Component Classes and Embedded Files, and Net
Classes its Tuning Profile column. Each is a piece of the board document (`board_setup.cpp`): the design settings'
`via_stack_presets`, the project file's `tuning_profiles` (keyed by name) and `component_class_settings` (each
assignment compiled by `COMPONENT_CLASS_MANAGER` as KiCad's panel checks it), and the board file's embedded files
(`embedded_piece.h`, now shared with Schematic Setup's page, as is the panel's page). After a change the core
synchronizes the tuning profiles' delays and the component classes, as a load does. The project file saves now
store the tuning profile and component class settings first (they are nested settings of their own; without this
they were lost on reload). KiCad's track width and delay calculators are left out (the page says so).

### Core (`scripts/board-setup/smoke.sh`)

The e3a steps, then microvia stack presets (and refusals: a name in use aside from case, start == end), a tuning
profile with a track propagation row and a via delay override (a duplicated signal layer refused), the net class's
profile, component class assignments (a custom expression that doesn't parse refused), embedded files added and one
undone, and "embed fonts": 71 steps, converged on all four projects, native == wasm; the saved board and project
file loaded fresh hold every page's state; kicad-cli's save of our board keeps it and its DRC equals ours.

### Two browsers (`scripts/board-setup-test.sh`, Cairo and WebGPU)

B1-B23 on both renderers: a preset, a profile with a track propagation row and the net class's profile in the
downloaded project file; a component class assignment there; an embedded file listed with its size on the other
page, downloaded byte for byte, in the downloaded board, and gone after Remove and Apply; the new pages fit a phone.

### Size

`kicad-web-core.wasm` 48.85 MiB raw (51,220,080 bytes, +44,268).

### Every existing suite

`scripts/compare/m10-all.sh` on `fa9430f`, 2026-11-29 3:59-6:37 AM PST (11:59Z-14:37Z): all green but the
project-sync test's U4/U5 on WebGPU (ISSUES.md, new; 9/9 on both renderers on its rerun) and the board selection
test's S3 flake (green on its third run); the image and its deploy test after.

## Increment d1: the Properties panel

No KiCad patch. The board inspector gains a "Properties" disclosure: pcbnew's Properties panel
(`core-harness/src/item_properties.h`, `app/src/collab/item-properties.ts`) over one or many selected items, as
`PROPERTIES_PANEL::rebuildProperties()` builds it: the properties every item has (available, shown in design
editors, with the same choices), in KiCad's groups and order, each with its value or "Mixed", with pcbnew's layer
and net choices; dynamic properties (fields) included. A change is one commit over every item (KiCad's validators
refuse it whole); a pad's position moves its footprint, as pcbnew does. Lengths in mm, ratios as percentages; an
override field left empty is unset.

### Core (`scripts/item-properties/smoke.sh`)

On pic_programmer, complex_hierarchy and video, three copies, native and wasm, 19 steps: the lists of one footprint,
three footprints, a footprint's pads, tracks, vias (where a board has them), texts, a zone and a mix, alike on every
copy; a clearance override on three footprints, a value and "exclude from position files", pad overrides, track
widths, via sizes, text thickness and italics, an override cleared and its undo, orientations, and an unknown
property refused. Every step converges, native == wasm, and the pristine kicad-cli's own save of each final board
is ours (ids aside: our saves keep teardrop zones' ids, KiCad patch 0063) and differs from the original.

### Two browsers (`scripts/item-properties-test.sh`, Cairo and WebGPU)

I1-I5, 5/5 on both renderers: one footprint's groups and properties; three footprints' reference "Mixed", a
clearance override typed set on all three in one group (Bob has it; undo takes it off); three tracks' width; a
pad's Position X moving its footprint; the inspector with the properties at phone width.

### Size

`kicad-web-core.wasm` 42.99 MiB raw (45,073,567 bytes), with core-size's second increment (other tools' importers
out of the core) merged.

### Every existing suite

`scripts/compare/m10-all.sh` (now with `item-properties-smoke` and `item-properties`) on `d4e8545`, 2026-11-29
8:37-11:07 AM PST (16:37Z-19:07Z): all green but two known flakes, green on their reruns: project-sync's U4/U5 on
WebGPU (ISSUES.md) and sch-symbols' G6 on WebGPU; the image and its deploy test after.

## Increment d2: fields and custom properties; Edit Text and Graphics Properties

KiCad patch 0090. The Properties panel adds, renames and removes footprint fields and custom properties as pcbnew's
`PCB_PROPERTIES_PANEL` does (`item_properties.cpp` `BoardItemPropertyKey`): Add Field puts a hidden, empty field on
every selected footprint, Add Custom Property an empty one on every item, Remove and Rename act on the items that
have the key; which keys can change is `isKeyEditable()` of the first item, and a new name must not be one of its
properties. KiCad adds a placeholder and renames it as the label is typed; here the name comes first, one commit.
Edit Text and Graphics Properties (`core-harness/src/global_edit.h`) is `DIALOG_GLOBAL_EDIT_TEXT_AND_GRAPHICS`'s
walk, filters and changes with the dialog's controls as a request; the page's dialog opens from the ⋯ menu.

Findings: a field KiCad's panel adds keeps angle 0 in a rotated footprint, and the file (a field's angle is saved
relative to its footprint's) gives it back as another angle: the copies that loaded the op disagreed with the one
that made it. The new field is now rotated with its footprint, as BOARD_NETLIST_UPDATER adds one. A commit that
rebuilt many teardrops (step 35: every reference and value text on complex_hierarchy) listed them in another order
in the native and the wasm build: `CONNECTIVITY_DATA::GetConnectedPadsAndVias()` returns the connectivity search's
order. Patch 0090 sorts them by id (the files were equal before; the ops were not).

### Core (`scripts/item-properties/smoke.sh`)

d1's 19 steps and 26 more on pic_programmer, complex_hierarchy and video, three copies, native and wasm: a field
added on three footprints, its value set on two, the list (MPN "Mixed", a key), renamed; refusals (a used name, an
empty one, removing Value, renaming to Value); a custom property on a footprint and a track, set, renamed, removed
from the track; a field removed and the removal undone; the dialog's info alike on every copy; Edit Text and
Graphics on references and values (sizes, thickness, italic, upright, visible), layer defaults on F.Silkscreen,
selected items only, an outline font and back to KiCad's, a layer with "center on footprint" undone, and two
refusals (a zero text height, an unknown font). 45/45 steps converge on every project, native == wasm, and the
pristine kicad-cli's own save of each final board is ours.

### Two browsers (`scripts/item-properties-test.sh`, Cairo and WebGPU)

I1-I9, 9/9 on both renderers: d1's five, then Add Field typed in the Fields group (Bob has it and its value), the
field renamed and removed from its row's menu and the removal undone, a custom property on a track (a used name
refused), and Edit Text and Graphics from the ⋯ menu: every reference designator 1.5 mm high and italic in one
group, in Bob's save.

### Size

`kicad-web-core.wasm` 43.06 MiB raw (45,154,647 bytes, +81,080).

### Every existing suite

`scripts/compare/m10-all.sh` on `f8b770c`, 2026-11-29 12:30-3:43 PM PST (20:30Z-23:43Z), the image (with the dated
apt snapshots: no `Ign:` or `Err:` lines) and its deploy test included: all green but three. The project test's P20
expected the ⋯ menu without the new entry (fixed); board-setup B10 on Cairo once (green on the rerun) and
sch-symbols G6 (ISSUES.md). On the final `ab49aa5`: item-properties smoke and e2e, board-setup, sch-collab and
project green; sch-symbols G6 failed on WebGPU in 5 of 6 runs this session and passed on the sixth (Cairo green),
d1's core 1 of 5: only its `lib_id` check fails, with the new symbol's pins and the alternate in place (ISSUES.md;
d2 changes nothing in eeschema).

## Increment d3: Pad Properties; copy, paste and push pad properties

KiCad patches 0091-0093. Pad Properties (`core-harness/src/pad_properties.h`, `app/src/collab/pad-dialog.ts`) is
`DIALOG_PAD_PROPERTIES` with its controls as a request: the core builds the dialog's preview pad as its constructor
and initValues() do (a flipped footprint's pad seen from the front, the angle in its footprint), reports the
controls per edit layer, and a set runs transferDataToPad() for each edit layer the person looked at,
`PAD_UTILS::CheckPad()` as padValuesOK() (errors refuse, warnings come back) and TransferDataFromWindow()'s copy onto
the pad as one commit; a set with `"check": true` commits nothing and gives the page its live warnings. The page does
what the dialog's handlers do (a new type's default layers, hole, number and net; a new shape's IPC rounding and
chamfer defaults; the spoke angle for circles; the padstack mode's edit layers). The pad's context menu has
Properties… (E), Copy Pad Properties to Default (the page keeps the buffer pad as its KiCad API message), Paste
Default Pad Properties to Selected and Push Pad Properties to Other Pads… (`PAD_TOOL::PushPadProperties()`, patch
0091, with the dialog's five filters and two buttons). Generator children are left out of the Properties panel
(`filterOutReadOnlyGenChildren()`). The Properties panel showed time values (Pad To Die Delay) in attoseconds
labeled ps; fixed. Left for M13: the footprint properties' 3D model list.

Findings: the KiCad API message of a padstack left out a custom pad's zone knockout (outline or convex hull) and each
copper layer's zone connection and thermal relief, so a front/inner/back padstack's inner and back layers came back
from an op with other thermal spoke angles than the copy that made it (patch 0092: `custom_shape_zone_mode` and
`PadStackLayer.zone_settings`). KiCad's board parser put a padstack layer's `thermal_bridge_angle` on the front
layer (the width and gap next to it use the layer), so a board whose padstack layers have their own angles did not
load back as saved (patch 0093; the pristine kicad-cli still has it, so the smoke's padstack keeps default angles).
The sch-symbols G6 flake was the test reading G5's Change Symbols report (ISSUES.md); fixed in the panel.

### Core (`scripts/item-properties/smoke.sh`)

d2's 45 steps and 22 more on pic_programmer, complex_hierarchy and video, three copies, native and wasm: the
dialog's controls of a through-hole, an SMD and a flipped footprint's pad alike on every copy; a rounded rectangle
with a clearance and teardrops; a chamfered rounded rectangle with mask, paste ratio and thermal overrides; a
front/inner/back padstack with its own back and inner shapes; a trapezoid with an offset at 30°; refusals (a size of
0, as a check and as a set; an unknown net); a check that commits nothing; a pad made NPTH and undone; the flipped
pad as a rounded rectangle renumbered; a zone knockout and technical layers; Push Pad Properties to identical
footprints; Copy and Paste onto three pads and undone; a push with the shape and size filters off. 67/67 steps
converge on every project, native == wasm, and the pristine kicad-cli's own save of each final board is ours.

### Two browsers (`scripts/item-properties-test.sh`, Cairo and WebGPU)

I1-I14, 14/14 on both renderers: d2's nine, then a pad's Properties… opens Pad Properties (a rounded rectangle 2 mm
wide: one group, in Bob's core), E on a pad and a size of 0 refused by KiCad's check in the dialog (no op), Copy and
Paste Pad Properties onto another pad (one group; undo), Push Pad Properties to Other Pads… on the footprint with
two filters off (one group, Bob's pads alike), and the dialog at phone width.

### Size

`kicad-web-core.wasm` 43.15 MiB raw (45,249,277 bytes, +94,630).

### Every existing suite

`scripts/compare/m10-all.sh` on `885e472`, 2026-11-29 6:56-9:35 PM PST (2026-11-30 02:56Z-05:35Z), the image
and its deploy test included: all 53 steps green on the first run, sch-symbols G6 among them. (An earlier run on
`5ff86de` was stopped after the item-properties smoke showed kicad-cli's re-save of a front/inner/back padstack
differing: patch 0093 and the smoke's round padstack.)

## Increment b: zones (the Zone Manager, holes, placement rule areas, copper thieving)

KiCad patches 0133-0138. 0133 gives pcbnew's point editor zones without a frame: their outline and holes, and Create,
Remove and Chamfer Corner under the conditions its menu offers them. The page's own zone corner editor is gone. 0134
orders AutoAssignZonePriorities()'s ties by UUID. 0135 moves the Zone Priority moves, Merge Zones, and the first unused
priority into `zone_edits.cpp`, taking the board and a commit. 0136 moves Generate Placement Rule Areas' search and
generation out of the multichannel tool. 0137 keeps a zone's hatch smoothing level and a linked placement area through
the IPC API's round trip, which the ops use. 0138 keeps a new zone from reading a freed zone's bounding box.

The core (`core-harness/src/zones.h`): every setting of Copper Zone Properties and Rule Area Properties, with the
placement source and the thieving pattern. Also the Zone Manager's list, moves, and Auto-assign; the Zone Priority
menu; Merge Zones; Duplicate Zone onto Layer; Add a Similar Zone; fill and unfill of the selected zones; unique names;
and Generate Placement Rule Areas. Each is one op group, with the automatic refill in it. The page: the Zone Manager
(`app/src/collab/zone-manager.ts`, a card), the zone dialog (`zone-dialog.ts`), Generate Placement Rule Areas
(`placement-areas-dialog.ts`), the Thieving kind, and the Zones and Zone Priority menus.

Findings:
- KiCad's Auto-assign doesn't settle: zones nothing ranks swap on every run (an upstream candidate). The page keeps
  KiCad's result and says what it did.
- An area made by Generate Placement Rule Areas was on all 32 copper layers in memory, but on the board's own after a
  reload. The Zone Manager listed 32 layers, and kicad-cli's re-save sorted the zones differently. 0136 puts it on the
  board's copper layers.
- Duplicate Zone onto Layer gives the copy the original's UUID in pcbnew (`make_unique<ZONE>( *oldZone )`). The core
  gives it a new one (an upstream candidate).
- Native and wasm refilled different zones after Auto-assign (5 against 4). The board caches zone bounding boxes by
  address until the next commit, and the before-states the core builds to find what an edit touched are freed and
  made again, often at one address, so each read the first one's box; which address comes back depends on the
  allocator. 0138 drops the entry when a zone is made (an upstream candidate).
- A new zone with Priority blank gets the lowest priority no copper zone has (often 0, at the bottom), as in pcbnew.
- The Copper Zones card took a layer click made before the selected zone's settings arrived as the next zone's. It
  now becomes the selected zone's card only once they are in (layout Z1m).

### Core (`scripts/zones/edits.sh`)

65 steps on three copies of the multichannel mixer demo, native and wasm. They cover zones drawn, one similar to
another; the Zone Priority menu; the Zone Manager's moves, with and without a filter; Auto-assign twice; and Merge
Zones, refused, merged, undone, and over three zones. Also a cutout whose corners are added, dragged, chamfered, and
removed until the hole goes; every setting of the zone dialog, with its refusals; Duplicate Zone; fill and unfill;
and a thieving zone, its pattern changed, and a refused second layer. And a rule area placing a sheet's footprints,
then a group's, and Generate Placement Rule Areas, replacing, grouping, and refused. All 65 converge, native ==
wasm, and kicad-cli's own save of the final board is ours.

### Two browsers (`scripts/zone-manager-test.sh`, Cairo and WebGPU)

M1-M12, 12/12 on both renderers:
- M1: the Zone Manager and its filters.
- M2: a zone with Priority blank.
- M3: Move up and Move to top, Bob's list following.
- M4: Auto-assign.
- M5: Copper Zone Properties, with a refusal that keeps it open.
- M6: Duplicate Zone onto Layer.
- M7: a cutout's corners with the mouse, Insert, and the menu.
- M8: Add a Similar Zone and Merge Zones.
- M9: Zone Priority from the menu.
- M11: Rule Area Properties' placement and Generate Placement Rule Areas.
- M12: a copper thieving zone.
- M10: Delete, confirmed inline.

Each change is one op group, and Bob has the same board. Layout Z1-Z8 pass with pcbnew's point editor on zones.

### Size

`kicad-web-core.wasm` 45.89 MiB raw (48,118,415 bytes), +170,005 over c5's.

### Every existing suite

`m10-all.sh` over the two b commits on `d9e5027`, 2026-12-17 6:19-9:56 PM PST (02:19-05:56Z on 12-18): 77 of 80
green, zone-edits and zone-manager among them. The three that weren't:
- project P20: the test's ⋯ menu list lacked the Zone Manager and Generate Placement Rule Areas…, and the UX
  overhaul's Share & access… and Repository settings (red on master too). The list is fixed; 21/21 on Cairo and
  WebGPU alone (10:03-10:06 PM PST (06:03-06:06Z)).
- placement: its vme-wren half failed with `error waiting for container: unexpected EOF` at 05:29:52Z, when the ops
  deploy restarted dockerd on sentinel. Every step passes alone (10:06-10:13 PM PST (06:06-06:13Z)). viewstate, the
  only other step running then, passed.
- convert-test C6: the site header is 7 px wider than a 390 px phone since the UX overhaul (`5610b03`); red in M11 h's
  gate too. In ISSUES.md.

## Increment c1: pcbnew's drawing tools for graphic shapes

KiCad patches 0094-0095. pcbnew's own DRAWING_TOOL runs in the core one UI event per call
(`core-harness/src/pcb_drawing.h`, requests `sharedcopper.pcbdraw.v1.Tool` / `Event` / `Layer` / `State`): patch 0094
splits drawShape(), drawManagedShape() and DrawZone()'s loops into a set-up, a step per TOOL_EVENT and an end, and
the Draw*() loops into one "run" per tool that both the tool's own event loop and a host drive (HostStart(),
HostEvent(), HostStop()). The core hands it KiCad's own events (motion, click and double click with Shift, Ctrl and
Alt, and the tool's actions: cancel, finish, delete last point, close outline, arc posture and modes, line width),
so the snapping, the arc modes, tangent arcs, chained lines and curves, the auto constraints and each commit are
pcbnew's. Lines, arcs (all five modes), rectangles, circles, ellipses, elliptical arcs, Bézier curves and graphic
polygons; text boxes, zones, rule areas and via stitching stay with c3 and b (their settings come from dialogs).
Each call's pushes are one op group; Backspace after a committed line (pcbnew pops its undo entry) is that group's
inverse, sent as a "retract" group that also takes it off the page's undo stack. The auto constraints a shape gets
(PCB_CONSTRAINT items: coincident ends, horizontal and vertical lines, tangents) travel in the groups, and the
whole-board diff lists them. In the page: a Draw menu in the toolbar with pcbnew's tools and keys, its Ctrl+Shift
keys starting a tool at the pointer, and a hint card over the canvas (what a click does, the layer menu, the line
width, the arc mode menu, Delete Last Point, Close Outline, Finish, Cancel/Done); while a shape is in progress
others' edits wait, and the shape is presence.

Findings: an auto constraint could bind a footprint's graphic (a board line ending on a silkscreen outline), and
the board parser drops a member in another footprint scope, so kicad-cli's re-save lost the member (patch 0095
leaves such constraints out when they are made). Ctrl is also pcbnew's grid override and Shift its item snapping:
the smoke and the e2e hold Shift so each demo draws the same shapes (on a dense board a click snaps to an item,
and a line ending on another graphic's end closes the path, which pcbnew commits, selects, and ends the chain).
A Bézier's last control point is where the pointer was before the last click (pcbnew applies the geometry on
motion), so the smoke moves the pointer before each click, as the page does.

### Core (`scripts/pcb-drawing/smoke.sh`)

18 project-sync steps on pic_programmer, complex_hierarchy and video, three copies, native and wasm, each drawing
through a viewer of the drawing copy's own at a fixed scale: a line chain (two groups, with coincident and axis
constraints), a line taken back with Backspace (the line's group and its retraction), a Ctrl free-angle line from a
hotkey start, a line widened twice and moved to B.Silkscreen mid-draw, a rectangle, a circle, an ellipse, arcs in
the center, start-end-midpoint and tangent modes (the tangent arc from the chain's end) and one with its posture
switched, a chained pair of Bézier curves, an elliptical arc, graphic polygons closed by a double click and on the
first corner (one corner taken back), a closed path of three lines (snapping), and two undos. 18/18 steps converge
on every project, native == wasm, and the pristine kicad-cli's own save of each final board is ours.

### Two browsers (`scripts/pcb-drawing-test.sh`, Cairo and WebGPU)

D1-D7, 7/7 on both renderers: the Draw menu with pcbnew's tools; Draw Lines on F.Silkscreen (chosen in the hint
card) with real mouse clicks, two segments in two groups in Bob's save, Esc twice back to Select; Bob sees a line
in progress as presence; Backspace takes the committed line back for everyone; Ctrl+Shift+C at the pointer and one
click make a circle, which pcbnew selects; an arc in the Start, End, Midpoint mode from the Mode menu; a polygon
closed by a double click, the tool ends, undo removes it; at phone width (390 px, touch) the menu and the hint card
fit and two taps draw a rectangle.

### Size

`kicad-web-core.wasm` 43.75 MiB raw (45,875,451 bytes, +626,174): DRAWING_TOOL, the shape behaviours, the zone
creation helper and the constraint builder are now linked.

### Every existing suite

`scripts/compare/m10-all.sh` (now 55 steps, with `pcb-drawing-smoke` and `pcb-drawing`) on `92c8e57`,
2026-11-29 11:47 PM - 2026-11-30 2:29 AM PST (2026-11-30 07:47Z-10:29Z), the image and its deploy test included:
all 55 steps green on the first run.

## Increment c5: reference images, Import Graphics, Copy Courtyard to Edge.Cuts

KiCad patches 0131 and 0132. 0131 makes PlaceReferenceImage() a run (IMAGE_RUN): where pcbnew opens a file dialog, a
run without a frame waits for the host's image, which then follows the pointer until a click places it, embedded in
the board file. The point editor without a frame takes images. Reference Image Properties' transfers run in the core
(`core-harness/src/reference_image_properties.h`). 0132 makes PlaceImportedGraphics() a run (IMPORT_RUN): the items
are grouped and joined if asked, then placed at once (Place at) or following the pointer until a click.

pcbnew's GRAPHICS_IMPORTER_PCBNEW, with the DXF and SVG plugins, runs in the importer module
(`kicad-web-import.mjs`, `core-harness/src/import_graphics.h`) in the page's graphics worker. Its output is pcbnew's
clipboard text, which the main core places. The file is read in the browser, not uploaded: B3a keeps only KiCad's own
files, and pcbnew keeps no copy either. In the browser, SVG text is left out, because nanosvg has no fonts there; the
dialog warns (ISSUES.md). Copy Courtyard to Edge.Cuts is a footprint menu command (pcbnew has no route to it). It
copies the selected footprints' courtyard shapes onto Edge.Cuts, with the board's Edge.Cuts line width, as one commit.

Findings:
- Imported shapes off copper kept the clipboard board's freed nets (`PCB_SHAPE::IsConnected()` is copper-only). This
  showed as a native `basic_string::_M_create` in the save.
- A footprint shape's copy kept its footprint-relative geometry, which the save writes.
- `SELECTION` keeps items in pointer order, so `SaveSelection()` wrote them in an order that differs from build to
  build. The importer uses `SaveBoard()`.
- A DXF without units reads as Inches, the dialog's default.

### Core (`scripts/pcb-drawing/smoke.sh`, `scripts/import-graphics/suite.sh`)

The drawing smoke runs c4's 56 steps and 10 more on pic_programmer, complex_hierarchy and video:
- an image placed, one whose file pick is cancelled, and Reference Image Properties on the first;
- Import Graphics interactive (grouped and joined), with Place at, and cancelled;
- Copy Courtyard to Edge.Cuts on two footprints by two copies, the second undone, and on none (an error).

All 66 steps converge on every project, native == wasm, and kicad-cli's own save of each final board is ours. The
Import Graphics suite compares the native CLI, the wasm CLI and the importer module on six of KiCad's DXF and SVG
test files, with different settings. All three sides make the same items, byte for byte, 6/6.

### Two browsers (`scripts/pcb-drawing-test.sh`, Cairo and WebGPU)

D1-D23, 23/23 on both renderers:
- D19: Place Reference Images (a click picks the file; the image follows the pointer; a click places it), one group.
- D20: E on the image, Reference Image Properties (Scale 2, Invert Colors), one group.
- D21: a DXF read in the browser (Inches, then Millimeters), following the pointer, placed by a click, one group.
- D22: Place at (50, 40) mm.
- D23: Copy Courtyard to Edge.Cuts from a footprint's right-click menu.

### Size

`kicad-web-core.wasm` 45.73 MiB raw (47,948,410 bytes; +83 KB over c4).

### Every existing suite

`scripts/compare/m10-all.sh` on c5 (`d62c7b0`, over c4's `830ff1f`), 2026-12-16 5:27-8:34 PM PST (01:27Z-04:34Z on
2026-12-17). All 78 steps passed, including the new import-graphics step, board-setup, project-sync and placement.

## Increment c4: pcbnew's dimension tools

KiCad patches 0129 and 0130. 0129 makes pcbnew's DrawDimension() a run (DIMENSION_RUN), as 0113 did for texts:
aligned, orthogonal, center and radial dimensions and leaders one event at a time, driven by pcbnew's own loop and
by a host, with Switch Dimension Arrows and a double click's height. Where pcbnew opens a new leader's properties
dialog after committing it, a run without a frame waits for the host's dialog (HostDialogItem() / HostDialogDone()),
so a leader with its text is two op groups. The point editor without a frame takes dimensions. Dimension Properties'
transfers run in the core (`core-harness/src/dimension_properties.h`: what DIALOG_DIMENSION_PROPERTIES shows and
applies, with KiCad 11's value modes: Driven, Arbitrary, and Driving where both ends are bound, whose length moves the
far end's items as the dialog's constraint solve does; requests `sharedcopper.edit.v1.DimensionProperties` /
`SetDimensionProperties`, `preview: true` for the dialog's live text). The page has the five tools in the Draw menu
(Ctrl+Shift+H or Alt+Shift+H for orthogonal), the hint card's Switch Arrows, the context menu, the dialog
(`app/src/collab/dimension-dialog.ts`) for a new leader and for Properties… and E on any dimension, and the point
editor's handles on a selected dimension.

Findings: 0130, PCB_DIMENSION_BASE::Deserialize() had 0022's bug for board text (the angle set straight into the
attributes, not through SetTextAngle()), so a dimension whose text isn't kept aligned lost its angle on every other
copy. pcbnew's E while drawing a dimension edits it, then ends the tool and deletes it (a `break` out of the loop);
not offered here, listed as an upstream candidate.

### Core (`scripts/pcb-drawing/smoke.sh`)

c3's 40 steps and 16 more on pic_programmer, complex_hierarchy and video: an aligned dimension, an orthogonal one
from a hotkey start, a center mark, a radial dimension on a circle, a leader with its dialog OK'd (two groups) and
one cancelled (one), the arrows switched mid-draw with a double click's height, Dimension Properties three times
(units, precision, prefix, suffix, arrows and line width; an arbitrary value with a manual text position at 15°; a
leader's text, frame and layer), an orthogonal dimension's end dragged, and a dimension on a line's ends (snapped and
bound) made driving at 20 mm, which moves the line's end; then an undo. 56/56 steps converge on every project, native
== wasm, and the pristine kicad-cli's own save of each final board is ours.

### Two browsers (`scripts/pcb-drawing-test.sh`, Cairo and WebGPU)

D1-D18, 18/18 on both renderers: the Draw menu's five dimension tools, an aligned dimension from three clicks in one
group, selected (D15); E on it, the preview following a new prefix, OK in one group (D16); its end dragged 6 mm with
the point editor (D17); a leader and its text from Dimension Properties, two groups (D18).

### Size

`kicad-web-core.wasm` 45.65 MiB raw (47,865,289 bytes).

### Every existing suite

`scripts/compare/m10-all.sh` on c4 over master's `b53de98`, 2026-12-16 11:28 AM-3:16 PM PST (19:28Z-23:16Z): all
green but three, each green on a rerun of the same build (3:21-3:31 PM PST (23:21Z-23:31Z)) or flaky in both runs:
project-sync U4/U5 on WebGPU (ISSUES.md's flake; rerun 10/10 on both), placement (the journal read mid-write, ISSUES.md;
rerun green), and board-setup: B19 on WebGPU in the first run, Board Setup's Apply never enabled after B9 on Cairo in the
rerun (each step green on each renderer in one of the two runs; logged in ISSUES.md). selection S3/S17 passed.

## Increment c3: pcbnew's text, text box and table tools

KiCad patch 0113. pcbnew's PlaceText() and DrawTable() become runs (TEXT_RUN, TABLE_RUN) driven one event at a time,
as 0094's shape runs, by pcbnew's own loop and by a host. Where pcbnew opens the new item's properties dialog (the
text's first click, the text box's rectangle, the table's second click) a run without a frame waits:
HostDialogItem() is the item, HostDialogDone() goes on as OK or Cancel. The dialogs' transfers run in the core
(`core-harness/src/text_properties.h`: what DIALOG_TEXT_PROPERTIES, DIALOG_TEXTBOX_PROPERTIES and
DIALOG_TABLE_PROPERTIES show and apply; requests `sharedcopper.pcbdraw.v1.Dialog`, `sharedcopper.edit.v1.TextProperties`
/ `SetTextProperties`); the page shows them in one dialog (`app/src/collab/text-dialog.ts`), also for Properties…
and E on a text, footprint field, text box or table. The point editor takes text boxes.

Started 2026-11-30 and left uncommitted; ported onto master and finished 2026-12-13/14 (`plans/parity.md`).

Findings: browsers keep Ctrl+Shift+T (reopen a closed tab), so Draw Text is Alt+Shift+T too. pcbnew sizes a new
table in cells of 15 by 3 of the layer's text size (2 mm on complex_hierarchy's copper: a 50 mm drag is one column).

### Core (`scripts/pcb-drawing/smoke.sh`)

c2's 30 steps and 10 more on pic_programmer, complex_hierarchy and video: a text placed after its dialog, one the
dialog moves (placed at once, multi-line, italic), one cancelled (no group); a text box with a border; a table with
two cells' text, borders and separators; Text Properties on a text (size, bold, layer B.Silkscreen, mirrored, 90°),
on the text box (text, justification, dash border), the text box's corner dragged with the point editor, Table
Properties (borders off), and an undo. 40/40 steps converge on every project, native == wasm, and the pristine
kicad-cli's own save of each final board is ours.

### Two browsers (`scripts/pcb-drawing-test.sh`, Cairo and WebGPU)

D1-D14, 14/14 on both renderers: Alt+Shift+T opens Text Properties, the text follows the pointer and a click places
it (D11); E on it changes its height in one group (D12); a text box with a border (D13); a table sized by the
pointer to three by three on F.Silkscreen, a cell's text from Table Properties (D14).

### Size

`kicad-web-core.wasm` 45.02 MiB raw (47,211,375 bytes, +58,321 over master `1845aca`).

### Every existing suite

`scripts/compare/m10-all.sh` on the port (2026-12-13 11:30 PM-2026-12-14 3:46 AM PST (07:30Z-11:46Z)) in sentinel tree
`~/build/SharedCopper-de435a0a`: green but for project-sync-oracle (stock kicad-cli marks swapped footprints DNP,
which patch 0111 fixed), exchange X2 (two op groups for one footprint change), placement P1 on vme-wren (Alice's
board after one undo), all three red on master `1845aca` too (ISSUES.md), and selection S3 (the known flake). The
first run's 12 board suites stopped on a missing test board and passed on the rerun; the image built and the
deploy test passed. After rebasing onto `1845aca` (Tab select's patch 0112): both cores rebuilt, the drawing smoke
(40/40), D1-D14 on both renderers and the selection smoke green again. Merged as `0dd2ef8`; CI run 49294739729
(the image) succeeded.

## Increment c2: pcbnew's point editor on graphic shapes

KiCad patch 0096. pcbnew's own PCB_POINT_EDITOR runs in the core one UI event per call
(`core-harness/src/point_edit.h`, requests `sharedcopper.pointedit.v1.Begin` / `Event` / `End`): the patch splits
OnSelectionChange() as 0094 split the drawing tool (a set-up, a step per event, an end, the loop's locals in one
state) and adds HostBegin(), HostEvent() and HostEnd(). The selected line, arc, rectangle, circle, ellipse,
elliptical arc, polygon or Bézier curve gets pcbnew's handles (drawn by the editor in the view); the handle under
the pointer, a drag of it (the grid, item snapping and Shift, the 45° constraint and Ctrl, the arc edit mode, the
geometric constraints it drags along), Esc's revert and the commit when the button comes up are pcbnew's. After
every commit the handles start again on the item, as pcbnew's editor restarts on the reselected item. In the page
the select tool hands a press on a hovered handle to the editor; others' edits wait during the drag.

Findings: splitting a loop body into a per-event function must turn only the loop's own `break` and `continue`
into returns: the point editor's body has inner `switch` and `for` statements, and a first build ended the
editing on the first drag event. A host's drag events carry no origin (only TOOL_DISPATCHER sets one), and the
editor finds the dragged handle at the drag's origin: the patch takes the host's last press.

### Core (`scripts/pcb-drawing/smoke.sh`)

c1's 18 steps and 12 more on pic_programmer, complex_hierarchy and video: a rectangle's corner dragged; a chain of
two lines, the shared end of the first dragged (its coincident constraint drags the second line's start along:
two shapes in one group), the second's end dragged with Ctrl; an arc's start dragged; a circle's radius handle
dragged and cancelled with Esc (no group), dragged again and undone; a press and drag away from every handle (no
group). Each shape is selected by a click (pcbnew's selection tool) left of the board outline. 30/30 steps
converge on every project, native == wasm, and the pristine kicad-cli's own save of each final board is ours.

### Two browsers (`scripts/pcb-drawing-test.sh`, Cairo and WebGPU)

D1-D9, 9/9 on both renderers: c1's seven, then a drawn line clicked shows its two handles, its end dragged with
the mouse is one group in Bob's core (D8), and Esc during a drag puts the handle back with no group (D9).

### Size

`kicad-web-core.wasm` 44.00 MiB raw (46,138,940 bytes, +263,489): PCB_POINT_EDITOR and its behaviours.

### Every existing suite

`scripts/compare/m10-all.sh` (55 steps) on `4dba31b`, 2026-11-30 3:10-5:52 AM PST (11:10Z-13:52Z): 53 green.
sch-collab failed T3-T9 on both renderers: the board's select tool awaited the point editor before its selection
callbacks, so the schematic's cross-probe guard (`toBoardDepth`) had ended when they came and the board's
selection was probed back into the schematic. selection failed S3 (the Shift box on its larger board) five runs
in a row: every selection change asked the core and drew a frame. `248fb75` publishes the selection first, asks
the core only for a selection with graphic shapes and draws only when handles show or go; on it pcb-drawing,
sch-collab and selection (twice) are green, and the deploy test passes. The image step could not be checked:
snapshot.ubuntu.com answered 503 to the image's apt steps, with and without the new retries.

## Increment a1: track and via sizes, Edit Track & Via Properties

KiCad patch 0114. BOARD_EDITOR_CONTROL's Switch Track Width to Next / Previous and Increase / Decrease Via Size,
and `PCB_EDIT_FRAME::SetTrackSegmentWidth()`, become functions on a commit and the design settings
(`tools/track_via_size_ops.cpp`) that the frame and the core both call. In the core (`core-harness/src/track_edit.h`):
DIALOG_GLOBAL_EDIT_TRACKS_AND_VIAS's own logic with its controls as a request, and the size keys on selected tracks
and vias; the router takes net class or pre-defined sizes, custom sizes and Automatically Select Track Width. In the
page: the Routing card's width and via choices, Auto width and Custom buttons, the Custom Track & Via Size dialog
(Q), W / Shift+W and ' / \ on the router or the selection, the route tool's right-click Select Track/Via Width, and
Edit Track & Via Properties from the ⋯ menu. Each edit is one op group.

Findings: pcbnew's Use Custom Values leaves Use Starting Track Width on, and the router clears its temporary width
override at each route's start: a route started on a track takes that track's width even with custom sizes chosen
(the core does the same). Undo is each user's own.

### Core (`scripts/track-edit/smoke.sh`)

19 steps on pic_programmer, complex_hierarchy and video (sizes stepped on selections, Edit Track & Via Properties
with each scope, filter and action, refusals): 19/19 converge on every project, native == wasm, and the pristine
kicad-cli's own save of each final board is ours. The router smoke's size checks (net class, list, custom, auto
width) pass.

### Two browsers (`scripts/track-via-test.sh`, Cairo and WebGPU)

T1-T8, 8/8 on both renderers: Board Setup's pre-defined sizes on the Routing card; W on three selected tracks (one
group, undone); W and ' with nothing selected; Q's dialog (a hole as big as the via refused); the right-click width
menu; Auto width; Edit Track & Via Properties filtered by width (every such track for Bob, one group, Alice's undo);
the dialog at phone width.

### Size

`kicad-web-core.wasm` 45.00 MiB raw (47,181,424 bytes, +175,128 over the build of 2026-12-12).

### Every existing suite

Run with a2 (below). An earlier run on a1 alone (2026-12-13 11:39 PM-3:57 AM PST (07:39Z-11:57Z)) found project
P20's list of the ⋯ menu's entries out of date; it names the new entries now.

## Increment a2: Cleanup Tracks & Vias and Edit Teardrops

KiCad patch 0115. DIALOG_CLEANUP_TRACKS_AND_VIAS and DIALOG_GLOBAL_EDIT_TEARDROPS's own logic on KiCad's
TRACKS_CLEANER and TEARDROP_MANAGER (`core-harness/src/cleanup_edit.h`). Cleanup Tracks & Vias: Build Changes lists
the dry run's changes (choosing one selects its items), Update PCB applies them as one op group, and Refill zones
after cleanup fills every zone after it. Edit Teardrops: targets, filters, and the four actions with pcbnew's
specified values; the targets are the board's teardrop settings, so the edit carries Board Setup's
"board-teardrops" piece op (now with `teardrop_options` and `legacy_teardrops`) in its group. Both from the ⋯ menu.

Findings: TRACKS_CLEANER kept the co-linear segment with the lower address, took merge candidates in connectivity
order and removed items in a pointer set's order, so native and wasm (and two copies in one process) kept
different segments; the track-to-track teardrops sorted ties with `std::sort`, whose order differs between libc++
and libstdc++. Patch 0115 orders and picks by UUID. KiCad saves a teardrop zone's `(attr (teardrop (type …)))` over
several lines.

### Core (`scripts/cleanup-edit/smoke.sh`)

19 steps on pic_programmer, complex_hierarchy and video (dry runs compared across copies, cleanups with each option
and filter, teardrops added, set, removed and removed all, track to track, refusals): 19/19 converge on every
project, native == wasm, and the pristine kicad-cli's own save of each final board is ours. Board Setup's smoke and
end-to-end test stay green with the "board-teardrops" piece's new paths.

### Two browsers (`scripts/cleanup-teardrops-test.sh`, Cairo and WebGPU)

C1-C2, D1-D4, P1, 7/7 on both renderers: a stray track listed by Build Changes, selected from the list and removed
for Bob in one group (Alice's undo); Refill zones after cleanup; teardrops added with default values, then set to
specified values on existing ones only (a negative length refused); Track to track turning the filters off and saved
as the board's setting, and Board Setup's Teardrops page from the dialog; Remove all teardrops (one group, undone);
both dialogs at phone width.

### Size

`kicad-web-core.wasm` 45.17 MiB raw (47,366,120 bytes) with a1, a2 and master's c3, Tab select and MCAD changes; a1
and a2 alone before c3 measured 47,248,307 bytes (+66,883 for a2).

### Every existing suite

`scripts/compare/m10-all.sh` (59 steps) on `c876007` (a1 and a2 on master's `0dd2ef8`), 2026-12-14 5:35-8:32 AM
PST (13:35Z-16:32Z): 54 green. project-sync-oracle, placement (P1's undo) and exchange (X2) fail on master too,
the same on M11 c3's run (ISSUES.md). selection S3 (the known flake) and board-setup B10 on Cairo (Apply stayed
disabled after a Constraints entry; WebGPU 23/23) are green on their reruns (8:35 and 8:39 AM PST). An earlier
run on a1 alone (2026-12-13 11:39 PM-3:57 AM PST (07:39Z-11:57Z)) found project P20's list of the ⋯ menu's
entries out of date (fixed: it names the new entries).

## Increment a3: Place Vias

KiCad patch 0116. DrawVia's VIA_PLACER moves out of DrawVia, and a VIA_RUN runs doInteractiveItemPlacement()'s
loop one event at a time beside the other drawing runs (pcbnew with a frame runs DrawVia as before); the placement
helpers take the board and view instead of the frame. The core's drawing tool "via" previews the via, places it as
one op group (with the track it splits), and waits on pcbnew's "Select Net:" choice (`choices`, then a "choose"
event). The page: Place Vias at the end of the Draw menu (Ctrl+Shift+X), the net choice as a menu at the pointer
(1-9 pick, Esc places nothing), ' and \ for the via size, and the size in the hint card.

Findings: without ROUTER_TOOL VIA_PLACER refuses every via that violates DRC (the core router has no Allow DRC
violations setting to share). PopupMenu's Esc reached the page's shortcuts after closing the menu and ended the
running tool (`app/src/collab/menu.ts` now stops a key the menu handled).

### Core (`scripts/place-vias/smoke.sh`)

5 steps on video (a via on a track, splitting it, and one on a pad; a DRC violation refused with KiCad's message;
the net choice answered and cancelled; Ctrl+Shift+X at the pointer and a zone's net; undo): 5/5 converge native and
wasm, native == wasm, and the pristine kicad-cli's own save of the final board is ours.

### Two browsers (`scripts/place-vias-test.sh`, Cairo and WebGPU)

V1-V5, 5/5 on both renderers: the Draw menu's entry and the hint card's size; a via on a track (one group, the
track split, in Bob's save); "Select Net:" on two zones' fills with +5V chosen; the menu's Esc places nothing and
Esc again ends the tool; Ctrl+Shift+X starting at the pointer, the menu's 1, and undo.

### Size

`kicad-web-core.wasm` 45.20 MiB raw (47,396,115 bytes), +29,995 over a2.

### Every existing suite

`scripts/compare/m10-all.sh` (61 steps, with place-vias-smoke and place-vias) on a3 over master's `07dd12a`,
2026-12-14 9:37 AM-12:32 PM PST (17:37Z-20:32Z): 58 green. project-sync-oracle, placement (P1's undo, on vme-wren)
and exchange (X2) fail on master too (ISSUES.md).

## Increment f1: the Design Rules Checker

`core-harness/src/pcb_drc.h`: DRC_TOOL::RunTests' sequence on the page's live board (InitEngine, the footprint
libraries, the schematic's netlist for parity, DRC_ENGINE::RunTests with a commit for the markers), the report as
the panel lists it (violations, unconnected items, parity, ignored tests; KiCad's protobuf of each marker), a
server report shown as markers, Delete All Markers, KiCad's DRC_REPORT as text or JSON, and exclusions as ops of a
new Board Setup piece, `board-drc-exclusions` (the project file's `drc_exclusions`, keyed by each exclusion's sort
key so concurrent exclusions merge). A severity change from the panel is an op of `board-severities`; either piece
updates the markers on every copy. The server's DRC job carries the same report, so every page shows it. The page:
`app/src/collab/drc-panel.ts`, a card under Board Setup that the toolbar's DRC button opens; the overlay no longer
draws DRC markers (pcbnew's painter does).

Findings: e1's "DRC on a live board reports nothing" does not reproduce: the live board's run finds per check what
the job finds on the copy as it saves. KiCad stops each check at 199 violations, and which 199 depends on thread
timing, so a rule matching thousands of items can't keep its exclusions between runs; the smoke's rule matches a
few footprints. `BOARD::RecordDRCExclusions()` rebuilds the set from the markers there are; the panel keeps the
document's set, so a violation not found in one run keeps its exclusion.

### Core (`scripts/drc/smoke.sh`)

31 steps on pic_programmer, complex_hierarchy and video (runs compared with the job on the saved copy; a custom
rule; violations excluded with a comment, included again, undone, their comment edited; a report shown on another
copy; Save Report as text and JSON; a gone violation refused; a rule's violations excluded and included together; a
check ignored and undone; parity and all track errors; Delete All Markers): 31/31 converge on every project, native
== wasm. The pristine kicad-cli's DRC on each final board and project file finds as many excluded violations as our
core and the panel's last run (8, 13 and 74).

### Two browsers (`scripts/drc-test.sh`, Cairo and WebGPU)

R1-R2, X1-X2, S1, V1, W1, D1, P1, 9/9 on both renderers: the DRC button opens the panel and Run DRC lists the
violations by tab with the chips filtering; a violation centres the view and selects its items; Exclude with comment
as one group that Bob's run finds; Bob's removal followed by Alice's list and undone; Ignore all of a check and its
undo; Run on Server shown on both pages with the exclusion; both report formats downloaded; Delete All Markers; the
panel at phone width.

### Size

`kicad-web-core.wasm` 45.27 MiB raw (47,468,043 bytes), +71,928 over a3's.

### Every existing suite

`scripts/compare/m10-all.sh` (63 steps, with drc-smoke and drc) on f1 over master's `3b0f25d`, 2026-12-15
6:03–8:55 AM PST (14:03Z–16:55Z), then the failed steps again, 8:48–9:26 AM PST (16:48Z–17:26Z): 59 green.
project-sync-oracle, selection (S3), placement (P1's undo) and exchange (X2) fail on master too (ISSUES.md). On the
first run, board-setup and the deploy test still clicked DRC to run the job (it now opens the panel; they click Run
on Server), board-setup-smoke's oracle read the new exclusions piece as a list, and the image build hit a ghcr token
refusal (green with an anonymous Docker config). convert and pcb-exports-smoke failed because the sentinel build
folder had been copied from a deleted checkout: its `fonts.conf` named that checkout, so kicad-cli found no fonts
(`scripts/fonts.sh` now writes it every time). All of them were green on the rerun. Rebased on master's
`5d21070` (KiCad patches 0117-0118), rebuilt: drc-smoke, board-setup-smoke and drc (Cairo and WebGPU) green again.

## Increment a4: via stitching and via fence

KiCad patches 0119 and 0120. Draw Via Stitch Area runs on the drawing tool's zone run: without a frame the closed
outline's stitch waits for the host's Via Stitching Properties dialog and is created through the tool's commit (one
op group); VIA_STITCH_TOOL's Exclude From Stitching and Clear Via Stitching Exclusions become static functions on a
caller's commit. 0120 serializes a group's and a generator's members in UUID order (they came out in address order,
so native and wasm differed). The core: `core-harness/src/via_stitch.h` (the dialog's controls, its preview tile,
the properties, exclude and clear on a placed stitch). The page: Draw Via Stitch Area at the bottom of the Draw menu,
the dialog with its preview and the Stitch / Guard mode (the via fence), and the right-click entries and E.

Findings: a stitch via must join two layers of the net's copper, so the video demo's single GND plane gets none; the
tests use kit-dev-coldfire-xilinx_5213 (GND on B.Cu and In1.Cu). A frame `dynamic_cast` in the web core links but
the binary does not load (`undefined symbol: _ZTI19PCB_BASE_EDIT_FRAME`). The native harness prints its call stack
on a crash now.

### Core (`scripts/via-stitch/smoke.sh`)

7 steps on kit-dev-coldfire-xilinx_5213 (an area and its dialog: 10 GND vias; its layout changed; a via excluded and
the exclusions cleared; a Guard fence along +3.3V: 8 vias; a cancelled dialog; undo): 7/7 converge native and wasm,
native == wasm, and the pristine kicad-cli's own save of the final board is ours.

### Two browsers (`scripts/via-stitch-test.sh`, Cairo and WebGPU)

S1-S5, 5/5 on both renderers: the Draw menu's entry, the outline closed with Close Outline opening the dialog (GND,
2 mm, the preview), OK one group with the vias in Bob's save; Exclude From Stitching and Clear Via Stitching
Exclusions from the right-click menu; E on a via, Staggered grid, undo; Guard's controls, Cancel making nothing.

### Size

`kicad-web-core.wasm` 45.28 MiB raw (47,476,633 bytes), +80,518 over a3 (built before f1 was merged).

### Every existing suite

`scripts/compare/m10-all.sh` (63 steps, with via-stitch-smoke and via-stitch) on a4 before its rebase onto the
placement fix, 2026-12-14 4:47-8:55 PM PST (2026-12-15 00:47Z-04:55Z): 58 green. project-sync-oracle, placement
and exchange were red on master then too (fixed since: `4fd6dae`, `6b56dc0`, `b3c23fa`), and sch-find (WebGPU E1)
and selection (S3, S17). Rebased on master's `4fd6dae` (KiCad patches 0117-0118; a4's became 0119-0120), a4 went
through one gate with a5, below.

## Increment a5: dragging a placed tuning pattern's and via stitch area's handles

KiCad patches 0121 and 0122. c2's point editor takes generators: a selected tuning pattern shows its start, end,
amplitude and spacing handles, a selected via stitch area its outline's corners and edge midpoints, and each drag
regenerates the meanders or the vias through the host's commit (one op group). The generator's EditStart(),
Update(), EditFinish() and EditCancel() are called directly, not as GENERATOR_TOOL's actions, which a host's tool
manager never dispatches. 0122 makes the router's commit, a tuning pattern's commit and a stitch's retired vias come
out in the same order every run (address order before: native and wasm gave the same meander tracks different
UUIDs). The page asks the core for handles on a selected generator as on a shape.

Findings: a client that only received the pattern crashed on its first drag (no generator tool registered); the
harness registers it with the point editor. No earlier suite compared a tuning pattern native to wasm.

### Core (`scripts/generator-edit/smoke.sh`)

7 steps on kit-dev-coldfire-xilinx_5213 (a tuning pattern placed on +3.3V; its end and its amplitude dragged by
the other client: 41 and 38 ops; a drag cancelled; a via stitch area placed and its corner dragged in: 3 vias
retired; undo): 7/7 converge native and wasm, native == wasm, and the pristine kicad-cli's own save of the final board
is ours (2026-12-15 12:41 AM PST (08:41Z)).

### Two browsers (`scripts/generator-edit-test.sh`, Cairo and WebGPU)

G1-G4, 4/4 on both renderers: a selected stitch area's 8 handles, its bottom edge's midpoint dragged up one group
with Bob's area ending there and fewer vias; undo puts it back; Esc mid-drag makes no group; a tuning pattern's end
dragged back along its track one group, Bob's pattern changed and still one pattern.

### Size

`kicad-web-core.wasm` 45.29 MiB raw (47,486,587 bytes), +9,954 over a4.

### Every existing suite

`scripts/compare/m10-all.sh` (65 steps, with generator-edit-smoke and generator-edit) on a4 and a5 over master's
`4fd6dae`, 2026-12-15 8:55 AM-12:03 PM PST (16:55Z-20:03Z): 63 green. selection (S17, steady on master too) and
placement (vme-wren's journal read cut at 2 MiB before any step) red; both in ISSUES.md. Rebased on master's
`f0e0284` (f1's DRC panel) and rebuilt: place-vias-smoke, via-stitch-smoke, generator-edit-smoke and drc-smoke,
and via-stitch, generator-edit and drc on Cairo and WebGPU, green again (1:14-1:18 PM PST (21:14Z-21:18Z)).
## Increment f2: Find and the Net Inspector

`core-harness/src/pcb_find.h`: DIALOG_FIND's search on the page's live board (its options as EDA_SEARCH_DATA, its
hit order: footprints, board text, zones, DRC markers, nets) and a hit shown as PCB_SELECTION_TOOL::FindItem does (a
net selects all its items). `core-harness/src/pcb_net_inspector.h`: the Net Inspector's figures per net
(LENGTH_DELAY_CALCULATION's pads, vias, via length, routed length, pad-to-die length, total; the ratsnest's unrouted
length), Rename Net and Delete Net as op groups that can be undone. The page: `app/src/collab/find-panel.ts` (Ctrl+F,
F3 / Shift+F3) and `app/src/collab/net-inspector.ts`, cards opened from the toolbar's `⋯` menu.

Findings: KiCad's in-place rename changes the NETINFO the commit's clones share, so it captured no ops; the rename
moves the items to a new net. Nets an op group or undo creates took the Default class until
`SynchronizeNetsAndNetClasses()`, which `collabApply` now runs after a group that adds nets.

### Core (`scripts/net-find/smoke.sh`)

25 steps on pic_programmer, complex_hierarchy and video (Find with each option and a DRC marker hit, the find and
nets results equal to a fresh load of the saved board, Rename Net, renames refused for a name in use and an empty
name, Delete Net, a second delete refused, undo of each): 25/25 converge on every project, native == wasm.
`scripts/net-find/oracle.py` reads each final `.kicad_pcb`: the inspector lists the nets the board file uses (111, 52
and 588), with its pad and via counts per net and its routed length within max(1%, 0.5 mm) of the file's segment and
arc lengths.

### Two browsers (`scripts/net-find-test.sh`, Cairo and WebGPU)

F1-F3, N1-N6, P1, 10/10 on both renderers: Ctrl+F with a footprint selected fills in its reference and Find Next
selects it; Find Next and Find Previous step and wrap; a net hit selects its items; the inspector lists, sorts,
filters and groups; a row highlights its net; Rename Net as one group that Bob lists and Alice undoes; a name in use
refused with KiCad's message; Delete Net asks inline, Bob's list loses it, undone; Select All Items on Net; both
cards at phone width.

### Size

`kicad-web-core.wasm` 45.33 MiB raw (47,530,064 bytes), +62,021 over f1's.

See f3's "Every existing suite": one gate for both.

## Increment f3: Board Statistics and the inspection reports

`core-harness/src/pcb_inspect.h`: Board Statistics on the page's live board (`ComputeBoardStatistics()` with the
dialog's three options, the dialog's rows, KiCad's text report as Generate Report File...'s download), and
BOARD_INSPECTION_TOOL's Clearance Resolution, Constraints Resolution and a DRC violation's report, through patch 0123
(`tools/board_inspection_reports.cpp`: the reports without the frame, pages through a callback, the clearance
report's layer chooser as per-layer reports). The page: `app/src/collab/board-stats.ts` and
`app/src/collab/inspect-report.ts`, opened from the toolbar's `⋯` menu and the DRC row menu.

Findings: native statistics wrote every area as "" (wxString through `nlohmann::ordered_json` in the C locale; patch
0124), and the clearance report offered all 32 copper layers on a 2-layer board (patch 0125); both are desktop bugs
too.

### Core (`scripts/inspect/smoke.sh`)

12 steps on pic_programmer, complex_hierarchy and video (statistics with each option set, clearance between two pads
and two tracks, constraints for a track and a pad, a custom rule `sc_wide` named in the track's report, a DRC
violation's report, each equal to a fresh load of the saved board): 12/12 converge on every project, native == wasm.
`scripts/inspect/oracle.py` runs the pristine kicad-cli's `pcb export stats` (JSON, mm, each option set) on each final
board: equal to ours with every value present (63, 68 and 189 components; 13, 7 and 11 drill rows).

### Two browsers (`scripts/inspect-test.sh`, Cairo and WebGPU)

S1, S2, C1, C2, K1, D1, P1, 7/7 on both renderers: the statistics tables, an option recomputing, the total following
Bob's footprint delete and undo; the downloaded report; the Clearance Report for two selected pads; picking the first
and second items with KiCad's prompts; the Constraints Report's pages for a track; a custom rule's violation opening
the Violation Report from the DRC row; both cards at phone width.

### Size

`kicad-web-core.wasm` 45.47 MiB raw (47,675,997 bytes), +145,933 over f2's.

### Every existing suite

`scripts/compare/m10-all.sh` (67 steps, with net-find, inspect and their smokes) on f2 and f3 together over master's
`f0e0284`, 2026-12-15 12:03-3:04 PM PST (20:03Z-23:04Z): 66 green, every suite ISSUES.md listed as red included.
project's P20 listed the `⋯` menu's entries without the inspection tools (the test; fixed in `05932b0`). Rebased on
master's `2fa22b2` (a4 and a5: KiCad patches 0119-0122; f3's became 0123-0125): native and wasm rebuilt, and
net-find-smoke, inspect-smoke, via-stitch-smoke, net-find (10/10), inspect (7/7) and project (20/20) on both
renderers, green.

## Increment f4: the Measure tool

KiCad patches 0126 and 0127. 0126 splits PCB_VIEWER_TOOLS::MeasureTool's loop into a run with a step per event, which
the tool's own loop and a host drive alike (HostStart/HostEvent/HostStop: the host gives the units, the board
editor's magnetic settings without a frame). 0127 puts the ruler's drop shadows behind its lines on every GAL (on
GAL_MODERN, WebGPU's, they covered them). The core: `core-harness/src/pcb_measure.h` (start, events, stop; the ruler
in the board's view, its origin, end and figures). The page: `app/src/collab/measure.ts`, Ctrl+Shift+M (Alt+Shift+M
too) and Measure Tool in the toolbar's `⋯` menu; nothing is an op and only the person measuring sees the ruler.

Findings: with pcbnew's default magnetic settings the tool snaps to footprint origins, track ends and zone corners
(teardrops included), not pad centres. At fit zoom the snap distance (screen pixels) is millimetres.

### Core (`scripts/measure/smoke.sh`)

4 steps on pic_programmer, complex_hierarchy and video (two clicks 3 x 4 mm apart: "r: 5.000 mm" and the figures in
mm, mils and inches, the viewer's render changing as the ruler shows, moves and goes; a drag 4.8 x 6.4 mm: 8 mm;
Shift's 45° steps; a click 36 µm off a footprint's origin pad snapping to it, Esc clearing, Esc ending): 4/4 converge
on every project, native == wasm.

### Two browsers (`scripts/measure-test.sh`, Cairo and WebGPU)

M1-M5, 5/5 on both renderers: Ctrl+Shift+M and two clicks (the ruler drawn along its path, "r: 5.000 mm" in the
status bar); a left drag (10 mm); Ctrl+C copying the figures; Esc clearing, Esc again back to Select; the `⋯` menu's
entry, no op, and Bob's page with no ruler.

### Size

`kicad-web-core.wasm` 45.57 MiB raw (47,786,641 bytes), built on master `283255f` (a4, a5, f2 and f3).

### Every existing suite

`scripts/compare/m10-all.sh` (73 steps, with measure and its smoke) on f4 over master's `283255f`, 2026-12-15
4:10-7:09 PM PST (00:10Z-03:09Z, 2026-12-16): 73 green, every suite ISSUES.md listed as red included.

## Increment f5: layer pairs

KiCad patch 0128: without a frame, DRAWING_TOOL's Place Vias takes the host's layer pair for blind and micro vias
(`SetHostLayerPair`; with a frame the screen's pair as before). The core: the project file's `board.layer_pairs` as the
piece `board-layer-pairs` (`core-harness/src/board_setup.h`: presets keyed by pair, so either order is one preset and
two people's adds both stay; duplicates, non-copper layers and one layer twice refused with a message), and Place Vias'
`layerPair`. The page: `app/src/collab/layer-pairs.ts`: each person's current pair (view state, the router's
`layerPair`), Set Layer Pair (the route card's Layer pair button, the route menu), and Shift+V (Cycle Layer Pair
Presets).

Findings: pcbnew's Place Vias only places through vias (`m_CurrentViaType` never changes), so the pair shows in the
router's vias. KiCad's `PARAM_LAYER_PAIRS` can't load an empty list (it returns early), so the piece clears the presets
itself.

### Core (`scripts/layer-pairs/smoke.sh`)

22 steps on video (4 copper layers): presets added, named, disabled and deleted as ops on two copies; a duplicate in
either order, a non-copper layer, a layer the board lacks and one layer twice refused with their messages; the saved
`.kicad_pro` read back through KiCad's PROJECT_FILE equal to the live state (3 presets, in order); blind vias from Place
Vias between the host's pair (In1.Cu-In2.Cu, In1.Cu-B.Cu): 22/22 converge, native == wasm.

### Two browsers (`scripts/layer-pairs-test.sh`, Cairo and WebGPU)

L1-L6, 6/6 on both renderers: Set Layer Pair adding two presets (one named) in one op, the current pair in the router,
the card and the view state; Bob seeing the presets and keeping his own pair; Shift+V cycling with the pair in the
status bar; Add off for a preset in either order and one layer twice refused; Bob disabling a preset and Alice's
Shift+V then asking for two; the route menu's entry, and a reload keeping Alice's pair.

### Size

`kicad-web-core.wasm` 45.60 MiB raw (47,815,633 bytes), +28,992 over f4's.

### Every existing suite

`scripts/compare/m10-all.sh` (75 steps, with layer-pairs and its smoke) on f5 over master's `63c5694`, 2026-12-15
7:31-10:29 PM PST (03:31Z-06:29Z, 2026-12-16): 74 green. board-setup-smoke's oracle had no check for the new
`board-layer-pairs` piece (it compared the piece with the design settings: "DIFFER: board-layer-pairs"); with the
check (`0f89df9`), its oracle on that run's files: PASS on all four projects.

## Increment f6: net colors and the ratsnest per net and net class

No KiCad patch. The core: the project file's `net_settings.net_colors` in the shared `net-settings` piece
(`core-harness/src/project_pieces.h`: a color set or cleared per net, as one op to the board and the schematic; only
`#rrggbb`, `rgb()` and `rgba()`, held as KiCad writes them), and the viewer's net and net class color maps and net color
mode (`ViewerConfigure` `netColorMode`: `all`, `ratsnest`, `off`), refreshed when the net settings change. The page:
the Net Inspector's ratsnest eye and color swatch per net and per net class (Group by net class), its row menu's Set
Net Color..., Clear Net Color, Hide Other Nets in Ratsnest and Show All Nets in Ratsnest
(`app/src/collab/net-color-dialog.ts`); the Display panel's Net colors (All, Ratsnest, None) and hidden net class
chips, each person's (view state).

Findings: KiCad writes a color back in its CSS form (`#0dfa61` as `rgb(13, 250, 97)`), which the schematic's
set-and-check refused as out of range until the piece put colors in that form first.

### Core (`scripts/net-colors/smoke.sh`)

17 steps on pic_programmer: a net's color set on one copy reaching the other's viewer; with All its copper and ratsnest
in the color, with Ratsnest only the ratsnest, with Off neither (exact pixel counts, no antialiasing); a name and a
number refused; a net class's PCB color showing once the net's own is cleared; a color with alpha kept as KiCad writes
it; the saved `.kicad_pro` read back by KiCad's PROJECT_FILE equal to the live state: 17/17 converge, native == wasm.

### Two browsers (`scripts/net-colors-test.sh`, Cairo and WebGPU)

C1-C6, 6/6 on both renderers on complex_hierarchy: Set Net Color... from the palette in one op, the row's swatch and
Bob's copy; a typed color refused, then `#00ff00` kept as `rgb(0, 255, 0)`; Net colors All and None redrawing the board
with no op and Bob keeping his mode; a net's eye hiding its ratsnest (a Display panel chip) and showing it again; a net
class's eye hiding every net in it and its chip showing them again; Hide Other Nets, Show All Nets, and Clear Net Color
reaching Bob.

### Size

`kicad-web-core.wasm` 45.61 MiB raw (47,822,399 bytes), +6,766 over f5's.

### Every existing suite

`scripts/compare/m10-all.sh` (77 steps, with net-colors and its smoke) on f6 over master's `15500f3`, 2026-12-15
11:00 PM-2026-12-16 1:59 AM PST (07:00Z-09:59Z, 2026-12-16): 76 green. selection S3 (the box drag, ISSUES.md's flake)
failed, and again on a rerun; master's app on the same core failed S3 once in two runs, so it is not f6's.

## Increment h: geometric constraints, and locking as ops

KiCad patches 0139 (the constraint overlay marks the point a pick would take with no badges shown), 0140
(`CONSTRAINT_EDIT_TOOL` without a frame, one event per call), and 0141 (the vendored Eigen without SIMD, so the solver
gives the same answer on every build). The core: KiCad's solver inside the edit's own commit on a drag (live, held
short of the pointer where the constraints stop it), Rotate, Flip, Move Exactly, and property edits
(`core-harness/src/constraint_solve.h`); Toggle Lock by `modifyLockSelected()`'s rules in one commit (`EditLock`); the
constraint tool's requests (`core-harness/src/pcb_constraints.h`: start, pick events, the pending value, set value,
remove, highlight, list, badges always or on hover, Automatic Constraints). The page: the Constraints submenu in the
right-click menus and Draw > Geometric Constraints, the hint card while picking, the value dialog, the Geometric
Constraints panel, badges (click, double click, `E`, `Delete`), and the two settings in each person's view state
(`app/src/collab/constraints.ts`, `constraints-panel.ts`).

Findings: a paste with constraints left them in freed memory (`BOARD::RemoveAll()`'s default types leave out
constraints and points); a group's members were staged in memory order, so its drag, rotate, and flip ops differed
between copies; a Parallel between two free lines solved about 4 µm apart on native and wasm until 0141.

### Core (`scripts/constraints/smoke.sh`)

92 steps on pic_programmer, complex_hierarchy, and video: lines and circles joined by constraints, dragged (turned on
the way, taken back), rotated, flipped, moved exactly, and edited in their properties, each with what the solver moved
in the same group and one undo restoring the board byte for byte; two clients editing one constrained pair at once;
Toggle Lock; a copy with its constraint; a group dragged, rotated, and flipped; then the constraint tool: made from a
selection, picked point by point, a value asked for (zero refused), set, edited, removed, a conflict's notice, badges
always and on hover. 92/92 converge on each board, native == wasm, and kicad-cli's own save of each final board is
ours.

### Two browsers (`scripts/constraints-test.sh`, Cairo and WebGPU)

H1-H16, 16/16 on both renderers on complex_hierarchy: a dragged line takes the joined one along in one group and one
undo; Bob's concurrent width change and both undos; a simultaneous move by both; a fixed circle that doesn't follow the
pointer; the status bar's warning; Toggle Lock's rule and one group; a copied pair with a constraint of its own; the
Constraints menu, picking with the hint card, the value dialog, the panel (select, edit, delete, Bob's list
following), badges, hover, a conflict, Remove Geometric Constraints, the settings over a reload, and the hint card on a
phone.

### Size

`kicad-web-core.wasm` 45.97 MiB raw (48,205,105 bytes).

### Every existing suite

`scripts/compare/m10-all.sh` (80 steps) on `5c62896`, 2026-12-17 2:22-6:19 PM PST (22:22Z-02:19Z): 76 green. Red:
place-vias and project P20 (h's: the hint card's class, the new menu entry), pcb-drawing D12 (a test that set the
height the text already had), and convert C6 (master's, ISSUES.md). Rebased on M11 b and rerun with the constraint and
zone suites, 2026-12-18 2:48-3:05 AM PST (10:48-11:05Z): pcb-drawing 23/23, place-vias 5/5, project 21/21, constraints
smoke PASS, constraints 16/16, the zones smoke and zone edits (kicad-cli's save is ours), and Zone Manager 12/12 on Cairo and WebGPU; convert
C6 still red, as on master.
