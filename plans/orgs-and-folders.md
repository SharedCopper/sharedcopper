# Shared organizations and folders

## Goal

1. **Shared orgs:** a signed-in user can make a shared (non-personal) organization and owns it: from the pages
   ("New organization": name, slug), from `admin.ts org create`, and with an API token (`scp_…`, Bearer). A
   script with a token can list its orgs (`/api/me` today reads the session only).
2. **Folders inside an org:** a level between an org and its repos, so an org's work can be grouped (an org
   `acme-eng` with a folder per customer, each holding that customer's repos), with URLs, git remotes,
   permissions and transfers that stay coherent.

## Environment

- Server: `server/src/` (auth.ts better-auth + organization plugin; accounts-db.ts the global rows;
  accounts-http.ts `/api/me`, `/api/orgs/*`; repo-http.ts `/<org>/<repo>/...`, `/api/repos/*`; access.ts levels;
  main.ts uploads: `inNewRepo`, the `org` field of `POST /api/projects` and `/api/boards`).
- Pages: `app/src/pages/` (account.html shell: `main.ts` routes `/<org>`, `/settings`, `/<org>/<repo>/-/settings`).
- Editor URL parsing: `app/src/repo-urls.ts` (`parseRepoPage`, `documentAt`), used by `app/src/main.ts`.
- Docs to update: `docs/guide/accounts.md`, `docs/deploy.md`.

## How others do it (research)

- **GitLab:** groups nest (subgroups, up to 20 levels). Paths are the namespace chain:
  `/<group>/<subgroup>/<project>`, git remote `…/<project>.git`; repo chrome behind `/-/`. A subgroup and a project
  can't share a path in the same parent (one namespace per parent), so a URL resolves by walking segments.
  Members are inherited downward; a subgroup can add its own members (only raising a role, never lowering an
  inherited one), which is how a customer's people get one subgroup and nothing else. Moving a project or a
  whole subgroup leaves redirects (`redirect_routes`, by path prefix). Personal namespaces have no subgroups.
- **Gitea / Forgejo:** org → repo only; no subgroups (a long-open request). Teams grant per-repo access.
- **GitHub:** org → repo only; no folders. Grouping is by teams (nested teams give permissions) and topics/name
  prefixes; enterprise accounts sit above orgs.

SharedCopper already follows GitLab for URLs (`/-/` chrome, redirects on transfer), so folders follow GitLab's
subgroups.

## Feature 1 design: shared orgs (no big choices)

- `POST /api/orgs {name, slug}` → 201 `{id, slug, name}`: the server's own route, accepting a session **or** a
  token (as `POST /api/projects` does), calling better-auth's `createOrganization` with `userId` server-side
  (the creator becomes owner, better-auth's `creatorRole`). better-auth's own `/api/auth/organization/create`
  keeps working for sessions.
- `GET /api/me` with a token answers as for a session (the token's owner; `via: "token"`).
- `admin.ts org create --slug <s> --name <n> --owner <email>`.
- Pages: the form lives on the Settings page ("Organizations" card: the user's orgs and a New organization form;
  the account menu's "New organization" links to `/settings#new-org`), and goes to `/<slug>` when made.
- Invitations stay session-only (better-auth's `createInvitation` needs a session): a token gets a 403 saying so.

## Feature 2 design: folders (proposed; questions below)

- **Model:** table `folders` (`id`, `orgId`, `parentId` null = top level, `slug`, `name`, `createdAt`,
  `createdBy`); `repos.folderId` (null: directly in the org). Slugs: slugs.ts rules. One namespace per parent:
  a folder and a repo can't share a slug under the same parent (checked both ways, redirects included).
- **URLs:** `/<org>/<folder>[/<folder>…]/<repo>[/<project path>]`, `/-/` chrome and `.git` unchanged after the
  repo: `/<org>/<folder>/<repo>.git`. A folder's own page: `/<org>/<folder>` (the account pages, as `/<org>`).
  The server resolves a path by walking segments from the org: folder → descend, repo → stop (the rest is the
  in-repo path). The editor shell can't split a path without a lookup, so `parseRepoPage` gives the raw segments
  and the app asks the server (`/api/repos/<full path>` answers with the repo and the rest).
- **APIs:** `/api/repos/<org>/<folder…>/<repo>` (same walk); `POST /api/orgs/<org>/folders {name, slug, parent?}`;
  `GET /api/orgs/<org>` lists folders and the top-level repos; `GET /api/orgs/<org>/folders/<path>`;
  `PATCH`/`DELETE` a folder (rename, move, delete only when empty). Uploads (`POST /api/projects`,
  `/api/boards`) take `folder` beside `org` (a path like `acme` or `acme/rev-b`).
- **Transfers / renames:** `PATCH /api/repos/…` gains `folder` (path in the target org, or null). Redirects move
  from `(orgSlug, repoSlug)` to full paths: `route_redirects(oldPath → repoId | folderId)`, resolved by longest
  prefix, so moving or renaming a folder keeps every repo under it (and its `.git` remote) redirecting (301/308),
  as GitLab's `redirect_routes`.
- **Permissions:** see question 2.
- **Edge cache:** a folder's move or rename purges `repo-<id>` of every repo under it.

## Decisions already made

- (2026-12-10, via the requesting thread) No client names anywhere in this public repo: examples use `acme`.
- (2026-12-10, Cameron) Folders nest (GitLab subgroups; depth capped at 10).
- (2026-12-10, Cameron) Folders have their own members: a folder role is inherited by everything inside and only
  raises an org role (GitLab). Someone outside the org can be a folder member.
- (2026-12-10, Cameron) The folder is in the path: `/<org>/<folder>/<repo>`, remote `/<org>/<folder>/<repo>.git`.
- (2026-12-10, Cameron) Folders in personal orgs too.
- (2026-12-10, Cameron via the B5 agents-over-MCP thread, `plans/mcp-agents.md`) Folders are also SharedCopper's
  groups/teams: there are no separate teams. Each folder has a generic settings record (a typed JSON column, not
  B5-specific); B5 adds `agentReview` to it (levels org, folder, project, token; strictest wins). Don't build the
  agent setting here.

## Progress

- [x] Feature 1: `POST /api/orgs`, token `/api/me`, `admin.ts org create`, Settings page form, tests, docs
- [ ] Feature 1 shipped (push, CI, deploy, `/health`)
- [x] Folder design answered (decisions above)
- [ ] Feature 2 built, tests, docs
- [ ] Feature 2 shipped

## Findings

## Things not to do

- Don't name any client in commits, docs, tests or plans here (public repo).
- Don't route tokens through better-auth's own `/api/auth/organization/*` (it reads sessions only).
