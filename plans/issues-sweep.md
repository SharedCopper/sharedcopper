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

- Worktree `C:\Users\camer\.t3\worktrees\SharedCopper\issues-sweep-f2c7c727822c4a08`, branch `issues-sweep`, from
  `origin/master` `7ff8fe8`. Push to `master` (rebase first, never force).
- Heavy builds and tests on sentinel through `rbuild` (`docs/build/README.md`).

## Decisions already made (don't re-ask)

- Third-party build inputs: host what we need ourselves (e.g. cache by hash in our own ghcr/R2). Cloudflare is the
  only allowed third party. Any ops or infra change needs Cameron's yes per change.
- New or dropped `patches/kicad/` patches update `docs/upstream/README.md` in the same commit.

## Plan / progress

- [ ] 0. Claim all six entries in `ISSUES.md` (one commit).
- [ ] 1. KIPRJMOD for project fp-lib-table rows (`core-harness/src/project_sync.cpp` `LIBRARY_SOURCE`).
- [ ] 2. Silent server exit (git-test on Windows).
- [ ] 3. Build inputs off third-party hosts.
- [ ] 4. DRC marker positions wasm vs native.
- [ ] 5. vme-wren DRC item order.
- [ ] 6. Protobuf round-trip gaps.

## Findings / gotchas

## Open questions

## Things not to do

- No ops/infra change (Cloudflare, R2 buckets, DNS, compose) without Cameron's yes for that change.
