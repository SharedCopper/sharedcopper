# SharedCopper

- **Move fast:** push to `master` and deploy without asking (user, 2026-11-24: "this project has
  permission to move fast"). Deploying: `master` builds `ghcr.io/sharedcopper/sharedcopper` in
  `.github/workflows/build.yml`; the ops repo pins the image (Renovate bumps it) and deploys it
  (`docs/deploy.md`). Check the running revision on the service's `/health` after a deploy. Merged to `master`
  with a green build is done: the deploy follows on its own, so don't hold a thread open for it (user, 2026-12-12).
- **The repo is public**: `github.com/sharedcopper/sharedcopper` (user, 2026-12-09), so CI runs free on
  GitHub's standard runners. The old private `cinderblock/SharedCopper` is archived: never push to it.
- Heavy builds and browser tests run on `sentinel` through `rbuild` (`docs/build/README.md`).
- app.sharedcopper.com (jackson) is the only instance. If jackson hits compute limits (autoroute, DRC,
  exports, renders), raise the parked option of sentinel as a compute backend jackson calls for users
  (user, 2026-12-10; `plans/retire-sentinel-instance.md`). Don't build it unasked.
- Plans: `plans/` (`prototype.md` is the main one). Anything that must stay private goes in
  `plans/private/` (its own private repo, ignored here), never in this repo.
- The editors have their own modern web UI. KiCad guides how they behave, not how they look, and how it feels to
  use comes first (user, 2026-12-28).
- Upstream candidates: `docs/upstream/README.md`. A new or dropped patch in `patches/kicad/`, or a
  fix for another project, updates that list in the same commit.
