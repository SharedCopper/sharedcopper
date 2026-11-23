# M3 results: KiCad's GPU canvas on WebGPU

Last updated 2026-11-21 11:20 PM PST (2026-11-22 07:20Z), on `sentinel` (headless Chromium 156 in
the Playwright 1.64.1 image, 24 threads, **no GPU**: WebGPU runs on SwiftShader, Chromium's CPU
implementation of Vulkan). KiCad master `4cf93977` with `patches/kicad/0001–0027`. Design and
how it was built: [webgpu-rhi.md](../design/webgpu-rhi.md).

Reproduce (after the wasm build, [README](README.md)):

```bash
bash scripts/app-test.sh                                        # Cairo, the reference run
RENDERER=webgpu VS=$PWD/build/viewer/browser bash scripts/app-test.sh    # WebGPU vs kicad-cli and vs Cairo
python3 -I scripts/compare/m3-summary.py build/viewer/browser build/viewer/browser-webgpu
bash scripts/collab-test.sh && RENDERER=webgpu bash scripts/collab-test.sh  # M2 test, both renderers
```

## What renders

Every corpus board, drawn by KiCad's own `GAL_MODERN` (the retained-scene GPU canvas desktop
KiCad uses on Vulkan and Metal) through a new `RHI_BACKEND::WEBGPU` device, in the core Worker,
straight into the page's canvas. Same `VIEW` + `PCB_PAINTER` as the Cairo viewer, the same 20 RHI
shader stages translated to WGSL at build time. Layers, colours, zones, pads, vias, text, the
drawing sheet, ratsnest, net highlight, selection, live remote edits and the collaboration
overlays (cursors, DRC markers, drag previews) all work on it.

![pic_programmer on WebGPU](img/m3-pic_programmer-webgpu-ui.jpg)

![vme-wren on WebGPU](img/m3-vme-wren-webgpu-ui.jpg)

The renderer is a setting: a select in the toolbar (saved per browser, `?renderer=webgpu|cairo`
overrides). It defaults to WebGPU (since 2026-11-23), which falls back to Cairo where the browser
has none.

## Pixel comparison

Same method as [M1](m1-results.md#pixel-comparison-with-kicad-cli): each layer alone at
`kicad-cli pcb export png`'s mapping (200 dpi), print mode, white on black, both thresholded at
50% coverage; the metric is pixels set on one side only with no pixel of the other side within
1 px, as a share of all set pixels. Each cell: **Cairo vs kicad-cli / WebGPU vs kicad-cli /
WebGPU vs Cairo**.

| Board | F.Cu | B.Cu | F.SilkS | Edge.Cuts |
|---|---|---|---|---|
| pic_programmer | 0.02% / 0.00% / 0.08% | 0.00% / 0.00% / 0.25% | 0.58% / 0.59% / 0.19% | 10.98% / 11.66% / 0.10% |
| complex_hierarchy | 0.62% / 0.00% / 0.85% | 0.06% / 0.00% / 0.30% | 1.12% / 1.14% / 0.11% | 0.02% / 0.00% / 0.11% |
| StickHub | 0.02% / 0.00% / 0.08% | 0.01% / 0.42% / 0.54% | 0.15% / 0.10% / 0.14% | 1.16% / 1.22% / 0.12% |
| CM5_MINIMA_3 | 0.00% / 0.01% / 0.07% | 0.00% / 0.01% / 0.06% | 0.93% / 0.96% / 0.21% | 8.03% / 7.27% / 0.16% |
| video | 1.66% / 0.82% / 1.62% | 1.38% / 0.56% / 1.09% | 2.91% / 4.18% / 2.17% | 0.01% / 0.02% / 0.02% |
| tinytapeout-demo | 0.06% / 0.00% / 0.21% | 0.05% / 0.00% / 0.13% | 0.35% / 0.14% / 0.20% | 2.27% / 2.26% / 0.11% |
| api_kitchen_sink | 0.08% / 0.08% / 0.09% | 0.04% / 0.03% / 0.04% | 0.21% / 0.18% / 0.09% | 16.78% / 17.37% / 1.00% |
| intersectingzones | 0.02% / 0.00% / 0.13% | 0.02% / 0.00% / 0.11% | 0.04% / 0.01% / 0.13% | 1.26% / 1.33% / 0.13% |
| issue23339_zone_layer_rules | 0.03% / 0.00% / 0.17% | 0.03% / 0.00% / 0.17% | 0.02% / 0.00% / 0.16% | 3.47% / 3.71% / 0.15% |
| vme-wren | 0.24% / 0.05% / 1.87% | 1.23% / 0.24% / 3.51% | 0.63% / 0.36% / 0.05% | 17.09% / 12.87% / 0.08% |
| **median** | 0.04% / **0.00%** / 0.15% | 0.03% / **0.01%** / 0.21% | 0.47% / **0.27%** / 0.15% | 2.87% / **2.98%** / 0.12% |

WebGPU matches kicad-cli at least as well as Cairo does on copper and silkscreen. Edge.Cuts is the
same story as for Cairo: both canvases draw every line at least 1 px wide, the plot draws true
width. The largest WebGPU-vs-Cairo differences (vme-wren B.Cu 3.5%, video) are Cairo's via rings
being about a pixel larger (green below = Cairo only), which is also why WebGPU is *closer* to
kicad-cli there (0.24% vs 1.23%):

![vme-wren B.Cu, WebGPU vs Cairo: grey both, green Cairo only, red WebGPU only](img/m3-vme-wren-B_Cu-webgpu-vs-cairo.jpg)

Per-board artefacts (git-ignored) in `build/viewer/browser-webgpu/`: `<board>-<layer>-ours.png`,
`-diff.png` (vs kicad-cli), `-vs-diff.png` (vs Cairo), `<board>-ui.png`, `-highlight.png`.

## Frame times (vme-wren, 69 MB, 1380 × 948 canvas, Chromium 156, sentinel)

Both renderers measured in the same session on the same machine, through the real input path
(`measureFrames`: op sent on the UI thread → frame event back). For WebGPU the frame event waits
for the GPU (`queue.onSubmittedWorkDone`), so `wall` includes the GPU's work; `core` is the core
Worker's CPU time (view update, GAL calls, render-loop step).

**The GPU here is SwiftShader** (Vulkan in software on the CPU). Its numbers show what the CPU side
costs and how the retained scene behaves, not what a real GPU does.

| View | Cairo wall ms (median / max) | Cairo core ms | WebGPU wall ms (median / max) | WebGPU core ms | WebGPU GPU ms |
|---|---|---|---|---|---|
| Whole board (fit), pan 20 px ×12 | 270 / 293 | 260 | **17.0** / 2006 | **0.2** | 11.7 |
| Zoom ×2 steps from fit: 2×, 4×, 8×, 16×, 32× | 195, 46, 5, 11, 16 | 192, 38, 4.5, 4.2, 4.0 | 1239, 200, 55, 36, 35 | 22.5, 8.3, 1.2, 1.2, 4.8 | (most of wall) |
| Zoomed 32×, pan 20 px ×12 | 16.5 / 19.7 (display-bound) | 4.1 | 17.5 / 32.4 (display-bound) | 0.2 | 15.3 |
| Zoom to fit | 288 | 280 | 2025 | 21.5 | 1987 |
| Board open, first frame | 1729 (open) / 253 (frame) | 253 | 2163 (open) | 0.4–987 | 2158 |

What this says:

- **Panning a whole big board no longer redraws it.** A camera-only change reuses the retained
  scene (`cameraOnly` on 11 of 12 pans at fit, all 12 zoomed): the core spends 0.2 ms per frame
  instead of 260 ms, and the frame is display-bound at 17 ms instead of 270 ms. The first two
  pans at fit (1.9 and 2.0 s) render the static target with its margin once.
- **Anything that redraws the scene is GPU work**, and SwiftShader does it on the CPU: ~2 s for
  vme-wren's full scene, against Cairo's 0.28 s. Zoom steps that cross levels of detail and
  zoom-to-fit pay it. On a hardware GPU that pass is expected to take milliseconds; this needs a
  machine with one (next step).
- The CPU cost of a frame on the core Worker is 10–1000× lower than Cairo's in every case
  (0.1–22 ms vs 4–280 ms), and fit frames of the other boards take 0.1–1.1 ms of core time
  (Cairo 8–107 ms).

## Fallback

| Where | Result |
|---|---|
| Firefox 157 (Playwright), WebGPU asked for | No `navigator.gpu`: Cairo, status "Cairo (WebGPU unavailable)", layers identical to the Cairo run |
| Chromium without WebGPU flags | No adapter: Cairo, same |
| Device lost mid-session (`?loseGpuAt=3`, KiCad's `KICAD_RHI_LOSE_DEVICE`) | The core reports the lost GPU canvas, the page swaps in a new canvas with Cairo, keeping camera, layers, highlight and selection; the board's layer comparisons then pass on Cairo |
| Headless Chromium with only `--enable-unsafe-webgpu` | Found during M3: the canvas cannot present (no shared-image backing for the swap chain) and the device is lost on the first frame; the page fell back to Cairo. Tests now enable Vulkan on SwiftShader (`app/test/webgpu-flags.mjs`) |

Any WebGPU failure takes the same path: no `navigator.gpu`, no adapter, errors while making the
pipelines (caught with error scopes), uncaptured WebGPU errors after a frame, a lost device.
Safari and Firefox's own WebGPU were not tested (no such browser on the build host); the device
uses no optional WebGPU feature (push constants are a uniform block, depth is `depth32float`).

## Collaboration (M2 test)

`scripts/collab-test.sh` passes with both renderers: every step and all six conflict cases,
convergence of both browsers' and the server's saves, `kicad-cli` re-save identical
(`643ddc747e0702e8` both runs). With WebGPU both clients stay on WebGPU to the end. Peer latency
median 18 ms (Cairo) / 28 ms (WebGPU), max 189 / 223 ms.

![The M2 test on WebGPU: server DRC markers and a selection over the GPU canvas](img/m3-collab-webgpu-drc.jpg)

## Nothing else moved

- M0 suite (`scripts/compare/m0-suite.sh`): the same byte-identity and DRC table as before M3;
  the native harness builds with the render-loop change (patch 0025).
- The service image builds with naga and the WebGPU bindings, and `scripts/deploy-test.sh` passes
  on it (upload, two browsers editing, server DRC, KiCad 10 download, restart and SIGKILL recovery).

## Size

`kicad-web-core.wasm` 35.28 MB, from 35.10 MB before M3 (+0.18 MB): GAL_MODERN and most of the
RHI were already linked (the GAL library holds them); M3 adds the WebGPU device, the bindings and
the WGSL text of the shaders.

## Not done

- Frame times on a hardware GPU (sentinel has none).
- Safari, and Firefox with WebGPU enabled.
- High-quality antialiasing (supersampled targets) is wired (`antialias: "good"`) but untested.
- The canvas is sized in device pixels with `dpiScale` 1; GAL_MODERN's DPI-aware line widths are
  not used yet.
