# M11 results: the rest of pcbnew

Plan and decisions: [plans/parity.md](../../plans/parity.md) (M11). Everything below ran on `sentinel` (24 threads,
Ubuntu 26.04, Docker), checkout `~/build/KiCadWeb-563fe3c3` (M9's, reused), KiCad at the pinned commit `4cf93977`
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
