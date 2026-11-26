# B1 results: history (minimum version)

Plan: [plans/parity.md](../../plans/parity.md) (B1). Design: "History" in
[collab-protocol.md](../design/collab-protocol.md). Storage layout and the new setting:
[deploy.md](../deploy.md). Everything below ran on `sentinel` (24 threads, Docker), rbuild checkout
`~/build/KiCadWeb-3aae0330`, with the wasm core of the pinned KiCad commit and the patch series through
0066 (B1 changes no KiCad code), on 2026-11-25.

![The History panel and the bar over a version being restored (WebGPU)](img/b1-restore-confirm.jpg)

## What was built

- **Storage seam** (`server/src/journal.ts`): `JournalStore`, `CheckpointStore`, `VersionNameStore`, with
  a file backend (the M2 `journal.jsonl`, unchanged, plus `journal.idx`, `checkpoints/<seq>.<ext>`,
  `names.json`) and an in-memory one. Each method is one indexed statement on the planned Durable
  Object's SQLite tables (`journal`, `checkpoints`, `names`; the mapping is in the file's header).
- **Sessions read history on demand**: the journal's byte offsets are the only per-group memory
  (8 bytes each); the newest 2048 groups (who changed which items) serve the concurrency rule, resent
  groups and resumes, and anything older is read from the journal.
- **Checkpoints**: a permanent canonical save every `CHECKPOINT_EVERY` (200) groups; any seq rebuilds
  from the nearest one at or below it. Old documents get theirs the first time a rebuild passes there.
- **Authors and summaries** on every group ("Moved 3 footprints, routed 2 tracks, and 1 other edit"),
  "Automatic" for a fill job's group; groups from before B1 show their client's id and a summary derived
  from their journaled ops.
- **History API** for boards and a project's schematic: pages of versions, named versions (add,
  rename, remove; any user, any seq), restore ops.
- **History panel** on the board page: versions newest first, one person's quick changes grouped,
  named versions marked; a click shows that version read-only in place of the live board (only for
  this user) with a bar; from the bar: add or change a name, restore for everyone (inline confirm), back
  to live. A restore is one new group of the restoring user's, so everyone gets it and Ctrl+Z undoes it.
  UI copy reviewed by Gemini 4 Neon (every suggestion applied).

## Measurements (`server/test/history-bench.ts`)

pic_programmer (643 KB board), 6000 op groups written by the server code of the commit before B1
(`af316d0`, fetched by `scripts/history-test.sh`): moves, value edits, track deletes and re-adds from two
named peers. 36.8 MB journal. Both sides open the same data dir (copies), from the snapshot a shutdown
writes, in one Node process with one wasm core; memory is the JS heap the open document holds (after
GC), which is where the old code kept the whole journal.

| | Before (`af316d0`) | After (B1) |
|---|---|---|
| Open | 86.6 ms | 27.4 ms (first open of the old data dir, indexing its journal: 52.7 ms) |
| JS heap held by the open document | 38.2 MB | 0.0 MB (+0.77 MB array buffers: the offset index) |
| Rebuild seq 600 | 699 ms | 42 ms |
| Rebuild seq 1500 | 2,034 ms | 170 ms |
| Rebuild seq 3000 | 3,771 ms | 41 ms |
| Rebuild seq 4500 | 5,264 ms | 145 ms |
| Rebuild seq 5400 | 6,359 ms | 40 ms |
| Rebuild seq 5999 | 6,925 ms | 246 ms |
| A seq one past a checkpoint | | 44 ms |

Rebuilds after B1 are at most 199 groups from a checkpoint (so they no longer grow with the history);
the first rebuild of an old document past each checkpoint seq keeps that checkpoint (825–2,096 ms once,
then the times above). 30 checkpoints, 18.6 MB (about half the journal's size for this board). A page of
50 versions: 0.3 ms. Computing a restore 3 groups back (96 ops): 419 ms.

## Tests

- **Store level** (`scripts/history-test.sh bench`, 25/25): the upgrade (the old code's data dir opens
  at its seq with the same board, `journal.idx` built), every sampled rebuild byte-identical to the old
  code's, **checkpoint rebuild == replay from the base at 202 seqs** (every 53rd, each checkpoint and its
  neighbours: byte-identical canonical saves), a checkpoint at every multiple of 200 (backfilled and live),
  **paging** (129 pages of 50: seq 6437..1 once each, newest first, `next` right), authors on new groups
  and clientIds on old ones, summaries, **named versions** (add, rename, remove, refused past the
  document's seq) **surviving a restart**, a restore as one client group (client == server, every
  top-level item as at the version), the document after a restart, and a torn last journal line cut on open.
- **Browser** (`scripts/history-test.sh cairo webgpu`, two headless Chromium pages each, 19/19 on both;
  the run fails if a page falls back from WebGPU): the panel (authors, summaries, grouping, the upload last,
  local 12-hour times with the zone); **preview isolation**: the canvas shows the version byte for byte
  while Bob makes two edits, Alice's live board takes them, her own held edit stays pending, Bob's page sees
  only his own groups, and Ctrl+Z, Delete and R do nothing; UTC one tap away; naming from the bar reaches
  Bob's page; Esc back to live, then Alice's held edit reaches everyone; **restore** from the bar with
  the inline confirm: one new group, both pages and the server converge, the board holds the version's
  items; **one Ctrl+Z undoes it** and both converge on the board from before; the bar fits a phone screen.
  The restored board differs from the version's file only in item order and, in rotated footprints, in
  rectangle corner order (ISSUES.md, "Protobuf round trip"); the test normalizes both and says so.
- **Schematic** (same run, with KiCad's complex_hierarchy): the schematic history API lists the
  project page's edits with author and summary ("Edited 1 symbol"), names a version, and a restore
  through the page's session (one group, "Restored version 1 (Value A)") brings every sheet file back to
  that version; one undo takes it back.
- **Regressions**, same checkout: `collab-test.sh` on Cairo and WebGPU (green, kicad-cli re-save of the
  final board identical), `project-test.sh` (20/20 on Cairo and on WebGPU), the image build and
  `deploy-test.sh` (passed). The first project run failed at phone width: the History panel took room in
  the right dock while the project page showed only the schematic; it is now hidden there with the other
  board panels.

Screenshots (from `build/history/<renderer>/` on the build host): the panel
([b1-panel.jpg](img/b1-panel.jpg)), the bar while viewing a named version
([b1-preview-bar.jpg](img/b1-preview-bar.jpg)), the restore confirm (top of this page).

## Findings

- Restoring op by op is wrong for boards: KiCad's commit gives tracks the net of the pads they end up on
  (`CN_CONNECTIVITY_ALGO::propagateConnections` in `RecalculateRatsnest`), so restoring a footprint and a
  track in separate commits can leave the track on a net it never had at that version (seen on the bench:
  GND instead of `Net-(D2-A)`). The client applies the restore ops in one commit, which ends in the
  version's geometry; the server checks they apply as one.
- Item states of two separately loaded copies cannot be compared to tell "unchanged": KiCad gives a few
  footprint sub-items without a stored UUID a new one on every load (seen as a different UUID inside a
  footprint's protobuf). Restore therefore only looks at items the journal says changed since the version,
  and the tests compare saved files.
- The page's copy of the project file (`.kicad_pro`) goes to the Worker with the live board (a
  transferred `ArrayBuffer`, detached afterwards): loading a version needs a copy of its own.

## Left (plans/parity.md B1)

The schematic's History panel (the API and the session's restore work; the project page needs a second
schematic in its core and its sheet navigation on it), per-item history, and branching from a seq. The visual
diff, restoring an area or a selection, revert and replay followed in B1b ([b1b-results.md](b1b-results.md)).
