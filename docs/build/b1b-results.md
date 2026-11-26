# B1b results: restore an area or a selection, revert, replay, visual diff, DRC after

Plan: [plans/history-b1b.md](../../plans/history-b1b.md) (B1 in [parity.md](../../plans/parity.md)). Design:
"Selective restore, revert, replay, compare (B1b)" in [collab-protocol.md](../design/collab-protocol.md). Approved
by the user 2026-11-25 ("build them all!"). Everything below ran on `sentinel` (24 threads, Docker), rbuild
checkout `~/build/KiCadWeb-f940143d`, with the wasm core of the pinned KiCad commit and the patch series through
0066 (B1b adds no KiCad patch: the core calls KiCad's diff renderer as it is), on 2026-11-25.

![Restore an area to a version: the result on the canvas in KiCad's diff colours, the bar asking, the counts in the panel (WebGPU)](img/b1b-area-restore-confirm.jpg)

## What was built

- **One engine on the server** (`DocSession.planHistory`, `POST /api/boards/<id>/history/plan`): restore all of
  version N, an **area** of it or a **selection**; **revert** one version; **replay** chosen versions; **compare**
  a version with the live board. Item states come from one rebuild walked forward; "the same" is KiCad's
  s-expression fingerprint of the item; the area test is KiCad's `GetBoundingBox()` at N or now. Every plan's
  ops are applied to a copy of the document now in one capturing commit: the plan's diff (added, removed,
  changed, boxes and nets on both sides, the items KiCad's commit changes beyond the ops), its **net
  changes**, and its result board (`GET .../history/plans/<id>/board`). B1's whole restore is the engine's
  plain case. A rebuilt version is kept two minutes for the next plan; a copy of now is the rebuilt
  version walked forward when it is close.
- **Revert** skips (and reports, with version, author and time) items a later version changed or deleted;
  **replay** reports a conflict where an unselected version between the chosen ones, or the live board since,
  touched the item, and the user keeps the live item or applies the replay to it.
- **Visual diff** on the canvas: KiCad's own `KICAD_DIFF::RenderSceneToOverlay` with `DIFF_COLOR_THEME` (green
  added, red removed, amber changed, magenta conflict) on a `VIEW_OVERLAY` of the board viewer (core
  `ViewerShowDiff`, both canvases), drawn over the board the operation makes; removed items as ghosts (their KiCad
  shapes from the board before), changed items' old shapes outlined. **Compare with live** from any version.
- **DRC after** each operation: the existing DRC job once the group is sequenced; the panel lists what it found
  on the items the operation changed (dangling tracks and vias, unconnected items, other violations) and the net
  changes apart, and the canvas rings those markers. kicad-cli's report lists unconnected items apart from the
  violations; the job now passes them on (`unconnectedItems`).
- **UI**: box selection, then right-click > Restore Area to Version… (or Restore Selection to Version…) and pick
  the version in the History panel; each version row's menu: Compare with live, Revert this version's changes…,
  Choose versions to replay… (rows become toggles, then Preview replay (n)). Every operation shows its diff and
  asks inline in the bar; one group, one Ctrl+Z (⌘Z on macOS). Copy reviewed by Gemini 4 Neon; all 12
  suggestions applied.

## Tests

- **Store level** (`scripts/history-test.sh ops`, `server/test/history-ops.ts`, 25/25): an area restore brings
  back a footprint moved out of the area (changed), recreates a track deleted in it (added), deletes a track
  pasted into it (removed) and leaves a footprint moved elsewhere alone; applied as one group, the plan's diff is
  exactly what the group changed (a comparison with the version before it); a selection restore touches only the
  items asked; a revert with a later conflicting edit skips that item and names the version, author and time; a
  replay after a restore reports the unselected version between as a conflict, replays the rest when it is kept,
  and gives the item its state after the newest chosen version when applied; restoring one of two joined tracks
  leaves it dangling and DRC reports it as the operation's. Summaries: "Restored an area to version N",
  "Restored a selection to version N", "Reverted changes from version k", "Replayed changes from versions a and b".
- **Browser** (`scripts/history-test.sh cairo webgpu`, two headless Chromium pages each, 40/40 on both; the run
  fails if a page falls back from WebGPU): B1's 16 steps, then the area restore by mouse (box drag, right-click,
  Restore Area to Version…, the row), its diff (panel counts == plan, three shapes on the canvas), confirm: one
  group, both pages and the server converge, the items as above on both pages, the diff == what the group changed,
  the history's summary, DRC run and reported; **one Ctrl+Z** undoes it and both converge on the board from before;
  a revert from the row menu with Bob's later edit skipped and reported; a replay from the row menu and a second
  row with the conflict reported (Keep live / Apply replay), applied kept, undone, planned again and applied;
  Compare with live (counts == the server's); a partial restore of one of two tracks Bob deleted: the panel reports
  "1 dangling track and 1 unconnected item in changed items", ringed on the canvas; vme-wren timed end to end;
  then B1's schematic history steps.
- **Unit** (`cd app && bun test`): the history's wording, the diff's colour lists, the conflict and net texts,
  which DRC markers are an operation's.
- **Regressions**, same checkout, before and again after merging master (M10 h's core changes): B1's
  `history-test.sh bench` (25/25, before), `collab-test.sh` on Cairo and WebGPU (green, kicad-cli re-save of the
  final board identical), `project-test.sh` (20/20 on Cairo and on WebGPU), the image build and `deploy-test.sh`
  (passed). The history steps (ops, Cairo, WebGPU) passed on both trees.

Screenshots (from `build/history/<renderer>/` on the build host, WebGPU here): the area restore's confirm (top),
Compare with live ([b1b-compare-diff.jpg](img/b1b-compare-diff.jpg)), the DRC after a partial restore
([b1b-drc-after.jpg](img/b1b-drc-after.jpg)), a revert with a skipped item
([b1b-revert-confirm.jpg](img/b1b-revert-confirm.jpg)), a replay with a conflict
([b1b-replay-conflict.jpg](img/b1b-replay-conflict.jpg)).

![DRC after a partial restore: the dangling track it left and the missing connection, ringed; the panel's report](img/b1b-drc-after.jpg)

## Measurements

Server plan times (`history-ops.ts`, one Node process with the wasm core; cold: no version kept from an earlier
plan). The 6000-group board is history-bench's pic_programmer data dir (6438 groups, 63 footprints); vme-wren
(1508 footprints) after 300 edits from two peers. ms:

| | pic_programmer, 6438 groups | vme-wren, 300 groups |
|---|---|---|
| Compare, 10 groups back | 114 (77 items) | 3,614 (13 items) |
| Area restore (a quarter of the board), 10 back | 269 | 5,346 |
| Compare, 150 back | 205 | 4,480 (177 items) |
| Area restore, 150 back (cold / the same version again) | 321 / 145 | 9,522 / 4,595 |
| Area restore, 3219 back | 241 (warm 144) | |
| Whole restore, 150 back | 374 (76 ops) | 9,245 (177 ops) |
| Revert, 10 back | 191 | 7,235 |
| Replay of 3 versions | 169 | 8,097 |

Where vme-wren's time goes (area restore, 150 back): rebuilding the version 4,685 (load the checkpoint, replay
150 groups at ~21 ms each), the copy of now 3,033 (save and load), the commit 64, the result board's save 1,498.
At 10 back the copy is the version walked forward (204). On pic_programmer every phase is under 160 ms. A second
run, on the tree merged with master while other jobs shared the host, measured pic_programmer within 20% of
these and vme-wren 1.5–2× slower (area restore 150 back: 18,328 cold, 7,586 warm).

In the browser (Cairo / WebGPU, the merged tree): drawing the diff (`ShowDiff` in the Worker) 1.7 / 1.6 ms for the
area restore (3 shapes) and 3.6 / 3.3 ms for a comparison of 10 items on pic_programmer, 9.4 / 9.3 ms for 49 items
on vme-wren. End to end on vme-wren (plan, result board fetched and loaded, diff drawn): compare with version 0
6.8 / 8.0 s, area restore of a quarter of the board to version 0 4.4 / 5.5 s.

## Findings

- A footprint restored through an op can differ from the version's file in rectangle corner order (ISSUES.md,
  "Protobuf round trip"), so its fingerprint differs from the version's though its place is the same: the tests
  compare restored footprints by place (position, orientation, side, box, value).
- On a board under a filled zone a right-click always lands on something (the zone), which pcbnew's rule selects:
  a right-click inside the last box selection keeps its area for Restore Area to Version….
- KiCad's diff colours brightened for text (`ForText`) wash out to grey over a board's own colours: the canvas
  uses `DIFF_COLOR_THEME`'s defaults, as KiCad's diff canvas does; the panel's swatches use the brightened ones
  on a dark page.
- A replay or revert of a footprint move also carries the tracks KiCad's commit gave new nets when the part
  moved (they were in the same group): the diff lists them.
- DRC's footprint-library checks are about the project's libraries, never what an operation left: they are not
  in the report.
- Big boards rebuild slowly (vme-wren ~21 ms a group, ~1.5 s to load or save): with a checkpoint every 200
  groups a plan can take 4–10 s there. Denser checkpoints by replay time would bound it
  ([history-b1b.md](../../plans/history-b1b.md), open question 1).

## Left

Per-item history ("who changed this footprint"), branching from a seq, the schematic's History panel and these
operations on it (the engine works for schematics except areas; the page needs a second schematic in its core),
and denser checkpoints for big boards.
