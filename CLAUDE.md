# SharedCopper (KiCadWeb)

- **Move fast:** push to `master` and deploy without asking (user, 2026-11-24: "this project has
  permission to move fast"). Deploying: `master` builds `ghcr.io/cinderblock/sharedcopper` in
  `.github/workflows/build.yml`; the ops repo pins the image (Renovate bumps it) and deploys it
  (`docs/deploy.md`). Check the running revision on the service's `/healthz` after a deploy.
- **CI is off** while the repo is private (user, 2026-12-05: "keep ci builds disabled. We'll make it
  public again eventually"): Actions are disabled, so pushes build no image and deploy nothing. Don't
  re-enable Actions or start other paid builds; verify on `sentinel` instead.
- Heavy builds and browser tests run on `sentinel` through `rbuild` (`docs/build/README.md`).
- Plans: `plans/` (`prototype.md` is the main one). Anything that must stay private goes in
  `plans/private/` (its own private repo, ignored here), never in this repo.
- Upstream candidates: `docs/upstream/README.md`. A new or dropped patch in `patches/kicad/`, or a
  fix for another project, updates that list in the same commit.
