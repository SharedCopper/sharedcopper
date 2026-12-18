# The pick banner over the header; the board toolbar's overlapping controls

## Goal

Fix the two UI bugs logged in `ISSUES.md` (12b0068) so `scripts/feedback-test.sh` and `scripts/mcad/panel-test.sh`
pass in full. Branch `fix-ui-overlaps` (worktree `SharedCopper.worktrees/fix-ui-overlaps`), pushed to `master`.

## Decisions

- The pick banner docks at the bottom center (`feedback.css`), not the top: the header and the board toolbar are the
  rows people point at most. It covered the top nav twice (a longer banner in F2, then the header overhaul f14ec74's
  Organizations menu pushed the Guide link under it). Nothing in the app is fixed to the bottom of the window.
- The board toolbar fits its controls by measuring them (`app/src/toolbar-fit.ts`), replacing the 1440 px and
  1180 px breakpoints: which controls show (presence pill, MCAD, Proposals, Share from 5610b03, crumbs, view switch)
  decides what fits. Steps: right-hand labels go, then the tools' labels, then the toolbar wraps (its grid row is
  `auto`, min 44 px). The board's name keeps 90 px: labels go first.
- On a phone (<= 640 px) the right-hand buttons wrap onto a second row (feedback, help and settings ran off the
  screen before), and the dock holds its 240 px so a proposal's card still shows whole; the inspector gives way.

## Findings

- Overlap reproduced locally (headless Chromium on the built app, the test's toolbar state): before, controls
  overlapped at 1200, 1280, 1460 and 1520 px (`presence-pill / tool-select`); after, none from 700 to 1920 px.
- sentinel was down until 2026-12-18 1:11 PM PST (21:11Z). The shared tree `SharedCopper-432d498c` had never been
  built: seeded with `.cache/testboards` and `build/src/kicad` from `SharedCopper-66afff95`, then
  `scripts/fetch-kicad.sh` and `scripts/core-image.sh` (about 10 minutes; the ghcr login didn't get in the way).
- The proposals panel's phone check caught the dock squeezed to 184 px by the toolbar's extra row.

## Progress

- [x] Claim both ISSUES entries (e465605)
- [x] Banner to the bottom
- [x] Toolbar fit, with the phone row and the dock's height
- [x] Browser tests on the final code: feedback 11/11, MCAD panel 26/26, and 19 others that use the header, the board
      toolbar or a phone-width board page. `history` fails as it does on master: its logged B1b revert check, and a
      page crash on WebGPU (logged in `ISSUES.md`).
- [x] ISSUES entries removed, pushed to `master`
