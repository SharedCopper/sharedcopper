# Issue #1: live project-file ops refresh netclass widths, presets and the router toolbar

Issue: https://github.com/cinderblock/SharedCopper/issues/1

## Goal

A `project-file` op (a peer's, an undo or redo, a history restore, a rebase) changes the open page's
netclasses, design settings and track/via presets, and routing on a newly classed net uses the new
width at once: no reload. The route toolbar's width and via lists follow.

## Findings

- `BOARD_DESIGN_SETTINGS` lists do refresh on the live board: `PROJECT_FILE::LoadFromFile` reloads the
  nested board settings in place (`track_widths` / `via_dimensions` lambdas clear and refill
  `m_TrackWidthList` / `m_ViasDimensionsList`). The chosen indices are not part of the file and were
  left as they were, possibly past the new lists' ends.
- The real core bug: the DRC engine compiles each netclass into an implicit rule in
  `DRC_ENGINE::InitEngine` (`drc_engine.cpp` "per-netclass rules"), and the router's widths, via sizes
  and clearances come from those rules (`PNS_KICAD_IFACE_BASE::ImportSizes`, `EvalRules`). Nothing
  re-ran `InitEngine` after a `project-file` op, so routing kept the old netclasses. pcbnew re-inits
  it after loading project settings (`PCB_EDIT_FRAME::onBoardLoaded`, `DIALOG_BOARD_SETUP`).
- The router's world: `SynchronizeNetsAndNetClasses` fires `OnBoardNetSettingsChanged`, which the
  router's `BOARD_WATCH` turns into a `SyncWorld` (new rule resolver, empty clearance cache) on its
  next call. No change needed there.
- UI: `fillRouterChoices()` ran once at startup. All core applies in `CollabSession` now go through
  one `applyCore()`, which tells `onProjectFile` listeners when the ops set `project-file`.

## Changes

- `core-harness/src/collab.cpp` `projectFileLoaded()`: sync nets and classes, clamp the width / via /
  diff-pair indices to the new lists, `InitEngine`, `InitializeClearanceCache`.
- `app/src/collab/session.ts`: `applyCore()`, `onProjectFile()`.
- `app/src/collab/ui.ts`: on a project-file change, keep the same width / via chosen where the new list
  has it (by value), else index 0 (the net class's), then refill the toolbar.
- Tests: `core-harness/test/router-smoke.mjs` step 7 (core level); `app/test/layout.mjs` RP / RPu
  (two browsers, Bob's open page).

## Progress

- [x] core fix
- [x] UI fix
- [x] tests written
- [x] wasm build on sentinel (`~/build/KiCadWeb-98e91c13`, `.cache/` seeded from `…-563fe3c3`)
- [x] router smoke step 7 fails on a pre-fix core (`…-563fe3c3`'s build): presets reload, but
      `FAIL project file: routing the net uses the new class's width {"net":"SYS","oldWidth":150000,"width":150000,…}`
      and after the undo `{"trackWidths":[],"trackWidthIndex":2,"viaSizeIndex":1}`
- [x] router smoke passes with the fix: 39/39, `GND` at 0.5 mm from `netclass 'Power_Test'`, clearance
      0.3, via 0.9/0.45. Gotcha: pick an edge with `aLayer === bLayer` (a B.Cu-to-F.Cu pad pair can't
      finish without a via: `commits: 0`), and move along before reading the preview.
- [x] layout browser test passes (run 4, all steps, KiCad 10.0.8 round trip ok). Run 1: R6u ok; R6 toolbar ok (`widthsAfter` 3 options in 82 ms, kept
      preset index 1), but Bob's walkaround route on `Net-(ANT1-FEED)` committed nothing (his status read
      `F.Cu · 0.5 mm`: the width was right; 0.5 mm with 0.25 mm clearance doesn't fit the RF pads). Now in
      highlight mode. Run 2 (highlight, `RXD`): `routeWidth: 500000` (Bob's live router at the new width),
      preview drawn wide, but nothing committed: highlight-collisions mode doesn't commit a colliding route.
      Run 3: class width 0.25 mm / clearance 0.12 (fits; still not Default's 0.15), walkaround: RP ok, but R7
      compared its undo against the board after R5 (RP adds tracks in between): now the last converged hash
      before the drag. Steps renamed RP / RPu (the drag is R6). Sentinel checkout seeded with `build/compare/runs` and
      `.cache/testboards/esp-xb2-import` from `…-9a0753f6` (collab smoke and import test need them).
- [x] also green: app typecheck + unit tests, collab smoke, import test, history test (bench ops cairo;
      its legacy code copied from `…-563fe3c3`: the codeload fetch 404s)
- [x] commit e689590 on master, CI Build image green (run 46074970007), #1 closed by the commit.
      Deploy is the ops repo's Renovate bump, not done here.
