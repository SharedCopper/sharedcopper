# Builds on the build host clean up after themselves

## Goal

SharedCopper's builds on the build host leave behind only what the next build reuses (user, 2026-12-31: "all our builds should self clean what future builds wouldn't use").

## Decisions (don't re-ask)

- Only SharedCopper's images, removed by name. Never `docker system prune` or `docker image prune -a`: other projects and another person use that machine's images and build cache.
- `core-image.sh` keeps the current core and the one recorded before it (a gate may still be on it), and for each toolchain image the current one and the newest other. The gate keeps one service image per checkout. Older ones go as soon as a build replaces them (`scripts/images.sh`). The host's own GC of labelled images (5 days) stays as the backstop.
- Never prune the build cache by filter (Findings: it breaks the cache of the layers that stay). The host's BuildKit limit (150 GB) bounds it.
- No forced removal: docker refuses while a container uses an image.
- `scripts/images.sh` isn't in `scripts/lib/`, and `lib/common.sh` stays as it is: the Dockerfile's `deps` stage copies `scripts/lib`, so an edit there rebuilds the dependencies and KiCad, here and in CI. So the toolchain images (`ensure_image`) get no label; they are cleaned by name.
- Changing the build host's Docker daemon config is infrastructure: it needs the user's yes.

## Steps

1. [x] Scripts: `scripts/images.sh`, used by `core-image.sh`, `m10-all.sh`, the older `*-all.sh`, and `bases.sh build`. Logic checked with a stand-in `docker`, not yet on the build host.
2. [x] The roadmap thread agreed (2026-12-31), from reading the scripts, not the host:
   - Tags it needs: `sharedcopper-core:local`, the core recorded in `build/wasm/core-image`, and the gate image.
   - Keep in the checkout's `.cache/`: `testboards`, `models3d`, `idx-*`, and the current `emcache-<EMSDK_VERSION>`.
   - Keep in `build/`: `src`, `native`, `viewer`, `wasm` (all of it), `python`, `fonts`, `symlib`, `fplib`, `templates`, `autoroute`, `host`, `drc-bin`, `musl-math`, `board-module`. `build/wasm` and `build/native` cost hours to rebuild.
   - Keep `~/.cache/sharedcopper` (oracle, ccache).
   - Can go: `build/*-test`, `build/*-smoke`, the suites' output folders, and `build/logs` from before 2026-12-31. A folder on neither list: check what writes it before removing it.
   - Order: this thread measures and cleans first, then the roadmap thread starts a long gate. Don't hold the checkout's lock longer than needed, and tell it when done.
   - Its next landing also adds lines to `m10-all.sh` and `gate-map.txt`; whoever lands second rebases.
3. [x] Measured 2026-12-31 7:15 AM PST (15:15Z), Findings.
4. [x] Tested on the build host: `core-image.sh`, the gate's `image` and `deploy` steps, and `sch-suite.sh` on two projects (all results equal, 85 MB with the trim).
5. [x] Removed 33 old images by name; the script removed the replaced cores.
6. [x] Cleaned the checkout: 137 suite output folders. Handed back to the roadmap thread with its core restored.
7. [x] Build cache: hit by the next build. No safe way to bound only our part (Findings).
8. [x] Landed on `master` (0ce27675), "Build image" run 52996199384 passed on its second attempt: on the first, ghcr.io did not have the image yet a second after the push.

## Result (2026-12-31 8:05 AM PST, 16:05Z)

| | before | after |
|---|---|---|
| Disk free | 309 GB | 427 GB |
| Docker images, everyone's | 378.3 GB | 297.5 GB |
| Build cache, everyone's | 158.6 GB | 165.7 GB |
| Checkout | 37 GB | 12 GB |
| Unchanged `core-image.sh` | not timed | 2 s |
| Unchanged `image` step | not timed | 2 s |

A core build with a changed harness and the dependency layers cached took 177 s; one with nothing cached, 15 minutes. Free space also moves with other projects' work.

## Findings

- **Before** (2026-12-31 7:15 AM PST, 15:15Z): disk 1,431 GB used, 309 GB free. Docker listed 206 images at 378.3 GB, of which about 80 were SharedCopper's, and a 158.6 GB build cache, of which about 80 GB is SharedCopper's (29 core layers of about 1 GB, 12 of KiCad's sources at 1.7 GB). Checkout 37 GB, `~/.cache/sharedcopper` 4.6 GB.
- **An unchanged build made a new image.** Docker puts a build record with the time in each image, so its id changes even when every layer is cached: 12 `sharedcopper-core:id-*` images had the same layers. `BUILDX_NO_DEFAULT_ATTESTATIONS=1` (`scripts/images.sh`) leaves the record out.
- **Keeping "the newest other" core would have removed the recorded one**: the newest image wasn't the one `build/wasm/core-image` named. So `core-image.sh` keeps the one recorded before it.
- **Pruning some cache layers breaks the rest.** `docker buildx prune` with a filter for our steps unused for 48 h removed 5 layers (4.6 GB); the next unchanged core build then missed every step and took 933 s. The next one after that was fully cached (0.8 s). Reproduced with a 5-step toy build: two variants on a shared base, prune the unused one's last layer, and the other goes from 5 cached steps to 0. Removing images alone did no harm there. Pruning the toy's own layers, on our toolchain base, broke the core build's cache a second time: any prune of a layer on a shared base can do it.
- **The daemon's own BuildKit GC may do the same** when it trims at 150 GB, which is about where the cache is now. Not tested.
- **`build/compare-sch` was 15 GB**: `sch-suite.sh` kept a whole project copy (121 MB) for each of vme-wren's 36 sheets on each of 3 sides. Only the saved sheet and the log are read afterwards.
- `build/compare/runs` is input to `collab-smoke`, `history`, `plotrefs`, `app` and others: keep it.
- The autorouter project uses `sharedcopper-kicad10:<hash>`, and the router thread `sharedcopper-core:router-rules`: both stay.
- Changed cores are frequent: `patches/kicad` and `web/` had 29 commits since 2026-12-24, `core-harness/` 78.

## Open questions

- Does the daemon's BuildKit GC also break the cache when it trims at 150 GB? If full rebuilds show up without a changed base, test it. The fix would be a daemon config change (the user's yes).

## Left alone

- In the checkout's `build/`: `oldargs`, `rules`, `project-swap-native`, `pin-planner-test` and loose `*.log` files: nothing on `master` makes them again.
- Our `ghcr.io` images pulled by digest: they may be a deploy's.
- The host's GC label has the host's name in it, so new lines with it can't be published. Only the two scripts that had it use it; the older `*-all.sh` remove their image at the end instead.
