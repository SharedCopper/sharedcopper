# M3 results: KiCad's GPU canvas on WebGPU

Last updated 2026-11-24 8:30 AM PST (16:30Z): [hardware-GPU frame times](#frame-times-on-a-hardware-gpu-noook-intel-uhd-graphics)
on `noook`. Everything else 2026-11-21 11:20 PM PST (2026-11-22 07:20Z), on `sentinel` (headless Chromium 156 in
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
  zoom-to-fit pay it. On a hardware GPU that pass takes 28 ms (Intel UHD, next section).
- The CPU cost of a frame on the core Worker is 10–1000× lower than Cairo's in every case
  (0.1–22 ms vs 4–280 ms), and fit frames of the other boards take 0.1–1.1 ms of core time
  (Cairo 8–107 ms).

## Frame times on a hardware GPU (noook, Intel UHD Graphics)

Measured 2026-11-24 8:03–8:06 AM PST (16:03–16:06Z) on `noook`, a laptop-class Windows 11 machine:
Intel Core i7-10710U (6 cores), its integrated **Intel UHD Graphics** (Comet Lake GT2, 2019),
driver 31.0.101.2145, 60 Hz display. Headless Chromium **159.0.8154.6** (Playwright 1.65.1, new
headless mode), WebGPU on D3D12. The run checks the adapter and fails if it is SwiftShader:
`{"vendor":"intel","architecture":"gen-9","device":"0x9bca","description":"Intel(R) UHD Graphics","isFallbackAdapter":false}`.
App, core and fonts from the published image for `bbb9333` (the renderer has not changed since).

**Load:** machine idle otherwise (compute budget 0 of 4 slots in use, CPU 9–18% before the run);
12–42% during it (mean 18–21%), the test's own browser included.

Same method as the SwiftShader table above (`measureFrames`, `app/test/run.mjs --timing`), both
renderers in the same browser build, two full runs (Cairo then WebGPU, twice). Pans pool both runs
(24 frames); zoom steps are the mean of the two runs. Since the zoom-stutter work (2026-11-22) a
WebGPU frame reaches the screen without waiting for the GPU, so **WebGPU wall here is op sent →
GPU done** (`gpuWallMs`), the same quantity as the SwiftShader table's wall; the frame event itself
arrives sooner (pans 9–11 ms median). The canvas is now 1364 × 928 (the UI changed since M3).

vme-wren (69 MB):

| View | Cairo wall ms (median / max) | Cairo core ms | WebGPU wall ms (median / max) | WebGPU core ms | WebGPU GPU ms |
|---|---|---|---|---|---|
| Whole board (fit), pan 20 px ×12 | 441 / 470 | 427 | **17** / 30 | **0.4** | 5.9 |
| Zoom ×2 steps from fit: 2×, 4×, 8×, 16×, 32× | 314, 94, 25, 40, 26 | 306, 83, 16, 23, 16 | 107, 37, 18, 24, 47 | 54, 20, 10, 11, 16 | 42, 17, 7.4, 6.2, 15 |
| Zoomed 32×, pan 20 px ×12 | 33 / 38 | 16 | 16 / 27 (display-bound) | 0.4 | 7.3 |
| Zoom to fit | 470 | 458 | **90** | 55 | 28 |
| Board open, first frame | 3516–3728 (open) / 450–597 (frame) | 450–597 | 4009–4354 (open) | 0.6–0.7 | |

ESP-XB2 head (the M4 test copy, 368 kB):

| View | Cairo wall ms (median / max) | Cairo core ms | WebGPU wall ms (median / max) | WebGPU core ms | WebGPU GPU ms |
|---|---|---|---|---|---|
| Whole board (fit), pan 20 px ×12 | 85 / 161 | 79 | **17** / 26 | **0.4** | 7.6 |
| Zoom ×2 steps from fit: 2×, 4×, 8×, 16×, 32× | 98, 75, 53, 41, 50 | 97, 66, 43, 34, 34 | 20, 20, 30, 18, 18 | 1.5, 1.8, 1.7, 1.7, 2.0 | 12, 15, 12, 13, 14 |
| Zoomed 32×, pan 20 px ×12 | 50 / 52 | 33 | 17 / 41 (display-bound) | 0.4 | 7.1 |
| Zoom to fit | 90 | 78 | **18** | 1.5 | 11 |
| Board open, first frame | 783–819 (open) / 81 (frame) | 81 | 591–602 (open) | 0.5 | |

What this says:

- **The full-scene redraw SwiftShader took ~2 s for takes 28 ms of GPU time** on a 2019 integrated
  GPU. Zoom to fit on vme-wren is 90 ms op → GPU done against Cairo's 470 ms; the worst zoom step
  107 ms against 314 ms. On the smaller ESP-XB2 every view is one or two display frames (16–30 ms).
- **Pans are display-bound at one frame (16–17 ms) on both boards at any zoom**, against Cairo's
  441 ms (vme-wren) and 85 ms (ESP-XB2) at fit and 33–50 ms zoomed in. The GPU's part of a pan is
  6–8 ms; the core's 0.4 ms.
- Zoom steps deep in (8×–32× on vme-wren) are on par with Cairo, 18–47 ms against 25–40 ms: the
  core still rebuilds the view's items for the new level of detail (10–16 ms core) and Cairo has
  little left to draw there.
- **Opening vme-wren is ~0.5 s slower** with WebGPU (4.0–4.4 s against 3.5–3.7 s): building the
  retained scene. ESP-XB2 opens faster (0.6 s against 0.8 s).
- No WebGPU errors, device losses or fallbacks in either run; screenshots, net highlight and the
  layer-list hover checks pass on both renderers.
- This CPU is slower than sentinel's (Cairo fit pan 441 ms here, 270 ms there), so Cairo's numbers
  are worse here, and the gap to WebGPU wider.

Reproduce on a Windows machine with a GPU (no Docker needed; the app, core and fonts are `/app/web`,
`/app/core` and `/app/fonts` of the service image; boards laid out as `<boards>/<stem>/oracle/drc/<stem>.kicad_pcb`):

```bash
for r in cairo webgpu; do
  WEBGPU_ADAPTER=hardware PLAYWRIGHT_DIR=<dir with playwright installed>/ node app/test/run.mjs \
    --dist <app>/web --core <app>/core --fonts <app>/fonts --boards <boards> --refs <empty dir> \
    --out out/$r --renderer $r --timing vme-wren,esp-xb2-head vme-wren esp-xb2-head
done
```

`WEBGPU_ADAPTER=hardware` (`app/test/webgpu-flags.mjs`) drops the SwiftShader flags, runs Chromium's
new headless mode, and fails the run unless the adapter is a hardware GPU. Chromium's old headless
shell finds the Intel adapter but cannot make a device on Windows (`DynamicLib.Open: dxcompiler.dll
Windows Error: 87`).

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

- Frame times on a discrete GPU or Apple silicon (only Intel UHD measured, above).
- Safari, and Firefox with WebGPU enabled.
- High-quality antialiasing (supersampled targets) is wired (`antialias: "good"`) but untested.
- The canvas is sized in device pixels with `dpiScale` 1; GAL_MODERN's DPI-aware line widths are
  not used yet.
