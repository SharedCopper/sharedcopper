# M1 results: KiCad's own board rendering in the browser

Last updated 2026-11-21 6:50 PM PST (2026-11-22 02:50Z), on `sentinel` (headless Chromium 156 in
the Playwright 1.64.1 image, software rendering, 24 threads). KiCad master `4cf93977` with
`patches/kicad/0001–0021`. Reproduce: `bash scripts/compare/plot-refs.sh && bash
scripts/app-test.sh` after the wasm build ([README](README.md)).

## What renders

Every corpus board opens in the web app (`app/`) and is drawn by KiCad's `VIEW` +
`PCB_PAINTER` through a Cairo GAL that renders into a pixel buffer in the core Worker
(`core-harness/src/viewer.cpp`), blitted into an OffscreenCanvas. Colours are KiCad's default
theme; zones, pads, vias, text (stroke and TrueType, with the pinned fonts), drawing sheet,
ratsnest and net highlight all come from KiCad's code.

![pic_programmer in the app](img/m1-pic_programmer-ui.jpg)

![vme-wren, a pad clicked: its net highlighted](img/m1-vme-wren-highlight.jpg)

Full-size artefacts (git-ignored) in `build/viewer/browser/` after a run: `<board>-ui.png`,
`<board>-highlight.png` (after a real click), `<board>-all-layers.png` (whole board at kicad-cli's
plot mapping), `<board>-<layer>-ours.png` and `-diff.png`.

## Pixel comparison with kicad-cli

For each board, 4 layers: the viewer renders the layer alone at exactly the mapping of
`kicad-cli pcb export png --layers <layer> --dpi 200 --drill-shape-opt 0` (page origin at
pixel 0, 200 px/inch, same page size), in KiCad's print mode (no zone outlines or other editor
decorations, pads/vias flashed on the print layer), opaque white on black; both images are
thresholded at 50% coverage. Metric: pixels set on one side only **with no pixel of the other
side within 1 px**, as a share of all set pixels (the 1 px band absorbs anti-aliasing and
rasterization differences between two independent Cairo renderers).

| Board | F.Cu | B.Cu | F.SilkS | Edge.Cuts |
|---|---|---|---|---|
| pic_programmer | 0.02% | 0.00% | 0.58% | 10.98% |
| complex_hierarchy | 0.62% | 0.06% | 1.12% | 0.02% |
| StickHub | 0.02% | 0.01% | 0.15% | 1.16% |
| CM5_MINIMA_3 | 0.00% | 0.00% | 0.93% | 8.03% |
| video | 1.66% | 1.38% | 2.91% | 0.01% |
| tinytapeout-demo | 0.06% | 0.05% | 0.35% | 2.27% |
| api_kitchen_sink | 0.08% | 0.04% | 0.21% | 16.78% |
| intersectingzones | 0.02% | 0.02% | 0.04% | 1.26% |
| issue23339_zone_layer_rules | 0.03% | 0.03% | 0.02% | 3.47% |
| vme-wren | 0.24% | 1.23% | 0.63% | 17.09% |

Median: F.Cu 0.04%, B.Cu 0.03%, F.SilkS 0.47%, Edge.Cuts 2.9%. Geometry and placement match
exactly (no offset; diff images are grey where both agree).

![pic_programmer F.Cu diff: grey = both, red = viewer only, green = kicad-cli only](img/m1-pic_programmer-F_Cu-diff.jpg)

Known, explained differences:

- **Edge.Cuts (and thin silk)**: KiCad's canvas draws every line at least 1 px wide; the plot
  draws true width. A 0.05 mm board edge is 0.4 px at 200 dpi, so the plot's anti-aliased edge
  stays under 50% coverage while the canvas's 1 px line is solid. This is the canvas's
  intended look, not a geometry error.
- **video/vme-wren copper**: via pads come out about one pixel larger in the viewer (red
  rings around vias in the diff).
- The drawing sheet's text differs by a few pixels where fonts are rasterised differently.

Not comparable by design: the composite all-layer view (the canvas blends layers with theme
opacities, the plot does not), so it is kept as an artefact only.

## Interaction

- Pan (drag), zoom about the pointer (wheel), zoom to fit (Home/F, button), layer and object
  toggles, click → hit test → net highlight (click again or Esc to clear).
- Verified headless on all 10 boards through the real pointer path: `page.mouse.click` on a
  copper item, the status bar shows e.g. `R330 Pad on Top Layer · net /SWITCH1_N
  (highlighted)` and the screenshot shows the highlight. (api_kitchen_sink: the grid search
  found no net item at fit, so no click there.)
- Camera ops are coalesced to one frame per animation tick; until a frame lands the last frame
  is moved by a CSS transform, so slow frames still pan and zoom smoothly.

## Frame times (vme-wren, 69 MB, 1380 × 930 canvas, Chromium 156, sentinel)

`wall` = op sent on the UI thread → frame event back on the UI thread; `core` = the core's
frame (VIEW update + painter/Cairo draw + composite + RGBA convert); blit = `putImageData`.

| View | wall ms (median / max) | core ms | draw ms | blit ms |
|---|---|---|---|---|
| Whole board (fit), pan 20 px ×12 | 268 / 289 | 262 | 259 | 0.5 |
| Zoom ×2 steps from fit: 2×, 4×, 8×, 16×, 32× | core 159, 39, 4.9, 4.1, 3.9 | | | |
| Zoomed 32×, pan 20 px ×12 | 16.7 / 19.7 (display-bound) | 4.0 | 1.9 | 0.5 |
| Zoom to fit | 285 | 273 | 270 | 0.8 |

Other boards' fit frames at the same size: 10–93 ms (pic_programmer 30, video 93,
tinytapeout 70). Board open (load + view build + first frame) vme-wren 1.75 s, others 15–275 ms.
Cairo redraws everything visible each frame (pcbnew does the same for Cairo: it caches in
screen space), so the full-board view of a large board is the slow case; the GPU path
([design](../design/webgpu-rhi.md)) is what fixes it.

## WebGPU

Design and spike: [docs/design/webgpu-rhi.md](../design/webgpu-rhi.md). All 20 RHI shader stages
translate to WGSL (naga 30.0.2, after splitting combined image samplers) and compile in
Chromium's WebGPU; headless Chromium has a WebGPU adapter (SwiftShader) in Workers. No device
code yet, so no WebGPU frame times.
