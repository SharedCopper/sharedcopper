# M8 results: the schematic viewer and projects

Plan and decisions: [plans/parity.md](../../plans/parity.md) (M8). Everything below ran on `sentinel`,
KiCad master `4cf93977` with `patches/kicad/0001–0045`; the reference is `kicad-cli` built natively from
the **pristine** commit, as for M0 and M7. Browsers: headless Chromium 156 in the Playwright image;
WebGPU there is SwiftShader (sentinel has no GPU).

Reproduce after the wasm build ([README](README.md)):

```bash
bash scripts/compare/sch-plot-refs.sh   # kicad-cli plots of every sheet + the Node check of the viewer API
bash scripts/sch-view-test.sh           # the app's Cairo and WebGPU canvases vs kicad-cli, per sheet
bash scripts/project-test.sh            # projects end to end, Cairo and WebGPU
bash scripts/compare/m8-all.sh          # all of it, every earlier suite, the image and its deploy test
```

## What M8 adds

- **The schematic in the core's canvases.** `core-harness/src/sch_viewer.{h,cpp}` draws one sheet of a
  loaded schematic with eeschema's own `SCH_VIEW` and `SCH_PAINTER`, through the same two GALs as the
  board: KiCad's Cairo GAL into a pixel buffer, or GAL_MODERN on WebGPU (with the schematic's wire line
  pipeline, as an eeschema frame gets it). Each sheet is set up as eeschema's `DisplayCurrentSheet` and
  kicad-cli's plotter do (the instance's references and units, sheet number and count, dangling ends),
  the title block filled as eeschema fills it (sheet name, path, page, file), KiCad's default colour
  theme, the project's text and line settings. KiCad patch 0045 moves `SCH_DRAW_PANEL`'s layer order and
  render targets into free functions, so the viewer sets its layers up exactly as eeschema's canvas.
- **What is under the pointer**: eeschema's hit test (the collector and its candidate heuristics, without
  the selection filter and the disambiguation menu, which come with the selection tool in M9): the
  symbol (reference with unit, value, library symbol, footprint), the pin (number, name, electrical
  type), the field, label or sheet, and the net eeschema's highlight would take there (`GetNode`).
- **Net highlight** as eeschema's (`SCH_EDITOR_CONTROL::UpdateNetHighlighting`, the connection graph's
  navigation query), carried from sheet to sheet; **selection** drawn as eeschema draws it (cross-probe
  target); **symbol search** by reference across the hierarchy; the sheets a net is drawn on.
- **Projects** on the server (`server/src/projects.ts`): upload a project's folder or its zip; the server
  keeps what KiCad opens, refuses a project whose schematic or board the core cannot read, makes the board
  an ordinary board document, and zips the project back with the board as it is now.
- **The project page** (`/p/<id>`, and `/b/<id>` of a project's board): Board / Schematic / Split, the
  Sheets panel, breadcrumbs, eeschema's sheet navigation keys, the item card, cross-probing with KiCad's
  defaults, each user's view of the schematic remembered. The list page lists projects with their sheet
  hierarchy. Schematics are read-only (editing is M9).

## Drawing compared with kicad-cli

Every sheet of the M7 corpus (21 schematics, 124 sheets: KiCad's demos and `qa/data/eeschema`), drawn by
the app's schematic canvas in print mode (eeschema's printing mode: no page limits, dangling-end marks,
selection, alternate pin icons, simulation-exclusion marks or hidden fields and pins) at kicad-cli's PNG
mapping (the page from its top left, 150 dpi), against `kicad-cli sch export png --dpi 150 --pages <page>`.
Both are anti-aliased, so pixels are compared by **colour class**: each pixel is read as one of the
default theme's colours laid over the background or over a symbol's body fill at some coverage
(anti-aliasing blends), and counts for that colour when the coverage is at least 25%. Per class, the
figure is the share of the class's pixels (on either side) drawn on one side only with no pixel of that
class on the other side within 1 px. "Pooled" weighs every sheet by its pixels; median and max are over the
sheets where the class has at least 200 pixels.

Without the drawing sheet (`sch export png -e`), the schematic's own items:

| Colour class | Cairo pooled | Cairo median (max) | WebGPU pooled | WebGPU median (max) | WebGPU vs Cairo pooled |
|---|---|---|---|---|---|
| wires, junctions | 0.42% | 0.56% (2.59%) | 0.44% | 0.29% (2.57%) | 0.28% |
| buses, no-connects | 9.42% | 8.41% (68.2%) | 9.83% | 5.52% (90.5%) | 7.86% |
| symbols, pins, sheets, global labels | 1.91% | 1.96% (24.0%) | 0.55% | 0.16% (24.8%) | 0.48% |
| symbol body fill | 0.38% | 0.44% | 0.45% | 0.50% | 0.07% |
| references, values, pin names, sheet names | 4.78% | 5.42% (18.5%) | 4.94% | 4.79% (19.7%) | 1.39% |
| fields | 16.3% | 4.19% | 20.4% | 5.72% | 8.21% |
| hierarchical labels, sheet files | 28.6% | 8.73% | 38.9% | 15.5% | 13.6% |
| local labels, net class flags | 1.80% | 1.13% | 2.08% | 1.28% | 0.42% |
| notes | 4.88% | 0.78% | 6.15% | 0.38% | 1.78% |
| **all classes** | **2.25%** | **2.12% (11.1%)** | **2.37%** | **1.84% (13.4%)** | **0.84%** |

The whole page with the drawing sheet: 3.25% pooled, median 3.10%, max 8.71% (Cairo); 3.42%, 3.14%,
10.3% (WebGPU). Worst sheets: video page 1 (11.1% / 13.4%), issue10926_1 page 1 (7.1% / 10.7%), vme-wren
page 52 (6.3% / 8.3%); every other project's worst sheet is under 5%. Per-sheet diff images (red: only
ours, blue: only kicad-cli's) are in `build/viewer/sch-browser*/<project>/<page>-diff.png`.

What the residual is, from the diff images (all of it is the editor canvas against the plotter, which
are two different code paths in KiCad itself; nothing is missing or misplaced):

- **Sheet pins are coloured differently** by KiCad's canvas and its plotter: eeschema's painter draws a
  sheet pin's shape with the hierarchical label colour (`SCH_PAINTER::draw( SCH_HIERLABEL* )`,
  `LAYER_HIERLABEL`, brown) while `SCH_LABEL_BASE::Plot` uses the pin's own layer (`LAYER_SHEETLABEL`,
  teal). This is most of "hierarchical labels, sheet files" (video's and vme-wren's sheet symbols carry
  dozens of pins) and of the worst sheets. eeschema on the desktop shows the same brown pins.
- **Line widths**: the plot strokes a line at its width, anti-aliased (a 6-mil wire is 0.9 px at
  150 dpi, a 12-mil bus 1.8 px), the canvas draws lines no thinner than a pixel and snaps them to pixel
  centres; thin lines land one pixel apart (buses most: a bus's two-pixel line and its entries), so
  wires agree to 0.4% and buses to 9%.
- **Text**: both draw KiCad's stroke font, the plotter with the plot pen, the canvas with GAL strokes;
  glyph edges differ by about a pixel, so the small text classes (references and values, fields, sheet
  file names) carry several percent; the demos' visible footprint fields are tiny text, where a pixel
  is a large share.
- **WebGPU vs Cairo** (0.84% overall): GAL_MODERN draws text from its glyph outlines on the GPU with
  its own anti-aliasing, and lines with the RHI line shaders; thin text and buses again account for most.

The Node check of the viewer API (`core-harness/test/sch-viewer-smoke.mjs`, in `sch-plot-refs.sh`) passed
on all 21 schematics: every sheet shown by its path, drawn at the plot mapping, a symbol found by its
reference on its sheet, a net found under the pointer, highlighted, and listed on its sheets. The shared
sheet of `complex_hierarchy` (`ampli_ht.kicad_sch`, two instances) shows R202 on one instance and R302 on
the other.

## Projects and the page, end to end

`scripts/project-test.sh` (`app/test/project.mjs`): the document server with a data directory and
headless Chromium, through the real pages, mouse and keyboard. **13/13 steps green with Cairo and 13/13
with WebGPU**:

| Step | What |
|---|---|
| P1 | `complex_hierarchy` uploaded as a zip from the list page: 3 sheets, its board, the page goes to `/p/<id>` |
| P2 | `pic_programmer` uploaded as a folder ("Choose folder…"): 2 sheets and its board |
| P3 | the list shows both projects with their sheet hierarchy (each sheet a link), the board alone separately, and an opened sheet list stays open across the list's refresh |
| P4 | `/p/<id>`: the root sheet next to the live board (Split), the Sheets panel, breadcrumbs "Root", the renderer asked for |
| P5 | a click in the Sheets panel, Alt+Backspace, a double click on a sheet symbol, Page Down / Page Up, Alt+Left; R202 and R302 on the two instances of the shared sheet |
| P6 | a click on R202: the item card and status bar describe it, footprint R202 is selected on the board |
| P7 | a click on a wire: its net is highlighted on the schematic and on the board |
| P8 | footprint R302 selected on the board: the schematic goes to its sheet and selects R302 |
| P9 | a net highlighted on the board is highlighted on the schematic |
| P10 | Schematic only, the third sheet, a wheel zoom: after a reload all of it is back (viewport within 1%); the board's journal is still at seq 0 |
| P11 | phone width (390 px): no Split, the Sheets panel, a sheet opened by a tap, no horizontal scroll |
| P12 | the project zip: every `.kicad_sch` byte for byte as uploaded, the board equal to the live document's save |
| P13 | a board uploaded alone opens as before, with no schematic |

## Existing suites

`scripts/compare/m8-all.sh` on the branch (2026-11-24 8:16–9:46 AM PST (16:16–17:46Z)), every step exit 0:

| Suite | Result |
|---|---|
| `compare/sch-suite.sh` (M7) | as M7: 79/79 sheet saves native == wasm == kicad-cli, ERC 21/21, netlists 16/21 equal to stock kicad-cli (the 5 others differ only in the order patches 0042–0044 fix), connection graph native == wasm 21/21 |
| `compare/m0-suite.sh` (M0) | identity and DRC tables identical to M7's (only wall times differ) |
| `app-test.sh`, Cairo and WebGPU (M1, M3) | 10/10 boards |
| `collab/smoke.sh`, `router/smoke.sh`, `zones/smoke.sh`, `basics/smoke.sh`, `selection/smoke.sh`, `placement/smoke.sh` | green |
| `collab-test.sh`, Cairo and WebGPU (M2) | green, `kicad-cli` re-save identical (`dd5bd7735b4d43b4`, as M6) |
| `layout-test.sh`, `selection-test.sh`, `placement-test.sh`, `viewstate-test.sh`, `zoom-test.sh`, `gpu-test.sh`, `decoupling-test.sh`, `exchange-test.sh` | green |
| `docker build` + `deploy-test.sh sharedcopper:m8` | image builds, deploy test passed (KiCad 10.0.8 round trip as before) |

After merging master (`b272b4d`: test tooling) and the reviewed UI copy, the final tree ran again
(9:50–10:07 AM PST (17:50–18:07Z)): `project-test.sh` 13/13 on both renderers, `sch-view-test.sh` (same
numbers), `app-test.sh` 10/10, and the image built from it (`sharedcopper:m8-final`) passed
`deploy-test.sh`.

## Size and timing

- `kicad-web-core.wasm`: 45.83 → 46.01 MiB raw (+0.18 MiB), 9.25 → 9.29 MiB brotli (+0.04 MiB):
  `SCH_PAINTER`, `SCH_VIEW` and the canvas were already linked with eeschema's engine in M7.
- Loading a project's schematic into the browser's core: median 11 ms over the 21 schematics,
  `kit-dev-coldfire` 89 ms, `video` 222 ms, `vme-wren` (73 sheets) 1.1 s.
- A full sheet at 150 dpi (1754×1240 to 2480×1754 px) with the Cairo canvas: median 13 ms, max 61 ms in
  the core (17 ms / 70 ms on the page, with the image transfer). WebGPU frames here run on SwiftShader
  (software Vulkan), so its wall times (median 237 ms with the readback) say nothing about a real GPU.

## Left over

- Selection, the clarification menu and the selection filter are KiCad's `SCH_SELECTION_TOOL` in M9
  (frameless patch, as M5 did for pcbnew); M8's hit test follows its heuristics without them.
- A project's custom drawing sheet (`.kicad_wks` named in the project) is not loaded: both the board and
  the schematic draw KiCad's default sheet, and KiCad's drawing sheet model is one global for both.
- Sheet pins drawn brown and the other canvas-versus-plotter differences above are KiCad's own.
- Cross-probing matches symbols and footprints by reference, as pcbnew and eeschema do; a project whose
  board was never updated from its schematic matches only what agrees.
