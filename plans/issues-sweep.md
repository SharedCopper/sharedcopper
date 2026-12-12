# ISSUES.md sweep (2026-12-12)

## Goal

Work through six `ISSUES.md` entries (Cameron, 2026-12-12, low priority), each claimed first, fixed with tests, and
removed or marked fixed in its fix commit:

1. A project's own footprint libraries resolving `${KIPRJMOD}` against the wrong project in the page.
2. The server exiting silently during the git remote test on Windows.
3. Image builds depending on ftp.gnu.org / ftpmirror.gnu.org and snapshot.ubuntu.com being up.
4. DRC marker positions differing wasm vs native on two boards.
5. vme-wren: one DRC violation's item order differs from kicad-cli.
6. Protobuf round-trip gaps for collaboration ops.

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\SharedCopper\issues-sweep-f2c7c727822c4a08`, branch `issues-sweep`. Push to
  `master` (rebase first, never force).
- Sentinel tree `~/build/SharedCopper-80de24ec` (rbuild's). Seeded with `build/src/kicad` from `…-3feafb5e`;
  `build/prefix-core/` holds the previous core (before #1) for before/after runs; `.cache/testboards/esp-xb2-import`
  rebuilt by `scripts/testboards/esp-xb2-import.sh` (no sentinel tree had it any more).
- KiCad patch work: `upstream/kicad` branch `issues-sweep-web` = `kicad.lock` commit + `patches/kicad` (git am;
  format-patch round trip verified identical). The shared `web` branch is stale (33 patches): don't use it.

## Decisions already made (don't re-ask)

- Third-party build inputs: host what we need ourselves (e.g. cache by hash in our own ghcr/R2). Cloudflare is the
  only allowed third party. Any ops or infra change needs Cameron's yes per change.
- New or dropped `patches/kicad/` patches update `docs/upstream/README.md` in the same commit.
- #3 lives in the image's own public ghcr package (`ghcr.io/sharedcopper/sharedcopper`, tags `inputs-<hash>` and
  `base-<name>-<hash>` beside `:buildcache`): no new package, no ops change. ops Renovate follows `:latest` only.
- #3 leaves the toolchain and deps stages for now: any change there (or to `scripts/lib`, which deps copies) rebuilds
  KiCad in CI for hours. Their inputs are mirrored already; switching them waits for a change that rebuilds them.

## Plan / progress

- [x] 0. Claim all six entries (`7030ff4`).
- [x] 1. KIPRJMOD (`52f4f43`): `project_uri.h`; `scripts/project-libs-test.sh` 6/6 missing before, 6/6 found after.
- [x] 2. Silent server exit: not reproduced (Windows 6/6, Linux 1/1, 46/46 each). Diagnostics committed (core
      onAbort/onExit always logged, server's unasked exit logged, git-test records the exit code), fixture script
      `scripts/testboards/esp-xb2-import.sh`; ISSUES entry kept open, unclaimed, with what the next run will say.
- [x] 3. Build inputs: mirror (`scripts/inputs/`), base images (`docker/base/`, `scripts/bases.sh`), CI steps. Image
      built on sentinel with local bases and smoke-run (health, git 2.47.3, 84 fonts). ftp.gnu.org entry removed; the
      snapshot entry narrowed to the toolchain/deps stages and unclaimed. Pushed (`a2711cc`, `95b4fb5`); CI run
      48963837431 success, mirror `inputs-7b8d1bb1fdeb` and both bases in ghcr; a fetch with a dead upstream URL
      came from the mirror. jackson still on `d828a58` until Renovate bumps ops (not ours to push).
- [x] 4. DRC markers: patch 0104 (PACKED_RTREE tie-break). m0 suite: tinytapeout and api_kitchen_sink native == wasm
      == oracle-det (0104 added to oracle-det's set).
- [x] 5. vme-wren: native now equals stock kicad-cli (DRC); but the wasm core's vme-wren DRC varies run to run at 8
      threads and differs from native at 1 thread (drc-repeat): new ISSUES entry, old one removed.
- [x] 6. Protobuf round trip: patches 0105 (rect corners), 0106 (footprint groups, constraints, dimensions), 0107
      (net-tie text, rule area copper settings; two proto fields). Collab smoke fidelity: 52,125/52,136 identical, the
      rest board-level groups (own ISSUES entry). Project-sync smoke: no rectOrderOnly; the corner-normalizing
      workarounds removed from project_sync_script.cpp, summary.py, mcad-smoke and the cvpcb, fields-table,
      project-sync and history browser tests.
- [x] 7. Workaround removal verified on sentinel: project-sync smoke PASS (native == wasm), mcad 38/0, project-sync,
      cvpcb and fields-table browser tests pass; history bench 26/26, ops 39/39, cairo 38/39 with the restore checks
      passing raw. The one failure (B1b revert skips the GND zone too) comes from `a8344e6`'s automatic refill:
      logged in ISSUES, not ours. Pushed `a5c31a2` (#4/#5), `f9f0c4e` (#6), `8821691`; CI run 48976012708
      (`b5fdba6`, includes them, KiCad libraries rebuilt) success. Deploy waits on Renovate's ops bump.
- [x] 8. Follow-up (Cameron, 2026-12-12: "Windows: keep it working, don't spend much time on it"): #2's entry marked
      low priority, act only if it recurs (`55618db`).
- [x] 9. Finish #3 (Cameron asked "how is it missing?"; the deferral reason was weak: CI is free and 0104-0107 had
      already rebuilt KiCad). `docker/base/toolchain.Dockerfile` (emsdk + apt from the snapshot for every call +
      naga + emdawnwebgpu); the Dockerfile's toolchain stage and `docker/emsdk.Dockerfile` build FROM it (the naga
      stage and the kicad-libs emdawnwebgpu step are gone); `deps.sh` fetches through `fetch_input` (mirror first);
      `native.Dockerfile` uses APT::Snapshot for every call; `bases.sh check` covers docker/*.Dockerfile; CI's
      toolchain-diff step removed. Fixes the two toolchain ISSUES entries; new entry for the hosts still used
      (GitLab, GitHub git, Docker Hub, npm). Sentinel: base built (installs from the snapshot), emsdk image has
      naga 30.0.2, emdawnwebgpu and ninja 1.11.1 (`apt-cache policy` lists only the snapshot), native image builds
      (gcc 13.3, wx 3.2.4), the Dockerfile's deps stage builds with 0 downloads from upstream. Pushed `168e1ed`; its run failed
      the Temurin-pin check (it expected the pin in every base) and `cb03425` fixed it: CI run 49024930983 success,
      2026-12-12 12:53–2:30 PM PST (20:53–22:30Z), KiCad's libraries rebuilt on the new toolchain;
      `base-toolchain-d6c5e6cb9b31` is in ghcr.

## Findings / gotchas

- #1: in a page the board loads into `/work/N` and the schematic into `/work/schM`; the board's project is the active
  one, so `${KIPRJMOD}` named the board's folder even for the same project.
- #2: the server ran its cores with `printErr` swallowed unless `SHAREDCOPPER_CORE_LOG`, and Emscripten writes an
  abort's message through `printErr`, so a core abort said nothing. An exit() inside the core only sets
  `process.exitCode`. A crash of node.exe itself prints nothing: only the parent's exit code tells (git-test now keeps
  it; on Windows an NTSTATUS like 0xc0000005).
- #3: anonymous ghcr blob GETs work for the public package (`/token?scope=repository:sharedcopper/sharedcopper:pull`,
  then `/v2/.../blobs/sha256:<pin>`), so a pin alone fetches its file.
- #4: `scripts/core-image.sh` exported only the page modules; the comparisons need the wasm CLI (`core-harness.js`):
  `WITH_CLI=1` builds it in the core stage's tree. No sentinel tree has a wasm sysroot (deps) any more.
- #6: the lost thermal_gap was on a keepout: `ZONE::Serialize` sends copper settings only for copper zones, but a rule
  area's file holds them too. Groups inside a footprint can't use `board->ResolveItem` (a footprint being built
  hasn't given the board its items), so they resolve among the footprint's own children.
- The history suite's bench step works again now that the repo is public (codeload answers); its ISSUES entry
  ("old server code is fetched without auth") removed in its own commit.
- Two ISSUES run ids were checked: 48269841871 was a run Cameron cancelled after 20 s (the snapshot failure is real
  but that id is not the failed run).

## Open questions

## Things not to do

- No ops/infra change (Cloudflare, R2 buckets, DNS, compose) without Cameron's yes for that change.
