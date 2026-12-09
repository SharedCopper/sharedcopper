# Accounts, organizations, Cloudflare hosting, shared parts database

## Goal

Turn SharedCopper from a LAN, no-auth, single-container server into a public hosted service:
user accounts (and organizations), launched on Jackson behind Cloudflare and later moved onto Cloudflare
(Workers + Containers, no always-on servers) behind the same hostname, plus one shared
parts database linked to suppliers (LCSC/JLCPCB first) with stock tracking and one-click quotes.
The AGPL self-hosted container stays a first-class product.

## Environment

- Server today: `server/src/` (Node 22, `ws`, `node:fs`, `worker_threads`). One `DocSession` per
  open document holds the board in the **wasm core** in memory and applies every op
  (`collabApply`), so the server is the authority. Storage is files on disk (`store.ts`,
  `projects.ts`: `meta.json`, upload, journal, snapshot). Identity is a typed name; view state is
  per name in the browser (`BrowserViewStateStore`).
- Core size: `kicad-web-core.wasm` 35–58 MB (gzip 11–17 MB), built with pthreads,
  `-sINITIAL_MEMORY=256MB` (`core-harness/CMakeLists.txt:164`, `docs/build/m4-results.md`).
- Existing parts-store note: `plans/parity.md` B4 (was "Cloud part database track") (serve over KiCad's
  HTTP library protocol, `.kicad_httplib`).

## Findings (2026-11-24 research; recheck before building)

- **The core cannot run inside a Worker or Durable Object.** Worker isolate memory is 128 MB
  (JS heap + wasm) vs the core's 256 MB initial memory; Workers have no wasm threads; the bundle
  limit is 64 MiB uncompressed (changed 2026-09-04, no compressed cap any more) and the core alone
  is up to 58 MB. Source: https://developers.cloudflare.com/workers/platform/limits/ and
  https://developers.cloudflare.com/changelog/post/2026-09-04-increased-worker-size-limit/
- **Cloudflare Containers fit the current design exactly**: each container instance is driven by a
  Durable Object, billed per 10 ms of active runtime (idle = free), included in Workers Paid
  ($5/month). Sizes lite (1/16 vCPU, 256 MiB) to standard-4 (4 vCPU, 12 GiB); custom types
  since 2026-01-05. One limits page still says "open beta": GA status unconfirmed.
  https://developers.cloudflare.com/containers/pricing/ ,
  https://developers.cloudflare.com/containers/platform/limits/
- Static assets reportedly cap at 25 MiB per file (third-party source, unconfirmed): the core
  `.wasm` would then be served from R2, not Workers Static Assets.
- **JLCPCB has an official API** (https://api.jlcpcb.com/): PCB, stencil, 3D printing, components.
  Two tiers: pricing-only, and a full tier with file upload, automatic pricing, ordering, and order
  status. Access is by application, reviewed against the applicant's order history; "JLCPCB
  currently does not offer distribution partnership programs".
  https://jlcpcb.com/help/article/jlcpcb-online-api-available-now
- **LCSC has a partner API** by application (https://www.lcsc.com/agent ,
  https://www.lcsc.com/docs/index.html); it points rejected applicants at Luminovo and CalcuQuote.
- DigiKey and Mouser APIs: not yet checked.

## Proposed architecture

```
Browser ──HTTPS/WS──> Worker (routing, slug/ref resolution, static app; core .wasm from R2)
                        │
                        ├─ D1: users, orgs, members, repos, kicad_projects, repo_refs,
                        │      repo_slug_redirects, permissions, parts DB
                        ├─ R2: materialized KiCad/UI assets, snapshots, exports, tree.json,
                        │      repo.git packs, on-demand git blob cache, future Git LFS
                        ├─ Durable Object per Repo (git lock, git_commits, mirror schedule)
                        │      └─ Repo Git Container (on demand: git http-backend, mirror sync,
                        │         tree-overlay, tree.json/refs.json; sleeps when idle)
                        └─ Durable Object per KiCad document (WebSocket hibernation, presence,
                             op sequencing, journal in DO SQLite)
                               └─ KiCad Container per document: today's server image running
                                  the core (apply/validate ops, snapshot, DRC, fill, exports);
                                  sleeps when the document is idle; never loads repo.git
```

- Seams (each with today's backend kept for self-hosting):
  - `BlobStore`: filesystem (self-host) / R2 (cloud).
  - `Db` via Drizzle: SQLite (self-host) / D1 (cloud). Same schema, same migrations.
  - `Auth`: better-auth (current stack default) on both; Worker in the cloud, Node in the container.
  - `DocHost`: in-process `DocSession` (self-host) / DO + Container (cloud).
  - `GitBridge` (B3b, `server/src/git.ts`; built 2026-11-27; extended for multi-project repos in
    [repo-model.md](repo-model.md)): `FileGitBridge`, git's own `git http-backend` over a bare
    repository per repo on the data volume, with `GitCommitStore` and `GitProjectSource`. In the
    cloud the Worker resolves `/<org>/<repo>.git/*` (via D1 + `repo_slug_redirects`) and routes git
    requests to the repo's DO and on-demand Repo Git Container (isolated from live KiCad editing
    containers, so editing never loads `repo.git` or wakes sibling boards). `repo.git` uses
    tree-overlay for opaque non-KiCad files (`firmware/`, `docs/`, `cad/`), writes `tree.json` and
    cached refs to R2/D1 for zero-wakeup file browsing and slashed-branch routing, and pulls KiCad
    10.0 exports only for dirty KiCad projects (or from R2 export caches); its packs write back to
    R2 after each sync or accepted push. `GitCommitStore` becomes a DO SQLite table `git_commits
    (branch, sha, state, kind, at)` and `git_push_pending` a DO row; the per-repo lock lives in the
    Repo DO/Container. Auth: phase 2 adds per-user tokens (HTTP basic auth with a token as the
    password, as GitHub does), checked before any git request; push needs the edit role.
  - `SupplierAdapter`: `search`, `offers`, `cart/quote`, `account` (linked supplier account);
    first real backend LCSC/JLCPCB.
- Cold start: a container takes seconds to boot. The DO serves the latest snapshot + journal to
  joining viewers right away; edits queue until the container is up.

## Organizations: recommended yes, in the data model from day one

Every project is owned by an org; each user gets a personal org at sign-up (GitHub/Vercel pattern).
better-auth's organization plugin gives members, roles, and invitations. Build only: personal org,
invite a member, roles owner/editor/viewer. Defer billing, SSO (better-auth SSO plugin), and audit
logs until they're needed. Reason: moving ownership from users to orgs later is the painful
migration.

## Shared parts database

- Global tables: `part` (manufacturer + MPN, category, parameters, datasheet), `part_symbol` /
  `part_footprint` links, `offer` (supplier, SKU such as LCSC `C25804`, price breaks, stock,
  JLC basic/extended, fetched_at).
- Org overlays: preferred parts, internal part numbers, inventory (location, quantity, reserved
  per project), linked supplier accounts (credentials encrypted per org).
- Served to our symbol/footprint choosers and to desktop KiCad as a `.kicad_httplib` endpoint.
- One-click quote = BOM + CPL + Gerber/drill as a server job, sent to the JLCPCB API quote.
  Depends on M10 (BOM) and M11 (fab outputs as jobs), neither built yet.
- Stock: our own inventory tables first; syncing with a supplier-side inventory (JLC parts
  inventory) only if the API exposes it (unknown).

## Phases

1. [x] Seams in the current server (BlobStore, Db, DocHost), no behavior change; self-host suites green.
       Plus unloading idle documents. — done 2026-11-27 (ordered by the user 2026-11-26, step 3 of 3: "Do all 3
       in order"; branch `worktree-agent-a42a742bf3352beac`, background agent of the main SharedCopper thread);
       plan [hosting-phase1.md](hosting-phase1.md), design [seams.md](../docs/design/seams.md), results
       [hosting-phase1-results.md](../docs/build/hosting-phase1-results.md); merged to master `713e924`, CI green (run
       46008992510). Deployed 2026-11-27 as `b1474b9` (with M10 g; ops
       `bb2495c0`), without a volume backup (user: "Backups are independent"); mirror clones of both projects
       taken just before matched the git remote after the migration, commit for commit.
       - Built: `BlobStore` (`FsBlobStore`; a board's upload and every version of a project's files,
         content-addressed), `MetaDb` (Drizzle 1.0 RC on node:sqlite, `sharedcopper.db`; boards, projects, files,
         imports, names, git mapping, trash), the legacy files taken in once, losslessly or not at all, and kept;
         `DocHost` (`LocalDocHost`: leases, WebSocket routing, snapshots), idle close after `DOC_IDLE_S` (600 s).
       - Findings: the core leaked every loaded document's files in Emscripten's in-memory filesystem (JS memory;
         70 MB per vme-wren load), fixed; with it, closing documents keeps the process flat (vme-wren: +445 MB per
         open copy, 2.4 MB per opened-and-closed one; ESP-XB2: +11.8 MB vs 1.3 MB); reopen from the snapshot
         43–112 ms (ESP-XB2) and 1.4–1.5 s (vme-wren). D1 is asynchronous: the repository's synchronous methods (node:sqlite,
         a Durable Object's SQLite) become awaited Drizzle statements there (phase 3). An open board still keeps
         its uploaded file in the in-memory filesystem (67 MB for vme-wren) while open.
2. [x] **Done 2026-12-09, merged to master as `4e1fb77`** ([accounts-phase2.md](accounts-phase2.md), branch `accounts`).
       Not deployed: the LAN instance still runs the old image (a clean-slate cutover; see that plan's step 7).
       Accounts + orgs + repo/multi-project model ([repo-model.md](repo-model.md)): better-auth,
       Drizzle (SQLite locally), peers carry user ids, server-side view state replaces
       `BrowserViewStateStore`, repo permissions. Clean-slate DB cutover (back up the active XB2
       project first; no legacy migration or `/git/<id>`/`/p/<id>` aliases). `Org → Repo → KiCad
       Project (0..N) → Document` schema (with `branch` on `git_commits`, `repo_refs`, and
       `repo_slug_redirects` for rename/transfer 301/308 redirects). Canonical URLs: `/<org>/<repo>`,
       `/<org>/<repo>.git`, `/<org>/<repo>/<path/to/project>`, `/-/` repo chrome, and path-based
       `/-/tree/<ref>/...`, `/-/blob/<ref>/...`, `/-/raw/<ref>/...` (route prefixes reserved as
       slugs): https://github.com/cinderblock/SharedCopper/issues/2. Multi-board limits per repo can
       be enforced as a hosted plan quota later without changing the schema or self-hosted server.
       - Open, to fix here (user, 2026-12-04: "make a note of this for later fixing"): B3c's mirror API has no
         auth, so anyone on the LAN can point a project's mirror at any repository SharedCopper's GitHub App is
         installed on. Setting a GitHub App mirror needs (a) the user's GitHub sign-in showing they can reach
         that repository through the App's installation (`GET /user/installations/{id}/repositories` with
         their user token) and (b) the project's permission to change its settings. Token mirrors need (b).
         See [git-sync-b3c.md](git-sync-b3c.md).
3. [ ] Launch on Jackson (user, 2026-12-08: "deploy with jackson for now but seamlessly switch to cf
       later"): today's container behind Cloudflare's proxy on the public hostname, Jackson's Caddy as origin.
       Steps and the "seamless" rules (async global rows, one hostname, sessions in the Db):
       [accounts-phase2.md](accounts-phase2.md).
3b. [ ] Cloudflare (later): a Worker on the same hostname takes routes over one at a time (Jackson stays
       origin for the rest), then D1 + R2 + Repo DO/Git Container + per-document KiCad DO/Container. Needs Q3.
4. [ ] Parts DB schema + LCSC/JLCPCB adapter + `.kicad_httplib` + chooser integration. Needs Q4.
5. [ ] Quote: BOM/CPL/fab jobs (M10/M11) → JLCPCB quote → hand-off to the user's JLC account.

## Open questions (recommendation first)

1. Organizations from day one, minimal UI? **Yes** (above).
2. ~~Public hostname/domain?~~ **Decided: sharedcopper.com** (Cameron bought it, 2026-11-25); the
   staging and app hostnames under it are still his to pick.
3. Cloudflare account and how it deploys: Workers Builds from this repo, or through the ops repo?
   **Workers Builds from this repo** (app deploy), with the account/zone side in ops.
4. Which account applies for the JLCPCB and LCSC APIs?
   Approval weighs order history, so the account with the most JLC orders.
5. Sign-in methods: **GitHub, Google, passkeys**; email magic link later.
6. Next suppliers after LCSC/JLC: **DigiKey, Mouser** (public APIs), Octopart/Nexar for aggregate
   pricing if budget allows.

## Things not to do

- Don't try to fit the core into a Worker/DO (limits above).
- Don't scrape supplier sites to seed the parts DB; use the APIs.
- Don't expose the current no-auth server publicly.
