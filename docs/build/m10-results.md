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
