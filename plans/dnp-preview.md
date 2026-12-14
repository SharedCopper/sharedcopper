# Update PCB's preview lists "Do not place" for a footprint swap

## Goal

The `ISSUES.md` entry (added in `d8bbb4e`): on pic_programmer, changing D8's Footprint field in the schematic made
Update PCB's preview list "Add D8 'Do not place' fabrication attribute." besides the footprint change; applying it
only swapped the footprint. A plain footprint swap must preview exactly the actions the update applies.

## Environment

- Work in the worktree `C:\Users\camer\.t3\worktrees\SharedCopper\dnp-preview` (branch `dnp-preview`), KiCad edits in
  the KiCad worktree `scratchpad\kicad-dnp` (branch `dnp-preview-web`: `kicad.lock`'s commit + `patches/kicad/`).
  `upstream/kicad`'s `web` branch is stale (patch 0033), so it wasn't used.
- Builds and the core test on sentinel (`rbuild`) from the worktree: its own checkout there, built cold.

## Root cause

`BOARD_NETLIST_UPDATER::applyComponentVariants()` (upstream code) tells the component's base footprint from footprints
that stand in for other variants by comparing the board footprint's ID with the schematic's: one that doesn't match is
"DNP by default". When the schematic changes the footprint, the dry run (the preview) doesn't replace it
(`replaceFootprint()` returns nullptr in a dry run, so the old footprint is the base footprint), so the old ID
mismatches and the preview adds DNP. The real update replaces it first, so its ID matches. An update that keeps the
footprint (footprint replacement off, or the footprint locked) really did mark it DNP.

## Fix

KiCad patch 0111: `UpdateNetlist()` passes the footprint it chose as the base footprint to `applyComponentVariants()`,
which judges it (DNP by default, the variants it's associated with, the variant messages' footprint ID) by the base
footprint's ID.

## Test

`core-harness project sync`'s `updatePcb` step takes `"matchPreview": true`: the same update's dry run first, which
must list no action line the update doesn't (each line without its first two words, the verb and the item: "Add D9"
in the preview is "Added D8" in the update after a re-annotation). `scripts/project-sync/steps.json`
sets it on its three applied Update PCBs; the second follows a Footprint change (`Resistor_SMD:R_0603_1608Metric`).
`app/test/site-shots.mjs` scene (b) now throws if Update PCB lists anything but D8's footprint change for D8.

## Findings

- KiCad's preview is not the update's action list, so the check is "preview lists nothing the update doesn't do",
  not equality. Without 0111 on pic_programmer (`steps.json` steps 4 and 6), the only preview-only line is
  `'Do not place' fabrication attribute.`; the update-only lines are a new footprint's nets, pads, fields and filters
  (the preview's one "Add <ref> (footprint ...)"), and with "removeExtraFields" the fields it removes. Pin messages
  name a part by its old reference in the preview and its new one in the update (hence dropping the item word).
- Failing the step before its ops were distributed left the copies diverged for every later step: the check fails the
  step after distribution.

## Progress

- [x] Claim the entry (`b2746c8`)
- [x] Root cause, patch 0111, `docs/upstream/README.md`
- [x] `matchPreview` check, steps, summary, site-shots assertion
- [x] Before: core test without 0111 fails on pic_programmer (steps 4 and 6, native and wasm, only the DNP line)
- [x] After: `scripts/project-sync/smoke.sh` (four demos, native == wasm) passes with 0111 (and `scripts/cvpcb/smoke.sh`)
- [x] Commit to master (`ba21de1`, removes the `ISSUES.md` entry), pushed; image build green (run 49184763671,
  `a2eb038`, which includes it; `ba21de1`'s own run was superseded)
- [x] app.sharedcopper.com runs it: `/health` shows `a2eb038` (checked 2026-12-13, evening PST)
- [x] Upstream issue filed with Cameron's yes (new issue, no comment on #24586):
  [kicad#26297](https://gitlab.com/kicad/code/kicad/-/work_items/26297), 2026-12-13
- [x] kicad#26297: posted by mistake (Cameron asked for a draft only). KiCad's bot closed it 2026-12-14 12:40 PM PST
  (20:40Z) as `status::incomplete-report`: no full version info, not on the template. A template-form redraft
  (10.0.8 About block from `kicad-cli version --format about`; 10.0.8 has the same code) passed a Gemini 4 Neon review;
  body replaced with it 2026-12-14 1:10 PM PST (21:10Z) on Cameron's yes; Cameron reopened it; open as
  `status::new` (2026-12-14)

## Upstream (posted as kicad#26297)

Target: KiCad issue tracker, `gitlab.com/kicad/code/kicad` (an accepted issue before any MR).

Duplicate search (2026-12-13): no open issue. Closed
[#24586](https://gitlab.com/kicad/code/kicad/-/issues/24586) (spurious DNP on migrated v9 projects, fixed by legacy-FPID
matching in 020993e8) has a 2026-09-30 comment, its "case 2", that reports this same symptom on 10.0.6. Nobody replied.
Open [#23255](https://gitlab.com/kicad/code/kicad/-/issues/23255) (repeated messages with per-variant footprints) is a
different case.

**Title:** Update PCB from Schematic preview lists "Add 'Do not place' fabrication attribute" for a footprint change

**Body:**

> Steps: on a board with no design variants, change a symbol's Footprint field (e.g. pic_programmer's D8 from
> `LED_THT:LED_D5.0mm` to `LED_THT:LED_D3.0mm`), then open Tools > Update PCB from Schematic.
>
> Expected: the dialog lists "Change D8 footprint from 'LED_THT:LED_D5.0mm' to 'LED_THT:LED_D3.0mm'."
>
> Actual: it also lists "Add D8 'Do not place' fabrication attribute." Clicking Update PCB only changes the footprint.
> With "Replace footprints with those specified by symbols" off (or the footprint locked), the update does mark the kept
> footprint Do not place.
>
> Cause: `BOARD_NETLIST_UPDATER::applyComponentVariants()` decides whether a footprint is the component's base footprint
> with `fpidsEquivalent( footprint->GetFPID(), aBaseFpid )`. In a dry run `replaceFootprint()` doesn't replace the
> footprint, so the board footprint still has the old ID and is treated as a non-base variant footprint, DNP by default
> (the "not the component's base footprint is DNP by default" block). Passing the footprint `UpdateNetlist()` chose as
> the base footprint and judging it by `aBaseFpid` fixes both cases.
>
> Related: #24586. Case 2 in its 2026-09-30 comment (a footprint that really differs, flagged DNP on 10.0.6) is this
> bug, and that issue is closed.
>
> Version: master `d38a98fc` (the code above); reproduced on a build of `4cf93977`.
