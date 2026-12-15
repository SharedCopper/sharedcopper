# Placement P1: Alice's board after one undo differs from everyone's

## Goal

Fix the `ISSUES.md` entry (claimed in `9cfc422`): `scripts/placement-test.sh` P1 on vme-wren, Align to Top then one
undo leaves Alice's board different from Bob's and the server's. Then, if time allows, `project-sync-oracle` and
exchange X2 (one commit each, only if unclaimed).

## Environment

- Worktree `fix-placement-p1`; KiCad branch `p1-web` in `upstream/kicad` (pin + series + the fix).
- sentinel tree `SharedCopper-6ad93ab2` (rbuild). Disk was 99% full on 2026-12-14; cleaned to 87% (idle trees,
  Docker build cache). Permanent fix: thread "Keep sentinel's disk from filling up".

## Root cause (found)

Diffing the dumped boards (`build/placement/e2e/vme-wren/diverged-P1*-{Alice,Bob}.kicad_pcb` in the failing trees):
the only difference is five vias' `(zone_layer_connections ...)`, e.g. Alice `"In5.Cu"` vs Bob none, and Alice none vs
Bob `"In1.Cu" "In3.Cu" "In8.Cu" "In10.Cu"`.

Align to Top moves footprints, the session refills stale zones (`RefillStale`, since `a8344e6`), and
`ZONE_FILLER::Fill()` recomputes **every** via's and pad's zone layer overrides (conditional flashing) without telling
its commit. So the op group carries the zones but not the vias: Bob and the server keep the old flashing, and undo (the
group's inverse) can't restore Alice's. Not one of the related entries (protobuf UUID per load; track order).

## Fix

Two KiCad patches (numbers to recheck at commit: M11a has an unmerged 0117):

- **0117** `PCB_VIA::operator=` and `PAD::operator=` copy the zone layer overrides. Found when the first build of the
  filler patch still diverged: a modify op is applied with `CopyFrom()` (operator=), which dropped the via's
  overrides; the copy constructor copied them only for vias; `std::swap` (undo's `swapData`) uses operator= too.
- **0118** With a commit, the filler snapshots each
via's and pad's overrides before the recompute and `Modify()`s the vias and footprints whose zone connection changed
(flashed layers, and FORCE_NO on conditionally flashed layers; the rest is noise a load and a fill set differently),
with the old overrides in place when the commit copies them. Upstream candidate (pcbnew's undo of a fill has the same
gap).

Regression: `core-harness/test/zones-smoke.mjs` step 9: a via set to keep only connected layers, a zone of its net
drawn around it; the fill's group must carry the via, copies converge, the inverse restores the board.

## Progress

- [x] Claim the entry
- [x] Root cause
- [x] KiCad patch + regression step (written)
- [x] Build on sentinel
- [x] zones smoke fails without the patches (a core of patches up to 0116), passes with them
- [x] `m10-all.sh` (2026-12-14, tree `6ad93ab2`): placement P1-P10, exchange, collab (Cairo, WebGPU),
  zones-smoke, project-sync-oracle pass. Failures not from this work: `image` (sentinel's ghcr login, ISSUES.md),
  `selection` S3/S17 (M11 a's tree, without these patches, fails the same two), `board-setup` B10 on WebGPU
  once (green on the rerun)
- [x] Commits `6b56dc0` (P1, patches 0117-0118), `b3c23fa` (X2), `4fd6dae` (oracle) on master; CI run
  49468184224 green
- [x] exchange X2: a stale check (the group also carries the automatic zone refill since `a8344e6`)
- [x] project-sync-oracle: KiCad's extra dnp on a kept footprint the schematic swaps is reported as known (0111)

## Findings / gotchas

- `zone_layer_connections` is written from `ZLO_FORCE_FLASHED` only; the parser sets `ZLO_FORCE_NO_ZONE_CONNECTION` on
  every copper layer of an item with the token, the filler sets it only on conditionally flashed ones. Comparing the
  raw override arrays would log nearly every via on a first fill.
- Connectivity (`connectivity_algo.cpp`) reads `ZLO_FORCE_NO_ZONE_CONNECTION` on conditionally flashed layers, so that
  value matters, not only the flashed layers.
