# GPU renderer: default and fixes (user report 2026-11-22)

## Goal

1. WebGPU is the default renderer.
2. Answer: does the software renderer (Cairo) have better text?
3. Fix: some SMT pads drawn turned on the GPU canvas.
4. Fix: WebGPU -> Cairo -> WebGPU leaves the GPU canvas broken.

## Environment

- Builds and the probe run on sentinel through `rbuild` (worktree `KiCadWeb-eaba44ff`); results pulled to `build/gpu/`.
- Probe: `scripts/gpu-test.sh` -> `app/test/gpu.mjs` (headless Chromium, WebGPU on SwiftShader). Boards: ESP-XB2 head test copy, pic_programmer.
- KiCad patches: edit and commit on branch `web` in `upstream/kicad`, then `scripts/export-kicad-patches.sh`.

## Findings

- **Switch bug (4)**: after WebGPU -> Cairo -> WebGPU the frame showed only footprint anchor crosses (pic_programmer `switch-3-webgpu.png`, firstVsLast mismatch 0.97). Not a device problem: emdawnwebgpu never destroys an imported device on release (`WGPUDeviceImpl::WillDropLastExternalRef`: `if (IsImported()) { ... }`), and no WebGPU error was logged. Cause: `VIEW::Clear()` nulls each item's view but keeps its cached group numbers, unlike `VIEW::Remove()`. The next GPU view takes the same board items, sees them as cached, deletes its own new groups under the stale numbers, and draws nothing for them. Cairo caches nothing, so it never showed. Fix: KiCad patch 0033 (`deleteGroups()` in `Clear()`).
- **Pads (3)**: per-layer mask diff on ESP-XB2 F.Cu/B.Cu (mismatch 0.18) shows the one pad at a non-right angle drawn mirrored (rotated the wrong way), not the others. `GAL_MODERN::addPadInstance` passed `aRotation + xformAngle()`; the pad shader turns clockwise on screen (Y down) while KiCad orientation is counterclockwise. Text already passes `xfAngle - angle`. Fix: KiCad patch 0032. Pads at multiples of 90 degrees look the same either way, which is why only "some" pads showed it.
- **Text (2)**: by KiCad's design, GPU canvases draw pad numbers and net names with KiCad's bitmap font (as desktop OpenGL does); Cairo draws them with the stroke font. Other text (silkscreen, fields) is the same stroke text in both. Both draw at device pixels (`view.ts` uses `devicePixelRatio`), so it is not a resolution difference.

## Progress

- [x] 1. Default WebGPU (`app/src/main.ts`, option order in `app/index.html`, README and docs)
- [x] 2. Text: answered above
- [x] 3. Patch 0032
- [x] 4. Patch 0033
- [x] Rebuild on sentinel, rerun `scripts/gpu-test.sh`: switch mismatch 0 (was 0.97), ESP-XB2 F.Cu 0 and B.Cu 1e-5 (were 0.18)
- [x] Commit: 304968d (patches 0032-0033, probe), 28cb2ca (default)
- [x] Pushed (965066c, CI run 45287744154 green). Deployed by ops `f1d31158` (pin bump landed by another thread, Server Deploys 45292609573 green); `https://sharedcopper.tomsawyerlabs.com/healthz` reported revision 965066c at 2026-11-23 4:09 PM PST (2026-11-24 00:09Z)

## Things not to do

- Don't keep the render thread alive as a "fix" for 4: the device was never the problem.
