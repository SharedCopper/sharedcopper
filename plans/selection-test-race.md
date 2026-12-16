# Selection test: S3 and S17 fail on nearly every run

## Goal

`scripts/selection-test.sh` passes reliably on Cairo and WebGPU, on both demo boards (XB2 head copy and
vme-wren), by fixing the cause, not by sleeps, retries or looser checks. ISSUES.md entry "The selection
test is flaky on WebGPU (SwiftShader)", claimed in `76e1dc4`.

## Environment

- Worktree `fix-selection-test`, sentinel tree `SharedCopper-7f7bb5fb` (core from `scripts/core-image.sh`,
  KiCad demos from `scripts/fetch-kicad.sh`, the XB2 head copy uploaded into `.cache/testboards/`).
- Browser runs take `~/build/.m10-run.lock` (fixed ports, shared with other threads' gates), one run at a time.

## Findings

Instrumented run (2026-12-16, Cairo, vme-wren, sentinel load ~34): a timeline of core requests, answers and
frames in the page. Both failures are test races; the app's answers are right.

- **S3** (`"windowOk":false`, `"shiftAdds":false`): each Cairo frame of vme-wren took 130–150 ms, and each
  `AreaMove`/`AreaEnd` answer waits behind one in the Worker. The box's `AreaEnd` answered 177 ms (window)
  and 193 ms (Shift) after mouse-up; the test read the selection 150 ms after. 3 s later the selection was
  right (179 items, the footprint without its pad or reference).
- **S17** (`"drawn":15` of 281): the frame with the selected track took ~360 ms to draw; the test took its
  shot 300 ms after the click's answer, 52 ms before that frame arrived. 3 s later: 271 of 281 drawn.
- **S3 on WebGPU, after the waits were fixed** (`"windowOk":false`, `"shiftAdds":false`, `"crossing":false`
  with no box): an app bug. The select tool's 500 ms long-click timer beat the drag's first pointermove:
  the move was created 4 ms after the press but reached the page 518 ms later (Chromium hands pointer moves
  over at the next frame; WebGPU/SwiftShader frames on a loaded sentinel took 400+ ms), so `Disambiguate`
  went out at 500 ms and `dragStart` returned "none". Timeline: `pointerdown` 189492, `Disambiguate`
  189993, first `pointermove` 190014 (518 ms after its timeStamp). 3 of 5 instrumented WebGPU runs, vme-wren.
  pcbnew stops its timer on a drag, and native input queues motion ahead of its timer.
- The same fixed waits stood in for conditions in S3's crossing box (150 ms before reading the box's mode,
  200 ms after mouse-up), S6 (300 ms after a filtered click), S8 (300 ms after the box drag) and
  `stageShotWithout` (400 ms after each layer toggle).

## Fix

- Worker: `sharedcopper.viewer.v1.WhenDrawn` answers once the surface's due frame has been sent (at once if
  none is due); the Frame event precedes the answer. `BoardView.drawn()` wraps it.
- `BoardView.inputSettled()`: the view keeps the tool's promise for the last gesture that ended (click,
  box end, drag end, or a drag released while `dragStart` was still deciding) and waits for it.
- `LongClick` (collab/tools.ts, used by the board's and the schematic's select tools): the long click is
  judged by the pointer events' times. The timer starts from the press's `timeStamp` and runs the long
  click at the next frame (after the moves the browser held for it); a release or a drag start whose
  `timeStamp` is past the long click's time takes it at once.
- Test: `clickAt` and `dragBetween` end with `inputSettled`; S17 shoots after `drawn()`; S3's crossing box
  waits for the core's "touching" answer; `stageShotWithout` waits for `drawn()` after each toggle.

## Progress

- [x] Claim the entry (`76e1dc4`)
- [x] Evidence: instrumented run reproduced S3 and S17 on vme-wren (Cairo)
- [x] App hooks and test waits
- [x] 10 of 10 Cairo runs green, both boards (2026-12-16, load up to 58); WebGPU run 1 green. Logs:
  sentinel `~/ephemeral/SharedCopper/fix-selection-test/proof-1/`
- [x] Commit `d24f0e1` (local, rebased on `b53de98`), ISSUES entry trimmed to the unexplained one-offs
- [x] Second batch, WebGPU: run 1 failed S3 on both boards, run 2 green; stopped. Instrumented: the long click
  (above). Fixed in `LongClick`.
- [ ] 10 Cairo + 10 WebGPU runs on the long-click fix, then the full gate (detached driver
  `~/ephemeral/SharedCopper/fix-selection-test/gate.sh`, status in `proof-3/status`) ← current
- [ ] Push to master

## Things not to do

- No sleeps or retries, no looser checks.
- Don't queue back-to-back full gates (another thread's gate shares the lock).
