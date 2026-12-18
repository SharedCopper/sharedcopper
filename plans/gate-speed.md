# Gate speed: less time waiting on sentinel per increment

## Goal

Cut the time each SharedCopper increment spends waiting on sentinel (lead thread's brief, 2026-12-17, user
approved: "sounds reasonable. can we also do incremental compilation?"). Three parts, each its own commit(s):

1. Incremental compilation: one shared ccache, a BuildKit ccache mount in the Dockerfile (works in CI too), the
   gate's `image` step reusing the core already built; cold vs warm numbers recorded here.
2. Tiered gate: per increment, the core + smoke steps plus the suites for the paths changed (a path → step map next
   to `m10-all.sh`); the full `m10-all.sh` at milestone end and before shared-infrastructure changes.
3. The long steps: why each is slow, the standard fix, clear wins done, the rest estimated here.

## Environment

- Branch `gate-speed`, worktree `C:\Users\camer\.t3\worktrees\SharedCopper\gate-speed-18074acb5c7ea054` (noook).
- sentinel through `rbuild` (sentinel-build skill). Gates queue on `~/build/.m10-run.lock` (`flock`), each in its own
  rbuild tree `~/build/SharedCopper-<hash>`, scripted as `~/build/<name>-gate.sh` (e.g. `f6-gate.sh`).
- Tonight (2026-12-17): M11b's full gate holds the lock (until ~9:20 PM PST, 05:20Z), then M11h's 4-suite rerun
  (~30 min). Script/Dockerfile work only until both finish; don't touch their trees or status files.

## Decisions already made (don't re-ask)

- Approved by the user via the lead thread: shared ccache, Dockerfile cache mount, tiered gate, long-step fixes.
- Don't weaken what the full gate checks; only when it runs changes. Keep native == wasm.
- Ask before changing the gate lock itself, before deleting another thread's cache, and before changing sentinel's
  Docker daemon config (infrastructure).
- Merge to master after my own tiered run and one full `m10-all.sh` pass; then watch CI "Build image" to the end.

## Baseline (M11h's gate, 2026-12-17, tree `SharedCopper-20fc50b9`)

Gate 22:23:53Z → 02:19:57Z = 3 h 56 min. Long steps: convert 32 min, pcb-exports-smoke 22.5, image 22.5, sch 21.5,
m0 21, schview 14, selection-smoke 9.5, sch-exports-smoke 9.5, placement 7 (≈ 2 h 40 min); ~70 others ≈ 75 min.
Before the gate (`timings.log`): native-harness 1307 s cold, native-oracle 1703 s, native-oracle-det 1619 s, wasm
core stage ~17 min.

## Findings / gotchas

- **Why `image` took 22 min after the core was built** (`m10-all-image.log`): the `deps` stage's first step,
  `COPY scripts/lib scripts/lib`, missed the cache, so deps (535 s), kicad-libs (196 s) and core (288 s) all rebuilt.
  `scripts/lib/__pycache__/` appears during the gate (written 23:16Z, by the suites importing
  `export_compare.py`) and `.dockerignore` doesn't exclude it. `.pyc` files embed the source mtime, so the context
  differs between checkouts too: deps never hits the cache across trees. The core-image.sh build's 17 min was the
  same cold chain (deps 9 + kicad-libs 3 + core 5).
- **BuildKit GC evicts the build cache**: sentinel's `/etc/docker/daemon.json` has `builder.gc` with
  `defaultMinFreeSpace: 200GB`, `defaultMaxUsedSpace: 150GB`, `defaultReservedSpace: 20GB`. The disk has 106 GB free
  (2026-12-18 04:00Z), so every GC pass wants to prune down to the 20 GB reserve. Cache: 177 GB per
  `docker buildx du`. `docker system df` errors (`snapshot ... does not exist`). Infra: proposal below, not changed.
- **ccache per checkout misses across checkouts**: the native build passes absolute `-I$ROOT/...` paths, which differ
  per `SharedCopper-<hash>`, so a shared dir alone would not hit. Needs `CCACHE_BASEDIR=$ROOT` (paths under it are
  hashed relative), and `-ffile-prefix-map=$ROOT/=` so cached objects don't carry another tree's `__FILE__` paths.
- Per-checkout caches today: `SharedCopper-20fc50b9/.cache/ccache` 2.2 GB (M11h), `SharedCopper-432d498c/.cache/ccache`
  3.4 GB (M11b); emcache dirs empty (the wasm core is built in Docker). ccache 4.12.3 on sentinel.
- The Dockerfile sets `CCACHE_DISABLE=1` (no persistent cache in a plain `RUN`).
- The oracles (`native-oracle`, `native-oracle-det`, 28 + 27 min) are pristine KiCad at `kicad.lock`, rebuilt in each
  fresh tree.
- sentinel disk 2026-12-18 04:00Z: 1.8T, 106 GB free (under the 150 GB floor). Old `sharedcopper-core:*` and
  `sharedcopper:*` images (≈ 8 GB / 2 GB each, layers partly shared) go back 3 weeks; not mine, listed for the user.

## Plan

1. [ ] Incremental compilation (current)
   - [ ] `.dockerignore`: `**/__pycache__`, `*.pyc`
   - [ ] `common.sh`: shared ccache outside the checkout (`$XDG_CACHE_HOME/sharedcopper/ccache`), mounted into
         `in_image`, `CCACHE_BASEDIR=$ROOT`, size cap; native flags `-ffile-prefix-map`
   - [ ] Dockerfile: `RUN --mount=type=cache` ccache for deps/kicad-libs/core; CI keeps it across runs
   - [ ] `core-image.sh` tags its core by content; the gate's `image` step builds with
         `--build-context core=docker-image://…` (the core the suites ran on)
   - [ ] Measure cold, then warm in a second fresh tree
2. [ ] Tiered gate: `scripts/compare/gate-map.*` + `m10-all.sh` selection; parity.md and the threads' docs
3. [ ] Long steps

## Proposals needing a yes

1. BuildKit GC on sentinel (`/etc/docker/daemon.json`): TBD exact values.
2. Reruns waiting behind a 4-hour gate: TBD.

## Progress

- 2026-12-17 8:15 PM PST (04:15Z): baseline read, the two cache-busting causes found.
