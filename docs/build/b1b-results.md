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
  ([history-b1b.md](../../plans/history-b1b.md), open question 1): done in B1c, below.

## Left

Per-item history ("who changed this footprint"), branching from a seq, the schematic's History panel and these
operations on it (the engine works for schematics except areas; the page needs a second schematic in its core).

## B1c: cost-based checkpoints

Ordered by the user 2026-11-26 (step 1 of 3); B1b's open question 1. Plan: B1 in
[parity.md](../../plans/parity.md). Everything below ran on `sentinel` (24 threads, Docker), rbuild checkout
`~/build/KiCadWeb-bcbc3f44`, with the wasm core of master `1fb08af` (B1c changes no KiCad or core code), on
2026-11-27 (Pacific).

### What was built

- **Costs**: every group's apply time (ms) is measured when the server accepts it, and for a group from
  before B1c the first time a replay applies it, and kept with the journal: `JournalStore.cost`, `setCost`,
  `costOf` (`server/src/journal.ts`; on disk `journal.cost`, 4 bytes a group, NaN until measured; in the DO
  SQLite design an `apply_ms` column on `journal`, `costOf` one `SELECT TOTAL(apply_ms), COUNT(*) -
  COUNT(apply_ms)`).
- **The rule** (`DocSession.checkpointRule`): a checkpoint as soon as the groups since the last one cost
  `CHECKPOINT_REPLAY_MS` (default 1000; `0` turns it off) and at most `CHECKPOINT_EVERY` (200) groups after
  it. It runs after every accepted group and in every replay, so a rebuild through an old range keeps that
  range's checkpoints (and measures its costs) the first time. A live checkpoint is also where the document
  opens from next, so no snapshot save follows it.
- **Disk**: checkpoints are written gzipped (`<seq>.kicad_pcb.gz`, level 1); plain ones from before still load.
- **Plans** use the measured costs and the measured load and save times to pick how they get a version or a
  copy of now: walk the rebuilt version forward, rebuild from the nearest save, or save and load, whichever is
  cheapest (B1b used fixed 200- and 50-group rules).
- Existing data dirs open unchanged: `journal.cost` is made (unmeasured) on first open; tested with a data dir
  shaped as B1b leaves it (no costs, a plain checkpoint at 200).

### Measurements

vme-wren (70.6 MB board, 1508 footprints) after 300 edits from two peers (`history-ops.ts`), ms. Before is
master `1fb08af`'s server code, after is B1c's; run back to back on the same host, alternating, two rounds each
(`build/paired.sh` there; load average 5–6 from other jobs). Cold: no version kept from an earlier plan.

| vme-wren, 300 groups | Before (2 runs) | After (2 runs) |
|---|---|---|
| Compare with live, 10 back | 2,850 / 2,981 | 2,126 / 1,967 |
| Area restore (a quarter), 10 back | 4,692 / 4,726 | 3,592 / 3,503 |
| Compare with live, 150 back | 4,171 / 4,013 | 2,584 / 2,214 |
| Area restore, 150 back (cold) | 8,448 / 8,578 | 6,351 / 5,699 |
| Area restore, 150 back (the same version again) | 4,412 / 4,405 | 3,888 / 3,602 |
| Whole restore, 150 back | 8,668 / 8,917 | 6,461 / 5,969 |
| Revert, 10 back | 4,879 / 4,796 | 3,745 / 3,401 |
| Replay of 3 versions | 4,885 / 4,780 | 3,510 / 3,476 |
| Open, from the snapshot | | 1,583 / 1,565 |
| Open after a crash (no snapshot: newest checkpoint + journal) | 4,709 / 5,033 | 2,542 / 2,566 |
| Accepting the 300 groups (no snapshots in the test) | 18,810 / 18,811 | 27,247 / 27,305 |

Where the time goes now (area restore 150 back): the version rebuilt 2.0–2.3 s (the checkpoint loaded, ~1.4 s,
then at most ~1 s of groups), the copy of now 2.0–2.3 s (a rebuild from the newest checkpoint instead of a save
and load, 2.8 s), the result board's save 1.4 s (the page needs it). A plan's floor on this board is one load and
one save. The before numbers for "open after a crash" are B1c's code with the cost rule off on the B1b-shaped
data dir (a plain checkpoint at 200 only), which opens the way B1b did.

- **Rebuild bound**: `save(seq)` (rebuild plus the save) at 29–31 seqs per run: 2.9–3.2 s at a checkpoint, at
  most 3.8–4.2 s one group before the next (the slowest of all), so replaying up to the next checkpoint adds at
  most ~1.1 s to loading one. Before, a rebuild replayed up to 199 groups at ~21 ms (~4.2 s).
- **Placement**: 5–6 checkpoints in 300 groups, one every 49–58 groups (54, 103, 154, 206, 251, 298 in one run),
  each at the first group where the costs since the last reached 1 s. Groups cost 19–20 ms (median) when
  accepted; replaying them right after a load is a little slower, which is the ~1.1 s above.
- **The live cost**: a group that keeps a checkpoint takes 1.8 s to sequence on vme-wren (the save, 1.4 s, and
  its gzip, 0.4 s) against a 21 ms median, once every ~50 groups; that is the 8.4 s above. In the server, such a
  checkpoint stands in for the start-up snapshot, which `SNAPSHOT_EVERY` (50) already saved about as often, so
  the extra on a live board is mostly the gzip.
- **Disk**: 23.15 MB a checkpoint gzipped (70.63 MB plain, 3.05×), one every ~50 edits: ~0.47 MB a vme-wren edit,
  against 0.35 MB with B1b's plain checkpoint every 200; the journal is 26 KB an edit. pic_programmer (6438
  groups): 30 checkpoints, all at multiples of 200 (its groups cost ~1 ms), 4.53 MB against 18.56 MB plain. Gzip
  levels on the 70.6 MB save (Node 24): level 1 0.41 s, 3.05×; level 6 0.91 s, 3.36×; unzip 0.11–0.14 s.
  Level 1, because the save is made while the group's sender waits. zstd (level 1: 0.11 s, 3.46×) is
  better on both, but Node 24 still marks `zlib.zstdCompressSync` experimental. No retention option: every
  checkpoint is kept, and `CHECKPOINT_REPLAY_MS` trades disk for rebuild time (2000 about halves the checkpoints).
- **The upgrade**: on the B1b-shaped data dir, the first rebuild 150 groups past the checkpoint took 9.0–9.4 s
  (it replays them from 200 and keeps two checkpoints, each a save), then 3.4–3.8 s.
- **pic_programmer** (6000 groups, `history-bench.ts` and `history-ops.ts`): unchanged within the host's noise:
  open 24.6 ms (25.7), rebuilds 39–269 ms (38–226), plans 108–303 ms (92–269); the first rebuild through an
  old range (keeping its checkpoints, now gzipped, and measuring costs) 0.8–2.2 s once (0.7–1.8 s).

### Tests

- **Store level** (`scripts/history-test.sh bench ops`): bench 26/26, now checking the rule (checkpoints at most
  200 apart, closer only by cost) and one cost per group; ops 39/39, with B1c's 14 checks on vme-wren: a cost
  measured for every group; checkpoints placed by cost, each at the first group past 1 s, at most 200 apart;
  gzip files; **rebuild == replay from the base, byte for byte, at 29–31 seqs** (each checkpoint and its
  neighbours, every 25th, the newest); the costs survive a restart and the rule counts across it (a checkpoint
  after the restart from costs before it); opening from the snapshot and without one; the B1b-shaped data dir
  upgraded (costs made unmeasured, a rebuild measures the groups it replays and keeps checkpoints by cost there,
  its result equals the new data dir's, the plain checkpoint loads).
- **Browser** (`scripts/history-test.sh cairo webgpu`): 40/40 on both.
- **Regressions**, same checkout: `collab-test.sh` on Cairo and WebGPU (green, kicad-cli re-save of the final
  board identical), `project-test.sh` (20/20 on Cairo and on WebGPU). `cd server && bun run typecheck` passes.

### Findings

- vme-wren's canonical save is 70.6 MB (its zone fills), not the ~3 MB the plan estimated: a checkpoint there is
  23 MB even gzipped.
- A rebuild's first group after a load costs more than its accepted cost, so a checkpoint at 1 s of measured
  cost bounds the replay at ~1.1 s, not 1.0 s.
