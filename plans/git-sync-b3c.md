# B3c: automatic sync to GitHub or another git host

Parent: [parity.md](parity.md) B3 (B3c). Ordered by the user 2026-11-27 ("add a feature of share copper to
automatically sync to GitHub or similar daily. We could have a GitHub app if it make things easier"); built
by a sub-agent of the main SharedCopper thread, branch `t3/b3c-git-mirror-sync`
(worktree `C:\Users\camer\.t3\worktrees\KiCadWeb\t3-fe91090a-48956ba6e5b66907`).

## Goal

Each project can have one mirror: a GitHub repository (through a GitHub App) or any git host over HTTPS with
a token (GitLab, Gitea, Codeberg). SharedCopper pushes B3b's `master` and its tags to it daily and after each
named version. Commits made on the mirror come back when they fast-forward ours; a diverged mirror is never
force-pushed.

## Decisions already made (don't re-ask)

From the brief (2026-11-27) and parity.md B3c:
- Seam `GitMirror` (a remote URL + a credential provider), two backends: a GitHub App (installation tokens
  from the app id + private key, `@octokit/auth-app`) and a plain remote with a token.
- Per-project config through the API (no accounts yet). App id and key from server env and secrets; a
  project using the App on a server without them fails loudly.
- Daily, plus a push on each named version. Before each push, fetch the mirror: a fast-forward of ours is
  imported through B3b's push path; diverged: push ours to `sharedcopper/<date>` and show it on the project.
- Named versions become git tags. No inbound webhooks (they wait for public hosting).
- Tests: a local git host (git http-backend behind token auth) as the remote, a fake GitHub API for the App.

Claude, 2026-11-27 (this thread):
- **Tags live in B3b's repository**, made by every sync (so `git clone`/`pull` of `/git/<id>` get them too):
  an annotated tag per named version, its name the version's name made a valid ref (`Rev A` → `Rev-A`),
  tagger SharedCopper at the name's time (deterministic), the message naming the version
  (`SharedCopper-Version: schematic 12`). It points at the first commit whose state includes that version.
  Tags never move or disappear: a renamed version gets a second tag; a later version with a name already
  taken gets `<name>-2`, ... A version named after its stretch of edits was committed is tagged on that
  commit (which may include later edits; the tag message says so).
- **The GitHub App backend** finds the installation for `owner/repo` (`GET /repos/{owner}/{repo}/installation`
  as the App) and asks for a token limited to that repository; `GITHUB_API_URL` / `GITHUB_URL` let it work
  with GitHub Enterprise Server (and the test's fake GitHub).
- **Credentials never touch argv or the URL**: git gets them as an `http.extraHeader` through
  `GIT_CONFIG_*` environment; error text is scrubbed of the token.
- **Remote URLs**: `https://` only, `http://` only to loopback (the tests). No ssh, no `file://`.
- **Plain-remote tokens are encrypted at rest** (AES-256-GCM) with a server key (`MIRROR_KEY_FILE`, 32 bytes);
  setting a token mirror on a server without it is a 400, and a stored one without it fails the sync loudly.
- **Branch**: the mirror's branch is `master` unless the config says otherwise.
- **Schedule**: each mirror syncs when its last attempt is older than `GIT_MIRROR_EVERY_H` (24); a timer
  wakes at the next due time. A named version syncs that project 5 s later (names in a burst push once).
  `POST .../mirror/sync` runs one now.
- **Locks**: network work (fetch, push) runs outside B3b's per-project lock; the lock covers making commits,
  tags, and the import. Syncs of one mirror run one at a time.
- **Diverged** = neither tip is an ancestor of the other, or the mirror's new commits can't be imported
  (a README on GitHub, say): ours goes to `sharedcopper/<Pacific date>` (`-2`, ... if that branch can't
  fast-forward), the mirror's branch is left alone, and the status says what to do.
- **UI**: the project's card on the project list gets one status line (where it syncs, when, and the
  diverged/error state). No config UI (API only, until accounts).

## Plan / steps

1. [x] Plan (this file).
2. [x] Server: `git-mirror.ts` (seam, backends, secrets, store, scheduler), git.ts (tags, shared
   check+import for hook and mirror, `syncMirror`), db schema + migration, main.ts (env, API, name trigger,
   status in project info).
3. [x] App: the status line on the project card.
4. [x] Tests: `server/test/mirror-test.ts` (+ `mirror-host.ts`) + `scripts/mirror-test.sh`: 33/33 on
   sentinel and on Windows (noook); `scripts/compare/b3c-all.sh`: every step passes.
5. [x] Docs: deploy.md (usage, env, GitHub App setup), parity.md B3c, b3c-results.md, README.
6. [x] Copy review (Gemini 4 Neon): shorter card lines, no "SharedCopper ... SharedCopper's", a period
   instead of a double colon, "both ways" in the README, git's "fatal:" prefixes dropped from errors.
7. [x] Merged to master (`eefe277`, `6c2fda2`), CI green: https://github.com/cinderblock/SharedCopper/actions/runs/46047317135
   (2026-11-27). Not deployed; the GitHub App is the user's to create (deploy.md "Mirrors").

## Left

- **Open (user, 2026-12-04: "make a note of this for later fixing"): anyone on the LAN can point a
  project's mirror at any repository the GitHub App is installed on** (the mirror API has no auth until
  accounts). Fix in accounts phase 2 ([accounts-hosting-parts.md](accounts-hosting-parts.md)): a GitHub App
  mirror can be set only by someone whose GitHub sign-in reaches that repository through the App's
  installation, with the project's permission.
- Private-repo Actions billing warning (user, 2026-12-04): not built, see the finding below.

## Findings / gotchas

- **SharedCopper's pushes never run the mirror's GitHub Actions** (2026-12-04). A `push` (or `create`)
  run uses the workflow files in the pushed commit (GitHub's docs: `push` "includes workflows that are not
  merged into the default branch"; only events like `delete` and `schedule` use the default branch's).
  SharedCopper's commits hold only the KiCad project's files (`kindOf` in `projects.ts`), so `master`,
  `sharedcopper/<date>` and the tags never contain `.github/workflows/`; and a mirror commit that adds one
  is "blocked" (`.github/workflows/ci.yml: not part of the KiCad project`), so it can't come into ours.
  A billing warning keyed on the mirror's workflows would be wrong. It becomes real only if mirrors one
  day keep files SharedCopper doesn't (README, CI): then check the tree SharedCopper pushes.
  **Superseded by B3d-1 (2026-12-06, [git-overlay-b3d.md](git-overlay-b3d.md)):** other files now pass
  through, `.github/workflows/` included, so SharedCopper's commits can carry them. Every message
  SharedCopper writes now says `[skip ci]` (`git-plan.ts` `SKIP_CI`); GitHub, GitLab and Forgejo skip a
  push whose head commit says it, so the rule "SharedCopper's pushes start no CI" still holds.

- A new rbuild checkout (`~/build/KiCadWeb-4ab2c52e`) has none of the ignored inputs: copied from
  `KiCadWeb-f5890f42` the wasm core (`build/wasm/kicad/extra/core-harness`), `.cache/testboards/
  esp-xb2-{import,live,head}`, and a symlink `build/src/kicad` (KiCad's demos). Without them: "missing
  .../build/src/kicad/demos (scripts/fetch-kicad.sh)", "ENOENT ... vme-wren.kicad_pcb".
- A core borrowed from another checkout (`KiCadWeb-f5890f42`, older than master's app) passes the server
  tests but the project page never gets ready (project-test P4: "page.waitForFunction: Timeout 180000ms
  exceeded ... at projectReady"), on master's code too (checked in `~/build/KiCadWeb-b3c-base`).
  `scripts/core-image.sh` (the image's cached core stage, about 2 minutes) gives the matching core: 20/20.
- hosting-test's migrate step compares the API of the pre-database server with the new one: a new field
  (`mirror`) fails it ("/project/mirror: undefined != null"); the test now leaves `mirror` out.
- `git push <url> refs/tags/*:refs/tags/*` with no tags is fine (exit 0); a tag the remote has elsewhere is
  `!` "[rejected] (already exists)" in `--porcelain`, the rest of the push still goes.
- `git mktag` (2.56) takes `tagger SharedCopper <> <secs> +0000`; `for-each-ref` with `%00` fields and a
  trailing `%00` gives records ending in `\0\n`.

## Things not to do

- Don't create the GitHub App, edit the ops repo, or touch sentinel's running service.
- Never force-push (the mirror or this repo). Don't build webhooks.
