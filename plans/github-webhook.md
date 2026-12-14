# GitHub push webhook: mirrors sync on a push

## Goal

A commit pushed to a project's GitHub mirror comes into SharedCopper within seconds, not at the next daily sync
(user, 2026-12-13: "walk me through the remaining items" after the GitHub App permissions review).

## Decisions already made (don't re-ask)

- GitHub App mirrors only (the App's webhook). Token mirrors (GitLab, Gitea, ...) keep the schedule.
- After this: "Import from GitHub" (plans/repo-model.md), walked through the same way.

## Design

- `POST /api/github/webhook`: GitHub's `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the App's webhook
  secret, `GITHUB_WEBHOOK_SECRET_FILE`) checked in constant time; a bad or missing one: 401. `ping`: 200. `push` to
  a mirror's branch (`refs/heads/<branch>` of a `github-app` mirror whose repo is `repository.full_name`, any case):
  that project syncs in a moment (trigger `push`; a burst syncs once). A push whose `after` is the commit SharedCopper
  pushed there last (the sync's own push coming back) is skipped. Other events: 202, ignored.
- No secret file: the route is 404. The secret file needs the App (`GITHUB_APP_ID`).
- GitHub App settings: Webhook **Active**, URL `<PUBLIC_URL>/api/github/webhook`, the secret; events **Push** and **Repository**.

## Steps

1. [x] Server: route, signature check, `MirrorService.pushed`, config
2. [x] Tests: `server/test/github-webhook-test.ts` (4 pass)
3. [x] Docs: deploy.md (env, App settings, mirrors' limits), guide/git.md
4. [x] Pushed `40757f3` (and the retry fix `a2eb038`); image built green (run 49184763671); Renovate deploys it
5. [x] User: run the scratchpad's `webhook-secret.sh` (makes the secret, sets the ops repo's GitHub
   secret `JACKSON_SHAREDCOPPER_GITHUB_WEBHOOK_SECRET`, copies it), and fill the App's webhook form with it (Active,
   URL, secret, Push and Repository events). Secret set 2026-12-14
5b. [x] Repository event handler (`MirrorService.moved`/`deleted`), tests (6 pass), docs: `52b894a`, build run
   49389102070 green
6. [x] Ops change (`env.json` value, `prepare.sh` writes `secret_github_webhook_secret`, `compose.yml` mounts it and
   sets `GITHUB_WEBHOOK_SECRET_FILE`): `cinderblock/ops` `8f4a3285`, Server Deploys run 49408941372 green. Live
   `07dd12a`; an unsigned POST gets 401, so the route is up with the secret
7. [x] Check: every delivery before the deploy (ping 12:40 PM PST, pushes 1:32–1:35 PM PST) got 404, as expected.
   Redelivering the 1:35 PM PST push (`sharedcopper/renders` of `cinderblock/mcu-hil-hat-kicad`) at 2:43 PM PST
   (22:43Z) got 200 `{"syncing":[]}`: signature good, and the renders branch is rightly ignored. A push to a mirror's
   own branch syncing in a few seconds is covered by the tests; the Repository handler (`52b894a`) goes live with
   Renovate's next image bump

## Findings

- The ops deploy fills `.env` from the ops repo's GitHub secrets named `JACKSON_<NAME>` (`gh secret list -R
  cinderblock/ops`); a value only the server should make uses env.json's `generate`, but this one must also go in
  the App's form, so the user makes it.
- Pre-existing bug fixed on the way: MirrorService.retry looked the mirror up by project id (`a2eb038`).

## Decided later

- The App subscribes to **Repository** too (user, 2026-12-14: "build it"): a mirror follows its repo's rename or
  transfer (`MirrorService.moved`, the old `owner/name` from the payload's `changes`) and a deleted repo's mirror
  shows an error (`deleted`, trigger `github`). Other actions (archived, etc.) are ignored. `installation` and
  `installation_repositories` arrive without subscribing; nothing handles them yet.

## Progress
