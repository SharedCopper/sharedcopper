# Gate speed: less time waiting on sentinel per increment

**Done 2026-12-18.** Left as ideas, not started: `schview` and `selection-smoke` (Long steps), the CI links below.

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
- sentinel through `rbuild` (sentinel-build skill), tree `~/build/SharedCopper-66afff95`. `m10-all.sh` takes
  `~/build/.m10-run.lock` per step. Run scripts, statuses, and logs: `~/ephemeral/sharedcopper/gate-speed/`.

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

- **`deploy` needed packages another step installs**: `app/test/deploy.mjs` imports `server/test/test-org.ts`, but
  `deploy-test.sh` didn't install the server's packages, so in a fresh checkout it failed (`Cannot find package
  'better-auth'`) unless a browser suite had run first. Run 1's tiered gate hit it; `convert-test` installed them four
  minutes later, which hid it from then on. Fixed, and checked in tree B (never had them): fails before, passes after.

- **Parallel wasm exports collided in /tmp** (run 1): the core writes each export into
  `GetTempDir()/sharedcopper-pcb-export-<n>` (`sharedcopper-plot-<n>` for schematics), `<n>` counting per process, and
  the wasm harness (NODERAWFS) writes the container's real /tmp, so every job wrote `sharedcopper-pcb-export-1`:
  `BadZipFile`, empty or foreign files (`wasm: ['video.cad', 'video.d356', 'video.gbr']` for one Gerber job).
  `parallel-jobs.sh` now gives each job its own `TMPDIR` (the wasm harness reads it: checked by hand). The service
  is unaffected (each worker has its own in-memory filesystem).
- **Steps read other steps' output**: `collab-smoke` and `plotrefs` read `m0`'s oracle-saved boards
  (`build/compare/runs`), which a fresh checkout doesn't have (`FileNotFoundError ... build/collab/smoke.json`).
  The map now says `collab-smoke needs: m0`. The always set is 36 steps since M11 h.
- **A KiCad core change maps to every step** (no `kicad:pcbnew/zone.cpp` rule): M11 b's core commit selects all 80.
  Kept: when in doubt, run the step.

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

- **A push to `cinderblock/ops` deploys it at once** (2026-12-18). The approved apply was "in my gate run, once M11b
  and M11h are done"; pushing ops `7dc5ded6` at 05:28Z ran Server Deploys, whose sentinel job restarted dockerd at
  05:29:58Z, mid M11b's full gate. Its `placement` step (vme-wren half) failed with `error waiting for container:
  unexpected EOF`; M11b reruns it (the coordinator forwarded it). From now on a push to ops counts as applying the
  change: hold it until the approved moment. (Steamboat's job in the same run failed on a ghcr.io TLS handshake
  timeout, unrelated.)
- **The per-step lock must not deadlock old-style wrappers.** Gate scripts so far run `flock ~/build/.m10-run.lock
  bash -c '... m10-all.sh'`; a `step()` that takes the same lock on a new open file would wait on its own parent
  forever. `step()` skips the lock when the holder (from `/proc/locks`) is one of its ancestors.
- **The service image tag was global** (`sharedcopper:m10`): with steps of two gates interleaving, another tree could
  retag it between `image` and `deploy`. Now per tree (`sharedcopper:gate-<tree>`, labelled for the GC).

## Plan

1. [x] Incremental compilation
   - [x] `.dockerignore`: `**/__pycache__`, `*.pyc`
   - [x] `common.sh`: shared ccache outside the checkout (`~/.cache/sharedcopper/ccache`, 20 GB), mounted into
         `in_image`, `CCACHE_BASEDIR=$ROOT`; native and wasm configures add `-ffile-prefix-map=$ROOT/=`
   - [x] Dockerfile: `RUN --mount=type=cache,id=sharedcopper-ccache-wasm` for kicad-libs and core (6 GB); CI keeps
         it in the Actions cache (`reproducible-containers/buildkit-cache-dance` v3.4.0, `actions/cache` v6.1.0)
   - [x] `core-image.sh` tags its core by content and records it (`build/wasm/core-image`); the gate's `image` step
         builds with `--build-context core=docker-image://<that tag>` (tested on sentinel with a toy Dockerfile: the
         local image replaces the stage)
   - [x] Measured cold, then warm in a second fresh tree (Measurements)
   - [x] CI: the ccache mount's round trip through the Actions cache (Measurements)
2. [x] Tiered gate
   - [x] `scripts/compare/gate-map.txt` (areas, always set, path rules, `+>` for add-only registration lists) and
         `scripts/compare/gate-steps.py` (`--base`, `--head`, `--explain`; refuses a step in no area)
   - [x] `m10-all.sh` refuses an unknown step name (it used to skip it silently)
   - [x] parity.md "Gate" section, docs/build/README.md
   - [x] Per-step gate lock (approved 2026-12-18): `m10-all.sh` queues for `~/build/.m10-run.lock` before each step,
         first come, first served (tickets in `~/build/.m10-run.queue`); an ancestor's whole-run hold (old-style
         wrappers, this plan's `run.sh`) counts as its own. Image tag per checkout. Tested on sentinel with a scratch
         lock: a 2-step run started during a 4-step one went right after the current step; a wrapper-held run didn't
         deadlock; a dead run's ticket is cleared. Doesn't touch M11b's or M11h's runs (their trees run their own
         `m10-all.sh` under their wrappers).
   - [x] Own tiered runs (35 of 35; 39 of 39 rebased), one full run (79 of 80, C6 is master's)
3. [x] Long steps: the clear wins are in. Left, with estimates below: `schview`, `selection-smoke`

## Long steps: causes, fixes, estimates

From M11h's logs (`~/build/SharedCopper-20fc50b9/build/logs/m10-all-<step>.log`, file times in `build/`):

| step | M11h | why | fix | expected |
|---|---|---|---|---|
| convert | 32 min | 27 min building `oracle-det` in the fresh tree (convert builds it on demand), 4 min converting | [x] oracles once per host (`build-native.sh`) | ~4 min (after the host has it) |
| (before the gate) | 55 min | `native-oracle` 1703 s + `native-oracle-det` 1619 s per fresh tree | [x] same | 0 after the first tree |
| pcb-exports-smoke | 22.5 min | 203 wasm export jobs one after another (17 min), kicad-cli + native 3 min | [x] wasm jobs 12 at a time | ~6 min |
| image | 22.5 min | `__pycache__` busted `COPY scripts/lib`: deps, KiCad, core rebuilt | [x] `.dockerignore`, core from core-image.sh | ~3 min |
| sch | 21.5 min | 21 schematics one after another (~35 s each, vme-wren 5.5 min), then difflib in the summary (~4 min) | [x] 4 at a time; GNU diff | ~7 min |
| m0 | 21 min | difflib on vme-wren's boards in `summarize.py`: 14 min | [x] GNU diff | ~7 min |
| schview | 14 min | references (kicad-cli plots + Node check) 7 min serial per project; browser comparisons 2 × 2 min | [ ] references per project in parallel, as sch | ~9 min (est.) |
| selection-smoke | 9.5 min | plan on esp-xb2-head 3.5 min, grid of clicks on vme-wren 5.5 min | [ ] native and wasm sides at once (they share no ports) | ~5 min (est.) |
| sch-exports-smoke | 9.5 min | wasm jobs one after another 5 min | [x] 12 at a time | ~5 min |
| placement | 7 min | browser test on two boards + the KiCad 10.0.8 round trip | [ ] none clear (browser, fixed ports) | 7 min |

Parallel runs change the suites' recorded wall times (informational, not checked). Expected full gate on a warm host:
~2 h 15 min (from 3 h 56 min); a tiered run that skips the corpus ~1 h 45 min; plus ~25 min less building before the
gate (oracles shared, ccache warm).

## Tiered gate on history (`gate-steps.py --base <c>^ --head <c>`)

Always set: 34 steps (31 smokes, jobs, app, image, deploy); full: 78. M11 increments: f6, f5, f2, f1 and c3 select 73
(everything but the corpus: convert, convert-test, sch, m0, plotrefs ≈ 76 min); c5, c4, f4, f3, a1-a5 select all
78 (they change KiCad model files, `harness.cpp`, `cli_main.cpp` or `import_*`, which the corpus runs). Browser suites
nearly always all run: increments touch shared app files (`ui.ts`, `protocol.ts`, `style.css`), and the schematic
pages import `collab/session`, `controls`, `menu`. Narrowing that needs per-suite import tracing (not done; a guess
would under-select).

## Proposals

1. **BuildKit GC on sentinel** (approved, applied 2026-12-18 05:29Z: see Findings) (`/etc/docker/daemon.json`, `builder.gc`): today `defaultMinFreeSpace: 200GB` while
   the disk has ~106 GB free, so each GC pass prunes toward the 20 GB reserve and the KiCad layers and cache mount
   don't survive. Proposed: only `defaultReservedSpace: "20GB"` → `"60GB"` (GC still frees disk, but keeps the
   60 GB most recently used: a few core chains (~8 GB each) and the ccache mount), then `sudo systemctl restart
   docker` between gates (live-restore keeps containers up, but a running `docker build` or `docker run` step would
   fail). Applied (ops `7dc5ded6`).
2. **Short reruns waiting behind a full gate** (approved 2026-12-18, built): the lock per step, first come, first
   served, instead of per gate. A rerun waits at most one step. Alternative not taken: a second lane on other ports
   (every test script would need a port base, and two browser suites at once raise the flake rate).
3. Disk: the per-checkout `.cache/ccache` dirs are gone (checked 2026-12-18 4 PM PST; not removed by this thread). Old,
   unlabelled `sharedcopper-core:*` / `sharedcopper:*` images stay: the disk has 299 GB free.

## Measurements (sentinel, run 1, 2026-12-18, snapshot `079340bb` on master `d9e5027`)

Builds, tree A (`SharedCopper-66afff95`) with an empty shared ccache, then tree B (a fresh clone at another path):

| build | cold (tree A) | second tree (B) |
|---|---|---|
| native harness | 20 min 27 s (1787 misses) | 57 s (1787 of 1787 hits) |
| oracle (pristine kicad-cli) | 19 min 5 s | 1 s (shared install) |
| oracle-det | 15 min 37 s | shared too (not rebuilt) |
| `core-image.sh` (deps, kicad-libs, core) | 19 min 31 s | 7 min 10 s after a KiCad patch change (ccache mount) |

A fresh tree's builds went from ~75 min to ~8 min. ccache size after all three native builds: 2.0 GB.

Gate steps, full run on that snapshot vs M11h's baseline: `convert` 4 min 14 s (32 min), `sch` 9 min 22 s (22),
`pcb-exports-smoke` 4 min 27 s (17; failed, see Findings), `schview` 13 min 56 s (14, unchanged). Tiered run (the
always set, 34 steps): 50 min 19 s, with four failures: the two export smokes (parallel jobs shared a temp folder),
`collab-smoke` (needs `m0`'s boards) and `deploy` (`better-auth` not found from the playwright image, not seen again
by hand; the full run's `deploy` passed).

Run 1's full gate: 2 h 34 min (08:32–11:06Z; M11h's was 3 h 56 min), `m0` 7 min 19 s (21). Red: the two export smokes
(fixed since) and `convert-test` C6 and `project` P20, master's at `d9e5027` (M11 b's merge fixes P20; C6 is in
ISSUES.md).

Run 2 (snapshot `90464070`: rebased on master `cae0a5e`, M11 b's core and KiCad patch changes since run 1), tree A:
native harness 7 min 22 s (incremental), oracles 1 s each (shared), `core-image.sh` 7 min 39 s (ccache mount).
Tiered gate (35 steps, the lock per step with no wrapper): 35 of 35 passed, 63 min 29 s (11:22–12:25Z).

Full gate on the same snapshot, split in two by a power cut (Progress): **79 of 80 passed**, red only `convert-test` C6
(master's, ISSUES.md). Part 1 12:25–13:33Z (53 steps), part 2 21:16–22:24Z (27 steps): 2 h 16 min together, against
M11 h's 3 h 56 min. `image` took 2 s on the recorded core (22 min).

Run 3 (`0a66b965`: rebased on M11 h): native harness 8 min 12 s, oracles 1 s each, `core-image.sh` 9 min 30 s after M11 h's
core and patch changes. Tiered gate, the always set plus `constraints`, `project-sync`, and `project`: **39 of 39**,
73 min 29 s (22:42–23:55Z). `pcb-exports-smoke` 6 min 51 s (22.5), `sch-exports-smoke` 4 min 56 s (9.5), `m0` 8 min 20 s.

CI "Build image", the core stage's 246 steps (it rebuilds on every push: the runners don't keep its layer):

| run | compiling the first 217 | whole stage |
|---|---|---|
| `e3548811`, before the merge | 12 min 37 s | 27 min 16 s |
| `2d7e4651`, the merge, empty ccache (saved 445 MB) | 13 min 44 s | 27 min 44 s |
| `c1584ffe`, ccache restored | 8 s | 18 min 59 s |

What's left there is linking the wasm modules, which ccache can't help. `kicad-libs` took 35 min with an empty ccache; it
has its layer cached until a KiCad patch changes, and then it compiles from the ccache too (not seen in CI yet).

## Open questions

1. ~~(1) and (2) above~~: both yes (2026-12-18).
2. `image`/`deploy` stay in the always set: up to ~5 min with the core reused, and they catch Dockerfile and server
   start-up breakage (and caught the missing install above).
3. ~~PCH vs cross-tree hits~~: no problem, the second tree's harness hit 1787 of 1787 (Measurements).

## Progress

- 2026-12-17 8:15 PM PST (04:15Z): baseline read, the two cache-busting causes found.
- 2026-12-17 8:35 PM PST (04:35Z): steps 1-3 committed (`4bdb676`, `33b03bf`, `285eed5`, `8d7d885`). Measurement and
  gate run queued on sentinel: `~/ephemeral/sharedcopper/gate-speed/run.sh` (status: `.../gate-speed/status`, logs
  beside it), tree `SharedCopper-66afff95` at `refs/keep/gate-speed`. It waits until M11b's gate and M11h's rerun are
  done and nothing else waits on `~/build/.m10-run.lock`, then: cold harness, oracle, oracle-det, core-image; a second
  fresh tree (`.../gate-speed/tree-b`) warm harness, shared oracle, core-image after a patch-subject change; the
  tiered gate (always set, 34 steps); the full gate. ~5 h.
- 2026-12-17 9:30 PM PST (05:30Z): the ops push for the BuildKit reserve deployed at once and restarted dockerd mid
  M11b's gate (Findings). Per-step lock written and tested; snapshot for the queued run moved to include it.
- 2026-12-18 2:10 AM PST (10:10Z): run 1's builds and tiered gate done (Measurements); its full gate is near the end.
  Fixed the four tiered failures' causes (`bd18a02`), rebased on master (M11 b's merge; backup ref
  `gate-speed-backup-pre-rebase`), added M11 b's zone steps to the map (`9046407`). Run 2 queued behind run 1:
  `~/ephemeral/sharedcopper/gate-speed/run2.sh` (status `status2`): incremental builds, tiered gate, full gate, the
  lock per step (no wrapper).
- 2026-12-18 5:34 AM PST (13:34:59Z): **sentinel lost power (a popped breaker, per the user)** during run 2's full
  gate, in `project`; back at 1:11 PM PST (21:11Z). **So that full gate is split in two.** Part 1 (12:25-13:33Z): 52
  steps passed, 1 red (`convert-test` C6, "overflow 7", master's: ISSUES.md). Part 2 (from 21:16Z): `project` and the 26
  steps after it, same snapshot (`90464070`), tree, and builds. Checked before resuming: the checkout passes `git
  fsck`, the core module still has its recorded sum, the only files the cut left empty are `project`'s own output
  (rewritten by the rerun), and nothing had written the shared ccache in the 10 minutes before.
- 2026-12-18 1:16 PM PST (21:16Z): rebased on master with M11 h (`0a66b965`, sentinel `refs/keep/gate-speed-3`; backup
  ref `gate-speed-backup-pre-rebase-2`), `constraints` steps in the map. Run 3
  (`~/ephemeral/sharedcopper/gate-speed/run3.sh`, status `status3`): part 2, then the rebased branch's builds and a
  tiered gate: the always set (36) plus `constraints`, `project-sync`, and `project`. `gate-steps.py` itself asks for all 82
  (this branch changes shared infrastructure); the full gate above, on the base before M11 h, stands in for that, as
  the coordinator asked. If sentinel goes down again: stop and report.
- 2026-12-18 3:57 PM PST (23:57Z): **merged to master** (`2d7e4651`), rebased over the AI assistant merge (it touches no
  gate, build script, or Dockerfile; only docs/build/README.md overlapped). CI "Build image" run 50414281706, cold
  ccache. The `deploy-test.sh` fix follows it.
- 2026-12-18 6:48 PM PST (2026-12-19 02:48Z): CI green for the merge (50414281706, 2 h 18 min from an empty ccache, the
  dependencies rebuilt too) and for `c1584ffe` (50421987041, 33 min), which has the `deploy-test.sh` fix. Test images,
  snapshot refs, and backup branches removed; `tree-b` goes with sentinel's 7-day cleanup of `~/ephemeral`.
