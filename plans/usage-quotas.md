# Usage quotas, and showing users what they've used

## Goal

Enforce usage quotas on the server and show each org's usage against them (user, 2026-12-11: "implement usage
quotas and also show users used quotas to them"). The numbers for app.sharedcopper.com are business decisions
(`plans/private/business.md`) and live in the ops repo's compose file, not here.

## Decisions already made (don't re-ask)

- Four quotas in the first cut (user, 2026-12-11): private repos, storage, server job minutes, open documents.
- Values for app.sharedcopper.com picked 2026-12-11; recorded in `plans/private/business.md` ("Quotas").
- Quotas count **per org** (a user's personal org is them), as GitHub and GitLab do per namespace.
- Limits are server config: one required `QUOTAS` variable, `off` (self-hosted: no artificial caps, as
  `repo-model.md` promises) or a list `private-repos=N,storage=500MB,job-minutes=N,open-docs=N` (any subset; a
  quota left out has no cap). Unset or malformed fails at start, as `PUBLIC_REPOS` does.
- Per-org overrides by a server admin (a row per org; e.g. Cameron's own org, early testers). The seam for plans
  later: `QuotaPolicy.limits(orgId)`; one backend now (config defaults + per-org override rows).
- Going over a quota never takes anything away and never blocks getting data out:
  - Private repos: blocks making a new private repo, making one private, or moving one into the org.
  - Storage: blocks uploads, imports, git pushes and new repos while over; editing open documents continues.
  - Job minutes (calendar month, UTC; the page shows the reset in the viewer's time): refuses nothing since
    2026-12-30 (`plans/background-jobs.md`): past them DRC, ERC, exports, 3D renders and models, zone fills, MCAD and
    autoroutes run in the background, after everyone else's. Downloads (KiCad 10 export), git
    clone/mirror exports and thumbnails are the server's own work: not counted.
  - Open documents: a document counts while a page has it open (a WebSocket client); a page opening one more
    past the cap is told why. Idle documents the server still holds don't count. HTTP and git don't count.
- Job minutes measure the time a job ran on the worker (not its wait in the queue); an autoroute counts its
  router run (wall time inside its slot).
- Usage is shown: Settings → Usage (the personal org), and a Usage card on each org's page for its members.
  Each limit-hit error names the quota, the usage and where to see it.

## Plan

1. [x] Server: `quotas.ts` (`quotasPolicy`, `Quotas`, `QuotaError`, `StorageMeter` + `FsStorageMeter`), tables
       `org_quota_overrides` and `job_time` (migration `20261211200200_usage_quotas`), `JobRunner.metered()`, the
       worker's `ms` per job. Repo sizes are cached in memory (dropped on a change, 10 min TTL), not in a table.
2. [x] Enforcement: uploads (`inNewRepo`), repo PATCH (visibility, org), imports, git push (`authorize`), jobs
       (each document's sessions get `jobs.metered(docMeter)`; `POST /api/autoroute` the requester's org), open
       documents (`DocGate.admit`, `DocHost.inUse`).
3. [x] API: `GET /api/orgs/<slug>/usage` (members, admins), `PUT /api/orgs/<slug>/quota` (server admins).
4. [x] App: `app/src/pages/usage.ts` Usage card (id `usage`) on Settings (personal org) and an org's page
       (members, server admins); accounts.mjs A14 checks it (A13 until the rebase onto the OAuth work, 2026-12-12) (28/28 on sentinel, 2026-12-11).
5. [x] Tests: `server/test/quotas-test.ts`, jobs-test J8–J10, a routes-test case; docs/deploy.md "Usage quotas";
       `QUOTAS=off` in README, CI smoke, scripts, and `withTestAccount`.
6. [x] Ops: `QUOTAS: private-repos=3,storage=500MB,job-minutes=120,open-docs=10` in jackson's sharedcopper
       compose (ops d58b377e, user's yes 2026-12-12); SharedCopper master pushed. The deploy follows on its own.
7. [x] An admin's form in the Usage card (user, 2026-12-12: yes): each limit the server's, none, or a number;
       `OrgUsage.base` (admins) says what the server's is. accounts.mjs A14 drives it (29/29 on sentinel, 2026-12-12).
8. [x] Gemini 4 Neon review of the new copy (2026-12-12): job lists agree (zone fills), "Resets", Oxford commas, intros
       say nothing locks and downloads work, "Open documents", "Default: N" in the form (ruled off), refusals as
       "has N (limit M)" and the reset with its time. Kept the status line under Save (as every other form).

## Findings / gotchas

- `QUOTAS` is required (as `PUBLIC_REPOS`): an image with this change stops at startup on a server without it, so
  jackson's compose must have `QUOTAS` before Renovate deploys the image. Don't push until the ops change is in.
- Job time is the worker's own (job-worker.ts `ms`), so a job's wait behind others in the one worker isn't charged.
- accounts-test.sh uses the sentinel checkout's prebuilt core (`build/wasm/kicad/extra/core-harness`); after new KiCad
  patches it goes stale and B12's page fails ("Collaboration failed: TypeError: Cannot read properties of undefined
  (reading 'length')"). `rbuild -- bash scripts/core-image.sh` refreshes it.

## Open questions

(None: open documents at 10 and the admin form were both confirmed, 2026-12-12.)

## Things not to do

- No billing, plans or upgrade prompts (billing is deferred: business.md).
- Don't delete or lock anything already over a lowered limit.
