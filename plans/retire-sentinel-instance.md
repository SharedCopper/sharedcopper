# Retire the sentinel instance; jackson (app.sharedcopper.com) is the only one

## Goal

Cameron, 2026-12-10: "retire sentinel and move everything to jackson", "and/or use sentinel as a compute
backend that jackson can call on behalf of users". The compute-backend idea is its own design (section below);
retiring the instance doesn't wait for it.

## Environment

- Sentinel's instance: ops `servers/sentinel/stacks/sharedcopper/`, `sharedcopper.tomsawyerlabs.com` (LAN only),
  loopback :9083, volume `sharedcopper_data` (61 MB).
- Since the 2026-12-10 3:40 PM PST (23:40Z) deploy it crash-loops: the image refuses its pre-repo-model
  `/data/sharedcopper.db` ("back up the data dir, then start with an empty one").

## What's in sentinel's data (read 2026-12-10, read-only)

- `boards/d805329c64` "ESP-XB2 head" (uploaded by the ESP-XB2 thread), project `3282fb38ec`, edits up to
  snapshot 421. The only named board: this is what "move everything" carries.
- `boards/378cb7a2b1`, `boards/d2d27ad3c9`: no `meta.json`, test uploads. Archive only.
- `projects/506620dc87`, `projects/c8d170030a`: schematic-only, no named board. Archive only.
- No mirror remotes in `projects/*/git/config`.

## Steps (each needs Cameron's yes for that change; none given yet)

1. [ ] Archive: stream the volume to `P:\Projects\Archive\Personal\SharedCopper\sentinel-data-2026-12-10.tar.gz`
       (read-only on sentinel: `docker run --rm -v sharedcopper_data:/d:ro alpine tar cz -C /d .`).
2. [ ] Export ESP-XB2 head at its latest edit: on sentinel, a throwaway container of the last image that reads
       this data (`e60ce37`, digest `sha256:95c5c9a9…`) on a copy of the volume, loopback only;
       `GET /api/projects/3282fb38ec/download?format=native` (zip), then remove the container and the copy.
3. [ ] Upload that zip to app.sharedcopper.com under Cameron's account.
4. [ ] ops, one commit: delete `servers/sentinel/stacks/sharedcopper/` and `sites.d/sharedcopper.tomsawyerlabs.com.caddy`;
       drop its rows and section in `servers/sentinel/stacks/README.md` and `servers/sentinel/README.md`, the
       `sharedcopper.tomsawyerlabs.com` LAN record in `unifi/config/tomsawyerlabs.yaml`, and the sentinel sentence in
       `cloudflare/config/projects/sharedcopper.yaml`. Deploys don't remove a dropped stack (camptool's retirement,
       ops `f9bd0706`, is the model to check).
5. [ ] On sentinel: `docker compose -p sharedcopper down`; keep the `sharedcopper_data` volume until step 1's
       archive is checked, then remove it.
6. [ ] GitHub: delete the ops secret `SENTINEL_SHAREDCOPPER_GITHUB_APP_KEY_B64` and the GitHub App
       "SharedCopper Sync (sentinel)" (https://github.com/settings/apps/sharedcopper-sync-sentinel).
7. [ ] SharedCopper repo: drop sentinel-instance mentions in `docs/deploy.md` and plans that describe it as live.

## Sentinel as a compute backend (separate design, not started)

Idea: jackson stays the only app server; heavy jobs (Freerouting autoroute, DRC, `kicad-cli` exports, 3D
renders) run on sentinel's CPUs on users' behalf. Recommended shape: a `ComputeBackend` seam in the server with
the in-process worker pool as one backend and a remote worker (sentinel, authenticated, reached over the LAN or
a tunnel jackson already has) as the other. Needs its own plan and Cameron's yes before any work.
