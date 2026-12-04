# B3c results: mirrors on GitHub or another git host

Plan: [plans/git-sync-b3c.md](../../plans/git-sync-b3c.md) (parity.md B3, B3c). Usage, settings and the GitHub
App's setup: [deploy.md](../deploy.md), "Mirrors: GitHub or another git host (B3c)". Linux runs on `sentinel`
(rbuild checkout `~/build/KiCadWeb-4ab2c52e`; B3c changes no core code: the wasm core from `scripts/core-image.sh`,
the image's cached core stage of master),
Windows runs on noook (Git for Windows 2.56.1, Node 26.13), on 2026-11-27.

## What was built

- **The seam, `GitMirror`** (`server/src/git-mirror.ts`): where a project's mirror is and the remote with its
  credentials for one sync. Two backends:
  - `GitHubAppMirror`: a GitHub repository through SharedCopper's GitHub App. Per sync, `@octokit/auth-app`
    (8.3.1) signs the App's JWT, finds the installation (`GET /repos/{owner}/{repo}/installation`) and asks
    for a token limited to that repository with `contents: write, metadata: read`; git then authenticates
    as `x-access-token`. `GITHUB_API_URL` and `GITHUB_URL` point it at GitHub Enterprise Server (or the
    test's fake GitHub).
  - `TokenMirror`: any HTTPS git host with an access token (GitLab, Gitea, Forgejo/Codeberg). The token is
    kept encrypted (AES-256-GCM, bound to the project) with the server's `MIRROR_KEY_FILE`.
  Credentials never reach argv or a URL: git gets them as `http.<origin>/.extraHeader` through
  `GIT_CONFIG_*`, with credential helpers and prompts off, only https (and http to loopback), objects
  checked (`transfer.fsckObjects`), stalls cut off; error text is scrubbed of the token.
- **The sync** (`FileGitBridge.syncMirror`, `server/src/git.ts`): B3b's commits and the tags up to the live
  state, then the mirror's branches fetched into hidden refs (`refs/sharedcopper/mirror/*`), then
  - behind or missing: `master` pushed to the mirror's branch;
  - ahead: the mirror's new commits imported through B3b's push path (`importCommit`, shared with the
    `pre-receive` hook: the same checks, B3a's import, source `mirror <host/owner/name> <sha>`), then
    `master` is that commit;
  - diverged: `master` pushed to `sharedcopper/<Pacific date>` (`-2`, ... if that can't fast-forward), the
    mirror's branch left alone; a merge there comes back in at the next sync;
  - ahead with files SharedCopper can't take (a README): "blocked", nothing moves, the reason kept.
  Then every tag is pushed; a tag the mirror has elsewhere is refused, never replaced. No push is ever
  forced. Fetch and push run outside the project's lock (clones and pushes of `/git/<id>` aren't held up by
  a slow host); a push refused because the mirror moved since the fetch starts the sync over once.
- **Tags** (`makeTags`, every B3b sync): an annotated tag per named version (`Rev A` → `Rev-A`), tagger
  SharedCopper at the name's time, on the first commit with that version, `SharedCopper-Version:
  schematic 12` in the message. Clones of `/git/<id>` get them too (B3b's "tags" item).
- **`MirrorService`**: per-project config in the database (`git_mirrors`, migration
  `20261127172905_git_mirrors`), the API (`GET/PUT/DELETE /api/projects/<id>/mirror`,
  `POST .../mirror/sync`), the schedule (each mirror when its last attempt is `GIT_MIRROR_EVERY_H` (24)
  old; a timer wakes at the next one due), a sync 5 s after a version is named, one sync at a time per
  project. A server with a project on the App but no `GITHUB_APP_ID`/`GITHUB_APP_PRIVATE_KEY_FILE`, or a
  token mirror but no `MIRROR_KEY_FILE`, refuses to start; setting such a mirror is a 400.
- **The project list**: one line on the project's card (`app/src/boards.ts`): "Synced with
  github.com/owner/name · 3:12 PM PST", or the diverged, blocked or error state in the danger colour.

## Tests

`server/test/mirror-test.ts` (`scripts/mirror-test.sh`): a server of this checkout on a copy of the ESP-XB2 head
project, `server/test/mirror-host.ts` as the git host (git `http-backend` behind HTTP Basic auth, and a fake
GitHub API that verifies the App's RS256 JWT against the test's key and mints per-repository installation
tokens), and the git command line as the mirror's users. **33 of 33 checks pass on Linux (git 2.43) and on
Windows (Git for Windows 2.56.1).**

| Step | Result |
|---|---|
| config | 8 bad settings refused with the reason (file://, http to another host, a token in the URL, no token, ssh, a repo not `owner/name`, a `sharedcopper/` branch, an unknown kind); no mirror is a 404 |
| token mirror | set: the answer has no token; the first sync pushes `master` (the host's tip = `/git/<id>`'s); the token isn't in the database file in clear; git authenticated as the token's user; a second sync: "Up to date" |
| ahead | a commit on the mirror (a symbol's value) is imported as schematic version 1 by its author, "Update files (mirror 127.0.0.1:<port>/gl/acme/board <sha>): edited 1 symbol"; SharedCopper's `master` is that commit; the live schematic has it |
| tags | a schematic and a PCB version both named "Rev A": one sync ("named", 5 s later) pushes `Rev-A` (on the imported commit) and `Rev-A-2` (the PCB's upload); clones of `/git/<id>` have both; annotated, tagger `SharedCopper <>`, the version in the message |
| diverged | an import here and a commit there: the mirror's `master` untouched, `sharedcopper/2026-11-27` = SharedCopper's `master`, the project list shows it; the next sync fast-forwards the same branch; a merge on the mirror comes back in ("1 library or settings file") |
| blocked | a README on the mirror: nothing imported, "Can't import commits from ... README.md: not part of the KiCad project."; removing it brings the mirror back in |
| tag conflict | `Rev-B` already on the mirror elsewhere: refused ("already exists"), the mirror's tag kept |
| GitHub App | the installation found with a valid JWT, a token asked for `["board-gh"]` with `contents: write`, git authenticated with it, `master` and the tags pushed; a repository without the App: "SharedCopper's GitHub App isn't installed on acme/other. Install it there." |
| restart | without the App env while a project uses it: the server stops at start-up saying so; with `GIT_MIRROR_EVERY_H=0.002` a sync runs on its own and pushes a new import |
| secrets, removal | no token, minted token, or Basic header in the server's log; `DELETE` removes the mirror |

## Everything else

`scripts/compare/b3c-all.sh` on sentinel, 2026-11-27 9:41–10:08 AM PST (17:41–18:08Z), all pass: `mirror-test.sh`
(33 of 33), `git-test.sh` (B3b, 39 of 39, and kicad-cli 10.0.8 ERC/DRC on its clone: exit 0), `hosting-test.sh`
(migrate 11 of 11, unload 16 of 16), `import-test.sh` (store, flow), `project-test.sh` (20 of 20 steps on Cairo
and on WebGPU, the project list included), the image (`docker build`, `@octokit/auth-app` in `server-deps`), `deploy-test.sh` and
`git-image-test.sh` on it. hosting-test's migrate step compares the old server's API with the new one's;
it now leaves out the new `mirror` field.

The project card's lines, the API's status messages and the README sentence were reviewed by Gemini 4 Neon.

## Notes

- Commits made on GitHub's web editor are ordinary commits: they come back at the next daily sync (no
  webhook until public hosting) and must pass the same checks as a `git push` to SharedCopper.
- SharedCopper's pushes don't run the mirror's GitHub Actions: GitHub runs a push's workflows from the
  pushed commit, and SharedCopper's commits hold only the KiCad project (no `.github/workflows/`); a
  mirror commit that adds a workflow is blocked like a README (2026-12-04; plan, "Findings").
- Open until accounts: anyone on the LAN can point a project's mirror at any repository the App is
  installed on (plan, "Left").
- Not built: webhooks (hosting phase 3), mirror settings in the UI (with accounts).
