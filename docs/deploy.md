# Running SharedCopper as a service

One container is the whole service: the document server (Node), the web app, and KiCad's core compiled to WebAssembly.
CI ([`.github/workflows/build.yml`](../.github/workflows/build.yml)) builds the [`Dockerfile`](../Dockerfile) on every
push to `master` and publishes `ghcr.io/sharedcopper/sharedcopper:<commit>` (and `:latest`), labelled with
`org.opencontainers.image.revision`. Deployments pin an image by digest (for app.sharedcopper.com: the `cinderblock/ops`
repo, where Renovate bumps the pin); this repo never deploys anything.

## Contents

- [Container](#container)
  - [Environment variables](#environment-variables)
- [Accounts, organizations, and access](#accounts-organizations-and-access)
  - [Organizations and uploads](#organizations-and-uploads)
  - [Access and visibility](#access-and-visibility)
  - [Caching](#caching)
  - [Usage quotas](#usage-quotas)
  - [The AI assistant](#the-ai-assistant)
- [Using SharedCopper](#using-sharedcopper)
  - [Routes, uploads, and downloads](#routes-uploads-and-downloads)
  - [Schematic editor](#schematic-editor)
  - [Board editor](#board-editor)
  - [HTTP API overview](#http-api-overview)
- [Autoroute](#autoroute)
- [Metrics](#metrics)
- [MCAD sync (SolidWorks and other IDX tools)](#mcad-sync-solidworks-and-other-idx-tools)
- [Importing files into a project (B3a)](#importing-files-into-a-project-b3a)
- [Git: clone, pull, and push a project (B3b)](#git-clone-pull-and-push-a-project-b3b)
- [Mirrors: GitHub or another git host (B3c)](#mirrors-github-or-another-git-host-b3c)
- [Storage and restarts](#storage-and-restarts)
  - [Data dirs from before the repo model](#data-dirs-from-before-the-repo-model)
  - [Backups](#backups)
  - [The trash](#the-trash)
- [Verified (2026-11-21, on sentinel)](#verified-2026-11-21-on-sentinel)

## Container

| Setting | Details |
|---|---|
| Port | `8080` (HTTP + WebSocket at `/collab`). Put it behind a TLS reverse proxy; publish it on loopback only, e.g. `127.0.0.1:9083:8080` |
| Volume | `/data`: the metadata database (`sharedcopper.db`), uploaded projects and boards, op journals, snapshots, and the trash of deleted ones ([Storage](#storage-and-restarts); a data dir from before accounts and repos is refused: [start a new one](#data-dirs-from-before-the-repo-model)). Owned by the image's `node` user (uid 1000) |
| Health | `GET /health` → `200 {"status":"ok","core":"10.99.0-unknown","revision":"<commit>","uptimeS":…,"boards":…,"projects":…,"open":…,"autoroute":…,"autorouters":[…],"convert":true}` (`open`: documents open now; `autoroute`: the default autorouter's name, or `null`; `autorouters`: each one's `id`, `label`, and `name`; `convert`: whether server-side board conversion is available); the image's `HEALTHCHECK` polls it every 30 s |
| User | `node` (non-root) |
| Stop | `SIGTERM` writes a snapshot of every changed board, then exits (allow ~10 s) |

The reverse proxy must pass WebSocket upgrades on `/collab` and must not strip the `Cross-Origin-Opener-Policy`,
`Cross-Origin-Embedder-Policy`, or `Cross-Origin-Resource-Policy` headers: the browser runs KiCad's threads on
`SharedArrayBuffer`, which requires them.

The server sends the core (43 MB, 8.6 MB brotli) precompressed with ETags, and sends the board converter (20 MB, 4.6 MB
brotli) only when a browser converts a file itself. The footprint libraries (155 libraries, 15,468 footprints, 190 MB
of `.kicad_mod`) are one JSON bundle per library, also precompressed; a browser fetches a library only when a footprint
from it is previewed or placed.

### Environment variables

All environment variables are optional unless noted; the image sets the bundled asset paths.

#### Server, storage, and document lifecycle

| Variable | Default | Description |
|---|---|---|
| `ALLOWED_HOSTS` | (any) | Comma-separated host names the server answers, e.g. `app.sharedcopper.com`. Other `Host` headers get `421`; WebSocket upgrades must also come from a page on the same host. Loopback names always pass (health checks) |
| `PORT`, `HOST` | `8080`, `0.0.0.0` | Listen address inside the container |
| `DATA_DIR` | `/data` | The data directory: database, boards, projects, and trash ([Storage](#storage-and-restarts)) |
| `SNAPSHOT_EVERY` | `50` | Snapshot a board after this many edits... |
| `SNAPSHOT_INTERVAL_S` | `60` | ...or this long after its last snapshot, if it changed |
| `CHECKPOINT_EVERY` | `200` | Keep a permanent save of each board and schematic at most this many edits after the last one: the history panel rebuilds an old version from the nearest one at or below it. Must be a whole number, at least 1; anything else stops the server at startup |
| `CHECKPOINT_REPLAY_MS` | `1000` | ...and as soon as the edits since the last checkpoint take this many milliseconds to replay (each edit's apply time is measured and kept in `journal.cost`), so rebuilding an old version of a big board replays at most about this long after loading a save. Saves are gzipped: about 0.15 MB each for a 600 KB board (one every 200 edits), [about 23 MB each for 70 MB vme-wren](build/b1b-results.md#b1c-cost-based-checkpoints) (one every ~50 edits there: about 0.47 MB of disk per edit, against 0.35 MB for plain saves every 200 edits before). `0` keeps them by count only; a negative or non-numeric value stops the server at startup |
| `DOC_IDLE_S` | `600` | Close a document (a board, or a project's schematic) once no page, request, or job has used it for this many seconds, with its snapshot written first; it reopens on its next use (pages reconnect as after a restart; from its snapshot, about 0.1 s for the ESP-XB2 head and 1.5 s for 70 MB vme-wren: [results](build/hosting-phase1-results.md)). Keeps memory to the documents in use. `0`: never; a negative or non-numeric value stops the server at startup |
| `MAX_UPLOAD_MB` | `100` | Largest board or project upload (also applies to an unpacked project zip) |
| `CORE_THREADS` | `8` | KiCad's worker threads in the server's core (DRC, zone fill) |
| `THUMBNAIL_QUIET_S` | `60` | Draw a changed project's list thumbnails again once it has had no edit for this many seconds (at most 10 minutes after its first change); `server/src/thumbnails.ts`. Each drawing is a job: a few seconds for a 3D view, under a second for the others. A negative or non-numeric value stops the server at startup |

#### Authentication and sign-up

| Variable | Default | Description |
|---|---|---|
| `PUBLIC_URL` | (none) | The server's public origin, e.g. `https://app.sharedcopper.com` (no path): the README section SharedCopper keeps in each project's repository links to the project's page, `<PUBLIC_URL>/<org>/<repo>` ([Git](#git-clone-pull-and-push-a-project-b3b)); accounts' OAuth callbacks and passkeys need it too, and the pages' link-preview image (`og:image`) is `<PUBLIC_URL>/og.png`. Unset: no link, no sign-in with GitHub, Google, or passkeys, and the preview image's URL stays relative (some link previews then show no image). Anything other than an http(s) origin stops the server at startup |
| `BETTER_AUTH_SECRET` | Random value, generated once into `/data/auth-secret` | Signs and encrypts accounts' sessions and tokens (`server/src/auth.ts`). At least 32 characters (`openssl rand -base64 32`). Keep it with the data: changing it signs everyone out |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | (none) | Sign in with GitHub: an OAuth app whose callback URL is `<PUBLIC_URL>/api/auth/callback/github`. Set both or neither; requires `PUBLIC_URL`. For GitHub mirrors ([Mirrors](#mirrors-github-or-another-git-host-b3c)), use the GitHub App's own client ID and secret (on its settings page under "Client secrets", with the same callback URL), so a sign-in shows which repositories the user can reach through the App |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | (none) | Sign in with Google: an OAuth client whose redirect URI is `<PUBLIC_URL>/api/auth/callback/google`. Set both or neither; requires `PUBLIC_URL` |
| `OIDC_PROVIDERS` | (none) | Sign in with OIDC providers (Authentik, Keycloak, Entra ID, Okta, and others): `<id>[,<id>...]`, lowercase letters, digits, and hyphens. For each provider, `OIDC_<ID>_NAME` (button label), `OIDC_<ID>_DISCOVERY_URL` (its `/.well-known/openid-configuration`), `OIDC_<ID>_CLIENT_ID`, and `OIDC_<ID>_CLIENT_SECRET` are all required (`<ID>`: the id in capitals, hyphens as underscores). Register the redirect URI `<PUBLIC_URL>/api/auth/callback/<id>`. Scopes `openid email profile`, PKCE. Requires `PUBLIC_URL` |
| `SIGNUP` | `invite` | `invite`: a new account needs an invite created by a server admin (`node server/src/admin.ts --data /data invite create`, or `POST /api/invites`), and the person opens its link, `<PUBLIC_URL>/join/<code>`, before signing up. The first account on a server with no users needs no invite, only the one-time setup code from the server's log ([below](#organizations-and-uploads)), and becomes its admin. `open`: anyone may sign up (the first account still needs the setup code). Anything else stops the server at startup. There are no passwords: accounts sign in with a passkey, GitHub, Google, or an OIDC provider |
| `TERMS_DIR` | (none: no terms) | A directory with the operator's Terms of Service (`terms.md`) and Privacy Policy (`privacy.md`), Markdown starting with front matter: `title: ...` and `effective: YYYY-MM-DD`. Every signed-in user accepts both at `/terms` before anything else: until they do, the pages send them there and API calls, git, and agents get `403 {"code": "terms_required"}` naming the URL. A new `effective` date asks everyone again; each acceptance is kept (`terms_acceptances`), with the client's IP and User-Agent, and signed with the user's passkey where they have one (unsigned otherwise; the page offers to add one). It also gives each org a setting for AI training on its private repos: on by default, shown to its owners, changed only by a server admin (`PUT /api/orgs/<slug>/ai-training`: for a paid plan, or by agreement). If `terms.md` has an "AI credits" heading, the Assistant panel links to it and says asking agrees to it. The image holds app.sharedcopper.com's documents at `/app/legal` (`docs/legal/` in this repo); another server writes its own. A missing or malformed file stops the server at startup. `server/src/terms.ts` |
| `SAMPLE_PROJECT` | (none) | The path of a repo, such as `examples/blinky`, that a link to a tool (`/go/<tool>`) opens for someone who has no project, or is signed out. Make the repo public, so that they can see it |

#### Public repos, caching, and mirrors

| Variable | Default | Description |
|---|---|---|
| `PUBLIC_REPOS` | Required with `DATA_DIR` | `allow` or `deny`: whether this server allows public repos readable by anyone signed out ([Access](#access-and-visibility)). Required (a server with a data dir stops at startup without it) |
| `QUOTAS` | Required with `DATA_DIR` | `off` (no limits), or each org's limits: `private-repos=<n>,storage=<size>,job-minutes=<n>,open-docs=<n>,ai-credits=<n>`, any of them (a quota left out has no limit; sizes in SI units, `500MB`, `2GB`). [Usage quotas](#usage-quotas). Required (a server with a data dir stops at startup without it, or with anything it can't read) |
| `CACHE_PURGE` | Required when `PUBLIC_REPOS=allow` | `cloudflare` or `none`: how a change of who may read a repo signed out reaches the edge cache, which keeps public repos' answers for up to a minute ([Caching](#caching)). `none`: there is no shared cache in front of the server (or you accept a minute of stale public answers) |
| `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN` | (none; required with `CACHE_PURGE=cloudflare`) | The zone the server's hostname is in (its 32-character ID on the zone's overview page) and an account API token with the permission Zone › Cache Purge on that zone only: the server purges by `Cache-Tag`. `CLOUDFLARE_API_URL` (default `https://api.cloudflare.com/client/v4`) is for tests |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE`, `GITHUB_WEBHOOK_SECRET_FILE`, `GITHUB_API_URL`, `GITHUB_URL`, `MIRROR_KEY_FILE`, `GIT_MIRROR_EVERY_H` | (none) | Projects' mirrors on GitHub or another git host: [Mirrors](#mirrors-github-or-another-git-host-b3c) |

#### Autoroute, KiCad assets, and source offer

| Variable | Default | Description |
|---|---|---|
| `FREEROUTING_JAR`, `JAVA` | `/app/freerouting/freerouting-<version>.jar`, `/opt/java/openjdk/bin/java` (the image's) | The Freerouting jar (the image includes it), the default autorouter when `SHAREDCOPPER_ROUTER` is unset: [Autoroute](#autoroute). When unset, Freerouting is not offered. When set, `JAVA` is required, and the jar must be named `freerouting-<version>.jar` |
| `SHAREDCOPPER_ROUTER` | (none) | The `sharedcopper-router` program (the image does not include it). When set, SharedCopper Router is the default autorouter, and people can still choose Freerouting. When unset, SharedCopper Router is not offered. A path that does not run stops the server at startup. With neither router set, autorouting is off (`/health` says `"autoroute": null`) |
| `AUTOROUTE_SLOTS`, `AUTOROUTE_THREADS`, `AUTOROUTE_HEAP` | `1`, cores − 1, `4g` | Autoroute runs at a time on this server (more wait in a queue), a router's threads per run, and Freerouting's Java heap (`-Xmx`) |
| `METRICS_PORT` | (none: not served) | Prometheus metrics of the autoroute runs, at `GET /metrics` on this port: [Metrics](#metrics). There is no login on it: never make it public, or route it through the app's proxy. Must not be `PORT`; anything but a port number stops the server at startup |
| `MODELS_LOCK` | `/app/models.lock` | KiCad's 3D model library for the git renders' 3D views ([Git](#git-clone-pull-and-push-a-project-b3b)): `kicad-packages3D` at the lock's commit, fetched from `gitlab.com` over HTTPS one model at a time as boards name them (the server needs outbound HTTPS to `gitlab.com`) and kept in `/data/models3d` |
| `FPLIB_DIR` | `/app/fplib` | KiCad's official footprint libraries, bundled at image build (`fplib.lock`: `kicad-footprints` 10.0.8), served at `/fplib/` |
| `SYMLIB_DIR` | `/app/symlib` | KiCad's official symbol libraries, bundled at image build (`symlib.lock`: `kicad-symbols` 10.0.8), served at `/symlib/` |
| `TEMPLATES_DIR` | `/app/templates` | KiCad's official project templates, bundled at image build (`templates.lock`: `kicad-templates` 10.0.8), listed at `/api/templates`; the New repository page offers them, and Page Settings offers its drawing sheets. Unset: it says there are none |
| `KICAD_CATALOG` | `https://repository.kicad.org/repository.json` | KiCad's catalog of color themes, libraries, and plugins ([catalog.ts](../server/src/catalog.ts)): the URL of its `repository.json`, or `off`. The server downloads the list on first use, and then once a day. Packages, and the 3D models in them, come over HTTPS from the hosts that the list names, so the server needs to reach those (never a private address). A package can have 64 MB. Each is checked against the list's SHA-256 and kept in `/data/catalog` (at most 1 GB; the least recently used are removed first). When it's `off`, **Color Themes** has no catalog, **Plugins** leaves it out, and the library dialogs say that it's turned off |
| `BOARD_HOUSES` | on | `off` turns **Order Boards…** off ([ordering.ts](../server/src/ordering.ts)). When somebody clicks **Send** there, the server uploads the board's files to the board house they chose, over HTTPS to `www.pcbway.com` or `aisler.net`. It sends nothing otherwise. |
| `SHAREDCOPPER_SOURCE`, `SHAREDCOPPER_REVISION` | Build args `SOURCE_URL`, `GIT_SHA` (CI sets both) | The source offer: `GET /source` redirects to `<SOURCE>/tree/<REVISION>`, and every page links to it. Without both, it answers `503` and the server logs a warning at startup |

#### AI assistant

| Variable | Default | Description |
|---|---|---|
| `ANTHROPIC_API_KEY` | (none) | The Claude API key the AI assistant's calls are billed to (a key from the Claude Console). Unset: there is no assistant. [The AI assistant](#the-ai-assistant) |
| `AI` | Required with `ANTHROPIC_API_KEY` | `provider=anthropic,model=<model>,pool=$<dollars>,credit=$<dollars>`: the provider, the model it asks, the most the whole server spends on AI in a calendar month (UTC), and how much of the provider's price one credit covers (at least `$0.01`). The model must have a price in `server/src/ai/pricing.ts`. The server stops at startup with only one of the two set, or with an `AI` it can't read |
| `AI_PROMPTS_DIR` | (none) | A directory with your own instructions for the assistant, in place of the built-in ones: `design-review.md`, whose whole text is the system prompt. The server stops at startup if the file is missing or empty, or if the directory has a `.md` file it doesn't know. Read once, at startup |

#### Feedback

Signed-in users send feedback from the app's **Feedback** button ([the guide](guide/feedback.md)). It is kept on this
server (the `feedback` table, and screenshots and attached files under `/data/feedback/<id>/`) and read by server
admins at `/admin/feedback`. When the sender asks, the server also sends a copy to the SharedCopper developers.

| Variable | Default | Description |
|---|---|---|
| `FEEDBACK_UPSTREAM_URL` | `https://sharedcopper.com/api/app-feedback` | Where those copies go: an http(s) URL, or `off` to not offer them (the dialog then has no such switch). A copy holds the message, what the sender included, this server's `PUBLIC_URL` and revision, and their email only if they let the developers reply. Copies are sent one at a time from an outbox and retried with backoff for up to a day; each one's state shows on its admin page. Needs `PUBLIC_URL` (each copy names the server it came from): without it copies are off, and setting this anyway stops the server at startup |

## Accounts, organizations, and access

### Organizations and uploads

Every project and board belongs to a repo, and every repo belongs to an organization. An upload names the org it goes
into with an `org` field (its slug; `-F org=<slug>` with curl; without one, it uses the uploader's personal org).
Uploading requires signing in as an editor or owner in that org (an org they are not in returns `404`, the same as one
that does not exist). Each user's personal org is named after them at sign-up.

**The first account**: while a server has no users, it prints a one-time setup code at start (kept in
`<data>/setup-code`, so a restart prints the same one):

```text
accounts: no users yet; the first account needs the setup code <code>: https://app.example.com/setup/<code> (...)
```

Open that link (`docker logs sharedcopper`), then sign up on the page it leads to: that account becomes the server's
admin, and the code is deleted. A sign-up without it is refused, so whoever finds a new server first cannot make
themselves its admin. `admin.ts user add --admin` (below) needs no code, and makes it unneeded.

After the first account (with `SIGNUP=invite`), new accounts need an invite link created by an admin (in `/settings` or
via the CLI below). Beside the running server, on the same data dir, an admin can also create users (and their orgs),
invites, and memberships:

```bash
docker exec sharedcopper node server/src/admin.ts user add --email you@example.com --name "Your Name" --login you --admin
# {"user":"...","org":"you"}
docker exec sharedcopper node server/src/admin.ts invite create --uses 1 --days 7
# https://app.example.com/join/<code>   (the code alone without PUBLIC_URL)
docker exec sharedcopper node server/src/admin.ts org create --slug acme-eng --name "Acme Engineering" --owner you@example.com
# {"org":"acme-eng","id":"...","owner":"..."}
docker exec sharedcopper node server/src/admin.ts member add --org you --email them@example.com --role editor
# {"org":"you","user":"...","role":"editor"}
```

A support tool (such as a help-desk or CRM that links its mail to accounts) reads accounts and feedback with a
**support key**: a token owned by a server admin that works on `/api/support/*` only, read only, and is refused
everywhere else, so it can't act as its owner. It stops working if its owner stops being an admin.

```bash
docker exec sharedcopper node server/src/admin.ts support-key create --owner you@example.com --name crm
# {"key":"scp_...","id":"..."}   (the key is shown only now)
docker exec sharedcopper node server/src/admin.ts support-key list
docker exec sharedcopper node server/src/admin.ts support-key revoke --id <id>
```

Any signed-in user can make a shared organization (one not tied to a person), owning it: from `/settings`
(**Organizations**, **New organization**), or with `POST /api/orgs` `{"name": "Acme Engineering", "slug": "acme-eng"}`
(a session or a token; the slug is made from the name when left out; `201` with the org, `409` when the slug is taken,
by an org or a user's handle). `GET /api/me` lists the caller's orgs and their role in each, with a session or a token.

Organization owners invite people who already have an account to their org by handle (from the org's page); invitees
accept on their home page.

**Folders** (GitLab-style subgroups, `plans/orgs-and-folders.md`) group an org's repos and nest up to 10 deep, in
shared and personal orgs. A folder's path is part of its repos' addresses: `/<org>/<folder>/<subfolder>/<repo>`, its
git remote that plus `.git`, and the folder's own page `/<org>/<folder path>`. A path is walked from the org: folders
until a repo, then the repo's own path (`-/settings`, a project's path, ...). A folder and a repo can't share a name
in the same place. Renaming or moving a repo or a folder leaves its old path redirecting (`route_redirects`: the
longest old prefix wins, so everything under a moved folder follows it), until something new takes the old name.
The API (a session or a token):

- `POST /api/orgs/<org>/folders` `{name, slug?, parent?}`: a new folder (`parent`: the path of the folder it goes in;
  left out, the org's top level). Editors and owners of where it goes; `201` with `{id, slug, name, path, url}`, `409`
  when the name is taken there.
- `GET /api/folders/<org>/<path>`: the folder, the folders above it (`crumbs`), the folders and repos in it the caller
  can see, the caller's `role` there, and (for who has one) its own `members`. `404` for who can see nothing in it.
- `PATCH /api/folders/<org>/<path>` `{name?, slug?, parent?, settings?}` (owners): rename or move it (`parent: ""` is
  the top level; not into itself or deeper than 10), or change its settings (a typed record, `FolderSettings` in
  `server/src/db/schema.ts`; an unknown key is `400`). `DELETE` (owners) deletes an empty folder (`409` otherwise).
- Agent review (`plans/mcp-agents.md` step 5a): `settings: {agentReview: "review"}` (or `null` to unset) on a folder,
  a repo (`PATCH /api/repos/<repo path>`), or one of your API tokens (`PATCH /api/me/tokens/<key id>`; `GET
  /api/me/tokens` lists your tokens' settings); an org's is `agentReview: "review" | "live"` through better-auth's
  organization update (the org page). Review at any of those levels makes an agent's board edit over MCP a proposal
  for an editor; the strictest wins. Only a signed-in session changes it (`403` with a token), so an agent can't
  turn its own review off.
- `PUT /api/folders/<org>/<path>/-/members/<handle>` `{role}` (owners) gives someone a role in the folder;
  `DELETE` removes it (anyone may remove themselves).
- Uploads (`POST /api/projects`, `/api/boards`, `/api/convert`) take `folder` with `org`: the new repo goes in that
  folder. `PATCH /api/repos/<repo path>` `{folder}` moves a repo between folders (`""`: the top level).

A folder's members have roles of their own: a role in a folder reaches everything inside it and only raises what the
org role gives (the highest of the org role and each enclosing folder's). Folder members need not be org members: they
see the org's page with only the folders they can see. `GET /api/me` lists them under `folders`.

An org can have other names (aliases): their URLs answer `302` (`307` for a push) to the main slug. Its owners ask for
one on its **Names** card on `/<org>`, and a server admin approves it on `/admin/names` (**Name requests** in the
account menu), or adds one directly: on the org's Names card, with `POST /api/orgs/<org>/aliases`, or on the
server:

```sh
docker exec sharedcopper node server/src/admin.ts org alias add --org you --alias you-too
docker exec sharedcopper node server/src/admin.ts org alias main --org you --alias you-too   # you-too main, you an alias
docker exec sharedcopper node server/src/admin.ts org alias remove --org you-too --alias you
# {"org":"you-too","aliases":[]}
```

### Access and visibility

Every request belongs to a user, authenticated via a session (browser pages) or an API token (scripts and git). API
keys (`scp_...`) are created while signed in with `POST /api/auth/api-key/create` `{"name": "..."}` and sent as
`Authorization: Bearer <token>` or as git's password. SharedCopper's own routes (`/api/me`, `/api/orgs`, `/api/folders`, `/api/repos`,
`/api/projects`, ...) take either; better-auth's `/api/auth/*` routes take only a session. What a user may do in a repo comes from their role in its org, in a folder it's in, or in that repo alone (the highest):

- **viewer**: read access (pages, files, downloads, history, exports, and `git fetch`; on the WebSocket, a read-only
  watcher whose edits and jobs are refused).
- **editor**: read and write access (edits, imports, uploads into the org, version names, and `git push`).
- **owner**: read, write, and admin access (repo settings via `PATCH /api/repos/<repo path>` with `{name, description,
  visibility, slug, folder, org, settings}`, mirrors, deleting, folders and their members, and org settings).

Server admins can read everything. A repo's own members are viewers or editors; its owners add them by handle or with an
invite link (`/join/<code>`). A repo someone cannot read returns `404`
(the same as one that does not exist); a write they may not make returns `403` (`401` when signed out). Lists show what
the user can read, and `GET /api/repos/<repo path>/-/access` returns what they may do there. Each user's view of a
document (zoom, layers, and grid) is stored on the server (`/api/viewstate/<key>`); when signed out, it is stored in
the browser.

A repo is **public** (readable signed out and by everyone signed in) only when all three allow it:

1. The server (`PUBLIC_REPOS=allow`).
2. Its org (`allowPublicRepos`, changed by its owners, including on personal orgs; turning it off makes every public
   repo in that org private immediately).
3. The repo (`visibility: "public"`).

`defaultVisibility` (an org setting) controls what visibility a new repo receives. Org settings change through
better-auth's organization update endpoint: `POST /api/auth/organization/update` `{"organizationId": "...", "data":
{"allowPublicRepos": false}}`.

The CLI scripts (`scripts/project/update-pcb.ts` and `scripts/exchange/exchange-footprints.ts`) sign in with a token in
`SHAREDCOPPER_TOKEN`.

### Usage quotas

`QUOTAS` limits what each organization uses of the server (`server/src/quotas.ts`). A user's personal organization is
the user. Each limit is per organization; a server admin's personal organization has none of them (only its own,
below):

| Quota | Counts | Going over blocks |
|---|---|---|
| `private-repos` | Its repos that aren't public, outside the trash | A new private repo (an upload, when the org's default visibility is private), making a repo private, and moving a private repo in |
| `storage` | The bytes of its repos' documents, files, history, git, and thumbnails, outside the trash (measured from the data dir, again after a change or after 10 minutes) | Uploads, imports, git pushes, and moving a repo in that wouldn't fit. Editing open documents goes on |
| `job-minutes` | Time its jobs ran on the server this calendar month (UTC): DRC, ERC, exports, 3D renders and models, zone fills, MCAD, and autoroutes (the router's run, not the wait for a slot), charged to the document's repo's org (an autoroute through `POST /api/autoroute`: the requester's own org). Time an autoroute was paused doesn't count | Nothing: until the month resets, its jobs run [in the background](#background-jobs) |
| `open-docs` | Its documents open in a page at once | Opening one more in a page (a document already open in another page always opens) |
| `ai-credits` | The credits its user's questions to the [AI assistant](#the-ai-assistant) used this calendar month (UTC), on any organization's designs (only a personal organization uses credits) | New questions, until the month resets (the answer being written when it runs out stops after the model call it is in) |

Going over a limit never takes anything away: nothing is deleted or locked, and downloads, git clones and fetches, and
the server's own work (thumbnails, README renders, mirror syncs) are never counted or refused. A refusal is a 403 whose
message names the quota, the usage, and `/<org>#usage`, where the org's members see its usage.

- `GET /api/orgs/<org>/usage` (members, and server admins): the org's limits and usage (`OrgUsage` in
  `app/src/account-types.ts`).
- `PUT /api/orgs/<org>/quota` (server admins): `{"limits": {"privateRepos": 10, "storageBytes": null}}` sets the org's
  own limits over the server's (a number, or `null` for no limit; a key left out keeps the server's);
  `{"limits": null}` removes them. A server admin sets the same in the Usage card on the org's page (a user's own
  repos: their page, `/<handle>`): each limit the default (the server's), none, or a number.

### Background jobs

An organization past its `job-minutes` still gets its jobs run, after everyone else's (`server/src/route-queue.ts`). When
the server is idle, that is at once. A limit of `0` puts all of an organization's jobs in the background.

- **Checks, exports, renders, and fills** share one worker, one job at a time. Background ones wait until no normal one
  does, and the organization with the least use this month goes first. One that runs isn't interrupted.
- **Autoroutes** share `AUTOROUTE_SLOTS`. An organization has one background run at a time, and a normal run that finds
  every slot taken pauses a background one and takes its slot.
- **CPU:** routers run at the lowest priority (`nice -n 19`), so the editor's server goes first. That holds within one
  container only: `AUTOROUTE_THREADS` is what leaves cores for the machine's other services.
- **Memory** (Linux): a run starts only when the container (cgroup v2) and the machine have room for what its router may
  take (Freerouting's `AUTOROUTE_HEAP` and 512 MiB; for SharedCopper Router 2 GiB, or the most a run has taken since the
  server started) and a reserve of 1 GiB (an eighth of the memory, on a small machine). Below the reserve, a run is
  paused, a background one first, until 1.5 times the reserve is free. If memory runs out all the same, Linux ends the router
  before the server (`oom_score_adj`).
- **Starting over:** a pause gives no memory back, and a router's time limit goes on during it. So a run that was paused
  for more than a tenth of its limit (at least 15 seconds) is stopped, and starts over at its next turn. After three times
  for others' turns it isn't paused for them again; after two for memory it fails.

### The AI assistant

With `ANTHROPIC_API_KEY` and `AI` set, the editor has an assistant that reviews the open design (`server/src/ai/`, `plans/ai-allowance.md`):
it reads the design and runs DRC, ERC, and renders with the signed-in user's own access (the [MCP](#http-api-overview)
tools an agent of theirs could use, read-only ones only), and answers in the editor's side panel.

- **Who pays:** a question is charged to the asking user's personal organization (its `ai-credits` quota), whichever
  organization's design it is about. A question is admitted while some of the allowance is left, so the last one of a
  month may go over by at most one model call.
- **The pool:** `AI`'s `pool=` caps the whole server's AI spend a month. A model call is admitted only if its worst
  case (all its input, its whole output limit) still fits under the pool, counting every call still running at its
  worst case too; a call that only the running ones leave no room for waits for them. Once the pool is spent the assistant is paused for everyone until the month resets, and the server
  logs it once. The provider saying the credit is gone pauses answers the same way.
- **Credits, not money:** users see only credits. Each call's price is worked out from the tokens the provider reports,
  at the list prices in `server/src/ai/pricing.ts`, and divided by `AI`'s `credit=`. Change `credit=` to change how far
  an allowance goes, or `ai-credits` to change how much everyone gets; credits already used stay as they were counted.
- **The record:** one row per call in the `ai_calls` table, with the provider's price (the pool adds these up, and the
  provider's message id reconciles them with its bill) and the credits charged. Members see the month's credits in the
  Usage card (`/<handle>#usage`).
- **A user's own API key:** anyone can save their own Claude API key in their settings (`/settings#assistant`). While it's
  saved, the model calls for their questions are made with it, by this server: their Anthropic account is billed, and
  they take no credits and don't count toward the pool. A key that fails is an error, never a fall back to credits. It's
  checked with Anthropic before it's saved, never returned by the API, and stored encrypted with a key made from
  `BETTER_AUTH_SECRET` (or the generated one): if that changes, users must add their keys again.
- **Agents can ask it:** the MCP tool `ask_assistant` puts a question about a board or project to the assistant, with the
  account's access and on its credits (or its user's own key), and returns the answer.
- **An organization can turn it off:** its owners' **Allow the AI assistant on this organization's designs** switch
  (`aiAssistant`, on `/<org>`). Its documents then answer `org-off`, and aren't there for the assistant's tools whichever
  document the question is about.
- `GET /api/ai?doc=<id>`: whether the assistant is on for the signed-in user on that document, and their allowance.
  `POST /api/ai/chat` `{"doc", "question", "conversation"?}`: the answer as server-sent events.
  `GET`, `PUT` `{"key"}`, and `DELETE /api/ai/key`: the signed-in person's own API key (its last four characters and when
  it was added); an API token or app can't use these.

Set a spend limit on the provider's side too (a Claude Console workspace limit for the key's workspace): the pool is
the server's own count, and the provider's limit backs it.

### Caching

Each response specifies how caches may keep it (`server/src/http.ts`): the app's hashed files forever, the shell and
libraries revalidated, and per-user or private data never (`private, no-store`). A public repo's data (its info, files,
raw files, and imports) is identical for everyone: `public, max-age=0, s-maxage=60, stale-while-revalidate=300` with
`Cache-Tag: repo-<id>,org-<id>` and no cookie, so a CDN in front of the server (Cloudflare) can keep it for a minute; a
file fetched by its hash is `immutable`. Anything per user comes from its own request (`/-/access`,
`/api/auth/get-session`).

When who may read a repo changes (its visibility or its org's settings), the server purges those tags (`CACHE_PURGE`).
A purge failure is reported while the change stands (`502 saved, but the edge cache wasn't purged`). On Cloudflare,
purge by tag works on every plan (since 2025-04-01; Free: 5 purge requests a minute, 100 tags each), and caching
`s-maxage` responses requires a cache rule making those paths eligible.

The cache header classes (`cacheHeaders`), from the browser through the edge to the server:

| Class | `Cache-Control` | What |
|---|---|---|
| immutable | `public, max-age=31536000, immutable` | The app's hashed files (`/assets/`), files by their hash |
| shared | `public, no-cache` | The core, libraries, and fonts: the same for everyone, revalidated by ETag |
| shell | `no-cache` | The pages' HTML |
| public | `public, max-age=0, s-maxage=60, stale-while-revalidate=300` + `Cache-Tag` | A public repo's data |
| private | `private, no-store` | Everything per user or private: sessions, `/api/auth/*`, private repos, view state, and git |

**Cloudflare cache rule** (Caching › Cache Rules) for the server's hostname: when *Hostname equals `<host>`*, set
**Eligible for cache**, Edge TTL to **Use cache-control header if present, bypass cache if not**, and Browser TTL to
**Respect origin TTL**. Cloudflare then caches only what the server marks `public` (never `private`/`no-store` answers,
regardless of path), and `CACHE_PURGE=cloudflare` purges by tag. Without this rule, Cloudflare caches only static file
extensions by default, and public repo data is not cached at the edge.

## Using SharedCopper

### Routes, uploads, and downloads

#### Web routes

- `/login`: sign in with a passkey, GitHub, Google, or an OIDC provider (there are no passwords), or create an account
  with an invite (`/join/<code>`).
- `/settings`: passkeys, linked sign-ins, API tokens, and (for server admins) invite links.
- `/terms` and `/privacy`: the server's Terms of Service and Privacy Policy, where it has them (`TERMS_DIR`), and
  accepting them.
- `/go/<tool>`: a link that opens a tool, panel, dialog, or setting in the project used last (`docs/guide/links.md`).
- `/<org>`: an organization's repos, members, and settings.
- `/`: your repos (when signed out: public repos) and the upload form.
- `/docs` and `/docs/<page>`: the user guide (`docs/guide/`, built into the app; no accounts needed). Every page's
  header links it, and `?` in the editors opens the keyboard shortcuts.
- `/<org>/<repo>`: a repo's page showing its project (schematic next to live board) or its standalone board. A repo
  with several projects has one page each at `/<org>/<repo>/<project path>`. The board alone is at
  `/<org>/<repo>/-/board[/<project path>]` (and shows the schematic too), and `/?doc=<id>` opens any board by its id. A
  renamed or moved repo's old address redirects to the new one.
- `/<org>/<repo>/-/raw/<branch, tag or commit>/<path>`: a repo's files as git stores them.

#### Uploading KiCad projects and boards

Upload a KiCad project (drop its folder or `.zip`, or click "Choose folder…"), or upload a `.kicad_pcb` alone (with its
`.kicad_pro` for design rules). The server loads the schematic (and the board) in the core first and refuses files
KiCad cannot read.

A project keeps what KiCad opens: the `.kicad_pro`, every `.kicad_sch` in the hierarchy, the board of the same name,
the project's own symbol and footprint libraries and library tables, settings, and drawing sheets (backups and outputs
are left out). Each project lists its sheet hierarchy, with every sheet linked into the project.

#### Converting other board formats

Choose a file on `/` and pick where to convert it:

- **In this browser**: the original file is not uploaded, only the converted board. First use downloads the converter,
  and downloads a font only if the board's text uses it.
- **On the server**: converted in memory; only the converted board is kept.

Both paths run KiCad's own importers, as `kicad-cli pcb import` does, and save the result as a KiCad board with the net
classes and custom rules the importer reads. Any KiCad warnings are listed before the board opens.

Supported formats: Altium (`.PcbDoc`, `.CSPcbDoc`, and `.CMPcbDoc`), SolidWorks (`.SWPcbDoc`), Eagle (`.brd`, XML and
binary), PADS (`.asc` and `.pcb`), Allegro (`.brd`), CADSTAR (`.cpa`), EasyEDA (`.json`, `.epro`, and `.epro2`), KiCad
legacy (`.brd`), P-CAD, gEDA, Protel Autotrax, Sprint Layout, DipTrace, Fabmaster, TARGET 3001!, and Easy-PC. A `.zip`
is always treated as a KiCad project, not another tool's export.

#### Downloading projects, boards, and project files

- **Download a project** (from the list page): downloads a zip of the project's files, with the board and every sheet
  file saved from the live documents, in KiCad 10.0 format (KiCad's own export of each) or in the nightly's format.
- **Download a board**: KiCad 10.0 format by default, through KiCad's own "Export for Older KiCad Version" (the editor
  first shows anything the export would approximate or drop and asks), or the native format of the KiCad nightly the
  core is built from (`(version 20261031)`, which KiCad 10 cannot open).
- **Download Project File** (in the editor's `⋯` menu, for a standalone board uploaded with a `.kicad_pro`): downloads
  the `.kicad_pro` (including Board Setup changes) in the format selected beside **Export**, or a zip with the
  `.kicad_dru` when the board has custom rules. If KiCad 10.0 cannot represent some settings, the page lists what would
  be changed or lost and asks first.

#### Deleting boards and projects

In the app, each row of the board list has **Delete** (a project's board goes with its project, so it has no Delete
action of its own), confirmed inline in the row. The editor has **Delete board…** or **Delete project…** in its `⋯`
menu, confirmed in a dialog. Deleting requires admin access on the repo (an owner of its org).

`DELETE /api/boards/<id>` and `DELETE /api/projects/<id>` (which removes the project's board and schematic with it)
return `200 {"deleted": [{"kind": "project"|"board", "id", "name", "title"}], "trash": "<folder>"}` (a project first,
then its board). Deleting a board that belongs to a project returns `409` naming the project; an unknown id returns
`404`. Open pages display "This board was deleted. An admin can restore it." (or project), with a link back to the
list, and stop; the id then returns `404` everywhere and leaves the lists and `/health` counts.

### Schematic editor

Switch between **Board**, **Schematic**, and **Split** in the toolbar (Split is available from 900 px wide). The
schematic uses eeschema's own renderer, and everyone with the project link edits the same live document, each with
their own undo. Everyone's pointer, selection, and in-progress moves show on the sheet they are viewing.

- **Navigation and cross-probing**: Browse sheets with the Sheets panel (click a sheet, or use arrow keys and Enter),
  breadcrumbs and `↑` (Leave Sheet, `Alt+Backspace`), double-clicking a sheet symbol to enter it, `Page Up` /
  `Page Down` for previous / next page, `Alt+←` / `Alt+→` for back and forward, `Home` to fit, mouse wheel to zoom, and
  middle- or right-drag to pan. Clicking an item shows its details in the item card (reference, value, symbol,
  footprint, pin, and net) and highlights its net. Cross-probing works as in KiCad: selecting a symbol on the schematic
  selects its footprint on the board (centred and zoomed), selecting a footprint on the board shows its symbol (on its
  sheet, centred), and highlighting a net on either side highlights it on both. Your last view, sheet, and zoom are
  restored on return (saved per account and project; when signed out, in the browser).
- **Selection, transforms, and clipboard**: eeschema's own tools handle interaction: click selects (`Shift` adds,
  `Ctrl` toggles, `Ctrl+Shift` removes), dragging from empty paper draws a selection box, a long press (or an ambiguous
  click) opens the clarification menu, and the Selection Filter chips exclude item kinds. Dragging an item drags it
  with connected wires following; `M` moves and `G` drags the selection (or the item under the pointer, opening the
  clarification menu where items overlap) until a click. `R` rotates (`Shift+R` the other way), `X` and `Y` mirror
  (`R`, `X`, and `Y` also turn items while moving), `Delete` deletes, `Ctrl+Z` / `Ctrl+Y` undo and redo your own edits,
  and `Esc` cancels a move or clears the selection. `Ctrl+C` / `Ctrl+X` copy or cut the selection (or what is under the
  pointer) to the system clipboard in KiCad's format, `Ctrl+V` pastes (from another sheet, another project, or desktop
  KiCad), and `Ctrl+D` duplicates; pasted items follow the pointer until clicked (`Esc` drops the paste). On a phone,
  edit actions appear after the drawing tools.
- **Drawing tools**: From the toolbar over the sheet or with eeschema's keys at the pointer: `W` wires, `B` buses, `I`
  graphic lines (each click places a corner, double-click or `End` finishes, a pin, wire, or label ends the wire with
  eeschema's junction; `Backspace` removes a segment, `/` flips the corner, `Shift+Space` cycles free, 90°, and 45°),
  `L` labels, `Ctrl+L` global labels, `H` hierarchical labels, net class directives, and `T` text (a small dialog
  first, then the item follows the pointer: `R` turns it, `X` and `Y` mirror it, and a click places it), `Q` no-connect
  flags (`Q` again removes one), `J` junctions, and `Z` wire-to-bus entries. Clicking a free pin or wire end starts a
  wire there. `Esc` cancels what is in progress, then exits the tool. On a phone, the hint line under the toolbar provides
  Finish, Undo Segment, and Cancel.
- **Symbols and properties**: `A` (or the Symbol tool) opens eeschema's chooser over the project's symbol libraries, the
  user's own, and KiCad's official ones (served at `/symlib/`, pinned in `symlib.lock`) with search, preview, unit selection, body style (De Morgan's
  Standard or Alternate), Keep Symbol, and Place All Units; the symbol follows the pointer (`R`, `X`, and `Y` turn it)
  and a click places it, annotated. `P` does the same for power symbols. With one item selected, the **Properties**
  panel (right dock) shows its properties and fields: edit a value and press Enter, toggle yes/no settings, pick a
  choice, change or hide a field, or add a field.
- **Sheets, annotation, and ERC**:
  - **Annotate Schematic**: opens a panel with KiCad's options (scope, order, numbering, and keep or reset) and
    messages. Annotate's Reused Sheets option is a project setting: running Annotate saves the selected choice for
    everyone.
  - **Hierarchical Sheets** (`S`, or the Hierarchical Sheet tool): draws a sheet with two clicks, then prompts for the
    sheet's name and file (a new file, or an existing project file linked after confirmation). **Sync Sheet Pins**
    lists each sheet's pins and its file's hierarchical labels and makes them match. Select a sheet symbol on the canvas
    to rename the sheet or change its page number in the item card.
  - **Electrical Rules Checker**: opens the ERC panel. **Run ERC** checks locally in the browser; **Run on Server**
    checks the shared document as a job (its result reaches everyone). The panel lists violations by severity (chips
    filter them); clicking one jumps to its marker on the sheet, and **Exclude…** (with a comment) or **Remove
    Exclusion** updates the project's exclusions for everyone, saved in `.kicad_pro` as in KiCad. The panel notes when
    the schematic has changed since the last run.
- **Update PCB and Update Schematic**: **Update PCB from Schematic** (`F8`) opens a panel with KiCad's options and
  previews pending changes in KiCad's report, filtered by severity. Clicking **Update PCB** applies those changes to
  the board as a single edit (one undo step) for everyone; newly added footprints are spread out below the board and
  selected. Board history records which schematic revision each update came from. **Update Schematic from PCB** brings
  reference designators, values, footprint assignments, net names, attributes, and other fields changed on the board
  back into the schematic the same way.
- **Assign Footprints**: Works like KiCad's CvPcb, listing each symbol with its current footprint alongside every
  footprint in the official and project libraries. Filter footprints by the symbol's footprint filters or pin count, by
  library, or by search text; select a footprint to preview it. **Assign Footprint** (or a double-click) stages the
  assignment, and **Apply** writes all pending changes to the schematic as a single edit (one undo step) for everyone.
- **Symbol Fields Table and BOM export**: Opens with the project's saved view and lists every symbol's fields, grouped
  as in KiCad. Pick a view preset, choose which fields to show or group symbols by, filter, sort by clicking a column
  header, or limit the scope to the current sheet (and its subsheets). Add, rename, or remove fields, or double-click
  or double-tap a cell to edit it; editing a grouped row changes every symbol in the group, and clicking a DNP or
  Exclude from BOM cell toggles it. Pending edits stay marked in the table until **Apply** writes them to the schematic
  as a single edit (one undo step) for everyone; **Discard Changes** drops them. **Save Preset…** stores the current
  view (or format, on the Export tab) in the project for everyone. The **Export** tab previews the BOM with KiCad's
  Format presets (CSV, TSV, Semicolons) or custom delimiters; **Download BOM** saves it, and **Download XML for BOM
  Scripts** saves the XML netlist read by KiCad's legacy BOM generator scripts. Over HTTP,
  `GET /api/projects/<id>/export/bom` accepts `kicad-cli sch export bom` options as query parameters (for example,
  `?preset=Grouped%20By%20Value&format-preset=CSV`), and `/export/bom-xml` returns the XML.
- **Placement Links**: Lists every link and draws the board's dashed lines on the schematic too, from each part to the
  pin it belongs next to. Links across different sheets are listed but not drawn; clicking a row
  jumps to its part, and **Show on schematic** toggles the lines. To link a part, click **Link Part**,
  click the part, and then click the pin it belongs next to (or the other part, for its nearest pin); press
  `Esc` to cancel. This sets the capacitor's `Decouples` field as a single edit, and Update PCB from Schematic copies
  it to the board. If the field names no pin (for example, `U1`), the link ends at the pin matched on the board, or,
  before the footprint is on the board, at the symbol's nearest pin on the capacitor's supply net.
- **Update Symbols, Change Symbols, swaps, and attributes**: **Update Symbols from Library** works like KiCad's dialog:
  choose which symbols to target (all, selected, or matching a reference, value, or library identifier with `*` and `?`
  wildcards), which fields to update, and KiCad's update options. **Update** applies the change as a single edit for
  everyone and displays KiCad's report. Switch the panel to **Change Symbols** to replace symbols with a different
  library symbol: enter `library:symbol` or use **Choose…** (the project's own libraries are searched first, then
  the user's and KiCad's official ones). When symbols are selected, the Properties panel also offers **Change Symbol…** and
  **Update Symbol…** (plural when several symbols are selected), **Swap** (or `Alt+S`) to swap the selected items'
  positions, **Swap Unit Labels** when two or more units of the same multi-unit symbol are selected, and the
  **Attributes** switches (Do not Populate, Exclude from Simulation, Exclude from Bill of Materials, Exclude from Board,
  and Exclude from Position Files), each applied as a single edit. For selected pins, it offers **Swap Pin Labels** and
  **Swap Pins** (once you enable KiCad's "Allow unconstrained pin swaps", saved only in your browser). A selected pin
  with alternate functions lists them under **Pin Function**.
- **Design Variants**: Lists the project's design variants to add, rename, copy, describe, or delete a variant as a
  single edit for everyone. **Showing** picks the variant you view and edit (saved only in your browser). Do not
  Populate (DNP), exclude flags, and field values set while a variant is shown apply only to that variant. The BOM
  export accepts a `variant` option, as `kicad-cli sch export bom --variant` does.
- **Schematic Setup and Project pages**: Holds KiCad's schematic pages (Formatting, Annotation, Field Name Templates,
  Violation Severity, Compare Symbol with Library, and Pin Conflicts Map) and Project pages:
  - **Net Classes**: lists each class's name, wire and bus thickness (mils), color, and line style in priority order
    (**Move Up** / **Move Down**), along with net class assignments (a pattern such as `/VCC*` and the assigned class).
  - **Bus Alias Definitions**: names a group of nets or aliases (members separated by spaces).
  - **Net Chains**: lists the project's net chains (created in desktop KiCad) to rename or delete them, or set their
    chain class, net class, or color.
  - **Text Variables**: defines `${NAME}` substitutions. Net classes and text variables also apply to the board: applying
    them updates the board for everyone.
  - **Embedded Files**: keeps files inside the schematic (**Add File…** embeds files immediately, **Download** saves a
    copy, and **Remove** and **Embed fonts** take effect on Apply).
  - Changes stay in the panel until **Apply**, which saves that page as a single edit for everyone; only changed
    settings are sent, so two people editing different settings on the same page both keep their changes. **Revert**
    discards unapplied changes on the current page, and **Reset to Defaults** loads KiCad's defaults for that page
    without saving them. KiCad's validation rules are enforced (such as a connection grid of at least 25 mils, and no
    field name template matching a mandatory field name). Annotate shares the project's Annotation settings (running it
    saves its sort order and numbering for everyone). Settings are saved in `.kicad_pro`, so desktop KiCad and
    `kicad-cli` (such as its ERC) read them. Colors are entered as `#rrggbb` or `rgb(r, g, b)`; leave a color empty for
    the default.
- **Find and Replace and Net Navigator**: **Find and Replace** (`Ctrl+F`; `F3` finds the next match) supports KiCad's
  search options: case matching, whole words, regular expressions, pin names and numbers, hidden fields, net names, and
  current-sheet or selection scope, plus replacing in reference designators. **Find** jumps to each match on its sheet
  and selects it, starting from the current sheet and wrapping around at the end. **Replace** updates the current match
  and moves to the next; **Replace All** updates every match. Each applies as a single live edit that everyone sees and
  one undo reverts; search options are saved in your browser. The **Net Navigator** lists every net (type to filter
  with `*` and `?` wildcards); selecting a net highlights it and lists its pins, labels, and sheet pins by sheet, and
  selecting an item jumps to it.
- **Plot and Export Netlist**: **Plot** exports the schematic as PDF, SVG, DXF, Postscript, or PNG with KiCad's plot
  options (drawing sheet, color or black and white, background color, hop-overs, and the PDF and PNG options), for
  **Plot All Pages** or **Plot Current Page**. **Export Netlist** generates a netlist in any of KiCad's formats
  (KiCad, KiCad XML, OrcadPCB2, Allegro, PADS, CadStar, SPICE, and SPICE Model). Both run KiCad's own exporters on the
  server against the live schematic (including latest edits) and download the result; multi-file plots (one file per
  sheet) download as a zip. Over HTTP: `GET /api/projects/<id>/export/plot?format=pdf` (`svg`, `dxf`, `ps`, or `png`)
  accepts `kicad-cli sch export <format>` options as query parameters (for example, `&pages=1&black-and-white`), and
  `GET /api/projects/<id>/export/netlist?format=kicadsexpr` accepts `kicad-cli sch export netlist` format names.

### Board editor

Everyone who can write to the repo edits the same live board under their account's name; others who can read it watch.

- **Selection**: KiCad's own selection tool runs in the browser (pcbnew's defaults, each browser its own). A click
  takes what pcbnew would take (a pad, a footprint's text, or the footprint; empty space clears), `Shift+click` adds,
  `Ctrl+Shift+click` removes, and `Ctrl+click` toggles (`Cmd` for `Ctrl` on a Mac). Where items overlap ambiguously, on
  a long press (½ s), or on `Alt+click` (not on Windows, as in KiCad), the clarification menu lists them (pointer or
  `1`–`9`, `A` selects all, `M` shows more, `Esc` cancels). A left drag from empty space draws a selection box: left to
  right takes what is inside, right to left takes what it touches (`Shift` adds, `Ctrl+Shift` removes). With left drag
  set to "Drag selected" (pcbnew's default; the Selection panel offers Select / Drag selected / Drag any), dragging a
  selected item moves it and dragging elsewhere draws a box. Selection filter chips match pcbnew (right-click a chip
  for "Only …"; a click from which the filter excluded everything flashes the chips that filtered it). `Esc` clears the
  selection, then the net highlight (`` ` `` highlights the net under the pointer); a double-click opens properties.
  `R`, `F`, `Delete`, `Ctrl+C`, and `Ctrl+D` act on what pcbnew's edit tools take (a pad's footprint; with nothing
  selected, the item under the pointer); locked items do not move.
- **Routing, zones, footprints, and basics**: Tools include select, drag-move, delete, Reference/Value, per-user undo,
  and DRC on the server.
  - **Route** (`X`) uses KiCad's router: walk around / shove / highlight collisions, `V` via, `/` posture, `W` width,
    `+`/`-` or `PgUp`/`PgDn` layer, `Backspace` last segment, `Esc` cancel, and double-click or `End` to finish.
    Dragging selected tracks or a via in the select tool drags them with the router (45°). The routing panel sets the
    active layer, width, via size, mode, and grid, and shows the unrouted count.
  - **Zone** (`Z`): click corners (`/` toggles 45° or free, `Backspace` removes the last corner, double-click or the
    first corner closes). The zone panel holds settings (applied immediately to a selected zone, whose corners drag in
    the select tool); **Fill all** (`B`), **Unfill** (`Ctrl+B`), or **Fill on server** (a server job whose fills reach
    everyone).
  - **Footprint…** (`A`): search the project's, your own, and KiCad's official libraries, preview, and place (`R` rotates, `F` flips to back side,
    click places). A selected footprint has **Update from library** in the properties panel.
  - **Basics and display**: Dragging a part redraws its ratsnest as it moves (pcbnew's move tool) and highlights its
    nets until dropped. `R` / `Shift+R` rotate, `F` flips, middle or right button or wheel pans, `Ctrl+C` / `Ctrl+V` /
    `Ctrl+D` copy, paste, and duplicate (KiCad's clipboard format), the grid selector sets the snap grid, and the track
    panel sets a track's width or a via's diameter and drill. The layer list shows and hides layers; hovering a hidden
    layer (or the Tracks, Vias, Pads, Zones, or Ratsnest toggle) draws it faintly until the pointer leaves, without
    making it selectable. The toolbar's renderer selector switches between KiCad's GPU canvas on WebGPU (default) and
    its software canvas (Cairo); WebGPU falls back to Cairo where the browser lacks WebGPU.
- **Placement** (pcbnew's own code, each action one undo step for everyone; also available in the right-click menu
  under Position ▸ Move Exactly…, Position Relative To…, and Create Array…, and in the **Arrange** menu):
  - **Align/Distribute**: Right-click a multi-selection or open the toolbar's **Arrange** menu (`Tab` to it, `Enter` or
    `↓` opens, `→` opens a submenu, `←` or `Esc` goes back). Align to Left / Horizontal Center / Right / Top / Vertical
    Center / Bottom (two or more items) aligns to a locked item, else the item under the cursor (where you
    right-clicked), else the outermost one. Distribute Horizontally/Vertically by Centers or with Even Gaps requires
    three or more unlocked items.
  - **Move Exactly** (`Shift+M` or `Ctrl+M`): X/Y, or a distance and angle with "Use polar coordinates", plus a
    rotation about the item's anchor (one item) or the selection's center, the local origin, or the drill/place origin.
    Entries default to mm; units work too (`100 mil`, `0.1 in`).
  - **Position Relative To** (`Shift+P`): moves the selection's anchor (top-left footprint) to a reference (an item or
    point picked on the board with "Select Item…" / "Select Point…", the local origin, or the grid origin) plus a
    Cartesian or polar offset; the reset buttons fill in the current offset.
  - **Create Array** (`Ctrl+T`, or `Alt+T` where the browser keeps `Ctrl+T` for a new tab): creates a grid (counts,
    spacing, offsets, stagger, in place or centred) or a circle (centre typed or picked, angle or full circle,
    direction, rotate items). Copies of footprints receive unique references unless "Keep existing reference
    designators" is checked; "Arrange selection" moves the selected items onto the array instead. Copies that would
    stack ask first.
  - **Local origin and coordinates**: `Space` puts the local origin at the cursor (on the grid). The status bar shows
    X/Y and dx/dy/dist from the local origin; its **r·θ** button adds polar coordinates (θ counter-clockwise).
- **Placement links**: Draw an amber dashed line from each bypass capacitor to a pin on the capacitor's supply net of
  the part it decouples, and a blue one from any other part whose **Near** field says what it goes next to. A link
  brightens while either end is selected and turns red when its part, its pin, or a capacitor's
  shared supply net is missing. The **Placement links** toggle in the layer list hides them.
  - Each link comes from the capacitor's **Decouples** field (`U1`, or `U1:7` for pin 7). Set it in the properties
    panel (shown for two-pad parts), as a field on the symbols in KiCad's schematic editor (Update PCB brings it over),
    or with Arrange ▸ **Placement Links…**: confirm the suggestions, applied as one undo step. On a board without a
    project, choose the `.kicad_sch` files first (read in your browser, not uploaded).
  - **Near** suggestions come from the netlist and the pin names (`app/src/collab/near.ts`): crystals and their load
    capacitors, the parts at a chip's feedback, compensation, or similar pin, switching inductors, gate resistors,
    protection at connectors, and series termination.
  - Bypass capacitor suggestions match each capacitor to the part it is drawn with on the schematic: inside the same box, the only
    candidate on its sheet (integrated circuits first), or the nearest on the sheet. Capacitors drawn as a bank away
    from every part are left unchecked. Small capacitors (below 1 µF) drawn at one supply pin get that pin.
  - Without a pin in the field, a part's small capacitors pair one to one with its supply pins by least total distance
    on the board as placed, and bulk capacitors point at the nearest supply pin.
- **Per-user view state**: Layer visibility, the Display panel (inactive layers normal / dim / hide, ratsnest on all or
  visible layers, nets hidden from the ratsnest via a pad's, track's, or zone's right-click **Hide Net in Ratsnest**,
  which are listed there and restored on click, and object opacities), active layer, selection filter, renderer,
  collapsed panels (click a panel's title), grid, polar display, and viewport return when you reopen the board. They
  are kept on the server for your account and this board (a re-uploaded board starts fresh) and never shown to others;
  when signed out, they are stored in the browser (with storage blocked, the page works and forgets).
- **Fabrication Outputs** (from the editor's `⋯` menu): Gerbers, drill files (Excellon or Gerber X2, with an optional
  drill map and report), component placement (ASCII, CSV, or Gerber), BOM, IPC-2581, ODB++, IPC-D-356, plots (PDF, SVG,
  DXF, PostScript, or PNG of the layers you list), GenCAD, HyperLynx, board statistics, and stackup, with KiCad's main
  dialog options. **Generate** runs KiCad's own exporters on the server against the live board (including latest edits),
  exactly as `kicad-cli pcb export` would, and downloads the result; multi-file outputs (such as per-layer Gerbers or
  plots) download as a ZIP. Over HTTP, call `GET /api/boards/<id>/export/<command>` (`gerbers`, `drill`, `pos`, `bom`,
  `ipc2581`, `odb`, `ipcd356`, `gencad`, `hyperlynx`, `svg`, `dxf`, `pdf`, `ps`, `png`, `stats`, or `stackup`) with
  `kicad-cli pcb export <command>` options as query parameters: pass switches as `name=true`, values as `name=value`,
  repeatable options multiple times, and variables as `define-var=NAME=value` (for example,
  `/export/gerbers?board-plot-params=true` or `/export/drill?format=gerber&generate-map=true&map-format=pdf`). If
  `kicad-cli` rejects a request, the endpoint returns HTTP `422` with `kicad-cli`'s error message.
- **Draw and Edit points**:
  - **Draw** (board editor toolbar, or pcbnew shortcuts: `Ctrl+Shift+L` lines, `Ctrl+Shift+A` arcs, `Ctrl+Shift+C`
    circles, `Ctrl+Shift+P` polygons, and `Ctrl+Shift+B` Bézier curves; a shortcut starts the tool with the first point
    at the pointer): pcbnew's drawing tools for lines, arcs, rectangles, circles, polygons, Bézier curves, ellipses,
    and elliptical arcs, drawn on the layer chosen in the hint card at the bottom of the canvas. Lines chain from the
    previous endpoint. Arcs follow the mode chosen in the hint card ("Center, Start, End", "Start, End, Midpoint",
    "Start, End, Center", "Tangent", or "Start, Direction, End"; in Tangent mode, click the end of a line or arc to
    continue from it). Shapes snap as in pcbnew: to the grid, to other items' points, and (for lines, arcs, polygons,
    and curves) to 45° angles. Hold `Shift` to disable snapping to other items' points. Hold `Ctrl` to leave the grid
    and free the angle of lines, arcs, polygons, and curves; rectangles, circles, ellipses, and elliptical arcs are
    free by default, so for them `Ctrl` snaps to 45°. `Backspace` removes the last point (on a line chain, the last
    committed segment), `End` finishes an arc or curve, `/` switches an arc's direction, `Ctrl++` and `Ctrl+-` change
    the line width, and `Esc` cancels the shape, then exits the tool. Each shape is one undo step, and collaborators
    see it as you draw.
  - **Text, text boxes, and tables** (the Draw menu, or `Ctrl+Shift+T` for text at the pointer; `Alt+Shift+T` when the browser
    reserves `Ctrl+Shift+T`): pcbnew's Draw Text,
    Draw Text Boxes, and Draw Tables. Text opens KiCad's Text Properties dialog first (from the menu, at the pointer's
    last position on the board); after **OK** the text follows the pointer and a click places it (or it is placed at
    once if you changed its position in the dialog). A text box is drawn like a rectangle, then its Text Box
    Properties dialog opens. A table starts with a click; moving the pointer sizes it in whole cells, and a second
    click opens Table Properties to fill in the cells and choose its borders and separators. **Cancel** in a dialog
    discards the new item. Each placed item is one undo step.
  - **Text Properties, Text Box Properties, and Table Properties** (right-click a text, a footprint's reference,
    value, field, or text, a text box, or a table ▸ **Properties…**, or press `E` with one selected): KiCad's dialogs
    for the text and its layer, font, size, thickness, style, justification, position, and orientation; a text box's
    border; and a table's cell contents, borders, and separators. Each change is one undo step.
  - **Edit points** (select a line, arc, rectangle, circle, ellipse, elliptical arc, polygon, Bézier curve, or text
    box):
    pcbnew's edit handles appear on the shape; drag one to reshape it. Handles snap as when drawing (`Shift` turns off
    snapping to other items' points; `Ctrl` turns off grid snapping and the 45° angle constraint). Shapes joined to the
    dragged point by geometric constraints move along, and `Esc` during a drag restores the handle. Each drag is one
    undo step, and collaborators' edits wait until the drag ends.
- **Properties, Pad Properties, and Edit Text and Graphics Properties**:
  - **Properties** (board editor Inspector): KiCad's Properties panel for selected footprints, pads, tracks, vias,
    zones, and drawings. With multiple items selected, it lists their shared properties, shows "Mixed" where they
    differ, and applies each change to all of them as one undo step. Clear an override field to remove the override.
    Changing a pad's position moves its footprint, as in pcbnew. To add a footprint field or custom property, enter a
    name at the end of the Fields or Custom Properties group and click **Add Field** (or **Add Custom Property**); use
    the `⋯` menu on a row to rename or remove it.
  - **Pad Properties** (right-click a pad ▸ **Properties…**, or press `E` with one pad selected): KiCad's Pad
    Properties dialog. Set pad type, number, net, position, and angle; padstack mode (for through-hole pads: Normal,
    Front/Inner/Back, or Custom) and each layer's shape, size, offset, corners, and trapezoid delta; hole,
    post-machining, and backdrilling; copper and technical layers; zone connections and thermal reliefs; clearance
    overrides; and teardrops. KiCad's pad checks run as you edit: errors block **OK**, while warnings do not. Custom
    pad shape primitives are kept unchanged (edit them in KiCad's footprint editor). A pad's right-click menu also
    offers **Copy Pad Properties to Default**, **Paste Default Pad Properties to Selected** (works on several selected
    pads), and **Push Pad Properties to Other Pads…**, which applies the pad's properties to matching pads on the
    current footprint or on every footprint with the same library link. Each change is one undo step.
  - **Edit Text and Graphics Properties** (from the board editor's `⋯` menu): KiCad's dialog for bulk-editing text,
    fields, graphics, and dimensions. Choose a scope (reference designators, values, other footprint fields, and
    footprint or PCB text, graphics, and dimensions), optionally filter by layer, parent reference designator, parent
    footprint library link, or the current selection, then set new values or reset them to the layer and dimension
    defaults from Board Setup. Leave a value blank or "Unchanged" to keep existing values. Applies as one undo step.
- **Board Setup** (from the board editor's `⋯` menu): Includes KiCad's setup pages, saved where KiCad stores them
  (`.kicad_pro`, `.kicad_pcb`, or `.kicad_dru`). **Apply** runs KiCad's validation checks and saves the page's edits
  for everyone as a single undo step; changes take effect immediately in the server's DRC.
  - **Board Stackup**: Board Editor Layers (layer names, copper layer types, and technical and user-defined layers),
    Physical Stackup (copper layer count, thicknesses, materials, colors, and dielectric properties), Board Finish
    (copper finish, edge card connectors, and via protection), and Drill Chart. Removing copper layers or disabling a
    layer with items on it asks first; deleted board items share the same undo step, while footprint items on disabled
    layers are kept hidden.
  - **Text & Graphics**: Defaults (line widths, text sizes, and dimension settings), Formatting (dashed lines and board
    defaults for added footprints), and Text Variables.
  - **Design Rules**: Constraints (minimum clearances, widths, and holes), Solder Mask/Paste, Net Classes (clearance,
    track width, via and µvia sizes, differential pair width and gap, PCB color, tuning profile, and net assignment
    patterns), Pre-defined Sizes (track widths, via sizes, and differential pairs), Microvia Stacks (stacked and
    staggered microvia presets), Zones (defaults for new zones and hatched fill offsets), Teardrops, Length-tuning
    Patterns, Tuning Profiles (impedance and delay settings per layer, assigned to net classes), Component Classes
    (assignment rules), Custom Rules, and Violation Severity.
  - **Board Data**: Embedded Files (files and fonts stored in the board).
  - In a project, Net Classes and Text Variables also update the schematic, and downloading the project includes the
    board's settings. **Custom Rules** edits the board's `.kicad_dru` and validates it with KiCad's **Check Rule
    Syntax**; the server's DRC applies the rules, and downloads and git commits include the `.kicad_dru`.

### HTTP API overview

Core board and project endpoints (see the feature sections below for exports, autoroute, MCAD, imports, and mirrors):

- `GET /api/me` (who is calling, their orgs and role in each, and folders they're a member of), `POST /api/orgs`
  `{name, slug}` (a new shared org, the caller its owner), `GET /api/orgs/<org>`, `POST /api/orgs/<org>/folders`,
  `GET|PATCH|DELETE /api/folders/<org>/<path>` (see [Access and visibility](#access-and-visibility))
- `GET|PATCH|DELETE /api/repos/<repo path>` (`<org>[/<folder path>]/<repo>`), `GET /api/repos/<repo path>/-/access`
- `GET /api/repos/<repo path>/-/members`: who one repository is shared with, and its invite links (its owners).
  `PUT /api/repos/<repo path>/-/members/<handle>` `{role: "viewer" | "editor"}` adds someone or changes their role;
  `DELETE` removes them (or yourself). `POST /api/repos/<repo path>/-/links` `{role, days: 1-365 | null, maxUses: 1-1000 |
  null}` makes an invite link (a signed-in session, not a token) and answers its `path` once; `DELETE …/-/links/<id>`
  revokes it. `GET /api/join/<code>` says what a link opens, and `POST` joins
- `GET /api/boards`, `POST /api/boards` (multipart: `pcb`, `pro`, `dru`, `title`, and `by`)
- `POST /api/convert` (multipart: `files` for another tool's design, one or more, with `paths`, a JSON list of each
  file's path, when they come from a folder; `title`). It returns `201 {id, url, converted}`: a project when the design
  has a schematic, else a board. When the files hold several designs, it returns `200 {choices}` and adds nothing: send
  them again with one's `id` as `choice`. `422 {error, converted, messages}` means KiCad could not import it. Up to two
  conversions run at once, 10 minutes each.
- `GET /api/boards/<id>`, `GET /api/boards/<id>/compat?target=10.0`
- `GET /api/boards/<id>/download?format=kicad10|native[&force=1][&seq=N][&save=1]` (`save`: a browser keeps what the file
  was made from in a cookie, for Update Files…; the same for the project's downloads below)
- `GET /api/boards/<id>/project-file?format=kicad10|native|held[&force=1][&seq=N]` (the `.kicad_pro`)
- `POST /api/boards/<id>/schematic` (an empty schematic for a board uploaded alone, which makes it a project: `201` with
  the project; `409` if it has one)
- `GET /api/projects`, `POST /api/projects` (multipart: `zip`, or `files` with `paths`, a JSON list of each file's path
  in the folder; `title`, and `by`)
- `GET /api/projects/<id>`, `GET /api/projects/<id>/files/<path>` (as uploaded, or else as the repository has it now)
- `GET /api/projects/<id>/files` (every file of the repository as it is now: `{files: [{path, kind, bytes, special?}]}`,
  `kind` being `project`, `schematic`, `board`, `library`, `settings`, `model` (3D), `simulation` (SPICE and IBIS models,
  and the data they name), or `other` for a file that isn't KiCad's)
- `GET /api/projects/<id>/bases` (what changed files may have been made from, each a `base` for the import below: `{now,
  names: [{doc, seq, name, state, at}], downloads: [{state, at}]}`, `state` being `{schematic, board, imports}` and
  `downloads` this browser's own)
- `GET /api/projects/<id>/plugins` (the plugins that the project offers, the folders `plugins/<name>/` of its repository
  with a `plugin.json`: `{plugins: [{folder, manifest, files, version}]}`, `version` being a hash over all of its files),
  `GET /api/projects/<id>/plugins/<name>/<path>` (one of their files)
- `POST /api/projects/<id>/board` (an empty board for a project without one: `201` with `{board, import}`; `409` if it has
  one. To add one with something on it, import its `<name>.kicad_pcb`)
- `GET /api/projects/<id>/schematic[?seq=N]` (the schematic document's sheet files now, or rebuilt at an earlier seq:
  `{seq, files}`)
- `GET /api/projects/<id>/download?format=kicad10|native[&force=1][&path=<file>][&save=1]` (a zip; with `path`, one sheet or the
  `.kicad_pro` alone)
- `GET /api/projects/<id>/thumbnail[?kind=iso-front|iso-back|pcb-top|pcb-bottom|schematic-part|schematic-sheet]`
  (the project's picture in the lists: the viewer's own kind, else the project's choice; a PNG, or the uploaded
  image; `ETag`, revalidated each time; `503` with `Retry-After` while it is being drawn the first time; `500` when it couldn't be drawn, tried again five
  minutes later or when the project changes),
  `GET|PUT /api/projects/<id>/thumbnail/settings` (`{kind}`: `auto` or one of the kinds above, or `image`; an owner),
  `PUT|DELETE /api/projects/<id>/thumbnail/image` (the body: a PNG, JPEG, or WebP of at most 2 MB; an owner). Drawn by
  the server's job worker and kept in the data dir under `projects/<id>/thumbnails/`
- A project's schematic is the collaborative document `sch:<id>` on `/collab`.
- `POST /api/mcp`: agents over MCP (Streamable HTTP, stateless; `server/src/mcp.ts`, plans/mcp-agents.md). An API
  token (`Authorization: Bearer scp_...`) or, with `PUBLIC_URL` set, an app's OAuth access token for `/api/mcp`; a
  session cookie is not a sign-in here, and a browser request from another origin is refused. Unsigned, the `401`'s
  `WWW-Authenticate` names the protected resource metadata, where an MCP client starts signing in. The agent reads
  what its account can read. Read tools: `list_projects`,
  `list_boards`, `board_summary`, `find_items`, `get_item`; checks: `run_drc`, `run_erc` (on a job worker; the report
  also shows in the editor, as anyone's check does); `render_board` (a side as a PNG: KiCad's SVG plot, rasterized
  with resvg's wasm build). Edits (an editor's or owner's token): `place_footprints`, `move_items`, `flip_items`,
  `set_fields`, `set_properties`, `delete_items`; each runs KiCad's edit on a copy of the board and lands as one group
  in its history by "<token name> · <account name>", live for everyone (`dryRun`: only what would change; `propose`:
  held for review, with an optional `note`; `list_proposals` follows it). Schematics: `schematic_summary` and
  `set_symbol_fields` (live, or `dryRun`). Connect Claude Code with
  `claude mcp add --transport http sharedcopper https://<host>/api/mcp` (it signs in through the browser), or with
  `--header "Authorization: Bearer scp_..."` for a token.
- OAuth for agents (plans/mcp-agents.md step 8; `PUBLIC_URL` turns it on): the server is the authorization server for
  its own `/api/mcp`, through better-auth's MCP plugin (`server/src/auth.ts`). Discovery:
  `GET /.well-known/oauth-protected-resource/api/mcp` (RFC 9728) and
  `GET /.well-known/oauth-authorization-server/api/auth` (RFC 8414; the issuer is `<PUBLIC_URL>/api/auth`). Apps name
  themselves by the URL of their Client ID Metadata Document, which the server fetches (public addresses only); there
  is no open registration endpoint. `/api/auth/oauth2/authorize` sends a signed-out person to `/login`, then to
  `/oauth/consent` (**Allow** or **Deny**); `/api/auth/oauth2/token` gives a JWT access token for `/api/mcp` (an
  hour, signed with the keys in the `jwks` table) and a refresh token. An app someone disconnects stops at once, its
  unexpired access tokens included. The reverse proxy must pass `/.well-known/` through to the server.
- `GET /api/me/apps` (the apps the user lets act for them: `[{clientId, name, uri, icon, since, settings}]`),
  `PATCH /api/me/apps` `{clientId, settings}` (an app's agent review), `DELETE /api/me/apps` `{clientId}` (disconnect
  it); changes need a signed-in session.
- `GET /api/boards/<id>/proposals` (agents' proposed edits), `POST /api/boards/<id>/proposals/<pid>/plan` (a preview),
  `POST /api/boards/<id>/proposals/<pid>/answer` (`{accept, reason?}`; an editor or owner: accept applies it as one
  group by "<agent> (accepted by <name>)", or `409` when an item it changes changed since)
- `GET /api/feedback` (signed in: `{upstream}`), `POST /api/feedback` (signed in; multipart: `feedback` JSON,
  `screenshot-0`..`screenshot-2` WebP or PNG images of at most 2 MB, optional `file` of at most 20 MB; 10 an hour per
  user): `201 {id}`
- `GET|POST /api/boards/<id>/mcad/<peer>/report` (an MCAD tool's problem reports, with its link code instead of an
  account: [MCAD sync](#mcad-sync-solidworks-and-other-idx-tools)): as `/api/feedback`, 10 an hour per tool
- Server admins: `GET /api/admin/feedback?status=new|read|done&before=<id>`, `GET|PATCH /api/admin/feedback/<id>`
  (`{status}`), `GET /api/admin/feedback/<id>/screenshot/<n>`, `GET /api/admin/feedback/<id>/file`
- A support key (`Authorization: Bearer scp_...`, [above](#organizations-and-uploads)): `GET
  /api/support/accounts?q=` (an email, account id, handle, org slug, or part of a name: up to 20 accounts),
  `GET /api/support/accounts/<id>` (sign-in methods, orgs and roles, terms accepted, feedback sent), `GET
  /api/support/feedback?after=<id>` (the feedback sent here, oldest first, 50 a page). Anything else is a `401`

## Autoroute

The board editor's **Autoroute** button (beside DRC) routes the board on the server: *Route All Nets*, or *Route
Selected Nets* (the nets of the selected tracks, vias, pads, and footprints). Existing tracks stay as they are.
Everyone on the board sees progress in the Inspector; the routes arrive as one change by whoever started the run, so
one undo takes the whole run back, and the history lists it as "Autoroute: …". Anyone can cancel a run from the same
button. Refill the zones after routing (the router leaves fills as they were). On a server with both routers the menu
also chooses between SharedCopper Router (the default) and Freerouting, and the browser remembers the choice.

How it works ([plans/autoroute.md](../plans/autoroute.md)): KiCad's own Specctra export writes the board as a DSN
design (what `kicad-cli pcb export specctra` writes, plus the board's minimum clearance and track width, which KiCad's
DRC applies but its DSN leaves out). The stock [Freerouting](https://github.com/freerouting/freerouting) release
(`freerouting.lock`, GPL-3.0, run unmodified as a separate process on the image's Temurin 25 JRE, analytics off, no
network listener) routes it using the board's `.kicad_pro` and `.kicad_pcb` for its rules. KiCad's own session import
brings the routes back onto the board as it is by then (tracks only, no footprint moves; any track someone drew
meanwhile stays). The router seam is `server/src/router/`, so another router plugs in behind the same interface.

SharedCopper Router (`SHAREDCOPPER_ROUTER`) runs the same way, as a separate process on the same DSN. It always keeps
existing tracks, always optimizes, and has no pass limit. A run with `--reroute`, `--no-optimize`, or `--passes` fails
with an error: name Freerouting for those (`--router freerouting`). Naming a router the server does not have also
fails. The server never falls back to another router.

It also gets what a DSN leaves out, in a file (`--constraints`), read as KiCad's DRC reads it: differential pairs, length
and skew rules, Board Setup's limits, custom rules for clearances, track widths, and where tracks and vias may not be,
zones' settings and how they join pads, rule areas, holes and cutouts, drawn copper, solder mask openings, barcodes, and
the depth of each layer; and the pins that the
schematic's `Swap` fields let it swap ([the guide](guide/sync.md#swap-pins-while-routing)). The page that started the run
reads the fields and makes the schematic follow, so `POST /api/autoroute` and the command line refuse swaps. The program
must be a build that knows that file.

Vias stay 1 mm from a barcode, KiCad's default. A custom rule changes that:
`(rule "codes" (constraint physical_clearance (min 0.4mm)) (condition "A.Type == 'Barcode'"))`.

Rules that SharedCopper Router can't follow (creepage, for example) are warnings beside the result. Freerouting follows
no custom rules, and says so. If KiCad can't read the custom rules, a run on either router stops and names the rule.
To route without them, choose *Skip Custom Rules* in the Autoroute menu, which offers it only then, or pass `--skip-broken-rules`.

Routing without a browser (the ESP-XB2 board generator's path):

```bash
# Through a server: nothing to install but Node 22.18+
node scripts/autoroute/route.ts board.kicad_pcb --out routed.kicad_pcb --server https://sharedcopper.example.com
# On this machine: the core (a kicad-web-core.mjs/.wasm build), the jar and a Java 25 runtime
node scripts/autoroute/route.ts board.kicad_pcb --out routed.kicad_pcb --local \
  --core build/wasm/kicad/extra/core-harness --jar freerouting-2.6.0.jar --java java
# The same with SharedCopper Router (a server that has it uses it by default)
node scripts/autoroute/route.ts board.kicad_pcb --out routed.kicad_pcb --local \
  --core build/wasm/kicad/extra/core-harness --router sharedcopper --router-bin sharedcopper-router
```

Options: `--router freerouting|sharedcopper` (default: the server's default; Freerouting with `--local`),
`--passes N` (default `100`), `--time-limit <seconds>` (default `900`, SharedCopper Router `300`), `--nets A,B`, `--reroute` (existing
tracks may be replaced), `--no-optimize`, `--skip-broken-rules`, `--result <json>`, and `--require-complete` (exit `3` if connections remain).
The `.kicad_pro` next to the board is sent along. The server's endpoint is `POST /api/autoroute` (multipart `pcb`,
`pro`, and `options` JSON), answering NDJSON progress lines followed by the routed board.

## Metrics

With `METRICS_PORT` set, `GET /metrics` on that port answers Prometheus metrics of the automatic checks (below) and of the
autoroute runs, from the board editor and from `POST /api/autoroute` alike. They show whether runs wait, run out of time, or need a faster machine.
The port listens on `HOST`, with no login and no `ALLOWED_HOSTS` check, so never make it public. Scrape it over an
internal container network or loopback, or through a reverse proxy that adds a login, on another host name than the app's.

Labels are `router` (`freerouting`, `sharedcopper`), `nets` (how many the run was asked to route: `1-50`, `51-200`,
`201-500`, `501+`, or, in `runs_total`, `unknown` for a run that ended before they were counted), and how the run ended.
Nothing names a board, a user, an organization, or a net.

| Metric (`sharedcopper_autoroute_...`) | Type | Labels | What it says |
|---|---|---|---|
| `slots`, `waiting`, `running` | gauge | (none) | Runs the server does at a time (`AUTOROUTE_SLOTS`), and those waiting and running now |
| `paused`, `waiting_for_memory` | gauge | (none) | Runs paused now, and those waiting for free memory now |
| `wait_seconds` | histogram | `router` | Time a run waited for a slot; for one cancelled while waiting, until then. Not for [background](#background-jobs) runs |
| `background_wait_seconds` | histogram | `router` | The same for background runs |
| `pauses_total`, `restarts_total` | counter | `reason` | Times a run was paused, and times one started over after that. `reason`: `turn` (a normal run took its slot) or `memory` |
| `paused_seconds_total` | counter | (none) | Time runs were paused |
| `route_seconds` | histogram | `router`, `nets` | Time the router's process took, for runs that came back with a result |
| `runs_total` | counter | `router`, `nets`, `outcome`, `time_limit` | Runs ended. `outcome`: `complete`, `left` (connections still open), `failed`, or `cancelled` (stopped by whoever ran it, or because their access or the document went away). `time_limit`: `reached` or `not_reached` |
| `unconnected` | histogram | `router`, `nets` | Connections still open on the board after a run with a result (0 for `complete`) |
| `cancelled_seconds` | histogram | `router`, `stage` | Time a cancelled run had spent in the `stage` it was cancelled in: `waiting` or `running` |
| `peak_memory_bytes` | histogram | `router` | The router process's peak resident memory, read twice a second, on Linux only (no value for a run that ends before the first reading) |

- **The time limit** is inferred from the time taken: neither router's result says why it stopped, so `reached` means that the
  router's process ran for the run's limit or longer. A run that ended by itself and was still writing its result as
  the limit passed counts too.
- **Jobs of every kind:** `sharedcopper_job_seconds_total` counts the time jobs ran for people, by `kind` (`autoroute`,
  `drc`, `erc`, `fill`, `export`, `3d`, `mcad`) and `turn` (`normal` or `background`).
- **Not counted:** a run the server was stopped in the middle of. Counters and
  histograms start at 0 when the server starts, so `increase()` sees the first run.
- A run can end with connections `left` because the board can't be finished on any machine.

Automatic checks (DRC and ERC on the server while editors have a design open) run one at a time on a low-priority background
worker. They have four gauges without labels, `sharedcopper_checks_...`: `done` and `failed` (runs since the server
started), `seconds` (total time spent on them since then), and `waiting` (documents that wait for one). Owners can turn
them off for a repository in **Repository settings > Automatic checks**.

## MCAD sync (SolidWorks and other IDX tools)

A board can be linked to MCAD tools ("peers"), each holding a copy of the board's mechanical model: outline, cutouts,
holes, stackup, component placements and outlines, copper, and keepouts. Either side proposes changes, and the other
side accepts or rejects each one ([plans/mcad-sync.md](../plans/mcad-sync.md)). From the MCAD side, footprints can be
moved, rotated, and flipped; the board outline can be changed; and copper areas (zones, filled copper shapes) and
keepouts can be added, changed, or removed on any net the board already has. Tracks, vias, pads, and holes go to MCAD
read-only. Accepted MCAD changes enter the board as one change by whoever accepted them, listed in history as
"MCAD changes (<peer>)".

On the board page, the **MCAD** section of the right dock (under History; the board menu's **Link MCAD tool…** opens
it) lists linked tools and their waiting proposals, merged per tool into one card: each change with its numbers
(`+2.40, −1.10 mm · +90°`), checked unless it changed on the board since. **Preview** shows the checked changes with
History's diff; **Apply** applies them for everyone (one `Ctrl+Z`), answers the rest no, and then runs DRC. A toolbar
badge shows while a proposal is waiting, on every page of the board ([docs/design/mcad-panel.md](design/mcad-panel.md)).

Linking the SolidWorks add-in produces a **link code**, shown once on the page: the add-in sends it on each call as
`Authorization: Bearer <code>` (no code: `401`, wrong code: `403`, a code for a link since removed: `410`); the server
keeps only its SHA-256. An IDX 3.0 file
tool (CircuitWorks) has no code and no program of its own: users download its files and upload its replies on the board
page.

**Live sync:** the add-in listens on `GET /mcad/<peer>/events` (server-sent events) and pulls whenever the board
changes, so changes reach SolidWorks within seconds. Copper areas and keepouts drawn in SolidWorks are the add-in's own:
a proposal that changes only those goes in at once, listed in history under the tool's name, unless the tool's row in
the MCAD section has **Auto-apply copper and keepouts created in SolidWorks** switched off. Any other change
waits for review. Behind Cloudflare or a reverse proxy, the stream needs no buffering (the server sends
`X-Accel-Buffering: no` and a comment every 20 s).

Messages are ProSTEP IDX (EDMD) files: `idx-4.5` for SharedCopper's SolidWorks add-in and other IDX 4.x tools, and
`idx-3.0` for older tools such as CircuitWorks. The board side is `core-harness/src/mcad.h`, the format seam is
`server/src/mcad/format.ts`, and the IDX backend is `server/src/mcad/idx.ts`. The API is under `/api/boards/<id>/mcad`
([server/src/mcad/api.ts](../server/src/mcad/api.ts)):

```text
GET    /mcad                              the board's peers
POST   /mcad                              {name, format?: "idx-4.5" | "idx-3.0", link?: "api" | "file", by?}:
                                          link a peer -> the peer, and an "api" peer's link code (`token`)
GET    /mcad/status                       each peer against the board now (what it doesn't have yet)
PATCH  /mcad/<peer>                       {name?, autoApply?}: rename; whether its changes to copper and keepouts it
                                          drew itself go in without review (default on)
DELETE /mcad/<peer>
GET    /mcad/<peer>/messages[/<n>]        every message both ways, or one as the format wrote it
GET    /mcad/<peer>/review                its waiting proposals, merged, checked against the board now
POST   /mcad/<peer>/review/plan           {accept: [keys], proposals: [n]}: a History plan of accepting them
POST   /mcad/<peer>/review/answer         {accept, proposals, by, gid?}: apply them as one change, answer the
                                          rest no (409: the proposals changed meanwhile)
POST   /mcad/<peer>/upload                a file peer's file from the page (its proposal or answer)
POST   /mcad/<peer>/proposals/<n>/answer  {accept: [change ids], by}: apply them as one change, answer the peer

The peer's own calls (an "api" peer sends Authorization: Bearer <link code>):
POST   /mcad/<peer>/baseline?by=          the whole board (the peer takes it as its model)
POST   /mcad/<peer>/pull?by=&again=       what changed since the peer's model, as a proposal (204: nothing); a change
                                          the peer refused is left out while the board's object stays as refused,
                                          unless again=1
POST   /mcad/<peer>/answer                the peer's answer to our newest proposal (IDX response)
POST   /mcad/<peer>/proposals             the peer's proposal (IDX) -> {n, summary: per change, does it apply,
                                          applied?: {seq, accepted, rejected} when it went in without review}
GET    /mcad/<peer>/messages[/<n>]        as above, with its link code instead of an account (how it fetches
                                          the board's answers to its proposals on a private board)
GET    /mcad/<peer>/events                live sync, server-sent events: hello {seq, model, waiting}, board {seq}
                                          (at most one a second), answer {n, accepted, rejected}, unlinked {};
                                          a ": ping" comment every 20 s keeps proxies from closing it
GET    /mcad/<peer>/report                whether the server takes problem reports, and copies for the developers
POST   /mcad/<peer>/report                a problem report its user chose to send (multipart, as POST /api/feedback)
```

**Problem reports:** when something breaks in SolidWorks, the add-in's **Report a problem** collects its log and the
versions involved, shows them, and sends them only when the user says so. They land with the server's other feedback
([Feedback](#feedback)), under the tool's name on its board; a copy goes to the SharedCopper developers only if the user
asks for that too.

## Importing files into a project (B3a)

Files edited in desktop KiCad go into a live project as edits via `POST /api/projects/<id>/files` (the project page's
`⋯` > **Update Files…** sends the same request). Behavior by file type:

- **Sheets** (`.kicad_sch`): the schematic becomes what KiCad loads from them as **one** op group on the schematic
  document (one version in its history, labelled with the author and the source). Items are matched by their UUIDs;
  items a file has no id for (junctions, wires, and no-connect flags that KiCad gave new ids on load) are matched by
  kind and place. Sheets the hierarchy no longer uses are removed, new ones are added with their files, and sheets left
  out of the request stay as they are.
- **`.kicad_pro`**: the project file is an item of both documents (`project-file`), so it changes as an op on both the
  schematic and the board. The board's design rules and net classes take effect immediately (DRC, the router, and
  everyone's pages), recorded and restorable like any edit. One exactly as a download gives it now is `unchanged`.
- **`.kicad_pcb`**: one op group on the board, as with sheets.
- **Libraries, library tables, and settings** (`.kicad_sym`, `.pretty/*.kicad_mod`, `.kicad_blocks/`, `sym-lib-table`,
  `fp-lib-table`, `design-block-lib-table`, `.kicad_dru`, and similar): replace the project's files. Every version is kept (`blobs/<sha256>`), and the import log
  (`GET /api/projects/<id>/imports`) records which import placed each version and the document versions it created: a
  version's libraries are those of the newest import at or below it. Open pages take changed libraries and library
  tables in as they are; for anything else they reload once their own edits reach the server.

Paths are relative to the `.kicad_pro`'s directory; a zip or folder with the project's directory at the top works as
is, and a file sent by name alone resolves to the project's single file of that name (`ESP-XB2.kicad_sym` resolves to
`lib/ESP-XB2.kicad_sym`, with a warning saying so).

Multipart fields: the files (`zip`, or `files` with `paths`, a JSON list; without `paths`, each file's own name is its
path), plus:

| Field | Description |
|---|---|
| `base` | JSON `{"schematic": <seq>, "board": <seq>, "imports": <n>}` (any may be left out): what the files were made from: each document's version, and for the other files, the number of the project's last import then. What the files change from there is merged with what changed here since; anything that both changed is a conflict. Without `base`, the files are taken to be made from the live versions |
| `take` | JSON list of KIIDs and file paths: the conflicts to take from the files. Any other stays as the project has it. Without `take`, an import with conflicts is refused with `409` |
| `force` | `1`: import the files as they are, replacing what changed since `base` |
| `dryRun` | `1` (or `?dryRun=1`): compute and check everything, change nothing |
| `source` | What the files are, for the history: `Update files (ESP-XB2@9e93807)` |
| `author` (or `by`) | Who, for the history |
| `remove` | JSON list of library or settings paths to remove |
| `exact` | `1`: the paths are where the files go, instead of being matched with the project's, and files that aren't KiCad's are taken too (`kind` `other`): they change in one git commit by the signed-in user, and `remove` may name them. Project Files sends this |
| `expect` | JSON `{"<path>": "<sha256>" or null}`: files as they were when the changes were made (`null`: not there). If one is different now, nothing is imported, whatever `force` says: `409` with `changed`, the paths. Manage Symbol Libraries and Manage Footprint Libraries save a library table this way |

Response (`200`; `409` and `422` carry the same body with `error`):

```json
{
  "dryRun": false, "import": 1, "source": "ESP-XB2@9e93807", "author": "ESP-XB2 thread",
  "documents": {
    "schematic": { "doc": "sch:<id>", "seq": 0, "base": 0, "version": 1, "newer": [],
      "summary": "Edited 105 symbols, drew 96 wires, and 265 other edits", "ops": 466,
      "added": 120, "removed": 60, "modified": 286, "projectSettings": true,
      "named": { "added": ["C33", "C34", "C35", "C36", "D9", "R45", "U8"], "removed": [], "modified": ["U1", "..."] },
      "exact": true, "differs": [], "matched": 0, "changes": [{ "kind": "add", "kiid": "...", "class": "SCH_SYMBOL", "ref": "U8", "parent": "esp-xb2-head.kicad_sch" }] },
    "board": { "doc": "<board id>", "seq": 99, "version": 100, "summary": "Changed the project settings", "ops": 1, "...": "..." }
  },
  "files": [{ "path": "lib/ESP-XB2.kicad_sym", "kind": "library", "action": "replaced", "bytes": 23480, "previousBytes": 17689 }],
  "versions": { "schematic": 1, "board": 100 },
  "warnings": [], "conflicts": null
}
```

`exact` indicates whether the document after the import saves identically to how KiCad saves the imported files (if
not, `differs` names the files that differ and a warning explains why). `newer` lists the versions since `base`, which the
files' changes were merged with (`[{seq, author, at, summary}]`). `conflicts` is what both changed: `schematic` and
`board`, items as `{kiid, type, label, sheet, reason, by, taken}` (`reason`: `changed` or `deleted` here, `by` the
version that did), and `files`, as `{path, by: {import, author, at}, taken}`. Two changes of one item in different
properties are no conflict, nor are two of a `.kicad_pro` in different settings; a sheet that the files leave out is one
when anything on it changed. A dry run lists them too. On `422`, the files cannot be expressed as edits (KiCad cannot read
them, or an item moved to another sheet file). An import is one version per document, so it is undone by restoring the
version before it (from the History panel, or via `GET .../history/<seq>/restore` applied by a page). A `git push` (below)
uses the same import path with the pushed commit's parent as `base`.

```bash
# What would change (nothing is changed)
curl -sS https://host/api/projects/<id>/files -F dryRun=1 \
  -F base='{"schematic": 0, "board": 99}' -F source='ESP-XB2@9e93807' -F author='ESP-XB2 thread' \
  -F 'files=@hardware/pcb/head/esp-xb2-head.kicad_sch;filename=esp-xb2-head.kicad_sch' \
  -F 'files=@hardware/pcb/head/esp-xb2-head.kicad_pro;filename=esp-xb2-head.kicad_pro' \
  -F 'files=@hardware/pcb/lib/ESP-XB2.kicad_sym;filename=lib/ESP-XB2.kicad_sym'
# The same without dryRun=1 imports them
```

To run **Update PCB from Schematic** (plus Update Footprints and DRC) from a terminal as a collaborator (the app's
collaboration code and core hosted in Node 22.15+; `--core` can be the server's own `/core/` files or a build):

```bash
node scripts/project/update-pcb.ts --project https://host/<org>/<repo> --core <dir> --dry-run
node scripts/project/update-pcb.ts --project https://host/<org>/<repo> --core <dir> \
  [--options '{"relink": true}'] [--update-footprints J2] [--drc] [--expect-board-seq N] [--out <dir>]
```

It prints KiCad's report, applies the update as one board group naming the schematic's seq (as the page does), updates
the named footprints from their library (the project's own libraries first), runs DRC on the server with the board's
rules, and verifies that every footprint already on the board kept its place and every track and via is unchanged,
and that the server's board, as KiCad reads it, matches its own copy. A
board whose footprints are not linked to the schematic's symbols (which would cause KiCad to add each one again) is
refused until `--options '{"relink": true}'` (pcbnew's "Re-link footprints to schematic symbols based on their
reference designators") is passed. TrueType text on the board takes its font's file from the server's `/fonts/` when
the board opens, as a page does (in Node, from a helper thread: `scripts/exchange/node-core.ts`).

## Git: clone, pull, and push a project (B3b)

Every project is a git repository at its repo address plus `.git`, `https://host/<org>/<repo>.git` (git's smart HTTP; a
renamed repo's old address redirects, and git follows it):

```bash
git clone https://host/<org>/<repo>.git          # the project's files, as KiCad 10.0 opens them
git pull                                          # live edits since, as new commits
git push                                          # your commits, imported as edits (one version per document)
```

- **Files**: The repository contains the same files as a project download: `.kicad_pro`, the sheets, and `.kicad_pcb`
  saved for KiCad 10.0, plus the project's libraries, library tables, and settings at the paths KiCad uses. Any other
  file (a README, `docs/`, `firmware/`, `.github/`, and so on) can be pushed too: the repository keeps it as pushed
  (mode, links, and all), SharedCopper's own commits carry it forward untouched, and it never enters the project's
  files or downloads (B3d).
- **Renders and README**: SharedCopper's drawings of the board's front (`pcb-front.svg`), back (`pcb-back.svg`,
  mirrored), 3D views (`pcb-iso-front.png`, `pcb-iso-back.png`), root sheet (`schematic.svg`), and 3D models (`pcb.step`
  for mechanical CAD, and `pcb.stl` with copper, silkscreen, and mask for viewing) live on branch `sharedcopper/renders`
  of the project's mirror, with the pin map for the firmware (`pin-map.h`, `pin-map.json`; only if the schematic has a
  chip the Pin Planner knows), along with `index.json` (which state they show) and a `README.md` (the board's size and
  layers, missing 3D models, and errors). The branch is a single commit with no parent, replaced whenever the drawings
  change, so no clone carries their history; it is generated at each mirror sync (a fetch from SharedCopper draws
  nothing, and SharedCopper's own repository hides the branch). An STL over GitHub's 100 MB limit is exported again
  with a coarser mesh (0.5 mm, 60°), then also without the copper, silkscreen, and mask, until it fits; the branch's
  `README.md` says so. A file still over the limit goes to the server's store instead (`<data>/projects/<id>/renders/<sha256>`; R2 on the hosted service), and the branch's
  `README.md` links it at `<PUBLIC_URL>/api/projects/<id>/renders/<file>`. Each release tag keeps its own renders and
  3D model on the server (`refs/sharedcopper/releases/<tag>`, never pushed), listed in the branch's `README.md` and
  served at `/api/projects/<id>/releases/<tag>/<file>`; a tag named for an older version has them drawn for that
  version. The ESP-XB2 head board produces 1.7 MB of STEP and 2.8 MB of STL in about 2 s (using the job worker's core
  with OCCT, `kicad-web-core-mcad`).

  Handling of `README.md` on `master`:
  - None in the repository: SharedCopper writes one with the project's title and its section.
  - Contains `<!-- sharedcopper:start -->` and `<!-- sharedcopper:end -->` lines: only the text between them is
    SharedCopper's (the drawings, the 3D model's "View STL" and "Download STEP" links by branch name, a link to the
    branch for details, and, when `PUBLIC_URL` is set, a link to the project's page); the rest is yours.
  - Present without those markers: yours alone, never touched. Add an empty pair of the markers to have the section
    filled in again.

  The section is the same text for every edit (it changes only when the project gets a PCB), so on the host it always
  shows the newest drawings. When a push or a mirror's commit changes it, SharedCopper puts it back in its next commit
  for live edits, or in a commit of its own ("Update README") at a mirror sync; never on a plain fetch, so your next
  push does not require a pull first. SharedCopper's commits also remove `.sharedcopper/renders/`, where drawings were
  kept on `master` before (B3d-2). The server prunes replaced drawings (`git gc --prune=1.day.ago`, at most daily per
  project).
- **Commits**: Generated from history: the upload, then one commit per named version, one per import
  ("Update files (<source>)"), one per stretch of edits (a new commit after 30 minutes without an edit), and one for
  the live state when you fetch. A commit's author is whoever made most of its versions (the others appear as
  `Co-authored-by`), its date is the last version's, and the committer is `SharedCopper`. The message lists the
  versions and ends with the state trailers (`SharedCopper-Schematic: <seq>`, `SharedCopper-PCB: <seq>`, and
  `SharedCopper-Imports: <n>`). Commits never change once fetched: the same history yields the same SHAs across
  restarts. Naming a version after it was fetched does not rename that commit.
- **Tags**: Each named version becomes an annotated tag (B3c), with characters git disallows in a tag name replaced by
  `-` (`Rev A` → `Rev-A`), on the first commit containing that version, tagged by `SharedCopper` at the time it was
  named (`SharedCopper-Version: schematic <seq>` in the message). Tags never move or disappear: renaming a version adds
  a tag for the new name, and a second version with an already-used name gets `<name>-2`.
- **Pushing**: Accepted only on `master`, as a fast-forward. SharedCopper imports the
  pushed project files (as `POST .../files` does) as one version of
  the schematic and one of the PCB, by the pushed commit's author, labelled `Update files (git push <sha>)`, and
  `master` becomes your commit so your clone stays clean. Everyone editing live sees the change immediately (pages
  reload for settings changes). When the project changed after your last pull (even while you pushed), your push merges
  with those edits: `master` becomes a merge commit of both (`Merge git push <sha> by <author>`), and your next
  `git pull` is a fast-forward. A push that changes only non-KiCad files is taken as is, even while others edit live
  (their edits appear in SharedCopper's next commit on top of yours).
- **Refused pushes** explain the reason in git's output (`remote: ...`):
  - The push changes the same items as an edit made after your last pull (the output lists them with the version that
    changed each): run `git pull` (or `git pull --rebase`), resolve any conflicts, and push again.
  - Not a fast-forward (`git push --force`): pull, then push without `--force`.
  - A symlink or submodule in the KiCad project's files, a schematic file no sheet references, a second board, a
    deleted file the project still needs, or files KiCad cannot read or the import cannot express as edits (B3a's
    `422`): fix the files, commit, and push again (only the pushed commit's files are checked, so a follow-up commit is
    enough).
  - Another branch or a tag: SharedCopper only accepts pushes to `master`.
- **Sign-in**: Git authenticates with an API token ([Access](#access-and-visibility)) as the password (any username):
  `git clone https://<user>:<token>@host/<org>/<repo>.git`, or a credential helper. Fetching needs read access, and
  pushing needs write access (an editor or owner of the repo's org). Signed out, git is prompted for credentials (`401`
  with `WWW-Authenticate: Basic realm="SharedCopper"`) unless the repo is public (for fetches).
- **Limits**: Pushes and fetch requests are limited to `MAX_UPLOAD_MB`. A version that KiCad 10.0 cannot hold without
  loss cannot be fetched (the fetch fails listing what would be lost); download it with **Zip (Nightly)** on the
  project list instead. Git repositories are for projects only (a board uploaded alone has no repository yet). A push
  cannot add a board to a project without one or rename a sheet file.
- **Server requirements**: The server needs git 2.38 or later (bundled in the image; `git merge-tree --write-tree`
  merges mirrors) and runs git's own `git http-backend`. It refuses to start without git or with a hook it cannot
  execute (`server/git-hooks/pre-receive`).

## Mirrors: GitHub or another git host (B3c)

A project can mirror its repository (above) to GitHub through SharedCopper's GitHub App, or to any git host over HTTPS
with an access token (GitLab, Gitea, Forgejo/Codeberg, or GitHub with a fine-grained token). One mirror is allowed per
project, configured by an owner of the project's org through the API (signed in with a token as a Bearer header):

```bash
# GitHub, through the App (installed on that repository; you signed in with GitHub and can push there)
curl -X PUT https://host/api/projects/<id>/mirror -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"kind": "github-app", "repo": "owner/name"}'
# Another host: its HTTPS URL and a token allowed to push (username: the host's, any for GitLab)
curl -X PUT https://host/api/projects/<id>/mirror -H 'Content-Type: application/json' \
  -d '{"kind": "token", "url": "https://gitlab.com/owner/name.git", "token": "glpat-...", "username": "oauth2"}'
curl https://host/api/projects/<id>/mirror                  # where, when, and how the last sync went
curl -X POST https://host/api/projects/<id>/mirror/sync     # sync now; answers the outcome
curl -X DELETE https://host/api/projects/<id>/mirror        # stop (nothing on the mirror is touched)
```

`branch` (default `master`) is the mirror's branch that follows SharedCopper's `master`. A new mirror syncs
immediately; afterward, each mirror syncs when its last sync is `GIT_MIRROR_EVERY_H` (24) hours old, and about 5
seconds after a version is named. The token is never returned by the API; it is stored encrypted with `MIRROR_KEY_FILE`.

### How a sync runs

A sync builds the commits and tags up to the live state, fetches the mirror's branches, and then handles one of six
cases:

- **Mirror behind (or branch missing)**: SharedCopper pushes `master` to the mirror.
- **Mirror ahead** (someone committed on the mirror on top of SharedCopper's commits): its new commits are imported
  like a `git push` to SharedCopper: KiCad project files are imported and labelled
  `Update files (mirror <host/owner/name> <sha>)` by the commit's author, other files are kept as they are, and
  SharedCopper's `master` becomes that commit. Live edits since, and the README section if the commits changed it,
  follow in SharedCopper's commits on top, pushed in the same sync.
- **Diverged, mirror changed only non-KiCad files** (docs, firmware, README): SharedCopper merges them with its own
  (`Merge <branch> of <host/owner/name>`) and pushes the merge as a fast-forward for the mirror. Where both sides
  changed the README, the mirror's text wins and SharedCopper's section is written again on top.
- **Diverged, mirror changed the KiCad project**: its commits are imported and merged with what changed here since the
  last sync, as for a `git push`, and the merge is pushed as a fast-forward for the mirror.
- **Diverged, both changed the same items**: SharedCopper never force-pushes. Its `master` is pushed to a branch `sharedcopper/<date>` (US
  Pacific date; `-2`, and so on when that branch cannot accept a fast-forward), the mirror's branch is left untouched,
  and the project list reports this. Merge that branch into the mirror's branch on the host, and the next sync imports
  the merge.
- **Mirror ahead with unimportable project files** (for example, a second board): nothing moves, and the project list
  shows the reason. Fix it on the mirror (one more commit is enough).

Next, every tag is pushed; a tag the mirror already has on another commit is refused and left as is
(`status.tags.refused`). When the mirror's branch ends at SharedCopper's `master` (not diverged or stuck), the renders
branch `sharedcopper/renders` is drawn for that state if not already current and force-pushed (SharedCopper's only
forced push, on a branch only SharedCopper writes). A mirror without it yet receives it in a second push after `master`,
so a new GitHub repository makes `master` its default branch. A render that may succeed later (for instance, when the
3D model library is unreachable) syncs once more 10 minutes later. The project list displays each mirror's last sync on
the project's card.

### Permissions, limits, and startup checks

- **Who**: Setting or removing a mirror requires admin access on the repo (an owner of its org). A mirror through the
  GitHub App also requires the owner's own GitHub account to be able to push to that repository through the App's
  installation: they sign in with GitHub (or link it), and SharedCopper queries GitHub with their token
  (`403 Sign in with GitHub first` without one; `400 ... can't push to owner/name` or `... can't reach owner/name
  through SharedCopper's GitHub App` otherwise). This requires `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` to be the
  App's own client.
- **Webhook**: with the GitHub App's webhook set up (`GITHUB_WEBHOOK_SECRET_FILE`, [below](#setting-up-the-github-app)),
  a push to a GitHub mirror's branch syncs that project about 5 seconds later (its own pushes coming back are
  skipped). A mirror follows its repository when that's renamed or transferred, and says so when it's deleted. The
  server must be reachable from GitHub at `<PUBLIC_URL>/api/github/webhook`.
- **Limits**: Token mirrors (GitLab, Gitea, Forgejo/Codeberg) have no webhook: their commits arrive at the next sync. A push
  from SharedCopper triggers no CI (GitHub Actions, GitLab CI, Forgejo Actions): the mirror's workflows pass through
  SharedCopper's commits, but every commit SharedCopper writes includes `[skip ci]`, which these CIs skip when present
  on the newest commit. Your own commits run CI as usual.
- **Startup**: A server with a project mirrored through the App refuses to start without `GITHUB_APP_ID` and
  `GITHUB_APP_PRIVATE_KEY_FILE`, and one with a token mirror refuses to start without `MIRROR_KEY_FILE` (a changed key
  cannot read stored tokens, so those mirrors must be configured again).

### Mirror environment variables

| Variable | Default | Description |
|---|---|---|
| `GITHUB_APP_ID` | (none) | The GitHub App's App ID (on its settings page). Set both or neither with `GITHUB_APP_PRIVATE_KEY_FILE` |
| `GITHUB_APP_PRIVATE_KEY_FILE` | (none) | Path to the App's private key (`.pem`, as downloaded from GitHub), e.g. a Docker secret at `/run/secrets/github-app.pem`, readable by uid 1000 |
| `GITHUB_WEBHOOK_SECRET_FILE` | (none) | Path to a file holding the App's webhook secret (at least 20 characters: `openssl rand -hex 32`), e.g. a Docker secret at `/run/secrets/github-webhook-secret`, readable by uid 1000. Set: `POST /api/github/webhook` takes GitHub's signed push and repository events (any other signature: `401`). Unset: no webhook (`404`). Needs `GITHUB_APP_ID` |
| `GITHUB_API_URL`, `GITHUB_URL` | `https://api.github.com`, `https://github.com` | For GitHub Enterprise Server: its API (`https://<host>/api/v3`) and web origins |
| `MIRROR_KEY_FILE` | (none) | Path to a file with 32 random bytes, base64 (`openssl rand -base64 32`): encrypts the tokens of token mirrors. Needed only for token mirrors |
| `GIT_MIRROR_EVERY_H` | `24` | Hours between a mirror's syncs (must be more than 0) |
| `GIT_PRIVATE_HOSTS` | (none) | Git hosts on the server's own network, by name and separated by commas (`git.example.com`), that projects may be mirrored to and started from. Any other address of a private network is refused, as anyone with a project can enter one |

### Setting up the GitHub App

Create the App once per server (github.com → Settings → Developer settings → GitHub Apps → New GitHub App, or under the
organization's settings for an org-owned App):

- **GitHub App name**: unique on GitHub, e.g. `SharedCopper Sync (<your server>)`; **Homepage URL**: the server's URL
  or `https://github.com/sharedcopper/sharedcopper`.
- **Callback URL**: `<PUBLIC_URL>/api/auth/callback/github` (the App is also the server's GitHub sign-in:
  `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`); **Request user authorization (OAuth) during installation**: off;
  **Webhook**: **Active**, **Webhook URL** `<PUBLIC_URL>/api/github/webhook`, **Secret** the contents of
  `GITHUB_WEBHOOK_SECRET_FILE`; or **Active** unchecked for no webhook (mirrors then sync on their schedule).
- **Repository permissions**: **Contents: Read and write**, **Metadata: Read-only**, and **Workflows: Read and write**
  (all required). A project's repository can hold `.github/workflows/` files (pushed to SharedCopper like any other
  file), and GitHub refuses an App's push that adds or changes one without Workflows, so the mirror's sync would fail.
- **Account permissions**: **Email addresses: Read-only** (required for sign-in). Without it GitHub refuses the
  sign-in's `/user/emails`, so no GitHub email counts as verified: linking GitHub in Settings fails with `unable to
  link account`, and a user whose GitHub email is private can't sign in at all. Nothing else: no organization
  permissions. **Subscribe to events**: **Push** and **Repository** (with the webhook; none without).
- **Where can this GitHub App be installed?**: **Any account** when the server's users mirror to their own
  repositories (as on app.sharedcopper.com); **Only on this account** when every mirror is in the App owner's account.
- After **Create GitHub App**: note the **App ID**; under **Private keys**, click **Generate a private key** and place
  the downloaded `.pem` on the server as a secret file (never in git); set `GITHUB_APP_ID` and
  `GITHUB_APP_PRIVATE_KEY_FILE`.
- **Install App** → select the account → **Only select repositories**: choose the repositories projects mirror to.
- A permission added later reaches an installation only once its account accepts it: **Configure** on
  `https://github.com/apps/<app slug>/installations/new` → **Review request** → **Accept new permissions**.

## Storage and restarts

`/data` holds the following layout (see [design/seams.md](design/seams.md) for the storage seams behind each):

- `sharedcopper.db` (with `sharedcopper.db-wal` and `-shm` while the server runs): the SQLite metadata database storing
  every board and project (name, title, uploader, upload time, a project's sheet hierarchy, and its board), each
  project's file list, its import log, named versions, the git remote's commit mapping, and trash records. Its schema
  is migrated at startup.
- `boards/<id>/`: the board's upload as sent (`upload.kicad_pcb`, `upload.kicad_pro`), its canonical save at seq 0
  (`base.kicad_pcb`), the op journal (`journal.jsonl`, one line per accepted edit, the source of truth), and the newest
  snapshot.
- `projects/<id>/`: `blobs/<sha256>` (every version of the project's files, from the upload and each import, by
  SHA-256; the file list records which version each path currently has), `sch/` (the schematic as a document:
  `base.json`, every sheet file at seq 0 and `.kicad_pro` for its ERC exclusions, `journal.jsonl`, and the newest
  snapshot, matching a board's layout; projects from before M9 receive their `sch/` on first open), and `git/` (below).
  The project's board is stored as a board like any other.
- `users/<id>/blobs/<sha256>`: each user's own library tables and libraries (M12 a; the metadata database lists them).
- `users/<id>/lib/<hash>/`: the document of one of those symbol libraries, once its user opened it in the editor.
- `models3d/`: cache for the git renders' 3D models (B3d-2): `packages3D/<commit>/` (KiCad library models fetched so
  far, in the library's layout) and `scenes/<build>/` (each model converted into KiCad's `.3dc` scene by this image's
  models module, keyed by the model file's SHA-256). Safe to delete while the server is stopped; models are fetched and
  rebuilt as needed.
- `trash/`: deleted boards and projects ([below](#the-trash)).

**Document lifecycle and crash recovery**: A document (a board or a project's schematic) opens on first use from its
snapshot plus subsequent journal entries, and closes once no page, request, or job has used it for `DOC_IDLE_S` (10
minutes; its snapshot is written first), keeping memory proportional to active documents. A clean stop (`SIGTERM`)
snapshots everything; after a crash (`SIGKILL`), the journal replays edits since the last snapshot, and any torn last
line is trimmed from the file.

**History indexes and checkpoints**: History (B1) adds, per board and per schematic (`sch/`), `journal.idx` (the byte
offset of each journal line, so the server reads old edits on demand rather than holding the full journal in memory)
and `checkpoints/<seq>.kicad_pcb` (`.json` for a schematic: a permanent save every `CHECKPOINT_EVERY` edits). The
journal's format is unchanged: a data dir from before B1 opens as is, `journal.idx` is built from the journal on first
open (and rebuilt whenever missing or behind), and checkpoints are written the first time a rebuild of an old version
passes their seq. Cost-based checkpoints (B1c) add `journal.cost` (each edit's apply time, 4 bytes, measured when
accepted, or for older edits the first time a rebuild replays them) and write gzipped checkpoints,
`checkpoints/<seq>.kicad_pcb.gz` (`.json.gz`); earlier uncompressed checkpoints remain valid and still load.
`journal.idx`, `journal.cost`, and `checkpoints/` can be deleted while the server is stopped (or excluded from
backups): they rebuild from the journal (with costs populated as edits replay). A board also keeps
`project-files/<seq>.kicad_pro` (B3a): its project file after each edit that changed it (a board's save holds no design
rules), so an old version rebuilds with the rules it had; keep this directory in backups.

**Git remote storage**: The git remote (B3b) adds, per project, `git/repo.git/` (a bare repository holding the commits
SharedCopper created and those pushed to it); the database maps each commit to the document versions it represents
(`master` follows its newest). Keep both in backups: pushed commits and non-KiCad files (a README, firmware, docs)
exist only there, and commits regenerated from history would receive new SHAs wherever a fetch had ended a stretch of
edits. Removing `git/` (while the server is stopped) regenerates the commits from history at the next fetch, with new
SHAs where they differ, and loses those non-KiCad files (a mirror keeps its own copy). The repository is created the
first time someone clones or fetches the project.

### Data dirs from before the repo model

Accounts and repos (`plans/accounts-phase2.md`) started the database over: there is no migration from an older data
dir. A server started on one stops at startup (`... is from before the repo model ...`, or, for a data dir from before
hosting phase 1, `... has boards/ but no sharedcopper.db ...`). Keep the old data dir as a backup (extract each project
first via its git remote or a download) and start with an empty `/data`.

### Backups

Stop the container and copy `/data`, or, while it runs, copy the database using SQLite's `VACUUM INTO` (consistent
while the server writes) alongside a copy of the remaining files:

```bash
docker exec sharedcopper node -e "new (require('node:sqlite').DatabaseSync)('/data/sharedcopper.db').exec(\"VACUUM INTO '/data/sharedcopper-backup.db'\")"
```

Then copy `/data` excluding `sharedcopper.db*` and including `sharedcopper-backup.db` (restore it as `sharedcopper.db`).
A plain copy of `sharedcopper.db` while the server runs can miss transactions still in `sharedcopper.db-wal`.

### The trash

A delete moves files rather than removing them: `/data/trash/<UTC time>-<kind>-<id>/` (for example,
`20261125T213045Z-project-0a1b2c3d4e`) holds the directories at their original paths under `/data` (`projects/<id>/`,
`boards/<id>/`), and the database records the deletion. To restore an item, stop the container, move the directories
back, remove the emptied folder, and start the container again; at startup, the server detects the restored directories
and lists them again (logging `trash: board <id> (...) is back in boards/<id>: restored`):

```bash
t=/data/trash/20261125T213045Z-project-0a1b2c3d4e
for d in "$t"/projects/* "$t"/boards/*; do [ -e "$d" ] && mv "$d" "/data/${d#"$t"/}"; done
rm -f "$t/deleted.json" && rmdir "$t"/* "$t"
```

Nothing empties the trash automatically. Remove a folder from it manually while the server is stopped to free its space
permanently; the server then forgets what it held.

## Verified (2026-11-21, on sentinel)

First published image: `ghcr.io/cinderblock/sharedcopper@sha256:d42d22a892ba8cc4cdfa20fa42cac6ae5a704adf46e51b702af46129d3c83416`
from commit `2cb9b9c` (cold CI build 36 min). `scripts/deploy-test.sh` (the image, a fresh volume, and two headless
Chromium clients) passes on that image with the ESP-XB2 head board (KiCad 10.0, 65 footprints):

- Upload through the list page; both browsers open it (~0.7 s) and render it.
- Alice drags C14 with the mouse: visible at Bob 166 ms after mouse-up. Bob sets R41's Value in the properties panel:
  visible at Alice 86 ms after Enter. Both browsers' saves and the server's save are identical.
- DRC on the server: 99 violations, 157 unconnected (184 ms). KiCad 10.0.8 on the downloaded file: 98 / 157. The
  difference is one check KiCad 10 does not have: master's `copper_outside_board` flags C31 pad 1 `[VLED]`. Every other
  check type matches count for count.
- Download for KiCad 10.0 through the UI: `(version 20260206)`; KiCad 10.0.8's `kicad-cli` loads it, re-saves it, and
  runs DRC without errors. Diffed against the original (both re-saved by KiCad 10.0.8), only the edits show: C14's
  `(at …)`, R41's Value, plus R41's `fp_rect` corner order (same geometry; the protobuf issue in `ISSUES.md`). An
  unedited board round-trips to exactly what KiCad 10.0.8 writes, except `generator_version` (`"10.99"`).
- `docker restart`: healthy again in 7 s, same seq, same content, and same download bytes. One more edit, then
  `docker kill -s KILL` and start: the journal brought it back (same seq and bytes).

To run the KiCad 10 check alone: `scripts/compare/v10-check.sh --original <board> <download>` (official
`kicad/kicad:10.0.8` image, by digest).
