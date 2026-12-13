# Project thumbnails

## Goal

The app's lists show a thumbnail per project (user, 2026-12-11: "default should be 3d iso, not sure if it makes
sense to show anything default for sch only things... or maybe just "SCH"? or the U1 part number? definitely
user/project configurable").

- Lists: repo rows (`app/src/pages/repo-list.ts`: home, org, folder pages), project cards and lone-board rows
  (`app/src/boards.ts`).
- Default with a PCB: the 3D isometric front view. Schematic-only: open question 1.
- Configurable: open question 2.

## Environment

- Today's 3D views exist only on the `sharedcopper/renders` branch, drawn at **mirror syncs** (`git.ts`
  `updateRenders`, called only from the mirror path): a project without a mirror has none. 1200×900, ~175 KB each.
- The pieces to reuse: `models.ts` `BoardRenderer.prepare(board, files, views)` → `{inputs, draw}` (inputs = a hash
  of the board, project file, model files, library commit and view options); `git-source.ts` `ISO_VIEWS`.
  Warm render of ESP-XB2 at 1200×900 ≈ 1.5 s per view on sentinel (pcb-iso-renders.md Findings).

## Decisions

User, 2026-12-11:
- **Schematic-only default: the root sheet cropped to the symbol with the most pins.**
- **Configurable per project and per person**: the project's choice (repo settings), and each viewer's own
  override for every list ("always 2D top for me").

Claude's, from the code:
- **Own pipeline, not the renders branch**: thumbnails for every project, mirror or not, drawn from the live state
  (`GitProjectSource.state()/tree()`), 480×360 PNG.
- **Kinds**: `auto` (board → `iso-front`, else `schematic-part`), `iso-front`, `iso-back` (BoardRenderer,
  `ISO_VIEWS` angles, small), `pcb-top`, `pcb-bottom` (the renders' SVG plots, rasterized with resvg, already a
  dependency for MCP's `render_board`), `schematic-part` (root-sheet SVG, viewBox cropped to that symbol's box,
  padded to 4:3; SVG units are mm, page origin 0,0), `schematic-sheet` (the whole root sheet), `image` (uploaded,
  project only). A kind that needs a board on a schematic-only project falls back to `auto`; `schematic-part`
  with no symbols on the root sheet falls back to `schematic-sheet`; no 3D models module → `pcb-top`.
- **Most pins**: the core's schematic item list (`sch_collab.cpp`) gains `pins` (the placed unit's) and `power`
  per symbol; bbox is the listed one (with its fields). Ties: bigger box, then reference. Power symbols left out.
- **Seam**: `ThumbnailStore` (BlobStore backend, `projects/<id>/thumbnails/<sha256>.png`, index row per
  project + kind in a `project_thumbnails` table) and one `Thumbnails` service with a drawer per kind.
- **When**: event-driven, not validated on read. A document change (board → board kinds, schematic →
  schematic kinds, import → all) schedules a redraw of the kinds that project has drawn before, after 60 s
  quiet (at most 10 min of continuous editing); one draw at a time. A missing kind is drawn on first request.
  `THUMBNAIL_VERSION` bump → rows of an older version count as missing.
- **API**: `GET /api/projects/<id>/thumbnail[?kind=<k>]`: the stored one (stale allowed) with ETag and
  `Cache-Control: no-cache` (revalidates to 304); none yet → drawn then, awaited (queued). Same access headers as
  the renders route. `RepoSummary.thumbnail`: that URL for the repo's project (null: none).
- **Personal override**: the viewstate store (`viewstate.ts`: per account on the server signed in, localStorage
  signed out), key `lists`, `{ thumbnail?: kind }`; set on /settings. Applies to every list.
- **Lists**: repo rows (`repo-list.ts`), project cards (`boards.ts`). Lone boards: out of scope (asked: projects).
- **Who sets the project's choice**: repo owners (admin), like the rest of repo settings (the settings page is
  owners-only).

## Plan / steps

1. [x] Answers to the open questions (user, 2026-12-11).
2. [x] Server: `thumbnails.ts` (service, kinds, framing), `raster.ts` (resvg, shared with MCP), tables
       `project_thumbnail_choices` + `project_thumbnails` (migration `20261211171747_project_thumbnails`),
       `DocHost.onChange`, routes, `RepoSummary.thumbnail`, `THUMBNAIL_QUIET_S`. Core: `pins`/`power` on schematic
       item rows (`sch_collab.cpp`).
3. [x] App: `thumbnail.ts` (tile, loader with 503 retry and ETag reuse, personal kind), repo rows, project cards,
       repo settings card (choice + upload), /settings card.
4. [x] Tests: unit `server/test/thumbnails-test.ts` (4/4); e2e `scripts/thumbnails-test.sh` on sentinel 14/14 (PNGs
       checked by eye: 3D front, PCB top, main part); server unit suites, app unit tests and vite build pass; MCP
       e2e `render_board` passes after the raster.ts move. Docs: deploy.md, guide/projects.md.
5. [x] Copy review (Gemini 4 Neon) of the two settings cards and the guide section (2026-12-12): "generate" (as the
       **Generating** tile) not "draw", parallel hints (zoomed to, top/bottom, flat view, 2 MB), shorter image buttons,
       "Image uploaded and selected", a removed shown image says it's back to Automatic, the guide names **Repository
       settings**, **Uploaded image**, the no-PCB fallback for both scopes, and when **Generating** shows. Found by it
       and fixed: the repository settings' preview showed the owner's own view, not the project's choice
       (`thumbnailTile(..., { projectChoice: true })`). Kept: the disabled option's reason string (the control's API).
       Second round (51f8b16): a project without a PCB shows **Main part** (it said Automatic, which /settings doesn't
       offer), "a few seconds" not "a minute", card intros that start with a verb and say what overrides what,
       "schematic" in the two schematic hints. Skipped: trailing periods on server error strings.
6. [x] Committed f43f4d8, fix 1a7d05f (the image didn't copy the two app files the server now imports: smoke test
       of run 48838027759 failed, the server never listened). Image run 48844381894 succeeded.
7. [x] Deployed 2026-12-11 ~11:40 AM PST (19:40Z): ops Renovate run 48859676155 (by hand, `-f dry_run=false`,
       approved) committed ops 2266a92 (pin 1a7d05f); app.sharedcopper.com `/health` reports 1a7d05f. No public repos
       there, so no signed-out probe of a thumbnail.
8. [x] Existing projects fill in slowly on first view (no backfill: user, 2026-12-11, "just on view is fine"). Tiles
       now say **Generating** with an indeterminate bar while drawn, **No preview** when the drawing failed (server:
       503 drawing vs 500 failed, a failure kept 5 min or until the project changes); client waits up to 10 min, not
       12 tries. Commit 6dcd886 (unit test 5/5); image run 48863343900; live on app.sharedcopper.com in d828a58 (checked 2026-12-12 1:50 AM PST (09:50Z)).

## Findings / gotchas

- Sentinel's checkout of this worktree can't `build-kicad-wasm.sh build kicad-web-core`: "error: host protoc
  missing; run scripts/build-deps-wasm.sh first". `scripts/core-image.sh` (the image's core stage) instead.
- KiCad's raytracer trims to its block grid: a 480×360 3D view comes out 448×336 (the tile letterboxes it).
- Timings (sentinel, pic_programmer): 3D view 2.7 s cold (models fetched), ~0.35 s warm; PCB sides 80–140 ms;
  schematic 0.3–0.45 s.
- Out of scope, noted: lone boards (no project) get no thumbnail.
- `gh workflow run renovate.yml` on ops defaults to `dry_run: true` ("DRY-RUN: Would commit files to branch
  renovate/ghcr.io-apps"): a deploy needs `-f dry_run=false`.
- The server value-imports app/src files: each one must be COPY'd in the Dockerfile's runtime stage (the smoke test
  only shows `curl: (7) Failed to connect`, not the import error).

## Things not to do

- Don't hang thumbnails off mirror syncs or the renders branch.
- Don't render per op.
