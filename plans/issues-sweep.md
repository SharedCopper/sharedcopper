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
      snapshot entry narrowed to the toolchain/deps stages and unclaimed. Push and watch CI (mirror + base push steps).
- [ ] 4. DRC marker positions wasm vs native (needs native oracle + harness and the wasm build in the sentinel tree).
- [ ] 5. vme-wren DRC item order (same builds).
- [ ] 6. Protobuf round-trip gaps (KiCad API patches; collab smoke). Written on `issues-sweep-web`, uncommitted:
      footprint rect corners in library order (`PCB_SHAPE::Serialize`, rebake on Deserialize), footprint constraints
      and groups serialized (groups resolve members among the footprint's own items), dimensions resolved to their
      style (`kiapi::board::ItemTypeFromAny`). Left: net-tie text, zone thermal_gap; build and collab smoke.

## Findings / gotchas

- #1: in a page the board loads into `/work/N` and the schematic into `/work/schM`; the board's project is the active
  one, so `${KIPRJMOD}` named the board's folder even for the same project.
- #2: the server ran its cores with `printErr` swallowed unless `SHAREDCOPPER_CORE_LOG`, and Emscripten writes an
  abort's message through `printErr`, so a core abort said nothing. An exit() inside the core only sets
  `process.exitCode`. A crash of node.exe itself prints nothing: only the parent's exit code tells (git-test now keeps
  it; on Windows an NTSTATUS like 0xc0000005).
- #3: anonymous ghcr blob GETs work for the public package (`/token?scope=repository:sharedcopper/sharedcopper:pull`,
  then `/v2/.../blobs/sha256:<pin>`), so a pin alone fetches its file.
- Two ISSUES run ids were checked: 48269841871 was a run Cameron cancelled after 20 s (the snapshot failure is real
  but that id is not the failed run).

## Open questions

## Things not to do

- No ops/infra change (Cloudflare, R2 buckets, DNS, compose) without Cameron's yes for that change.
- Don't touch `scripts/lib`, `scripts/wasm/*` or the toolchain/deps/kicad-libs stages for #3 (CI KiCad rebuild).
