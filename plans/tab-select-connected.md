# Tab: select connected tracks a layer at a time (Altium's Tab)

## Goal

User, 2026-12-13: "in Altium, when you have a trace/via selected, hitting tab selects all connected traces on the
layer (vias that go all the way though basically skip straight to the second tab), and a second tab selects across
layers and vias." SharedCopper's board editor gets the same Tab.

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\SharedCopper\tab-select` (branch `tab-select`), KiCad worktree inside it at
  `upstream/kicad` (branch `tab-select-web`: the full `patches/kicad/` series on `kicad.lock`'s commit, plus ours).
- Builds and tests on sentinel through `rbuild` (checkout `~/build/SharedCopper-314d7043`).

## Decisions

- On KiCad's own walk (`PCB_SELECTION_TOOL::selectAllConnectedTracks()`), not a TS reimplementation: KiCad patch
  0112 gives it the copper layers it keeps to (default every layer: unchanged for KiCad's callers) and adds
  `ExpandConnectionByLayer()`.
- First Tab: tracks and arcs connected to the selection on the selection's own copper layers, up to pads (KiCad's
  `STOP_AT_PAD`); the walk passes through a via on those layers and takes the via only if it reaches no other layer.
  Second Tab (first adds nothing): the same across every layer, vias included. The selection's layers are its items'
  copper layers, so a through via (every layer) goes straight to the second step, as the user described Altium.
- Both steps stop at pads (KiCad's U also stops at pads on its middle step). A third Tab adds nothing.
- The page takes Tab only with the Select tool, a non-empty selection and nothing focused (`document.body`), so Tab
  still moves the focus between the page's controls (keyboard access).
- Not added: KiCad's own U (Select/Expand Connection); nobody asked.

## Steps

1. [x] KiCad patch 0112 (`selection: expand a selection along its copper a layer at a time`).
2. [x] Core `SelectionExpandConnection()` (`sharedcopper.select.v1.ExpandConnection`), Embind, worker, protocol, script
   op `expandConnection`; page: `tool.expandConnection()`, the Tab key in `app/src/collab/ui.ts`.
3. [x] Docs: `docs/guide/shortcuts.md`, `docs/guide/board-editor.md`, upstream list.
4. [x] Tests written: selection smoke (planner checks the answers from the items' layers, classes and nets; native ==
   wasm), e2e S18 (Tab on the S17 track; a focused control keeps Tab).
5. [ ] Build on sentinel (core image stage + CLI harness, native harness); selection smoke; selection e2e (Cairo,
   WebGPU). ← current
6. [ ] Gemini review of the guide lines; merge to master (renumber the patch past whatever master has), push.

## Findings

- The XB2 head test copy (`.cache/testboards/esp-xb2-head`) has no tracks (0 segments, 3 vias): the first smoke found
  no track to Tab from ("FAIL Tab: no track whose first and second Tab both add tracks"). The Tab plan runs on
  vme-wren (`selection-plan.mjs --tab`, a third smoke run).
- The first via the planner took on vme-wren had tracks on one layer only ("FAIL Tab: a through via's first Tab
  kept to Top Layer"): not a bug; the planner now looks for a via with tracks on two layers or more.
- Sentinel run 1 (2026-12-13 11:39 PM PST – 2026-12-14 12:44 AM PST (07:39–08:44Z)): core image stage 42 min, native
  harness 13 min; flows and grid native == wasm; track Tab on vme-wren passed (layer, then vias, then nothing).

## Progress

- 2026-12-13: patch, core, page, docs, tests written; typecheck passes.

## Things not to do

- Don't intercept Tab when a control has the focus.
