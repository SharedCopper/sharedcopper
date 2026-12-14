# Outstanding plan items: sweep (2026-12-12)

## Goal

Work through every open item across `plans/` (user, 2026-12-12: "let's work through the plans. start extra threads if
needed"). This file tracks the sweep; each item's detail stays in its own plan.

## Decisions already made (don't re-ask)

- Quota values, terms content and alias flow: decided in their own plans.
- Neon reviews run after the Antigravity quota resets, 2026-12-12 1:51 PM PST (21:51Z): one scheduled thread
  does all of them (below).

## Buckets

### A. Push chain (done)

Local `master` = `origin/master` + usage quotas (2), org alias requests, terms, plan commits, the terms migration
regenerated (`2d7f2be`), the oauth-test fix (`e76d5e1`). Rebased 2026-12-12 (backup ref
`backup/master-pre-rebase-2026-12-12`; delete once pushed). Checks on sentinel: server and app typecheck, app unit
22/22, server accounts 20, repos 7, routes 25, quotas 9, terms 5, oauth 3, jobs 1, feedback 10, thumbnails 5.

1. [x] Cameron's yes for ops `QUOTAS` (2026-12-12): ops `d58b377e`, Server Deploys run 48960532597 success.
2. [x] SharedCopper `master` pushed (`7ff8fe8`), image run 48960705452; then the ops Renovate run
       (`dry_run=false`, Cameron said yes 2026-12-12) and the `/health` revision check.
       - Image run 48960705452 succeeded. Renovate run 48962730374 (2:22 AM PST (10:22Z)) changed nothing: the app
         rule only starts a batch between 7 AM and 10 PM Pacific, so the next run after 7 AM takes it.
       - **Blocker found:** app-check boots the image with only pin.json's `smoke.env` (`PUBLIC_REPOS: deny`); an
         image after d828a58 stops without `QUOTAS`, so the bump would fail its check (as PUBLIC_REPOS did, ops
         `7008d975`). Needs ops `servers/jackson/stacks/sharedcopper/pin.json` `smoke.env` + `"QUOTAS": "off"`:
         Cameron's yes for that change, before 7 AM.
       - Fixed by another thread first: ops `cc77fb25` (2026-12-12 12:53 PM PST) puts jackson's prod `QUOTAS` value
         in `smoke.env` (and `off` on sentinel). Renovate's bump is ops PR https://github.com/cinderblock/ops/pull/29
         (image `176f229`); its App image check failed at 11:56 AM PST (19:56Z), before that fix ("QUOTAS must be
         ... it is not set"), so it needs a rebase onto ops `master` and a re-run. The thread that wrote `bf85721`
         and `93778cd` is following #29.
       - Done: #29 merged; prod `/health` on `51f8b16` (2026-12-13), past `7ff8fe8`.
3. [x] Cameron's own org: no override (Cameron: "no, i'm admin"). Admins weren't exempt in code, so `7ff8fe8`
       makes a server admin's personal org free of the server's limits (quotas 10/10, accounts browser 29/29).
4. [x] Terms on: Cameron's yes (2026-12-13), ops `4e580bed` sets `TERMS_DIR=/app/legal` on jackson; Server Deploys
       run 49175206946 succeeded, and `/api/legal` serves both documents (effective 2026-12-12).

### B. Infra (done)

- `retire-sentinel-instance.md` steps 1 (archive the volume to P:), 4 (ops deletions), 5 (compose down), 6 (GitHub
  secret and App); then step 7 (docs, no yes needed).
  - Step 1 done 2026-12-12 12:59 PM PST (Cameron: "yes"). Step 4 done 4:27 PM PST (ops `ea2af7a9`). Step 5
    (compose down) next, its own yes.
  - Steps 5, 6 and 7 done 2026-12-12/13; Cameron deleted the GitHub App (2026-12-13, `apps/sharedcopper-sync-sentinel`
    now 404). Sentinel's instance is fully retired.
- Prod: ops#29 merged (another thread); `/health` shows `93778cd` at 4:28 PM PST, which includes `7ff8fe8`.

### C. Neon reviews (scheduled thread, 2026-12-12 2:05 PM PST (22:05Z))

Thumbnails cards and guide; org Names card, /admin/names, guide; Usage card and limit errors; Terms, Privacy, accept
panel, org AI-training switch; agents guide page (`ui-overhaul` branch `a9c9173`, `0fac83e`, unpushed) and the
proposals panel; in-app feedback dialog, annotation editor, pick banner, admin page, guide.

Run 2026-12-12 2:10 PM PST (22:10Z) by the scheduled thread (branch `t3/gemini-copy-reviews`):

- [x] Names (`a2b696c`), thumbnails (`cf6eafa`), terms and privacy (`94f2291`), feedback (`a24c46c`): reviewed,
      fixes applied, each plan updated. Checks: app typecheck, unit 22/22; sentinel: server typecheck, accounts and
      routes 46/46, thumbnails 5/5, terms and accounts 27/27, feedback server 10/10 and browser F1-F6, accounts
      browser 29/29. Pushed to `master` (`016568d`); Build image run 49033933256 succeeded.
- [x] Usage card and limit errors: already done (`d7709fc`).
- [x] Agents guide and proposals panel: done by the Host App on sharedcopper.com thread (owner of `ui-overhaul`),
  on `master` as `808eeef` with the guide commits.

### D. Cameron's manual steps

- Connect Claude Code to app.sharedcopper.com over OAuth (`mcp-agents.md` step 9).
- XB2 head mirror: owned by the XB2 thread.

### E. Waiting on an answer or a precondition

- `accounts-hosting-parts.md` step 4 parts DB: Q4 (which account applies for the JLCPCB/LCSC APIs).
- `autoroute.md`: route esp-xb2-prog once it is placed.
- `prototype.md` M5 item 5: Cameron's specifics of what feels clunky (asked 2026-11-22).
- `prototype.md` Safari/Firefox WebGPU, a discrete or Apple GPU: no such browser or GPU on the build host.

### F. Feature work: threads started 2026-12-12, low priority (Cameron: "all sound reasonable. these can be low priority")

- [SharedCopper: M4 editor follow-ups](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:launch:a2a503cc6a2c49ffbcc4e599228ee7729997dbf6505878772cfe326ff29b1d85)
- [SharedCopper: browser check that an agent's edit shows live](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:launch:c591e19bb0e0b5e0e8de18e506a93cc0ce64e23a6f453c07622b1344c6dacd4d)
- [SharedCopper: fix ISSUES.md entries](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:launch:e284e0779aca1f43afa5597b536db4366608de338d39e151a840ade860fc5b7b)
- [SharedCopper: SolidWorks MCAD add-in](t3-thread://v2/35f7f37f-3b51-41f3-a593-17e73d49c301/mcp:launch:dfc698bacabe26df96893039a24a8f0b5a13ace661d13719ad272628620c6e09) (on Quasar)

What they cover:

- `prototype.md` M4 follow-ups: routing (diff pairs, length tuning, ...), zones (cutouts, rule areas, refill),
  footprints (project libraries, change footprint), basics (paste follows pointer, rotation angle, M/D keys).
- `mcp-agents.md` step 7: a browser check that an agent's edit shows live in a page.
- `mcad-sync.md` step 4: SolidWorks add-in (Quasar only).
- ISSUES.md entries (DRC marker ties, protobuf round-trip gaps, KIPRJMOD footprint libs, image-build mirrors).

## Stale items, cleared 2026-12-12 (`5bae3d5`)

`pcb-iso-renders.md` 8, `project-thumbnails.md` 8, `mcp-agents.md` 8 deploy, `retire-sentinel-instance.md` 2,
`app-docs.md` sentinel crash-loop. `kicad-web-feasibility.md`, and the "Launch on Jackson" steps in
`accounts-phase2.md` / `accounts-hosting-parts.md`, are historical (app.sharedcopper.com is live).

## Things not to do

- Don't touch ops, sentinel or GitHub settings without Cameron's yes for that exact change.
