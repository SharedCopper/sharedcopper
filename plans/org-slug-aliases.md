# Org slug aliases

## Goal

An org can have other names: `/cameron` and `/cinderblock` are the same org (user, 2026-12-10). One slug is the
main one; every alias sends its URLs there. Owners manage aliases on the org's page; `admin.ts` can too.

## Decisions already made (don't re-ask)

- `/cinderblock` is the user's main slug, `/cameron` an alias (user, 2026-12-10).
- Any org may have aliases, managed by its owners in the app (a new card on the org page) and by the server admin
  with `admin.ts` (user, 2026-12-10).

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

## Progress

- [x] Schema, migration, AccountsDb methods
- [x] Resolution in lookups and repo routes; hooks refuse aliases
- [x] API, admin.ts
- [x] App: aliases card on the org page, URL replace
- [x] Tests, docs (user guide, deploy.md admin commands)
- [ ] Gemini 4 Neon copy review of the Names card and guide section: after the quota resets (user: ship now, review
  later, 2026-12-11)
- [ ] Deploy (current step): image for 357ff60 built 2026-12-11; live is still 95e1726 at 5:18 AM PST (13:18Z).
  Renovate deploys app images on its runs between 7 AM and 10 PM Pacific (ops renovate.json), often hours late.
- [ ] User sets up `/cinderblock` main with `/cameron` alias on their org page's Names card

## Findings

- Rebased onto orgs-and-folders (route_redirects replaced repo_slug_redirects): resolve() takes an alias first and
  marks `redirect: "alias"`; make main rewrites route_redirects paths under the old slug.
- Gemini 4 Neon review blocked 2026-12-10: "Individual quota reached ... Resets in 42h16m27s" (Antigravity).

## Open questions

- (none)
