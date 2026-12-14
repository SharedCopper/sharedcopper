# Terms of Service and Privacy Policy, accepted by every user

## Goal

User (2026-12-11): every user must agree, now, that the operator may see their designs and use them to develop
SharedCopper internally, but won't share anything they make.

## Decisions already made

- **Contracting party:** TWILL Technology Inc., a California corporation (the user is co-owner and on its board; the
  board approved SharedCopper). California law.
- **AI training: reserved now, opt-out** (user, 2026-12-11, "Reserve it now"; matches the business plan's opt-out
  decision of 2026-11-25). Public projects may be used; private projects too unless it's off for their organization.
- **Only a paid plan, or an admin, turns AI training off** (user, 2026-12-12: "only if paid or admin controlled org").
  Owners see the setting; a server admin changes it (`PUT /api/orgs/<slug>/ai-training`, the org page's AI training
  card). No paid plans exist yet: when they do, the plans that include it turn it off. The accept panel has no switch.
- **Signed with a passkey where there is one** (user, 2026-12-12: "if they have a passkey, use it to sign. also
  record IP. if they don't have a passkey, ask them to add one, but don't require it"). The challenge is the SHA-256
  of a statement (user, both dates, time, nonce); the row keeps the statement, the WebAuthn response and the
  credential id, so the passkey's public key verifies it later. Every row keeps IP and User-Agent. After a passkey
  fails or is cancelled the panel offers "Accept without a passkey" (its owner may be away from it, and Settings,
  where passkeys are managed, is past the gate).
- **Mail goes to our own inbox app, not forwarding** (user, 2026-12-12: "drop the emails in favor of the app"):
  the commented addresses in ops were dropped (never committed). The app is the "sharedcopper.com email inbox app
  (no forwarding)" thread in the sharedcopper.com project; until it's live, the catch-all still reaches the user.
- **Contact addresses:** sharedcopper.com has a catch-all to the user (Cloudflare Email Routing MX). One address per
  purpose, so we see how people use them: `legal@sharedcopper.com` (terms, notices, takedowns) and
  `privacy@sharedcopper.com` (data access and deletion).
- **A self-hosted server has no terms.** The operator supplies them: `TERMS_DIR` (a directory with `terms.md` and
  `privacy.md`, each with `effective: YYYY-MM-DD` front matter). Unset: no terms, no gate, no training toggle. The image
  ships the hosted service's documents (from `docs/legal/`); the ops repo sets `TERMS_DIR` for app.sharedcopper.com.
- **Clickwrap, versioned:** a signed-in user who hasn't accepted the current pair (both effective dates) is sent to
  `/terms` with an accept panel (an "I agree" switch, off until they turn it on, then Accept; the app uses switches,
  not checkboxes). Each acceptance is a row (user, both dates, time).
  A new effective date means everyone accepts again; a wording fix that keeps the date doesn't.
- **Enforced on the server, not just the app:** every authenticated request (session, API token, git, MCP, collab)
  from a user who hasn't accepted gets a 403 `terms_required` naming the URL, except what's needed to read and accept
  (`/api/me`, `/api/legal`, `/api/auth/*`, sign-out).

## Plan

1. [x] Draft `docs/legal/terms.md` and `docs/legal/privacy.md`
2. [x] Gemini 4 Neon review of both, and of the accept panel's and org AI training card's copy (2026-12-12; no
   business content found). Applied: the license ends at permanent deletion except backups and trained models, and
   feedback is licensed separately; changes are accepted before the next use (the gate refuses Git, tokens, and apps,
   not just the next sign-in); "repositories" for visibility and AI training everywhere; the panel says "train" and
   that an org can have it off; what an acceptance stores; passkey-only accounts; mirrors to any Git host; services
   you connect apart from our providers; feedback's page and chosen details; plainer passkey errors. Both effective
   dates moved to 2026-12-12 (nobody has accepted yet: `TERMS_DIR` is unset on prod). Skipped: the export-control
   rewrite (meaning, not wording). Its legal-gap notes are under step 9.
3. [x] Server: `server/src/terms.ts` (`TERMS_DIR`, `/api/legal`, `/api/legal/accept`, the gate before routing and on
   WebSocket upgrades), `terms_acceptances` + `organization.ai_training` (migration `20261211223120_terms_acceptance`)
4. [x] App: `/terms`, `/privacy` (`app/src/pages/legal.ts`, accept panel); `loadMe` and `api()` send to `/terms`; the
   org settings switch; footer links and a note on `/login` where the server has terms
5. [x] Tests (`server/test/terms-test.ts`; accounts-test updated); `docs/deploy.md` env table and routes
6. [x] Pushed 2026-12-12 as `c999e3f` by the "Work Through Outstanding Plan Items" thread, with the quotas and aliases
   commits. Inert on app.sharedcopper.com until ops sets `TERMS_DIR`. The paid/admin-only AI training change follows
   it. Still to do: check the image with `TERMS_DIR=/app/legal` on sentinel.
   - When rebasing onto `origin/master`: it has `20261211195917_oauth_mcp` (B5 step 8), made beside this branch's
     migrations. Regenerate `20261211223120_terms_acceptance` after the others are rebased, so its `snapshot.json`
     includes the OAuth tables (else the next `db:generate` re-creates them). Done 2026-12-12: now
     `20261212094440_terms_acceptance` (same SQL; its snapshot names both leaves as previous).
7. [x] Ops: `TERMS_DIR=/app/legal` for app.sharedcopper.com. The user's yes 2026-12-13; ops `4e580bed`, Server Deploys
   run 49175206946 succeeded; prod `/api/legal` returns both documents, effective 2026-12-12. Turn it on
   only after step 2's changes land, so nobody accepts a version that changes the next day. Staged (not applied), in
   `servers/jackson/stacks/sharedcopper/compose.yml` after `CACHE_PURGE`/`PUBLIC_REPOS`:

   ```yaml
         # Terms of Service and Privacy Policy (TWILL Technology Inc.), in the image
         # at /app/legal (SharedCopper's docs/legal/): every user accepts them before
         # anything else, and again when their effective dates change.
         TERMS_DIR: /app/legal
   ```
8. [ ] Verify on prod: existing account is sent to accept; git with a token gets the message. 2026-12-13: the user was
   sent to the accept panel; Accept saved (204) but showed "Not accepted: Failed to execute 'json' on 'Response':
   Unexpected end of JSON input" (`api()` parsed the empty 204). Fixed in `65ac0d0`, with `app/test/terms.mjs`
   (plain and passkey-signed accept, in `accounts-test.sh`); deployed by ops `0721c8a1` (pin `a2eb038`, Server Deploys
   run 49198546792; `/health` shows it). Left: the git-with-token message on prod
9. [ ] Before relying on the terms: a lawyer reads them (the user's call; not a blocker for turning them on). Neon's
   notes for that read (2026-12-12): minimum age 13 vs EU/UK consent ages and minors contracting; the disclaimer has
   no "to the extent the law allows"; venue names no county or district; no DMCA agent or takedown procedure; no
   survival, severability, or no-waiver clauses; the privacy policy has no mailing address, GDPR legal bases,
   transfer mechanism, or complaint right, and doesn't say whether acceptance records outlive an account
   (`terms_acceptances` cascades on user delete).

## Findings

- Org settings are better-auth organization `additionalFields` (`allowPublicRepos`, `defaultVisibility`,
  `agentReview` in `server/src/auth.ts`); `aiTraining` follows them.
- Not every route goes through `viewerOf`: accounts-http and MCP call `auth.requestViewer` themselves, and many routes
  turn thrown errors into `{error}` without extra fields. So the gate runs once in `route()` before any route
  (`Terms.gate`), and on WebSocket upgrades, not inside `viewerOf`.
- `TERMS_DIR` is optional, not required like `QUOTAS`: Renovate deploys new images on its own, and a required variable
  would stop prod until ops set it. The startup log says which (`terms: none (TERMS_DIR is unset)`).
- `bun run auth:schema` agrees with the hand-added `aiTraining` column. It also rewrites the apikey rate-limit
  defaults (old 86400000/10 → 3600000/5000): pre-existing drift, left alone (better-auth writes those values itself).

## Not to do

- Don't put business content (pricing, tiers) in the terms or this plan: the repo is public.
- Don't change the ops repo without the user's yes for the exact change.
