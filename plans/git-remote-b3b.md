# B3b: SharedCopper as a git remote

Parent: [parity.md](parity.md) B3 (B3b). Ordered by the user 2026-11-26, step 2 of 3 ("Do all 3 in
order"); step 3 is the accounts plan's phase 1. Branch `worktree-agent-a05a6262944c54c60`, sentinel
checkout `~/build/KiCadWeb-e2ec952c`.

## Goal

`git clone https://<host>/git/<project id>` gives the project's files as KiCad lays them out; `git pull`
brings live edits as commits; `git push` of a fast-forward imports the pushed files as one version per
document (B3a), Overleaf git-bridge style.

## Decisions already made (don't re-ask)

User, 2026-11-25 (parity.md B3) and the 2026-11-26 brief:
- Smart HTTP; commits from history: one per named version, one for the live tip at fetch time, one per
  import (its `source` recorded); automatic versions grouped so the log reads well. Deterministic: same
  history, same SHAs; the SHA ↔ seq mapping persisted. Author = the version's author, committer =
  SharedCopper.
- A push is taken only as a fast-forward of the commit for the current live state, imported through
  B3a as one version per document with source `git push <sha>`; the remote's tip is then the pushed
  commit. Anything else: rejected, "pull first". Files B3a can't express: rejected with the reason.
- A well-trodden git server (`git http-backend` over a bare repo), behind a seam (`GitBridge`). No auth
  yet (LAN-only, the same Host check); per-user tokens with accounts (phase 2). Projects only.

Claude, 2026-11-27 (this thread):
- **Format: KiCad 10.0**, as the project download's default (the files users' KiCad opens). A version
  that can't be saved for 10.0 without loss fails the fetch with the export's report (never a lossy
  copy: pushing it back would import the loss).
- **State** of a commit = (schematic seq, board seq, imports applied): library-only imports change no
  document seq.
- **Grouping**: commit boundaries at named versions, imports (their own commit), a 30-minute gap
  between edits, and the live tip at fetch time. A group's author is its most frequent author, the
  others `Co-authored-by` trailers; times are the last version's (UTC); emails empty (`Name <>`) until
  accounts exist. Trailers name the state (`SharedCopper-Schematic: <seq>` ...).
- **The mapping is the truth, the ref follows**: `commits.jsonl` (sha, state, kind); new commits go
  through `git fast-import` to a hidden staging ref, are appended to the mapping, then `master` moves.
  On every sync `master` is reset to the mapping's last commit if they differ (crash between writes).
- **Push**: `pre-receive` hook (static `server/git-hooks/pre-receive`, `core.hooksPath` set per
  request) runs `server/src/git-hook.ts`, which asks the server over a private socket (named pipe on
  Windows) with a per-push token. The server checks, synchronously with the import (no live edit can
  interleave): one ref (`master`), old = the mapping's tip, live state = that commit's state (else "pull
  first", naming the versions), fast-forward, every changed path a project file B3a keeps at that path
  (the path set after the import must equal the pushed tree's); then imports (B3a, `accept` callback
  for the last checks before applying). The mapping gets the pushed commit after receive-pack moved
  the ref (a pending file covers a crash in between).
- One lock per project around syncs and receive-packs; upload-pack runs unlocked.

## Plan / steps

1. [x] Claim (5db54bb), plan.
2. [x] Server: DocSession (`versions`, `projectFileAt`, `exportSchematicAt`), ProjectStore (`filesAt`,
   import `accept` + `sheets`), `git-plan.ts` (timeline, grouping, messages), `git.ts` (seam, file
   backend, http-backend, sync, push), hook, main.ts route, Dockerfile git (b372efd).
3. [x] Tests: `server/test/git-test.ts` + `scripts/git-test.sh`: 39/39 on sentinel and on noook (Git for
   Windows); kicad-cli 10.0.8 ERC and DRC run on the clone.
4. [x] Docs: deploy.md, collab-protocol.md, README, b3b-results.md, parity.md B3, accounts plan.
5. [x] Copy review (Gemini 4 Neon, every suggestion applied: 4139afd), regression suites
   (`scripts/compare/b3b-all.sh`: all pass, git/collab/image/git-image again on 4139afd).
6. [x] Merged to master (`67c4613`), CI green: https://github.com/cinderblock/SharedCopper/actions/runs/45996260781 (2026-11-27). Not deployed (the user deploys).

## Findings / gotchas

- fast-import and `git fsck --strict` accept empty emails (`Alice <>`) (Git for Windows 2.56).
- **git skips a hook without its executable bit and takes the push** (first sentinel run: "hint: The
  '.../pre-receive' hook was ignored because it's not set as executable", master moved, nothing
  imported). A file added on Windows has no x bit unless `git update-index --chmod=+x`. Now the server
  refuses to start without it, and moves master back if it moves without the hook's yes.
- The test's proxy (the race) must not share a process with `spawnSync("git")`: the push waits on a proxy
  whose event loop is blocked (deadlock).
- In the playwright image the test's output dir sits in an rbuild checkout whose `.git` points outside the
  container: `git ls-remote` there fails ("not a git repository"); `GIT_CEILING_DIRECTORIES` fixes it.
- KiCad's parse errors reach JavaScript as a bare `WebAssembly.Exception` (ISSUES.md; fed689c).
- Editing `(property "Value" ...)` inside `lib_symbols` (the sheet's library cache) is not an item edit:
  B3a imports it with "differs" (the push is taken with a warning).

## Open questions

(none yet)

## Things not to do

- Don't hand-roll the pack protocol. Don't write to the live server or the ops repo.
