# Repository, multi-project, and URL model

Parent: [accounts-hosting-parts.md](accounts-hosting-parts.md) (Phases 2–3), [parity.md](parity.md) (B3, P1, P6, M13), [Issue #2](https://github.com/sharedcopper/sharedcopper/issues/2).

## Goal

Decouple **git repositories** from **KiCad projects** so one SharedCopper repository supports all four hardware-repo shapes under a single data model and URL scheme:

1. **1:1 root KiCad project** (today's B3b shape: `.kicad_pro`, `.kicad_sch`, `.kicad_pcb`, `lib/` at repo root).
2. **One KiCad project plus other repo files** (`README.md`, `firmware/`, `docs/`, `scripts/`, `3dmodels/`, or living in a subdirectory like `hardware/pcb/`).
3. **Multiple linked KiCad projects in one repo** (e.g. `hardware/head/`, `hardware/base/`, `hardware/poe/` sharing `hardware/lib/` via `${KIPRJMOD}/../lib/...`, plus optional cross-board interfaces and multi-board BOM/quotes).
4. **PCB projects alongside simple CAD / mechanical files** (`.step`, `.stl`, `.glb`, `.dxf`, `.scad`, CadQuery/build123d scripts; storage/passthrough first, then M13 OCCT assembly preview and DXF/STEP outline/keepout sync).

## Decisions already made (2026-11-27 – 2026-12-03, user-approved)

- **Clean slate before Phase 2:** Only one active board (XB2) is loaded today. Back up that active project before cutting over to the new schema, then wipe the database and start fresh—no legacy `projects` → `repos` DB migration and no backwards compatibility for legacy `/p/<id>`, `/b/<id>`, or `/git/<id>` URLs.
- **Hierarchy & terminology (`Org → Repo → KiCad Project → Document`):**
  - `Repo` (`repos` table, `/<org>/<repo>`) owns org membership/ACLs, visibility, git remote, mirror config, redirects, and repo-level files.
  - `Project` (`kicad_projects` table, `0..N` per repo) represents one `.kicad_pro` at a `dirPath` (e.g. `""` or `"hardware/head"`) and owns its collaborative documents (`sch:<projectId>` and optional `<boardId>`).
  - Standalone uploaded `.kicad_pcb` files are wrapped in a `Repo` so org ownership, permissions, sharing, and git work uniformly.
  - All four repo shapes are configurations of this one model (a 1:1 root repo is simply `projects.length === 1 && dirPath === ""`).
- **Hosted plan gating (no architectural split):** a per-repo limit on KiCad projects can be a hosted quota later; the AGPL self-hosted server has no artificial cap.
- **Source of truth for non-KiCad files — Option C (Hybrid):**
  - **Live KiCad documents** (`.kicad_sch`, `.kicad_pcb`, `.kicad_pro`): `DocStorage` (op journal + checkpoints) stays authoritative; git commits export them to KiCad 10.0, and pushes import via B3a.
  - **Opaque repo files** (`README.md`, `firmware/`, `docs/`, `scripts/`, `.github/`, `cad/`, executable bits, symlinks, git submodules, imported commit history): **`repo.git` is authoritative.** `GitBridge` switches from `deleteall` + rebuild to **git tree-overlay** (`from <parentSha>`, updating only dirty KiCad project paths and web-staged overrides). Opaque files are never duplicated into `BlobStore` or `import_files`.
  - **Materialized hardware-asset cache (`BlobStore` / R2 + `MetaDb`):** On upload, push, or mirror pull, extract only KiCad-referenced assets (`sym-lib-table`, `fp-lib-table`, `*.kicad_sym`, `*.kicad_mod`, `*.kicad_wks`, `*.kicad_dru`, `*.kicad_prl`, `*.kicad_jobset`, `sharedcopper.yaml`, and referenced `3dmodels/`) into `BlobStore`. KiCad editing containers never touch `repo.git`.
  - **Zero-wakeup file browsing & ref parsing:** Whenever `repo.git` updates, `GitBridge` writes a compact `tree.json` index (path → `{ gitSha, mode, size }`) and a cached ref list (`refs.json` / D1 rows) to R2/D1. Clicking an opaque file reads from an immutable R2 cache `git-blobs/<gitSha>`, fetching once from the Git Container via `git cat-file blob <gitSha>` on a cache miss.
  - **Web-originated edits to non-KiCad files (P6 uploads/edits, M12 library editor):** Stored in `BlobStore` as staged repo overrides (bumped `repoImport` counter, matching today's B3a library imports) so the browser never waits on a Git Container cold start; overlaid into git on next fetch/sync.
  - **Size limits & Git LFS:** Enforce per-repo git pack quotas (e.g. 250 MB–1 GB) and per-file caps on hosted repos; support R2-backed Git LFS (`/<org>/<repo>.git/info/lfs/objects/batch` with presigned R2 URLs) for large `.step`/`.stl`/`.glb` binaries so `repo.git` stays small.
- **Multi-board discovery & manifest:** Auto-detect `*.kicad_pro` across the repo (ignoring `*-backups/`, `.history/`, autosaves, and submodules), with an optional root `sharedcopper.yaml` manifest for explicit overrides/exclusions, display names, and future cross-board connector interfaces and 3D assembly transforms.
- **Per-repo mirror merge policy (`B3c`):** `mirrorMergePolicy` setting on each repo, defaulting to `"auto-disjoint"` (automatically create a clean merge commit when GitHub and SharedCopper modified strictly disjoint paths/projects) with `"ff-only"` available for repos that want strict branch/PR review via `sharedcopper/<date>`. Same-project conflicts still push to `sharedcopper/<date>` until KiCad 11's merge engine lands.
- **Future-proof live branches in schema:** Add a `branch` column (defaulting to the repo's default branch) to `git_commits` and `git_push_pending` in Phase 2 instead of hardcoding `master`.

## URL scheme and canonicalization

Repo chrome lives under GitLab-style `/-/` so project directory paths under `/<org>/<repo>/<path/to/project>` never collide with reserved page names. Non-default refs live in the path (`/-/tree/<ref>/...`, `/-/blob/<ref>/...`) so **relative Markdown links work natively across branches without link rewriting**.

| Page / Resource | Canonical URL | Accepted Aliases → Canonicalized |
|---|---|---|
| Repo overview (`N≠1`) or sole KiCad project (`N=1`) on default branch | `/<org>/<repo>` | `/<org>/<repo>/-/tree/<default>` |
| Specific KiCad project on default branch | `/<org>/<repo>/<path/to/project>` | `/-/tree/<default>/<path>`, `/-/blob/<default>/<path>`, `/<path>?ref=<default>` |
| KiCad project or directory on a branch / tag / commit | `/<org>/<repo>/-/tree/<ref>/<path>` | `/<org>/<repo>/<path>?ref=<ref>`, `/-/blob/<ref>/<dir>` |
| File viewer (Markdown, firmware, CAD) on any ref | `/<org>/<repo>/-/blob/<ref>/<path/to/file>` | `/<org>/<repo>/<path/to/file>` (default branch), `/-/tree/<ref>/<file>` |
| Raw file bytes | `/<org>/<repo>/-/raw/<ref>/<path>` | `/-/blob/<ref>/<path>` when `Sec-Fetch-Dest: image` or `?raw=1` |
| Repo chrome pages | `/<org>/<repo>/-/settings`, `/-/assembly`, `/-/compare/<base>...<head>` | — |
| Git Smart HTTP (+ future Git LFS) | `/<org>/<repo>.git/...` | `/<org>/<repo>/(info/refs\|git-upload-pack\|git-receive-pack)` |
| Renamed / transferred org or repo | New `/<newOrg>/<newRepo>/...` | Old slug → HTTP 301/308 via `repo_slug_redirects` |

Rules:
- **No `/git/<id>` or `/p/<id>` legacy aliases:** Renames and transfers are handled by `repo_slug_redirects` (HTTP 301/308, followed automatically by both browsers and `git`, matching GitHub). Reserve top-level app route prefixes (`/api`, `/core`, `/fplib`, `/symlib`, `/fonts`, `/collab`, `/login`, `/settings`, etc.) when validating org/user slugs.
- **Canonicalization:**
  - Use **HTTP 301/308** for renamed/transferred orgs and repos.
  - Use **HTTP 302** (or client-side `history.replaceState` on SPA transitions—never `pushState`) for route-shape aliases so shared URLs stay canonical and the Back button never loops.
- **Single-project subdirectory stability:** When a repo has one KiCad project in a subdirectory (e.g. `hardware/pcb`), `/<org>/<repo>` opens that project directly, *and* `/<org>/<repo>/hardware/pcb` stays valid without redirecting to `/<org>/<repo>`—so adding a second board later never breaks links to `/<org>/<repo>/hardware/pcb`.
- **Multiple `.kicad_pro` edge cases:**
  - If two `.kicad_pro` files share one directory (e.g. `boards/rev1.kicad_pro`, `boards/rev2.kicad_pro`), address them as `/<org>/<repo>/boards/rev1` and `/<org>/<repo>/boards/rev2` (`<dir>/<stem>`).
  - If a root `.kicad_pro` coexists with a subdirectory project, `/<org>/<repo>` shows the Repo Overview and `/<org>/<repo>/<rootStem>` opens the root project.
- **Zero container wakeups for slashed branch names (`feat/usb-c`, `sharedcopper/2026-11-27`):** The Worker prefix-matches `<ref>` against the repo's cached ref list in D1/R2 (<1 ms, no Git Container wakeup).
- **Relative Markdown links & images:**
  - Inside `/-/blob/<ref>/<dir>/<file>.md`, browser-native relative `<a href>` resolution preserves `<ref>` with zero rewriting, and relative directory links (`../hardware/head`) land on `/-/blob/<ref>/...` and canonicalize cleanly to `/-/tree/<ref>/...` or `/<org>/<repo>/<path>`.
  - Inline `README.md` rendered on `/<org>/<repo>` passes `baseUrl = "/<org>/<repo>/-/blob/<defaultBranch>/"` to the Markdown renderer so bare `docs/pinout.md` links don't drop `<repo>`.
  - `/-/blob/<ref>/<path>` serves raw bytes when `Sec-Fetch-Dest: image` or `?raw=1`, so unmodified relative `![img](./board.png)` tags render directly.

## Data model sketch (Phase 2 Drizzle schema)

- `repos`: `id`, `orgId`, `slug`, `name`, `description`, `visibility` (`public` | `private`), `defaultBranch`, `mirrorMergePolicy` (`auto-disjoint` | `ff-only`), `manifest` (parsed `sharedcopper.yaml` cache), `createdAt`, `createdBy`, `trash`. Unique `(orgId, slug)`.
- `repo_slug_redirects`: `(orgSlug, repoSlug) → repoId`, `createdAt`.
- `kicad_projects`: `id`, `repoId`, `dirPath` (`""` for root, `"hardware/head"` for subdir), `stem` (`.kicad_pro` stem), `urlPath` (canonical path under repo), `title`, `root`, `sheets`, `fileVersion`, `generatorVersion`, `board` (`boards.id`), `createdAt`, `trash`.
- `boards`: as today, referencing `kicad_projects.id`.
- `repo_assets` (replaces `project_files`): materialized bucket-(2) KiCad/UI assets (`repoId`, `path`, `kind`, `bytes`, `sha256`), plus staged web overrides (`repo_imports`, `repo_import_files`).
- `git_commits`: `repoId`, `branch`, `n`, `sha`, `state` JSON (`{ designs: Record<projectId, { schematic, board }>, repoImport }`), `kind`, `at`.
- `git_push_pending`: `repoId`, `branch`, `sha`, `state`, `kind`, `at`.
- `git_mirrors`: keyed by `repoId` (moved from `projectId`).
- `repo_refs`: `repoId`, `refName`, `sha`, `kind` (`branch` | `tag`) — cached ref list for Worker URL routing.

## Git (`B3b` / `B3c`) and Cloudflare topology

- **Decoupled DO/Container topology:**
  - **Repo DO + on-demand Repo Git Container:** owns the per-repo git lock, `git_commits`, `git_mirrors`, `repo.git` packs in R2, `tree.json`/`refs.json` updates, and Git Smart HTTP / LFS endpoints.
  - **KiCad Document DO + Container (per active document):** owns live WebSocket collaboration, `DocStorage` (op journal/checkpoints), ERC/DRC, and KiCad 10 exports. Never loads `repo.git` or wakes idle sibling boards.
  - On `git fetch`/`pull` or `B3c` sync, the Repo Git Container only asks *dirty* KiCad projects (whose seq advanced since the last commit) for their KiCad 10 export (or reads a cached export from R2).
- **Disjoint pushes & multi-project atomicity:**
  - On `git push`, `pre-receive` diffs `<old>..<new>` and identifies which KiCad projects (or shared libraries) were touched.
  - If only opaque paths (`firmware/`, `README.md`) changed, the push succeeds immediately even while KiCad projects are being edited live—recording the new commit SHA with the previous design seqs.
  - If one project (`base/`) changed while another (`head/`) has unsynced live edits, `sameState` is checked only for touched projects (`base/`), so `base/` imports cleanly and `head/`'s live edits stack onto the next commit.
  - If one commit touches multiple KiCad projects, validate all touched projects (`dry-run` / `accept`) before committing any of them so a failure never leaves a partial import.
- **Relative libraries in WASM VFS:** Mount the project directory alongside referenced repo library paths (e.g. `hardware/lib/`) under the same relative layout so `${KIPRJMOD}/../lib/...` works identically in desktop KiCad and SharedCopper without rewriting library tables.
- **Import from GitHub:** Installing the GitHub App on an existing repo clones its real history into `repo.git`, auto-detects `0..N` `.kicad_pro` projects, extracts bucket-(2) assets into `BlobStore`, writes `tree.json`/`refs.json`, and enables two-way `B3c` sync immediately. Built with multi-project repos (B3d), not before: no one-project import first (user, 2026-12-14).

## Renders and README (B3d-1, [issue #3](https://github.com/sharedcopper/sharedcopper/issues/3), built 2026-12-06)

Task plan and findings: [git-overlay-b3d.md](git-overlay-b3d.md). Code: `server/src/git.ts`
(`FileGitBridge`), `server/src/git-readme.ts`, `server/src/git-source.ts` (`render`).

- **Where (B3d-3, [pcb-3d-export-b3d3.md](pcb-3d-export-b3d3.md), 2026-12-08):** every generated file is on
  branch `sharedcopper/renders`: one commit with no parent, replaced when they change (the gh-pages
  pattern), so no clone carries their history. It is made at a mirror sync and pushed there forced (the only
  forced push; after `master` on a mirror's first sync); SharedCopper's own repository hides it
  (`transfer.hideRefs`), writes no reflog for it, and prunes replaced commits (`git gc --prune=1.day.ago`, at
  most daily). The mirror's fetch leaves it out (`^refs/heads/sharedcopper/renders`), so its copy doesn't keep
  the replaced commit. Before B3d-3 the renders were in `.sharedcopper/renders/` on master (each board
  change added about 350 KB of PNGs to every clone's history); SharedCopper's next commit removes them.
- **Large files and releases (2026-12-08, user):** a file over the host's limit (100 MB) goes to the server's
  BlobStore (`projects/<id>/renders/<sha256>`), listed in `index.json` (`large`) and linked from the branch's
  README.md. Each release tag keeps its renders on SharedCopper only (`refs/sharedcopper/releases/<tag>`, hidden,
  never pushed), listed on the branch; mirrors and clones don't grow with releases. Served by
  `/api/projects/<id>/renders/<file>` and `/api/projects/<id>/releases/<tag>/<file>`. Store files no renders
  commit lists are dropped with the git prune.
- **Coarser viewing STL (2026-12-09, user: "we can patch kicad"):** before the store, an STL over the limit is
  exported again coarser (KiCad patch 0103: 0.5 mm, 60°), then also without the copper, silkscreen and mask;
  `index.json` records how (`coarser`) and the branch's README.md says so.
- **Renders:** `pcb-front.svg`, `pcb-back.svg` (mirrored) and `schematic.svg` (the root sheet), drawn by
  the server's core as jobs (`pcb export svg` with the board area only, `pcb export stats`, `sch export svg
  --pages 1`) from the state's own KiCad 10.0 files. KiCad's SVG title carries the plot's date; it is
  replaced, so the same state draws the same bytes. `index.json` records which state they show (schematic
  and board seqs, a render version), each file's size, the board summary (copper layers, outline size,
  thickness, footprints front and back), and why a render or model file is missing. The branch is drawn
  again only when the state's seqs differ, a file outside the project the renders read changed (`otherFiles`), or
  the render version is bumped: no churn.
- **3D views (B3d-2, [pcb-iso-renders.md](pcb-iso-renders.md)):** `pcb-iso-front.png` and `pcb-iso-back.png`,
  KiCad's `pcb render` (the raytracer) from above each side with the footprints' 3D models: KiCad's library
  models from kicad-packages3D at `models.lock`'s commit, fetched as boards name them and kept under
  `DATA_DIR/models3d`; the project's own from the commit (its KiCad files from the state, the others, such as
  `lib/3d/*.step`, from repo.git; `index.json`'s `otherFiles` keeps their blobs, and a commit that changes one draws
  the renders again though the state is the same). `index.json`'s summary lists the models the
  views go without (not in the library or the repository). If the library can't be reached, the views are
  left out and `index.json` says `retry`: the mirror syncs once more 10 minutes later. `index.json`'s
  `inputs["3d"]` hashes what the views are drawn from (the board, its project file, the project's model files
  it names, the library's commit, the views); a redraw whose hash is the branch's (a schematic-only change)
  keeps its PNGs instead of drawing them again.
- **3D model (B3d-3):** `pcb.step` (the board and its parts' bodies) and `pcb.stl` (with copper, silkscreen
  and mask), KiCad's STEP and STL exporters in the job worker's core with OCCT, kept the same way
  (`inputs.model`). Files over 100 MB (GitHub's limit) are left out, with why. No LFS.
- **README.md convention:** no README → SharedCopper writes one (title + its section). A README with
  both markers (`<!-- sharedcopper:start -->` … `<!-- sharedcopper:end -->`, in order) → only the text
  between them is SharedCopper's, rewritten when it changes; everything else is the user's. A README
  without the markers is the user's alone, never touched; an empty pair of markers opts back in. The
  section embeds the renders and links the model by the branch's name (`../sharedcopper/renders/<file>`,
  `../../raw/sharedcopper/renders/pcb.step`: GitHub's web URLs take a branch's name, not another ref's), links
  the branch's page (`../../tree/sharedcopper/renders`, its README.md: facts, missing models, errors) and the
  project's page (`PUBLIC_URL`/<org>/<repo>, when the server has `PUBLIC_URL`). It depends only on whether the project has a
  PCB, so it doesn't change with edits and always shows the newest renders.
- **When:** the README section rides in the tip commit SharedCopper makes for live edits. A push or mirror
  commit that changes it gets it put back in SharedCopper's next commit; on a mirror sync, a commit of its
  own ("Update README", by SharedCopper) is made at once and pushed. Not on a fetch from `/<org>/<repo>.git`: the
  pusher's next push would otherwise need a pull first.
- **Scope today:** one KiCad project per repository (the current B3b shape); every path
  `projects.ts isProjectPath` doesn't claim (not a KiCad file kind, an editor leftover, or under
  `.sharedcopper/`) passes through. Multi-project discovery, `tree.json`/`refs.json`, and the
  per-repo `mirrorMergePolicy` setting stay with Phase 2 / the rest of B3d below.

## Staged rollout

1. **Phase 2 (with accounts + orgs, [accounts-hosting-parts.md](accounts-hosting-parts.md)):**
   - Back up active XB2 project; clean-slate Drizzle schema (`orgs`, `repos`, `repo_slug_redirects`, `kicad_projects`, `repo_refs`, `branch` on `git_commits`).
   - Implement canonical routing (`/<org>/<repo>`, `/<org>/<repo>/<path/to/project>`, `/-/` chrome, `/-/tree/<ref>/...`, `/-/blob/<ref>/...`, `/-/raw/<ref>/...`, `repo_slug_redirects`, `Sec-Fetch-Dest: image`).
2. **B3d (Repo passthrough & multi-project git):**
   - [x] B3d-1 (2026-12-06, ahead of Phase 2, one project per repo): `GitBridge` tree-overlay instead of `deleteall`; opaque files pass through pushes and mirror syncs (opaque-only commits taken even during live edits; mixed commits import only the project's part); a mirror whose new commits touch only opaque files is merged (`git merge-tree`) instead of diverging (the `auto-disjoint` policy, limited to opaque-vs-project for now); renders + README section (above).
   - Write `tree.json` + `refs.json`, cache opaque blobs on demand in R2, extract bucket-(2) assets, mount relative `../lib/` paths in the core VFS.
   - Support multi-project discovery + `sharedcopper.yaml`, disjoint-path pushes, two-phase multi-project push validation, per-repo `mirrorMergePolicy` (`auto-disjoint` / `ff-only`), and "Import from GitHub".
   - Repo Overview page (multi-board cards, inline `README.md` with `baseUrl`, P6 file browser).
3. **Phase 3 (Cloudflare):**
   - Deploy decoupled Repo DO + Repo Git Container alongside per-document KiCad DOs/Containers; enforce hosted repo size quotas and plan limits.
4. **After M13 (3D viewer) & B4 (Parts DB):**
   - Add R2-backed Git LFS for large `.step`/`.stl`/`.glb` files.
   - Tier 4b mechanical integration: multi-board + enclosure STEP/GLB assembly preview (`/<org>/<repo>/-/assembly`) reusing M13's OCCT WASM, DXF/STEP board-outline & keepout sync, and optional code-CAD preview (`.scad`/CadQuery).
   - Cross-board connector/interface checks and aggregate multi-board BOM/quotes.

## Things not to do

- Don't duplicate opaque files (`firmware/`, `docs/`, `cad/`) into `BlobStore` or `import_files` on git sync.
- Don't pack multiple KiCad boards and `repo.git` into one Cloudflare Container.
- Don't build a collaborative interactive B-Rep MCAD editor (Tier 4c is a separate product).
- Don't rewrite relative Markdown links when path-based `/-/blob/<ref>/...` + `baseUrl` handles them natively.
- Don't make a render-only commit on a `/git/<id>` fetch (the pusher would have to pull before pushing again), and never edit a README.md that has no SharedCopper markers.
