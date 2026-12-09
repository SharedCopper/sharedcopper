# B3b results: SharedCopper as a git remote

Plan: [plans/git-remote-b3b.md](../../plans/git-remote-b3b.md) (parity.md B3, B3b). Design: "Git remote" in
[collab-protocol.md](../design/collab-protocol.md). Usage and limits: [deploy.md](../deploy.md), "Git: clone,
pull and push a project". Linux runs on `sentinel` (rbuild checkout `~/build/KiCadWeb-e2ec952c`, the wasm core
of B3a's merged tree: B3b changes no core code), Windows runs on noook (Git for Windows), on 2026-11-27.

## What was built

- **`/git/<project id>`** (`server/src/main.ts` → `server/src/git.ts`): git's smart HTTP protocol (clone,
  fetch, pull, push; protocol v2, gzip) served by git's own `git http-backend` over a bare repository per
  project (`<data>/projects/<id>/git/repo.git`), behind the `GitBridge` seam. The same Host check as every
  route; no auth yet.
- **Commits from history** (`server/src/git-plan.ts`, `git-source.ts`): a commit is a state (schematic seq,
  board seq, imports applied); its files are the project download's for KiCad 10.0 (sheets and `.kicad_pro`
  from the schematic rebuilt at that seq, the board's export job, libraries and settings as of that import).
  Boundaries: the upload, every named version (its name the subject), every import (`Update files
  (<source>)`, its author), 30 minutes without an edit, and the live state at fetch time. Author: the
  commit's most frequent version author, the others `Co-authored-by`; committer `SharedCopper`; times the
  last version's; the message lists the versions and ends with `SharedCopper-Schematic/PCB/Imports` trailers.
- **The mapping** (`commits.jsonl`, `GitCommitStore`): SHA ↔ state, written before `master` moves; `master`
  follows its last line. Commits go in through `git fast-import` to a hidden staging ref.
- **Push**: git's `receive-pack` with SharedCopper's `pre-receive` hook (`server/git-hooks/pre-receive` →
  `server/src/git-hook.ts`, over a private socket with a per-push token). The server checks one ref
  (`master`), the base = the mapping's tip = the live state, fast-forward, every changed path a project file
  B3a keeps there, then imports through B3a (`importFiles` with a new `accept` callback for the last checks:
  the path set after the import must be the pushed tree's), all in one synchronous call. `master` is then
  the pushed commit; the mapping takes it after receive-pack moved the ref (`push-pending.json` across a
  crash). The server refuses to start if git is missing (2.31+) or the hook isn't executable, and moves
  `master` back if it ever moves without the hook taking the push (found on the first sentinel run: a hook
  without its executable bit is skipped by git, which then takes the push).
- **Found on the way**: KiCad's load errors reach JavaScript as a bare `WebAssembly.Exception`, so B3a's 422
  said "[object WebAssembly.Exception]"; it now says "(it isn't a file KiCad can load)" (`e635976`; the
  missing message is in ISSUES.md).
- **Image**: `git` in the runtime stage, `server/git-hooks/` copied.

## Tests

`server/test/git-test.ts` (`scripts/git-test.sh`): a server of this checkout on a copy of the ESP-XB2 head
project (the B3a fixture), the git command line as the client, live collaborators over the WebSocket (Alice
and Dave on the schematic, Bob on the PCB, each with a copy of the document in the test's core, applying the
broadcasts as a page does). **39 of 39 checks pass on Linux (git 2.43) and on Windows (Git for Windows
2.56.1, Node 26).**

| Step | Result |
|---|---|
| clone | the project's 17 files at KiCad's paths, each equal byte for byte to the project download (KiCad 10.0: sheet `20260306`, PCB `20260206`); one commit, "Uploaded esp-xb2-head" by the uploader, committer `SharedCopper <>` |
| pull after live edits | Alice (2 schematic versions) and Bob (1 PCB version): one commit "Edited the schematic and the PCB (3 versions)", author Alice, `Co-authored-by: Bob <>`, every version listed, the trailers name the state, the files have the edits |
| named versions | "Rev A" (schematic) and "PCB rev A": one commit each, in order, ending at that version; "Rev A"'s files are that version's |
| import (B3a, HTTP) | its own commit "Update files (ESP-XB2@9e93807)" by "ESP-XB2 thread", `SharedCopper-Imports: 1`, the replaced library listed and in the tree |
| push of a schematic change | one schematic version by the pusher, "Update files (git push <sha12>): edited 1 symbol"; the remote's tip is the pushed commit, `git status` clean, a pull brings nothing; both live schematic clients converge on the server's sheets; a live edit after it makes a commit whose parent is the pushed one and which changes only that sheet |
| library-only push | one import, no document version, the tip is the pushed commit, nothing new to fetch |
| restart | the same tip, nothing new to fetch, a new clone has the same SHAs (on Windows the stop is a hard kill: the mapping survives it) |
| the same history from scratch, twice | two copies of the data without `git/`, each cloned: the same 7 commits, SHA for SHA (pushed commits come back as import commits, as documented) |
| non-fast-forward | `git push`: git's own refusal; `git push --force`: "SharedCopper doesn't allow replacing existing commits. Run git pull, then push without --force." |
| live edit after the fetch | git refuses (fetch first); `git pull --rebase` and push: taken, the rebased commit is the tip |
| push racing a live edit | a proxy makes Bob's edit after the ref advertisement and before the push: refused, "SharedCopper has changes you don't have yet: PCB version 5 by Bob (Edited 1 footprint) / Run git pull, then push again."; nothing imported; the next fetch's tip is Bob's edit on the old tip; pull --rebase and push: taken |
| unsupported files | a README: "SharedCopper can't accept this push: README.md: not part of the KiCad project", then what SharedCopper keeps and "Fix the files above, commit, and push again."; a sheet KiCad can't read: "SharedCopper can't import this push: KiCad couldn't read the imported schematic (it isn't a file KiCad can load)."; the root sheet deleted: "deleted, but still referenced by a schematic sheet"; another branch: "SharedCopper only accepts pushes to master. Run: git push <remote> HEAD:master" |
| kicad-cli 10.0.8 on the last clone | `sch erc`: exit 0, 247 violations on 1 sheet; `pcb drc`: exit 0, 68 violations, 142 unconnected |

Times on Windows (noook, local server): first clone 1.9 s (makes the upload commit), later clones 0.7 s;
pulls with new commits 1.1–1.7 s, without 0.4 s; pushes 1.2–2.0 s; a clone that makes 7 commits from scratch
5–7 s. Each commit costs a schematic rebuild and export and a board export when its seqs changed (0.2–0.6 s
here); `fast-import` itself is a few ms.

## Everything else

`scripts/compare/b3b-all.sh` on sentinel, 2026-11-27 3:47–4:08 AM PST (11:47–12:08Z), all pass:
`git-test.sh` (git and kicad, above), `import-test.sh` (store, flow, Cairo, WebGPU), `collab-test.sh`
(Cairo and WebGPU; both re-saves through kicad-cli identical), `project-test.sh` (20 of 20 steps on each
renderer), `history-test.sh` (B1 and B1b), the image (`docker build`, git 2.47 from Debian trixie in the
runtime stage), `deploy-test.sh` on it, and `scripts/git-image-test.sh`: the container (non-root `node`
user) clones a project, takes a push through its hook ("Image | Update files (git push dfcb62f84b54):
edited 1 symbol") and a new clone's tip is the pushed commit. The git, collab, image, deploy and
git-image steps ran again on the commit with the reviewed messages (`0d981ab`).

The push and fetch messages were reviewed by Gemini 4 Neon; every suggestion was taken.

## Notes

- A push of a file that changed what the import can't express as edits (the test's first try edited a
  library symbol cached inside the sheet, `lib_symbols`) is taken, with B3a's note that the schematic after
  the import differs from the file; the next commit made from the history then shows that difference.
- Not built: per-user tokens (accounts phase 2), merging a push that doesn't build on the live state, a
  repository for a board uploaded alone, tags for named versions.
