# Layer hover preview

## Goal
User (2026-11-22): "when i hover over hidden layers in the layer list in pcbs, show a faint version of
that layer in the viewport".

## Decisions
- Drawing only, in the core viewer (`core-harness/src/viewer.cpp`, `ViewerPreviewLayer`): the view
  layer is shown, the board's visibility is untouched, so the selection tool (which reads the board's
  visibility) still ignores the layer. No KiCad patch.
- Faint = alpha 0.3 (`PREVIEW_ALPHA`):
  - board layers: the layer's colour (and a copper layer's net names) at 0.3; zones, pad and via copper
    on it follow that colour (`PCB_RENDER_SETTINGS::GetColor`); retained (WebGPU) scene recoloured
    with `UpdateLayerColor` on the layer and its zone/pad/via/clearance/bitmap layers.
  - object toggles Tracks, Vias, Pads, Zones: pcbnew's own opacity display options at 0.3×.
  - Ratsnest: its colour at 0.3.
  - Not previewable (`"preview": false` in the layer list): Footprints front/back, Values, Reference
    designators, Footprint text, Drawing sheet: their items take their board layer's colour, so a
    colour fade would fade the layer for everything else.
- Toggling the previewed layer ends the preview. Touch does not preview (a tap toggles).
- `applyVisibility` (isolation, renderer switch) drops and re-applies the preview; the worker replays it
  on a new canvas.

## Steps
1. [x] Core: `ViewerPreviewLayer`, `"preview"` in `ViewerLayers`, Embind
2. [x] App: protocol, worker (replayed state), `BoardView.previewLayer`, row hover in `main.ts`
3. [x] Test: `app/test/run.mjs` hovers F.Cu and Tracks (hidden → faint → hidden; show from a hover;
       HitTest unchanged by the preview); hooks `keepFrame`/`diffFrames` in `testing.ts`
4. [x] Core built on sentinel (sentinel tree `eaba44ff`); `scripts/app-test.sh` 10/10 on Cairo and on
       `RENDERER=webgpu` (2026-11-22): every preview draws, leaves no trace, keeps HitTest unchanged
5. [x] Commit (master, not pushed)

## Findings
- WebGPU: hiding and showing the Tracks toggle (no preview involved) changes 19–190 px of the frame
  (`plainToggle` in results.json); Cairo and F.Cu come back identical. Logged in ISSUES.md; the test
  compares the frame after a hover-then-show with a plain toggle's.
- At alpha 0.3 a hidden top copper layer reads clearly over the bottom layer's pour (pic_programmer).

## Things not to do
- Don't change the board's visible layers for the preview (selection would pick hidden items).
