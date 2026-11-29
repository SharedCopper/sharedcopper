# Core size: no wx GUI, no foreign importers in the core everyone loads

## Goal

Make the wasm core every browser downloads smaller. User, 2026-11-28 (comments in another thread):

1. On the wxWidgets GUI code in the core (then measured 2.35 MB, "which a web interface shouldn't
   need"): **"cut it"**.
2. On other tools' board importers (Altium, PADS, Allegro, and others, about 2.5 MB): **"I want both
   options eventually - converting on browser or on server. user choice."**

## Decisions already made (don't re-ask)

- Order: this plan, then 1 (wx GUI), then 2 (importers), each merged to `master` on its own.
- Importers: a lazy-loaded module for in-browser conversion, plus server-side conversion, the user
  picks which. The core everyone loads no longer carries the importers.
- KiCad's own importers, compared with the pinned `kicad-cli pcb import`.
- If part of wx GUI can't be unlinked without large KiCad patches: remove what can be, record exactly
  what remains and why.
- Fixtures: KiCad's own test data (in the fetched source, `build/src/kicad/qa/data`); no third-party
  files of unclear license committed.
- Push and deploy without asking (repo `CLAUDE.md`). CI is billed (private repo): one push per
  finished increment; dependency-build changes all in one push.

## Environment

As `plans/prototype.md`. Worktree `.claude/worktrees/agent-a27aaa44165c2d5b9` (branch
`worktree-agent-a27aaa44165c2d5b9`), own sentinel checkout `~/build/KiCadWeb-6d3d6c0a`, detached runs
through `~/build/core-size-run.sh <name> "<command>"` (status `~/build/core-size-status/<name>`, holds
rbuild's lock for this checkout). The full gate also takes the M11 thread's `~/build/.m10-run.lock`
(both gates build `sharedcopper:m10` and use port 19083).

## Measured baseline

(pending: `scripts/wasm/size-report.sh` on `912620a`)

## Steps

1. [ ] Baseline size report of `origin/master`
2. [ ] wx GUI: find what keeps it linked, cut it
3. [ ] wx GUI: gate, merge, CI
4. [ ] Importers: out of the core, `kicad-web-import` module, harness `pcb import`, comparison suite
5. [ ] Importers: upload/convert flow (browser or server, user's choice), browser test
6. [ ] Importers: copy review, docs, gate, merge, CI

## Findings

(none yet)

## Where to resume

Baseline build running on sentinel (`~/build/core-size-status/base-wasm`).
