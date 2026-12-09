# WebGPU device for KiCad's RHI (GAL_MODERN in the browser)

Status: implemented (M3, 2026-11-21/22), placement A. The app draws with it when the renderer
setting is "WebGPU" (the default since 2026-11-23); results in [m3-results](../build/m3-results.md). Where the
build differs from the design below, see [As built](#as-built).

## Goal

Draw boards in the browser with KiCad's own GPU canvas, `GAL_MODERN`, instead of the
software Cairo GAL: add `RHI_BACKEND::WEBGPU` next to Vulkan and Metal, so VIEW + PCB_PAINTER
feed the same retained scene and shaders as desktop KiCad. Cairo stays as the fallback (no
WebGPU, Firefox on Linux, tests).

## What the spike established (evidence)

| Question | Answer | How |
|---|---|---|
| Can the 20 RHI shader stages become WGSL? | **Yes, all 20**, after one source change | `scripts/webgpu/wgsl-spike.sh`, `wgsl-split-spike.sh` |
| What blocks naga on KiCad's SPIR-V? | Only combined image samplers (`uniform sampler2D`): naga 30.0.2 fails with `invalid id %14` (`%100` in pcb_track.frag) on bitmap, compositor, compositor_difference, pcb_track (glyph atlas) and present_blit fragment shaders; the other 15 stages translate as is | `build/webgpu/wgsl/summary.txt` |
| Fix | Split each `sampler2D` into `texture2D` + `sampler` (sampler at binding + 16) with a `#define NAME sampler2D( NAME_t, NAME_s )`, so the shader bodies do not change; then glslangValidator → spirv-opt → naga as today | `scripts/webgpu/split-samplers.py` |
| Push constants? | naga emits `var<immediate>`; Chromium 156 has the `immediate_address_space` WGSL feature and `maxImmediateSize` 64. KiCad's push-constant blocks are 16 B (`layerDim`) and 20 B (compositor) | `wgsl-browser.mjs` |
| Does Chromium's compiler (Tint) accept the WGSL? | **Yes, all 20 modules compile with no errors** (device with `maxImmediateSize: 64`) | `build/webgpu/wgsl-browser.json` |
| WebGPU in the headless test browser? | Yes with `--enable-unsafe-webgpu` (SwiftShader adapter, `maxTextureDimension2D` 8192, 4 bind groups); `navigator.gpu` and an OffscreenCanvas `webgpu` context are available in Workers. Needs a secure context (a 127.0.0.1 page, not about:blank) | `scripts/webgpu/probe.sh` |

## Design

### 1. Device: `RHI_WEBGPU_DEVICE : RHI_DEVICE`

A new `common/rhi/rhi_webgpu_device.cpp` against `webgpu.h` (Emscripten's `emdawnwebgpu`
port, so the same code also builds natively against Dawn for testing). The RHI's object model
maps almost one to one:

| RHI | WebGPU |
|---|---|
| buffers, `UpdateBuffer` | `GPUBuffer`, `queue.writeBuffer` (no staging needed) |
| textures, `UploadTexture` | `GPUTexture`, `queue.writeTexture` (rows padded to 256 B) |
| shaders (`RHI_SHADER_BLOB`) | `GPUShaderModule` from a new `wgsl` field next to `spirv`/`msl` |
| pipelines, bind group layouts, bind groups | same objects; an explicit `GPUPipelineLayout` per pipeline |
| render pass / framebuffer | `beginRenderPass` with the framebuffer's attachments |
| `SetPushConstants` | `setImmediates` (≤ 64 B; KiCad uses ≤ 20 B). Fallback without immediates: one dynamic-offset uniform buffer per frame |
| 16-bit indices, instancing | native |
| surface / swapchain | `GPUCanvasContext` of an OffscreenCanvas the Worker owns; after each frame the Worker takes the image with `transferToImageBitmap()` and sends it to the UI with the frame's camera (the UI shows it in the same task as it moves its CSS transform). Originally the canvas the UI transferred, presented implicitly at the end of the task; changed in M5 (zoom stutter) |
| `ReadbackFramebufferPixels` (sync) | not available synchronously: only for tests, via `mapAsync` + JSPI, or dropped |

Combined samplers become separate bindings: the bind group layouts the RHI builds for a
`sampler2D` slot get a texture entry at B and a sampler entry at B + 16 (done in the device's
`CreateBindGroupLayout`/`CreateBindGroup`, so GAL_MODERN does not change).

Size estimate: like the Metal device (2.5k lines), well below Vulkan's 6k: no memory allocator,
no explicit barriers or semaphores.

### 2. Shaders in the build

`cmake/RHIShaderCompilation.cmake` gains a WGSL step (like the MSL one): the sampler split as a
GLSL rewrite (or, upstreamable, the shaders written with separate texture/sampler objects,
which Vulkan accepts too), glslangValidator → spirv-opt → **naga** (pinned in
`docker/naga.Dockerfile`; Tint would need a Dawn build) → WGSL text embedded like MSL. Validate
every module in headless Chromium in CI (`wgsl-browser.mjs`).

### 3. The render thread is the hard part

`RENDER_THREAD` (render_thread.cpp, 2.5k lines) runs the device on a `std::thread` with a
blocking loop (`m_workCV.wait_for(...)`, `render_thread.cpp:671`). In a browser that breaks
three ways:

1. A WebGPU canvas presents when the Worker's task ends. A loop that never returns never shows
   a frame, and WebGPU's own callbacks (device lost, `onSubmittedWorkDone`, `mapAsync`) never run.
2. `requestAdapter`/`requestDevice` are promises; a pthread blocked in C++ cannot await them
   (needs JSPI or Asyncify, or the device created in JS first).
3. WebGPU objects belong to the Worker that made them and the canvas must be transferred to the
   thread that draws.

Proposed change (a KiCad patch, upstream-friendly as a "run loop step" refactor): split the
loop body into `RENDER_THREAD::RunOnce()` and on Emscripten drive it from the owning Worker's
event loop (one step per `requestAnimationFrame`, plus a wake-up message when work is queued)
instead of a thread. Two placements:

- **A: render on the core Worker** (the thread that runs VIEW). Simplest: no extra thread, the
  canvas is already there, GAL_MODERN's mailbox becomes a same-thread hand-off. Costs: scene
  building and GPU submission share one thread (submission is cheap in WebGPU).
- **B: a dedicated pthread** that receives the OffscreenCanvas, creates the device (JS side,
  then `emscripten_webgpu_import_device`-style hand-over) and runs `RunOnce` from its own event
  loop. Keeps desktop's split; more plumbing.

Recommendation: **A first** (measure), B only if scene building and rendering contend.

### 4. Toolchain

- `emdawnwebgpu` is an Emscripten port downloaded at link time; our build refuses port
  downloads (`build-kicad-wasm.sh`). Pre-fetch it into the emsdk image by digest, like the
  other pins.
- JSPI (WebAssembly JS Promise Integration) only for adapter/device creation, or create the
  device in JS and import it; avoid Asyncify (code size).
- `RHI_BACKEND` gets `WEBGPU`; `rhi_platform_device.cpp` picks it under `__EMSCRIPTEN__`;
  `EDA_DRAW_PANEL_GAL` is not involved (the web viewer drives GAL_MODERN like our Cairo viewer
  drives CAIRO_BUFFER_GAL: `core-harness/src/viewer.cpp`).

## Work items, in order

1. Shader build step (WGSL + sampler split + browser validation in the test). *Spike done.*
2. `RHI_WEBGPU_DEVICE` resources, pipelines, passes, draws, immediates (no surface): render
   into a texture and read back with `mapAsync` in a test Worker.
3. `RENDER_THREAD::RunOnce` refactor + Emscripten event-loop driver (placement A).
4. Surface/swapchain on the OffscreenCanvas; viewer switch Cairo ↔ WebGPU in the app.
5. Frame-time comparison with the Cairo viewer on vme-wren (the numbers in m1-results).

## As built

KiCad patches 0025–0027 (`patches/kicad/`), `core-harness/src/gpu_canvas.{h,cpp}`,
`app/src/gpu.ts`. Differences from the design above, and why:

| Design | Built | Why |
|---|---|---|
| Push constants via `setImmediates` | A uniform block at **group 3**, binding 0, filled per draw through a dynamic offset into a per-pass ring of 256-byte slots; every pipeline layout spans groups 0–3 (empty layouts for unused ones) | The emdawnwebgpu that emsdk 6.0.13 pins (v20260423.175430) declares `immediateSize` in `webgpu.h` but its JavaScript ignores it and has no `SetImmediates`. The uniform path also works in browsers without immediates |
| WGSL step: sampler split, then naga | The same, plus `var<immediate>` → `@group(3) @binding(0) var<uniform>` after naga (`cmake/BuildSteps/PrepareShaderForWgsl.cmake`, CMake only, no Python) | as above |
| Device from JSPI or created in JS | Created in JS (`app/src/gpu.ts`), left in `Module.sharedCopperGpu` with the canvases; the C++ device imports it (`WebGPU.importJsDevice`, `common/rhi/rhi_webgpu.js`) | No JSPI/Asyncify needed |
| Surface on the OffscreenCanvas | `RHI_DISPLAY_TYPE::WEB`, native handle = the canvas's key; `Present()` blits into `getCurrentTexture()` of a context configured with the browser's **preferred** format | `rgba8unorm` canvases are not supported everywhere |
| `ReadbackFramebufferPixels` via `mapAsync` + JSPI | Returns false; the page copies the canvas's current texture in the task that drew it (`readCanvas`) | Same pixels the user sees, no JSPI |
| `RENDER_THREAD::RunOnce` | `StartInline()` + `RunOnce()`; fences complete by draining the control queue on the same thread | as designed |
| Depth | `depth32float` (no stencil) | The RHI never uses stencil; `depth32float-stencil8` is optional in WebGPU |
| Y flip | Same projection flip as Vulkan/Metal, no viewport flip | naga moves the translated shaders into Vulkan's clip space (it negates `position.y`), and WebGPU has no negative viewports |

Every render pass is its own command buffer, submitted at `EndRenderPass()`, so a buffer write
between passes lands between them on the queue, as the other backends guarantee.

Headless Chromium presents WebGPU canvases only with Vulkan on SwiftShader in the GPU process
(`app/test/webgpu-flags.mjs`, `scripts/webgpu/present-probe.mjs`); with `--enable-unsafe-webgpu`
alone the swap chain's shared image cannot be created and the device is lost ("A valid external
Instance reference no longer exists").
