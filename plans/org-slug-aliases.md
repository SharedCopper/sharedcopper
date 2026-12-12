# Org slug aliases

## Goal

An org can have other names: `/cameron` and `/cinderblock` are the same org (user, 2026-12-10). One slug is the
main one; every alias sends its URLs there. Owners manage aliases on the org's page; `admin.ts` can too.

## Decisions already made (don't re-ask)

- `/cinderblock` is the user's main slug, `/cameron` an alias (user, 2026-12-10).
- Any org may have aliases, managed by its owners in the app (a new card on the org page) and by the server admin
  with `admin.ts` (user, 2026-12-10).
- Restricted (user, 2026-12-11): only server admins add an alias; owners **request** one, and still remove an alias or
  make one main. Admins see pending requests on a new `/admin/names` page ("Name requests" in the account menu, next
  to Feedback received) and on the org's Names card.

## Design

- Table `org_slug_aliases` (slug PK, org_id → organization cascade, created_at). Org slugs and aliases share one
  namespace: `orgSlugTaken` checks both, and better-auth's org create/update hooks refuse an alias.
- Resolution: the org lookups (`orgBySlug`, `orgWithSettings`, `userByHandle`, `repoByPath`) accept an alias.
  - Repo URLs (`/<alias>/<repo>/...`, git) answer 302/307 to the main slug, after the access check (as renamed
    repos do), so an alias says nothing about a private repo. Temporary, not 301: an alias can be removed and its
    name taken by another org, and a browser keeps a 301 forever.
  - `/<alias>` (the org page): the shell is served as for any slug; `GET /api/orgs/<alias>` answers the org, whose
    `slug` is the main one, and the page replaces the URL.
- Make main: swap the org's slug with one of its aliases (the old slug becomes an alias); repo redirects stored
  under the old slug move to the new one.
- API (owners): `POST /api/orgs/<org>/aliases {slug}`, `DELETE /api/orgs/<org>/aliases/<alias>`,
  `POST /api/orgs/<org>/aliases/<alias>/main`. `GET /api/orgs/<org>` lists `aliases`.
- `admin.ts org alias add|remove|main --org <slug> --alias <slug>`.

## Alias requests

- Table `org_alias_requests` (org_id → organization cascade, slug, requested_by → user set null, created_at; PK
  org_id + slug). A request doesn't hold the name: approving one that's been taken since answers 409, and the admin
  declines it. At most 5 pending per org.
- API: `POST /api/orgs/<org>/aliases` admins only (and it drops that org's request for the name);
  `POST /api/orgs/<org>/alias-requests {slug}` owners (409 taken or already asked; 400 bad name or over the cap);
  `DELETE /api/orgs/<org>/alias-requests/<slug>` owners cancel, admins decline; `GET /api/admin/alias-requests`
  admins. `GET /api/orgs/<org>` adds `aliasRequests` (owners and admins; null for others).
- App: Names card for owners and admins: owners' form says **Request**, admins' **Add alias**; pending requests
  listed (owners: Cancel; admins: Approve, Decline). `/admin/names` lists every pending request.

## Progress

- [x] Schema, migration, AccountsDb methods
- [x] Resolution in lookups and repo routes; hooks refuse aliases
- [x] API, admin.ts
- [x] App: aliases card on the org page, URL replace
- [x] Tests, docs (user guide, deploy.md admin commands)
- [x] Gemini 4 Neon copy review of the Names card, /admin/names, and the guide section (2026-12-12): "request"
  everywhere (not "ask for"), **Withdraw** (not Cancel, which the inline confirm already uses), **Request name**, one
  field label, the card defines "alias", "Taken since it was requested", **Pending requests**, server errors without
  API paths, an owner-or-admin 403 that says so, Oxford comma in the slug rule, guide restructured. Skipped: the
  401's token hint (shared by every API route).
- [x] Deploy: live in 1a7d05f, checked 2026-12-11 11:54 AM PST (19:54Z)
- [x] Alias requests: owners request, admins approve (tests: accounts, routes, repos 52 pass)
- [x] Deploy alias requests (pushed with the quotas chain, 2026-12-12): committed 2026-12-11 on top of the usage-quotas thread's two local
  commits (its schema and migration come first), which wait on an ops change (plans/usage-quotas.md: "Don't push
  until the ops change is in"). Push once they're on origin; don't push them ahead of that thread.
- [x] User set up `/cinderblock` main, aliases `cameron` and `cinderblock63` (checked live 2026-12-11)

## Findings

- Rebased onto orgs-and-folders (route_redirects replaced repo_slug_redirects): resolve() takes an alias first and
  marks `redirect: "alias"`; make main rewrites route_redirects paths under the old slug.
- Another thread (terms of service) had uncommitted schema changes (`ai_training`) in the shared tree that broke
  the tests there ("table organization has no column named ai_training"): the request flow was tested and
  committed from a throwaway worktree with only this thread's hunks.
- Gemini 4 Neon review blocked 2026-12-10: "Individual quota reached ... Resets in 42h16m27s" (Antigravity).

## Open questions

- (none)
