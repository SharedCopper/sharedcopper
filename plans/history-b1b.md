# B1b: selective restore, revert, replay, visual diff, DRC after

Part of [parity.md](parity.md) B1. Approved by the user 2026-11-25 ("build them all!").
Branch `worktree-agent-a110dbe7b3d2de8f8`, sentinel checkout `~/build/KiCadWeb-f940143d` (build/ seeded
from B1's `…-3aae0330`; the wasm core built cold there, since this increment adds core code).

## Goal

1. Restore an area (box) or a selection to version N: only those items go back; bbox at N or now
   intersecting the area; items only at N recreated, items created since inside the area deleted. One
   group, one Ctrl+Z.
2. Revert one version k: the items k touched go back to their state before k; items changed since are
   flagged and skipped (reported). One group.
3. Replay chosen versions (cherry-pick): their item states onto the live board; conflicts (an unselected
   version between them, or the live board since, touched the item) reported, each skipped or taken.
   One group.
4. Visual diff before every confirm (canvas: KiCad's diff colours, removed items as ghosts; counts in the
   panel), and "Compare with live" from any version.
5. DRC after each operation: the server DRC job, then what the operation left (dangling tracks,
   unconnected, net changes) as markers and a summary in the panel.

## Decisions (Claude, 2026-11-25)

- **One engine on the server** (`DocSession.plan`, `server/src/session.ts`): candidate items from the
  journal, item states at the needed seqs from one rebuild walked forward, filters (area, kiids), the
  ops, the diff against live, conflicts, then the ops applied to a scratch copy in one commit (captured:
  KiCad's net propagation shows up as net changes). B1's `restoreOps` is the engine's whole-board restore.
- "Unchanged" is KiCad's s-expression fingerprint of the item (`collabFingerprint`), not the protobuf state:
  separately loaded copies give some footprint sub-items new UUIDs (B1 finding).
- Revert rule: the live undo table's "skipped if" cases, plus any item whose state now differs from its
  state right after k (a later version changed it): skipped and reported with the newest version that
  touched it. Stricter than live undo (which writes the undone properties over a later edit): an old
  version must not overwrite newer work silently.
- Replay rule, per item: the target is its state after the newest selected version that touched it.
  Conflict when the live item differs from its state just before the oldest selected version that
  touched it (the live board changed it since, e.g. a restore), or an unselected version between the
  selected ones touched it. Conflicts are skipped unless the user takes them (`take`).
- Area test: KiCad's `GetBoundingBox()` (the core's `itemInfo`) at N or now intersects the box.
- Canvas diff: KiCad's own diff renderer (`KICAD_DIFF::RenderSceneToOverlay`, `DIFF_COLOR_THEME`: green
  added, red removed, amber changed, magenta conflict) on a `VIEW_OVERLAY` of the viewer
  (`ViewerShowDiff`, core). The canvas shows the board *after* (the plan's result, or the live board for
  Compare with live); items only in the board before are drawn as ghosts (their KiCad shapes).
- The plan's result board is kept by the server for a few minutes (`GET .../history/plans/<id>/board`), so
  the page shows exactly what the group will make.
- Source of the group: `{doc, seq, what}` with `what` = "Restore", "Restore area", "Restore selection",
  "Revert", "Replay" (+ `seqs` for replay); the history lists it by that.
- DRC after: the page asks for the existing DRC job once its group is sequenced; markers whose items the
  operation touched, or that lie inside what it touched (boxes before and after), are the operation's.

- Copy: Gemini 4 Neon's review (2026-11-25), all 12 suggestions applied as the coordinator relayed them
  ("Keep live" | "Apply replay", "Revert this version's changes…", "Preview replay (n)", "Compare with
  live", OS-aware undo key, net changes apart from DRC findings, ...). The canvas menu items stay
  "Restore Area to Version…" / "Restore Selection to Version…".

## Steps

1. [x] Claim (pushed `42491dd`).
2. [x] Server engine + API (`POST .../history/plan`, plan board cache), summaries.
3. [x] Core: `ViewerShowDiff` (viewer.cpp), Embind, Worker request; built on sentinel (cold 404 s).
4. [x] Client: plan/apply flow, bar + panel (row menu, replay multi-select, conflicts chips, counts),
   box-select context menu, Compare with live, DRC report.
5. [x] Store-level test `history-test.sh ops` (25/25) + browser tests (Cairo, WebGPU: 40/40 each); regressions
   (collab, project, deploy).
6. [x] Copy review applied. [x] Results doc, parity.md. [x] Merged tree re-verified (all suites green). [x] Pushed; CI green (run 45727497555 on 4f04142).

## Findings

- A footprint restored through an op can differ from the version's file in rectangle corner order (ISSUES.md,
  "Protobuf round trip"): its fingerprint then differs from the version's, so tests compare a restored
  footprint's place (position, orientation, side, box, value), not its fingerprint. Seen on pic_programmer:
  `area restore applied` failed on the fingerprint with F's place identical.
- vme-wren is slow to rebuild: ~21 ms a group to replay and ~1.5 s to load or save (wasm, sentinel), so a plan
  150 groups back takes 4–9 s (6000-group pic_programmer: 0.1–0.3 s). The rebuild dominates; denser
  checkpoints for big boards (by replay time, not group count) would bound it. Not done: it changes B1's
  storage policy; see Open questions.
- kicad-cli's DRC report lists unconnected items apart from violations: the job now passes them on
  (`unconnectedItems`); footprint-library checks are never an operation's (they are about the library set).

## Open questions

1. Checkpoints for big boards: keep one when the groups since the last took more than ~1 s to replay, as
   well as every 200? Bounds vme-wren's rebuild to ~2.5 s; costs disk (~3 MB a checkpoint there).
   Recommendation: yes, as its own increment. — Answered: the user ordered it 2026-11-26; done as B1c
   (results: [b1b-results.md](../docs/build/b1b-results.md), "B1c"; a vme-wren checkpoint is 23 MB gzipped,
   not ~3 MB).
