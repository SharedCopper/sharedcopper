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
