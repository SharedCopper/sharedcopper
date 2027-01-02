# Git and mirrors

This page explains how to clone, pull, and push SharedCopper projects over HTTPS with Git, how commits and tags are
generated, how two-way mirrors to GitHub or other Git hosts work, and what SharedCopper puts in `README.md` and the
`sharedcopper/renders` branch.

## Cloning, pulling, and pushing over HTTPS

Every KiCad project in SharedCopper is exposed as a Git repository over smart HTTP at its repository URL plus `.git`:

```bash
git clone https://<host>/<org>/<repo>.git
git pull
git push
```

Git repositories are currently available for projects only; a standalone board has one once you [add a
schematic](projects.md#adding-the-board-or-the-schematic-later). If a repository is renamed or transferred, its old `.git` URL redirects automatically and
Git follows the redirect.

### Authentication

Because SharedCopper has no passwords, Git authenticates with an API token (`scp_…`) created on `/settings` (see
[API tokens for Git and scripts](accounts.md#api-tokens-for-git-and-scripts)):

- Use your API token as the **password** and any non-empty string as the **username** (for example, your handle or
  `git`), via your Git credential helper or in the URL (`https://<user>:<token>@<host>/<org>/<repo>.git`).
- Cloning and fetching require at least **Viewer** access (or no credentials on a **Public** repository).
- Pushing requires **Editor** or **Owner** access in the repository's organization.

### What files are in the repository

The `master` branch contains the project's `.kicad_pro`, every `.kicad_sch` sheet, `.kicad_pcb`, libraries, library
tables, and settings exported in **KiCad 10.0** format, the same layout KiCad opens on disk.

You can also commit and push any non-KiCad files (such as `README.md`, `docs/`, `firmware/`, or `.github/`
workflows). SharedCopper preserves those files as pushed (including file modes and symlinks) and carries them forward
untouched across its own commits; they do not appear in project zip downloads.

## Commits and tags

SharedCopper synthesizes Git commits deterministically from document history so the same history produces the same
commit SHAs:

- **Commit boundaries**: one commit for the initial upload, one per named version, one per file import (`Update files
  (<source>)`), one per stretch of live edits (starting a new commit after 30 minutes without an edit), and one for
  the live state at fetch time. Once fetched, existing commits never change.
- **Authors and trailers**: each commit is authored by whoever made the most versions in that commit (with other
  contributors listed in `Co-authored-by` trailers), dated at the last version's time, and committed by
  `SharedCopper`. Commit messages end with `SharedCopper-Schematic`, `SharedCopper-PCB` (projects with a board), and
  `SharedCopper-Imports` trailers.
- **Tags**: every named version becomes an annotated Git tag on the first commit containing that version (characters
  Git forbids in tag names are replaced with `-`, so `Rev A` becomes `Rev-A`). Tags never move or disappear: renaming
  a version adds a new tag, and reusing a name appends `-2`, `-3`, and so on.

## Push rules and refusals

SharedCopper only accepts fast-forward pushes to `master`:

- **KiCad files**: SharedCopper imports your changed KiCad files through the same path as **Update
  Files…**, adding at most one schematic version and one PCB version (only for what changed), labelled `Update files
  (git push <12-character sha>)` by your commit's author. If nobody edited the project since your last pull, your commit
  becomes `master` so your local clone stays clean. Connected editors see the update right away (reloading automatically if settings such as `.kicad_dru` changed).
- **Merging with newer edits**: if someone edited other items after your last pull, your push merges with their edits.
  `master` becomes a merge commit of both, and your next `git pull` is a fast-forward.
- **Non-KiCad-only pushes**: a push that changes only non-KiCad files is accepted even while collaborators are making
  live edits; their edits appear in SharedCopper's next commit on top of yours.
- **Refused pushes**: SharedCopper prints the reason in `remote: ...` output and refuses the push if:
  - Your push and edits made since your last pull change the same items (SharedCopper lists them) — run `git pull` (or
    `git pull --rebase`), resolve any conflicts, and push again.
  - The push is not a fast-forward (`git push --force` is rejected) — pull first, then push normally.
  - The push targets another branch or pushes tags — push only to `master`.
  - The KiCad files contain a symlink or submodule, an unreferenced `.kicad_sch`, a second `.kicad_pcb`, a missing
    required file, a newly added board on a schematic-only project, a renamed sheet file, or anything KiCad cannot
    read or express as edits — fix the files in a new commit and push again.
- **Size and KiCad 10 limits**: pushes are capped by the server's upload size limit (100 MB by default), both the
  request and the total size of changed files. If a version uses nightly KiCad features that KiCad 10.0 cannot save
  without loss, fetching fails and lists what would be lost; use the project's **Download** menu on the home page (**Project zip, KiCad nightly**) instead.

## Mirrors to GitHub or another Git host

Each project can configure one two-way mirror to keep a repository on GitHub (through SharedCopper's GitHub App) or
any Git host over HTTPS (GitLab, Gitea, Forgejo, Codeberg, or GitHub with a personal access token) synchronized with
SharedCopper. The **Mirror** card appears only for a repository holding a KiCad project; a repository with only a
standalone board has no **Mirror** card and no Git access.

### Setting up a mirror

Only an **Owner** of the repository's organization can configure or remove a mirror:

1. Open the repository's settings page at `/<org>/<repo>/-/settings` and scroll to the **Mirror** card.
2. Choose the mirror method under **Mirror with**:
   - **GitHub**: enter the **GitHub repository** as `owner/name`. SharedCopper's GitHub App must be installed on that
     repository, and you need a GitHub account linked on `/settings` with push access to it.
   - **Another host (a token)**: enter the HTTPS **Git URL**, an access **Token** with push permission (stored
     encrypted on the server and never shown again), and a **Username (if required)** (for example, `oauth2` for
     GitLab).
3. Enter the target **Branch** (defaults to `master`).
4. Click **Set up mirror**.

Once saved, the **Mirror** card shows the mirror link, target branch, last sync status, a **Sync now** button to
trigger an immediate sync, and **Stop mirroring** (which stops syncing without touching the remote repository). Each
project card on the home page also displays its mirror's latest sync status.

### When and how sync runs

A new mirror syncs immediately. Afterwards, it syncs automatically every 24 hours by default (configurable by the
server administrator) and about 5 seconds after any version is named. A mirror on GitHub through SharedCopper's GitHub
App also syncs about 5 seconds after someone pushes to its branch on GitHub, when the server has the App's webhook set
up. With the webhook, it also follows the repository when it's renamed or moved to another account. If the repository
is deleted, the mirror says so: remove it, or set it to another repository. Other mirrors pull in commits made directly on the remote host at the next scheduled or manual (**Sync now**)
sync.

During a sync, SharedCopper builds commits and tags up to the live state, fetches the mirror, and handles one of six
outcomes:

- **Mirror behind (or branch missing)**: pushes SharedCopper's `master` to the mirror.
- **Mirror ahead**: imports the remote commits into the live project as `Update files (mirror <host/owner/name>
  <sha>)`, keeps non-KiCad files as committed, and pushes any subsequent live edits or README updates back on top.
- **Diverged, mirror changed only non-KiCad files**: merges the non-KiCad changes automatically (`Merge <branch> of
  <host/owner/name>`) and fast-forwards the mirror. If both sides edited `README.md`, the mirror's prose wins and
  SharedCopper regenerates its marked section on top.
- **Diverged with KiCad changes to different items**: imports the mirror's KiCad changes, merges them with the edits made
  in SharedCopper since the last sync, and fast-forwards the mirror.
- **Diverged with changes to the same items on both sides**: SharedCopper never force-pushes your mirror's branch. Instead, it
  pushes its `master` to a `sharedcopper/<YYYY-MM-DD>` branch (with `-2`, `-3`, and so on if needed) and reports the
  branch name on the home page. Merge that branch into your mirror's branch on the host, and the next sync imports the
  merge.
- **Mirror ahead with unimportable KiCad files**: leaves both sides untouched and reports the reason on the home page;
  add a follow-up commit on the mirror to fix the issue.

SharedCopper then pushes tags (leaving any conflicting tag on the mirror untouched). Commits written by SharedCopper
include `[skip ci]` so automatic mirror pushes do not trigger CI workflows on GitHub Actions, GitLab CI, or Forgejo
Actions; your own commits trigger CI normally.

## Generated README section and renders branch

When a mirror syncs cleanly (not diverged or blocked), SharedCopper renders drawings and 3D models of the board and
root schematic onto a dedicated single-commit orphan branch named `sharedcopper/renders` (force-pushed on that branch
only, so your `master` clone never carries render history). The branch exists only on the mirror; cloning from
SharedCopper doesn't include it.

The `sharedcopper/renders` branch includes:

- `pcb-front.svg` and `pcb-back.svg` (mirrored)
- `pcb-iso-front.png` and `pcb-iso-back.png` (3D views using KiCad's 3D model library)
- `schematic.svg` (root schematic sheet)
- `pcb.step` (mechanical CAD model) and `pcb.stl` (mesh with copper, silkscreen, and solder mask; automatically
  simplified or served from the server if it exceeds GitHub's 100 MB file limit)
- `pin-map.h` and `pin-map.json` (the [pin map for the firmware](schematic-editor.md#pin-map-for-the-firmware), if the
  schematic has a chip the **Pin Planner** knows, from a [module of the project's own](schematic-editor.md#add-a-chip-module) too, so a firmware repository can fetch it from your Git host)
- `index.json` and a `README.md` summarizing board dimensions, layer count, missing 3D models, and links to per-tag
  release renders

SharedCopper manages `README.md` on `master` according to marker comments:

- **No `README.md` present**: SharedCopper creates one containing the project title and a marked section.
- **Contains `<!-- sharedcopper:start -->` and `<!-- sharedcopper:end -->`**: SharedCopper updates only the block
  between those markers (with links to the rendered images, **View STL**, **Download STEP**, the
  `sharedcopper/renders` branch, and an **Open in SharedCopper** link to the live project when the server provides one)
  and leaves everything outside untouched.
- **Present without those markers**: SharedCopper never edits your `README.md`. Add an empty pair of `<!--
  sharedcopper:start -->` and `<!-- sharedcopper:end -->` lines anywhere in `README.md` to opt back in.
