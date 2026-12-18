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
  `auto`, min 44 px). Phone rules (≤ 640 px) unchanged.

## Findings

- Overlap reproduced locally (headless Chromium on the built app, the test's toolbar state): before, controls
  overlapped at 1200, 1280, 1460 and 1520 px (`presence-pill / tool-select`); after, none from 700 to 1920 px.
- sentinel's SSH timed out from Quasar on 2026-12-18 (ping answered, port 22 didn't), so `rbuild` couldn't run.

## Progress

- [x] Claim both ISSUES entries (e465605)
- [x] Banner to the bottom
- [x] Toolbar fit
- [ ] `scripts/feedback-test.sh` passes in full on sentinel
- [ ] `scripts/mcad/panel-test.sh` passes 26/26 on sentinel
- [ ] Other header/toolbar browser tests: `guide`, `proposals-panel`, `themes`, `layout` (phone checks)
- [ ] ISSUES entries removed with the fix commits' hashes
