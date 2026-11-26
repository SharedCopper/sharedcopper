# M10 results: schematic ↔ board, the rest of eeschema

Plan and decisions: [plans/parity.md](../../plans/parity.md) (M10). Collaboration design:
[collab-protocol.md](../design/collab-protocol.md). Everything below ran on `sentinel` (24 threads,
Ubuntu 26.04, Docker), checkout `~/build/KiCadWeb-563fe3c3` (M9's, reused), KiCad at the pinned commit
`4cf93977` with the patch series through 0063.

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
footprints). The exchange test failed: master's `ccafc19` had `collab/session.ts` import a value from
`delete-doc.ts` without an extension, which the exchange CLI (Node runs `session.ts`) cannot resolve
(`ERR_MODULE_NOT_FOUND`). Fixed in its own commit (`3456239`); exchange, the project page, the board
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
