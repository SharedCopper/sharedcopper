# B5: Agents over MCP

## Goal

Cameron (2026-12-10): yes to B5 ([parity.md](parity.md) B5: "an MCP server on the ops API so agents edit as named
collaborators (the exchange CLI is the seed), scripted edits with review before they land"). An agent (Claude Code,
Claude Desktop, any MCP client) connects to app.sharedcopper.com, reads repos, projects, boards and schematics, runs
checks, and edits as a named collaborator that people see live in the editor.

## Environment

- Worktree `.claude/worktrees/ui-overhaul` (branch `ui-overhaul`, rebased on `origin/master`); push to master and
  deploy without asking (project CLAUDE.md). Browser and server suites run on sentinel through `rbuild`.
- Production: app.sharedcopper.com on Jackson, deployed by the ops pin (Renovate, `renovate/ghcr.io-apps`).

## What exists (2026-12-10 survey)

- The server holds the authoritative document: one `DocSession` per document over its own in-process wasm core,
  the same `kicad-web-core.mjs` build the browsers run (`server/src/core.ts`, `server/src/session.ts`).
- Server-made op groups with an author and a source: `applyServerGroup(gid, ops, author, source)`
  (`session.ts` ~1002), used by zone fill, imports, and MCAD.
- Review before landing already exists for MCAD: proposals, `review`, `review/plan`, `review/answer`
  (`server/src/mcad/api.ts`).
- High-level edits (`sharedcopper.edit.v1.Move/Rotate/SetProperties/...`, 229 requests) are mapped to Embind calls in
  the app's `app/src/core.worker.ts`; scripts host that worker in Node (`scripts/exchange/node-core.ts`).
- API tokens (`scp_`, better-auth api-key plugin) authenticate every API route and `/collab`, with the account's
  access (org role → read/write/admin); no scopes.
- No MCP SDK in either `package.json`.

## Decisions

1. **A remote MCP endpoint on the app server**, `POST/GET /mcp`, Streamable HTTP transport, the official
   `@modelcontextprotocol/sdk` (TypeScript). No local CLI to install: an agent needs the URL and a credential.
2. **Auth, phase 1:** `Authorization: Bearer scp_…` (existing API tokens, same access as the account).
   **Phase 2:** MCP's OAuth 2.1 flow (better-auth's MCP / OIDC provider plugin) so clients that only take a URL
   (claude.ai and Claude Desktop connectors) can sign in.
3. **Edits run on the server, not in a headless browser peer:** the MCP tools call the same Embind edit functions
   on the session's authoritative board in a capturing commit (the zone-fill pattern) and land through
   `applyServerGroup` with a named author and `source: "agent"`. One tool call = one op group = one undo step for
   people (undo is per author, done from the editor's history).
4. **Seam:** an `EditBackend` interface (`plan(ops) / apply(ops) / read`) in the MCP layer, with the in-process
   DocSession backend as the one real implementation. A remote worker backend (sentinel compute, CLAUDE.md's parked
   option) can slot in later.
5. **Identity:** an agent shows as "<token name> · <account name>" in presence, history and blame, so people can
   tell Cameron's agent from Cameron.

6. **Review policy (Cameron, 2026-12-10):** live or review-first is a setting at the org, group, project, and
   token levels; **the strictest wins** (any level saying review makes the edit wait). Unset levels add nothing;
   with none set, edits land live.

7. **Groups are folders (Cameron, 2026-12-10):** one concept, GitLab-subgroup style: a folder holds repos and
   carries members, roles, and settings; no separate teams. The [Org creation and repo folders](t3-thread://v2/ab3781d7-a1dd-4bbb-b3e9-6331e19b7569/mcp:launch:0306a1d490a3676615fe4d9f15431d67d21547948795d9dc32735e22b2492182)
   thread builds folders with a per-folder settings record; B5 adds `agentReview` to it.

## Steps

1. [x] Plan, survey, and the review decision
2. [x] `/mcp` endpoint (built as `/api/mcp`: a single-segment path is an org's page): SDK, Streamable HTTP, Bearer auth through `viewerOf`, session per MCP client; read tools:
   `list_repos`, `get_project` (files, sheets, boards), `get_board_summary`, `list_items` / `find_items` (by ref,
   net, class), `get_item`, `download_file`
3. [x] Checks: `run_drc`, `run_erc` (job workers), `render_board` / `render_schematic` (PNG, as MCP image content)
4. [x] Board edits (server-side capture): `move_items`, `rotate_items`, `set_fields`, `set_properties`,
   `delete_items`, `add_footprint`, `exchange_footprints`, `fill_zones`, `update_pcb_from_schematic`; agent presence
   in the editor
5. [ ] **(current)** Review (per the decision): proposals, the editor's review panel, accept or reject
   - [x] 5a. Settings: `agentReview` ("live" | "review" | unset) on the org (owner, org page), the repo (admin, repo
     settings), and the token (its owner, Settings → API tokens); the folder's when folders land. Strictest wins.
   - [x] 5b. Proposals: an agent edit under review is stored (board, author, account, base seq, the merged ApplyOps, the
     summary, an optional note from the agent), not applied; persisted with the board's journal; pages are told.
     The edit tools take `propose: true` (and a `note`) and answer `{proposal: id, status}`; `list_proposals` lets
     the agent follow it. Stored in the board's `proposals.json`; the page API is `/api/boards/<id>/proposals`
     (GET, `POST <pid>/plan`, `POST <pid>/answer {accept, reason?}`).
   - [x] 5c. Accept or reject (an editor or owner of the repo): accept re-plans against the board now
     (`DocSession.planOps`, as MCAD review does), applies as one group authored "<agent> (accepted by <name>)";
     409 when an item it touches changed since; reject discards with an optional reason the agent can read.
   - [x] 5d. The editor: a Proposals badge and panel (author, note, summary, changed items; Preview with History's
     `showExternal`; Accept, Reject inline).
6. [x] Schematic edits, as far as the core goes without a viewer: `schematic_summary`, `set_symbol_fields`
   (`schEditSetField`; a reference names every unit). Rotate, mirror, delete and move are selection tools that need
   a viewer state on the server (`noViewer`): later. No `propose` for schematics until the schematic editor has a
   proposals panel.
7. [x] Tests (server suite with an MCP client, a browser check that an agent's edit shows live), docs
   (`docs/guide/agents.md`, `docs/deploy.md`), Neon review of the guide page
   - [x] `docs/guide/agents.md` (connect, tools, proposals, require review), in the guide index; the Agent proposals
     panel's heading links it (help topic `proposals`); guide unit test 8/8. The two "Guide:" commits stay local
     on top of the branch, **not pushed**, until Neon reviews them: they publish at /docs on deploy.
   - [x] Neon review (2026-12-12) of the page, the proposals panel, the consent page, Connected apps, and the /login
     notice. Applied: no focus on Allow; consent says what it can do (boards, schematics, projects over MCP, same
     access as you, handle shown), shows the return address with its scheme and the app ID when it isn't on the app's
     website; `/settings#apps` targets the card and scrolls to it; per-row switch labels ("Edits from this app / using
     this token wait for review"); Disconnect app; reject's Keep → Cancel; clearer panel errors; guide uses
     app.sharedcopper.com, fixes "with a token" (apps edit too), the Proposals button name, and which switches show
     inherited review; tinted `.notice`. Rejected: a review checkbox on the consent page (new UI surface).
     accounts browser suite rerun (A12, A13).
   - [x] A browser check that an agent's edit shows live (mcp-test checks a watcher session, not a page):
     `scripts/mcp-live-test.sh` (`app/test/mcp-live.mjs`): MCP's own client, a page with History open; a live move
     and a live field change, then a proposal accepted in the page's Proposals panel; the page's board, History rows
     (the agent's, "(accepted by Alice)") and panel show each. 4/4 on sentinel; in the page within 76–181 ms.
8. [ ] **(current)** OAuth for URL-only clients (phase 2), as in **Step 8 design** below (Cameron, 2026-12-11:
   "sounds good. Go", consent page and Connected apps included).
   - [x] Server: `jwt` + `mcp` + `cimd` plugins (with `PUBLIC_URL`), discovery at the root, `Auth.mcpViewer` (API
     token or OAuth JWT; the app still connected), `/api/me/apps`, `app_settings`, review per app, migration
     `20261211195917_oauth_mcp`. `server/test/oauth-test.ts` 3/3 (discovery, 401 challenge, Claude Code-shaped
     CIMD document, login redirect, Deny, Allow, PKCE, refresh, review, disconnect); accounts 20/20, repos 7/7,
     routes 24/24, mcp-test 31/31 on sentinel.
   - [x] Pages: `/oauth/consent` (`app/src/pages/oauth-consent.ts`), `/login` resumes an app's request
     (`oauthProviderClient`), Settings → Connected apps (review switch, Disconnect inline). Browser check A13 in
     `app/test/accounts.mjs` (Claude Code's real metadata document).
   - [x] Deploy: app.sharedcopper.com runs d828a58 (includes 6c63acc). Checked 2026-12-12 1:50 AM PST (09:50Z):
     `/.well-known/oauth-protected-resource/api/mcp` and `/.well-known/oauth-authorization-server/api/auth` answer
     200; `POST /api/mcp` without a token answers 401 with `WWW-Authenticate: Bearer ... resource_metadata=...`.
     Connecting Claude Code end to end is step 9.
9. [ ] Land, deploy, check `/health`, connect Claude Code to app.sharedcopper.com end to end

## Step 8 design (OAuth for MCP clients)

Researched 2026-12-11 (better-auth 1.7 docs: `docs/plugins/mcp`, `docs/plugins/oauth-provider`, the 1.7 release post).
better-auth 1.7 ships MCP authorization as `@better-auth/mcp` (1.7.30, the same release line as ours; it brings
`@better-auth/oauth-provider`), for the MCP 2026-07-28 authorization profile. The older `mcp()` in core and
`oidcProvider` are gone or deprecated: don't use them.

- **Authorization server:** `mcp({ resource: "https://<host>/api/mcp", loginPage: "/login", consentPage:
  "/oauth/consent", scopes })` plus `jwt({ disableSettingJwtHeader: true })` (signing keys, `/jwks`) and
  `disabledPaths: ["/token"]`. Not a separate `oauthProvider()`: `mcp()` is the provider.
- **Client registration:** Client ID Metadata Documents (`@better-auth/cimd`, `metadataProfile: "mcp-2026-07-28"`):
  the client's id is an HTTPS URL to its metadata, so no open registration endpoint. Dynamic Client Registration
  stays off (it needs `allowUnauthenticatedClientRegistration`, which lets anyone register).
- **Discovery:** RFC 9728 protected-resource metadata at `/.well-known/oauth-protected-resource/api/mcp` and RFC 8414
  at `/.well-known/oauth-authorization-server/api/auth` (`oauthProviderAuthServerMetadata(auth)`): our node:http
  router mounts both. The 401 on `/api/mcp` gains `resource_metadata=` in `WWW-Authenticate`.
- **The resource side:** `/api/mcp` keeps API tokens (`scp_`) and also takes an OAuth access token (a JWT, `at+jwt`,
  checked for issuer, audience = the resource, expiry; `verifyAccessTokenRequest` / `requireMcpAuth`). Its `sub` is
  the user; the Viewer is that user's, named by the client (`client_name` from its metadata) instead of a token name.
- **Login and consent:** `/oauth2/authorize` sends a signed-out person to `/login` (which resumes the flow) and then
  to a consent page: "<client> wants to read and edit what your account can on SharedCopper", **Allow** / **Deny**
  (`authClient.oauth2.consent`). This is the one new page.
- **Settings:** connected clients listed on `/settings` beside API tokens (revoke; the agent review switch per
  client, as per token: `token_settings` keyed by the OAuth client id).
- **Tables:** `oauthClient`, `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`, `oauthClientAssertion`,
  `oauthResource`, `oauthClientResource` (better-auth's schema generator, then a drizzle migration as before).
- **Protocol:** the 2026-07-28 profile is stateless POSTs, as `/api/mcp` already is. Check which protocol versions
  Claude Code and Claude Desktop negotiate before rejecting older ones.
- **Tests:** mcp-test drives the whole flow with `@modelcontextprotocol/client`'s OAuth provider (a CIMD document
  served by the test, a signed-in session approving consent), then calls a tool with the token.

## Findings

- MCP TypeScript SDK v2 is split: `@modelcontextprotocol/server` (McpServer, zod v4 schemas) and
  `@modelcontextprotocol/node` (`NodeStreamableHTTPServerTransport` for `node:http`); the v1 `@modelcontextprotocol/sdk`
  is the legacy line. Tests use `@modelcontextprotocol/client`.
- The endpoint takes API tokens only (`auth.tokenViewer`), never the session cookie: with cookies, a page on another
  site could POST tool calls as a signed-in user. Browser requests with a foreign `Origin` get 403 as well.
- Stateless (`sessionIdGenerator: undefined`, `enableJsonResponse`): one McpServer per POST, GET/DELETE answer 405.
- Agent edits run the core's edit calls (`editMoveExact`, `editFlip`, `editSetProps`, ...) on a copy loaded from the
  session's save, then `applyServerGroup` the merged captured ops, all without yielding (`DocSession.agentEdit`). No
  double apply, and the same ops can back a dry run or a review proposal.
- `editSetFields` takes free fields only (`fields: 'Value' is not a free field`): Reference, Value, Datasheet and
  Description go through `editSetProps` (KiCad's property system).
- Not built yet: an agent's presence (cursor, name in the peer list) in the editor; its edits show by author.
- A proposal keeps each touched item's `model.fingerprint` at proposing time; accept refuses (409) if any differs,
  so an accepted proposal never overwrites a person's later edit.
- Review is "review" or unset on folders, repos and tokens: with the strictest winning, "live" would decide nothing.
  The org's column keeps "review" | "live" (better-auth's update can't unset an additional field).
- better-auth 1.7's OAuth provider answers a script (`Sec-Fetch-Mode: cors`, which Node's fetch always sends, or
  `Accept: application/json`) with `{redirect: true, url}` instead of a 302: tests navigate with `node:http`.
- `adminCreateOAuthClient` still needs a signed-in session (it owns the client), so there's no admin command for
  pre-registered clients; CIMD covers Claude Code (`https://claude.ai/oauth/claude-code-client-metadata`: loopback
  redirects, no `application_type`) and claude.ai.
- `clientRegistrationDefaultApplicationType` applies to dynamic registration only (off here); CIMD takes Claude
  Code's document as it is.
- Deleting a consent (better-auth's own `/oauth2/delete-consent`) leaves the access and refresh tokens:
  `AccountsDb.disconnectApp` deletes all three, and `/api/mcp` checks the consent on every request, so a disconnect
  stops an hour-long access token too.
- Changing agent review needs a signed-in session (`settingsOf`, 403 with a token): otherwise an agent holding an
  owner's token could PATCH its own review off through the REST API.
- `DocModel.items()` also lists the `BOARD_SETUP` pseudo items (8 on the ESP-XB2 head board).

## Progress

- 2026-12-10: Survey done (above); plan written.
- 2026-12-10: Step 2 built: `/api/mcp`, five read tools, `scripts/mcp-test.sh` 13/13 on sentinel.
- 2026-12-10: Step 3 in part: `run_drc`, `run_erc` (DocSession.drc/erc, callable without a client; the editor shows
  the job as `agent:<name>`); mcp-test 15/15. Renders next.
- 2026-12-10: Step 3 done: `render_board` (`pcb export svg` → resvg-wasm PNG; MCP clients take raster images only),
  mcp-test 16/16.
- 2026-12-10: Step 4 done: six edit tools with dryRun, mcp-test 21/21 (live to a watcher, a viewer refused).
- 2026-12-10: Steps 5b and 5c done: proposals stored, accepted as one group or rejected with a reason;
  mcp-test 25/25. Next 5d (the editor panel), then 5a (settings, after the folders thread lands its schema).
- 2026-12-10: Step 5d done: the Agent proposals panel (`app/src/collab/proposals-panel.ts`, toolbar badge, Preview,
  Accept, Reject with a reason), `scripts/proposals-panel-test.sh` 5/5 with desktop and phone screenshots. Its copy
  still needs the Neon review (with the UI overhaul's, when Neon's quota is back).
- 2026-12-10: Step 6 done (as scoped above): mcp-test 27/27. Next: 5a once the folders schema lands; step 7 docs.
- 2026-12-10: Step 5a done: review on the org (a column, `agentReview` "review" | "live", better-auth's org
  update), a folder (`FolderSettings.agentReview`), a repo (`repos.settings`), a token (`token_settings`); the
  switches on the org page, folder page, repo settings and each token row (`app/src/pages/agent-review.ts`). An edit
  under review becomes a proposal (`reviewRequired` says which level); schematics refuse all but dryRun under
  review. mcp-test 31/31, accounts browser suite 27/27 (A12), server accounts/repos/routes tests pass;
  `access-test` not run (its fixture `.cache/testboards/esp-xb2-import` is on no sentinel tree now).
- 2026-12-11: Deployed: app.sharedcopper.com `/health` revision 95e1726 (contains B5 through 5a); `POST /api/mcp`
  answers 401 with `WWW-Authenticate: Bearer`. Left in step 9: connecting Claude Code with a real token.
- 2026-12-11: Step 7: the guide page `docs/guide/agents.md` (61a990b, local only until Neon reviews it). Step 8
  researched; design above, waiting on a yes.
- 2026-12-12: Step 7: the page check, `scripts/mcp-live-test.sh` 4/4 on sentinel (a live move and field change, a
  proposal accepted in the panel, each shown in the page).

## Open questions

None.
