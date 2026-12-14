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

1. [x] Archive: stream the volume to `P:\Projects\Archive\Personal\SharedCopper\sentinel-data-2026-12-10.tar.gz`
       (read-only on sentinel: `docker run --rm -v sharedcopper_data:/d:ro alpine tar cz -C /d .`).
       Done 2026-12-12 12:59 PM PST (20:59Z), Cameron: "yes". 20 MB, 909 entries, `gzip -t` clean; `tar tzf` shows
       `projects/{3282fb38ec,506620dc87,c8d170030a}`, `boards/{d805329c64,378cb7a2b1,d2d27ad3c9}`, `trash/`
       and `models3d/`. Indexed in `P:\Projects\Archive\README.md`.
2. [x] ESP-XB2 head moves to app.sharedcopper.com: Cameron, 2026-12-10: "have the XB2 thread get its data and
       migrate to the new shared copper". Handed 2026-12-10 3:58 PM PST to [XB2 head board: finish routing, crystal
       corner, JLC outputs](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/thread:mcp:46e27b19-7527-4745-9143-210c1bf0f67a:ed3ba9f8-cbc0-47f6-9420-9b842f2ae8b2:3):
       it reads `projects/3282fb38ec/git` from the volume (read-only; its last push was `349fcbe` = version 421 at
       3:18 PM PST, 22 minutes before sentinel broke) and re-creates the project on jackson. Done 2026-12-11: https://app.sharedcopper.com/cinderblock/esp-xb2-head (moved from
       `/cameron/` when the GitHub App linked the account, 2026-12-12), verified by that thread; its GitHub mirror
       `cinderblock/esp-xb2-head-pcb` holds both histories (merge `d61790b`). Steps 1 and 4–6 each need Cameron's yes.
3. [x] (folded into 2)
4. [x] ops, one commit: delete `servers/sentinel/stacks/sharedcopper/` and `sites.d/sharedcopper.tomsawyerlabs.com.caddy`;
       drop its rows and section in `servers/sentinel/stacks/README.md` and `servers/sentinel/README.md`, the
       `sharedcopper.tomsawyerlabs.com` LAN record in `unifi/config/tomsawyerlabs.yaml`, and the sentinel sentence in
       `cloudflare/config/projects/sharedcopper.yaml`. Deploys don't remove a dropped stack (camptool's retirement,
       ops `f9bd0706`, is the model to check).
       Done 2026-12-12 4:27 PM PST (00:27Z), Cameron: "yes": ops `ea2af7a9` (pushed from a clean worktree: the
       shared checkout's pre-push `cloudflare-dry-run` refuses while other threads have uncommitted cloudflare/
       files). UniFi DNS Sync succeeded. Server Deploys run 49045731119 first failed: uberfall's and steamboat's
       runners hit `RemoteCertificateNameMismatch` talking to GitHub in host-key-reports, which skips every deploy;
       a re-run of the failed jobs passed (all 7 servers deployed). The container still restarts: step 5.
5. [x] On sentinel: `docker compose -p sharedcopper down`; keep the `sharedcopper_data` volume until step 1's
       archive is checked, then remove it.
       Done 2026-12-12 (Cameron: "yes"): container, `sharedcopper_data` volume and both app images removed (the
       first `docker images -q` took one repo only, so the images went by ID). Nothing `ghcr.io/*/sharedcopper` left.
6. [x] GitHub: delete the ops secret `SENTINEL_SHAREDCOPPER_GITHUB_APP_KEY_B64` and the GitHub App
       "SharedCopper Sync (sentinel)" (https://github.com/settings/apps/sharedcopper-sync-sentinel).
       Secret deleted 2026-12-13 (Cameron: "yes"). Cameron deleted the App (id 6049881) 2026-12-13; the API now answers 404.
7. [x] SharedCopper repo: drop sentinel-instance mentions in `docs/deploy.md` and plans that describe it as live.
       Done 2026-12-13: `build.yml` (header, smoke-test host, the summary's pin hint), `docs/deploy.md`, `scripts/deploy-test.sh`
       and `prototype.md` D1. Dated records (results docs, ISSUES.md, older plan notes) stay as history.

## Sentinel as a compute backend (parked option)

Cameron, 2026-12-10: "write down as an option. bring it up in the future if we're hitting compute constraints".
Not planned or built; raise it when jackson's CPU or memory limits autoroute, DRC, exports or renders
(pointer in CLAUDE.md).

Idea: jackson stays the only app server; heavy jobs (Freerouting autoroute, DRC, `kicad-cli` exports, 3D
renders) run on sentinel's CPUs on users' behalf. Recommended shape: a `ComputeBackend` seam in the server with
the in-process worker pool as one backend and a remote worker (sentinel, authenticated, reached over the LAN or
a tunnel jackson already has) as the other. Needs its own plan and Cameron's yes before any work.
