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
- GitHub App settings: Webhook **Active**, URL `<PUBLIC_URL>/api/github/webhook`, the secret; event **Push**.

## Steps

1. [x] Server: route, signature check, `MirrorService.pushed`, config
2. [x] Tests: `server/test/github-webhook-test.ts` (4 pass)
3. [x] Docs: deploy.md (env, App settings, mirrors' limits), guide/git.md
4. [ ] Push; deploy (current step)
5. [ ] User: make a secret; ops change (secret file + env) staged, the user's yes, applied
6. [ ] User: App webhook settings (URL, secret, Push event); a test push syncs

## Findings

## Progress
