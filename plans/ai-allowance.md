# AI allowance: Claude on app.sharedcopper.com, paid from our API account

## Goal

Cameron (2026-12-16): use our Claude API credits on app.sharedcopper.com and give each user a free monthly allowance
out of a fixed monthly pool. The amounts are business numbers: `plans/private/business.md` ("AI allowance"). They live
in the ops repo's compose file, not here.

## Status

**On at app.sharedcopper.com** since 2026-12-18 4:57 PM PST (ops `10aee29e`, image `e3548811`): signed out, `GET /api/ai`
answers `signed-out`, not `off`. Not yet tried there with a real question (step 7). Built in the worktree
`.claude/worktrees/ai-allowance` (branch `worktree-ai-allowance`).

## Environment

- Server: TypeScript on Node (`server/`), MCP server already in (`@modelcontextprotocol/server`, B5,
  [mcp-agents.md](mcp-agents.md)). No Anthropic SDK yet.
- Quotas: [usage-quotas.md](usage-quotas.md) (`QUOTAS` config, `QuotaPolicy.limits(orgId)`, per-org overrides, the
  Usage card).
- Legal: `docs/legal/terms.md` already covers "an AI feature that calls an outside model provider" and providers that
  don't train on inputs; `docs/legal/privacy.md` lists the model provider as a recipient.

## Decisions already made (don't re-ask)

- Every user gets a monthly AI allowance paid from a fixed monthly pool (Cameron, 2026-12-16). The amounts aren't kept
  here.
- **Credits source (Cameron, 2026-12-16):** the monthly Claude API credits that come with his Ultra subscription,
  delivered to a linked Console organization. They are ordinary API credits (Claude API, Managed Agents, Agent SDK),
  spent through an API key; see Findings.
- **First feature: design review** (read-only: read schematic and board, run DRC/ERC, explain, flag missing
  decoupling and pull-ups). Natural-language edits come second, after B5's review step (Cameron, 2026-12-16).
- **UI: a side panel in the editor** for the assistant (Cameron, 2026-12-16: yes to the new surface).
- **Credits, not dollars (Cameron, 2026-12-18):** users' allowances and use are in credits, so their worth can change
  and nothing of monetary value is held for anyone. The pool stays in dollars: it's what we pay.
- **Charged to the acting user's personal org**, whichever org's project they're in (Cameron, 2026-12-16).
- **Pool smaller than the sum of allowances:** first come, first served until the pool pauses for the month, then
  revisit the per-user amount (Cameron, 2026-12-16).
- Designs never train the provider's models (API terms).

## Design (proposed)

1. **Seam:** a `ModelProvider` interface in the server (`complete(stream, tools, budget) → events + usage`), with
   one real backend: the Anthropic Messages API through `@anthropic-ai/sdk`. Bring-your-own key later is a second
   credential source for the same backend, not a second backend.
2. **Config:** no `ANTHROPIC_API_KEY`, no assistant: there is no off setting (Cameron, 2026-12-18). With the key,
   `AI` is required: `provider=anthropic,model=…,pool=$N`. One without the other, or a malformed `AI`, fails at start.
3. **The agent loop runs on our server** (Messages API with tool use), not Managed Agents. Its tools are the
   handlers B5's MCP tools already call (`EditBackend`, `run_drc`, `run_erc`, `render_*`, reads), acting with the
   signed-in user's access. Edits land as a named collaborator ("Claude · <user>", `source: "agent"`) through B5's
   review step. Why not Managed Agents: the tools sit against the in-process `DocSession`; Managed Agents bills
   session runtime on top of tokens, and isn't eligible for zero data retention.
4. **Model:** `claude-opus-5-5`, with prompt caching on the system prompt and tools and the server-side `fallbacks`
   parameter for refusals. Effort is set for each feature (Opus 5.5 defaults to `medium`). Measure tokens per run
   before launch.
5. **Metering:** each response's `usage` (input, output, cache write, cache read) × a price table in config →
   integer micro-dollars, one row per request (user, org, project, feature, model, tokens, cost, time UTC). Once a
   month, reconcile the total against the Anthropic Usage and Cost API.
6. **Allowance = a fifth quota**, `ai-credits`, in `QUOTAS` (`ai-credits=N`), with the existing per-org overrides
   (admins, testers). It resets on the UTC calendar month like job minutes. It is charged to the **acting user's
   personal org**, whichever org's project they're in (Q4). Before each model call, the cost of
   `max_tokens` is reserved; when the call ends, the reservation becomes the actual cost. A run that hits the limit
   stops cleanly between calls, and the next one is refused with the quota error that names the usage and where
   to see it.
7. **Pool cap:** the server sums all AI spend for the month. At `pool`, AI pauses for everyone with a clear
   message until the reset, and server admins get an alert. Backstop: a dedicated Anthropic Console workspace for
   app.sharedcopper.com, with its own key and a workspace spend limit at the pool, so Anthropic enforces the
   ceiling even if our meter has a bug.
8. **UI:** the Usage card gains an "AI" row (spent / allowance, reset in the viewer's time). The assistant itself
   is a new surface: it needs a yes (Q3). Copy gets a Gemini 4 Neon review.
9. **Org controls:** an org setting turns AI off for the org's projects.
   Built (step 10): `aiAssistant` on the org, its owners' switch, on by default. It covers the assistant only: agents
   members connect themselves are theirs, and have their own review switch.

## Build layout (2026-12-18)

- `server/src/ai/backend.ts`: the seam. `AiBackend.turn({ system, tools, transcript, maxTokens, onText, signal })`
  → `{ content, stop, toolCalls, usage[] }`; the backend owns the transcript's shape (`userText`, `assistant`,
  `toolResults`), so the loop never sees a provider's types. `usage[]` is one entry per attempt (a refusal fallback
  adds one), each with its model and token counts.
- `server/src/ai/anthropic.ts`: the one real backend (`@anthropic-ai/sdk`, `client.beta.messages.stream`, prompt
  caching, `fallbacks: "default"`, adaptive thinking, effort per feature). `server/test/ai-stub.ts`: the scripted
  backend tests use.
- `server/src/ai/pricing.ts`: list prices per model ($/MTok: input, output, cache write 5 min, cache read) → integer
  micro-dollars. An unknown model is priced at the dearest known one and logged loudly.
- `server/src/ai/config.ts`: `AI` = `provider=anthropic,model=claude-opus-5-5,pool=$N`, with `ANTHROPIC_API_KEY`.
  Neither set: no assistant. One alone, or a bad `AI`, fails at start.
- `server/src/ai/meter.ts` (`AiMeter`): `ai_credits` (org, month, credits × 1,000) and `ai_calls` (one row per model call);
  reservations in memory (per org and for the pool) so parallel runs can't overspend; checks the org's
  `aiCredits` quota and the pool before each call.
- Quotas: `QuotaLimits.aiCredits` (whole credits; `QUOTAS` `ai-credits=500`), shown and edited in the Usage card as
  credits. `AI`'s `credit=$0.02` is how much of the provider's price a credit covers; nothing sent to a page has
  dollars in it. Credits used are kept as counted (`ai_credits`, thousandths), so a new `credit=` changes only later
  answers.
- `server/src/ai/tools.ts`: the agent's tools are B5's MCP server in-process (`InMemoryTransport` + MCP `Client`),
  read-only ones only for design review: `board_summary`, `find_items`, `get_item`, `run_drc`, `run_erc`,
  `render_board`, `schematic_summary`.
- `server/src/ai/agent.ts`: the loop (manual, streaming): reserve → turn → charge → run tools → repeat, at most N
  turns; events out (`text`, `tool`, `tool_done`, `spend`, `done`, `error`).
- HTTP: `GET /api/ai` (is it on here, this user's allowance and the pool's state), `POST /api/ai/chat` (SSE: one
  question about a document; conversation kept on the server for a while, by id).
- App: an "Assistant" dock section in the editor (`app/src/collab/assistant-panel.ts`), and the AI row in the Usage
  card.
- Deferred: conversation persistence
  across server restarts, admin alerts beyond the log.

## Ready to go live?

It is live (2026-12-18). The launch list:

- [x] Credits are Console API credits (2026-12-16).
- [x] Console (Cameron): an API key for jackson only (2026-12-18).
- [x] A spend limit on the provider's side: Cameron counts it as already in place (2026-12-20). The server's pool cap
      applies either way.
- [x] Built on the server: provider seam, agent loop, metering, `ai-spend` quota, pool cap, Usage row, the first
      feature (Q2), its routes (2026-12-18).
- [x] Built: the editor's Assistant panel (step 4; `app/src/collab/assistant-panel.ts`, `assistant-text.ts`, the guide's
      "The Assistant"), copy reviewed by Gemini 4 Neon (2026-12-18).
- [ ] B5 step 5 (review of agent edits) merged, if the first feature edits designs.
- [x] Measured cost per run for the first feature, so the allowance means a known number of runs.
- [x] Ops: the key in jackson's secrets, `AI` and `QUOTAS` in jackson's compose (2026-12-18).
- [x] Tests (`server/test/ai-test.ts`, 2026-12-18): config, pricing, the meter and pool, the loop on a scripted
      backend, the Anthropic backend against a stand-in API, the routes over HTTP. No paid calls.
- [x] An e2e run of the panel against a stand-in Messages API (`scripts/assistant-panel-test.sh`, sentinel, 2026-12-18).

## Steps

1. [x] Answer the open questions (2026-12-16).
2. [x] Provider seam, `AI` config, metering table, `ai-spend` quota, pool cap (server only, stub provider in tests).
3. [x] First feature (Q2) on the server, with the Usage row, and `docs/deploy.md` (2026-12-18).
4. [x] UI surface: the editor's Assistant panel (Q3: yes), copy review (2026-12-18).
4a. [x] Merged to master (2026-12-18). No ops change first: without a key the assistant is off.
5. [x] Measured cost per run on demo projects (paid, 2026-12-18; amounts aren't kept in this public repo). It
   turned up two fixes: see Findings, "Tool output is the cost" and "The pool's holds".
6. [x] Ops changes, deploy, `/health` checked, and the guide ("The assistant") says app.sharedcopper.com has it
   (2026-12-18).
7. [x] One real review on app.sharedcopper.com (2026-12-19): the tools, the streamed answer, the credits, and the terms
   link all work there. It used about twice what the small demo board did (see Findings, "A real board").
8. [x] Credits instead of dollars (2026-12-19): live, with jackson's settings naming `ai-credits` and `credit=`; the old
   forms (`ai-spend=$N`, and `AI` without `credit=`) are gone. Credit terms: the "AI credits" section of
   `docs/legal/terms.md`, with the Terms' effective date kept so no one has to accept again; the panel's note links to it
   and says asking agrees to it (Cameron, 2026-12-18: "just have terms on the credits").
9. [x] The Gemini 4 Neon review of the credits copy and the credit terms (2026-12-19). Users now read "credits" and a
   "shared monthly limit", never "allowance" or "budget is spent"; the panel and the Usage card say credits are free.
   The Terms' effective date is kept: the changes are wording only. Not taken: "aren't property" (a new legal claim).
10. [x] The org's off switch, and an account with a limit of 0 told it has no credits rather than "All 0
    credits used" (Cameron, 2026-12-20: "build it", "make that better"). The switch holds in the assistant's own access check
    (`assistantHost`), so a question about another org's board can't read a switched-off one. Copy reviewed by Gemini.
11. [ ] **(current)** Keep an eye on the credit limit with real, non-admin accounts (Cameron, 2026-12-20): a scheduled read-only check
    on 2026-12-30, before the month resets. December: no non-admin account has used any credits, so the limit is still
    untested by a real one. Next check 2027-01-30.

12. [x] (2026-12-27) A user's own Claude API key (`server/src/ai/keys.ts`, `/settings#assistant`): a second credential for
    the same backend, no credits and not the pool's, never a fall back to credits. Agents ask over MCP (`ask_assistant`),
    paid the same two ways. An operator's own instructions: `AI_PROMPTS_DIR` (`server/src/ai/prompts.ts`).
    `/api/mcp` now answers as server-sent events: a review outlasts a proxy's timeout, and the transport keeps the stream
    alive. An MCP client with a short timeout of its own (the SDK's default is 60 s) must raise it or reset it on progress.

## Open questions (recommendation first)

- (none open; answers are under Decisions)

## Findings / gotchas

- **Subscriber API credits** ([docs](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers),
  read 2026-12-16): delivered to one linked Console organization each billing cycle (the link can't be changed
  yourself); no rollover; "API requests stop until your next monthly API credits arrive. Usage is never charged to
  your Claude plan" (error: "Your credit balance is too low to access the Anthropic API"), unless the org has
  purchased credits or auto-reload. To cap one project: "give it its own workspace and set that workspace's spend
  limit." Credit usage counts toward the org's monthly spend cap.
- **Reset mismatch:** credits refresh on the subscription's billing cycle; Console spend limits and our quotas reset
  on the calendar month. The pool can run dry before the 1st. Map the "credit balance is too low" error to the same
  "AI paused for the month" message as our pool cap, and alert server admins.
- **Credit terms** ([Supplemental Credit Terms](https://www.anthropic.com/legal/credit-terms)): credits can't be
  transferred or sold, and "may only be used by the holder of the Anthropic account". Our server calling the API
  with our own key is our use; we never hand out the key or resell API access. Nothing in either page bars a
  production app serving end users.

- **A refused first question** empties a new conversation: the next question in it must name the design again
  (`agent.ts` prefixes the description whenever the transcript is empty, not only for a new conversation).
- **SDK 1.22** sends beta calls to plain `/v1/messages` with the `anthropic-beta` header (no `?beta=true`), and the
  key as `Authorization: Bearer` (not `x-api-key`).
- **Reset time in the panel:** the month resets at 00:00 UTC, the afternoon before in the Americas, so the panel shows
  the local date and time with its zone ("Dec 31, 4:00 PM PST"), not a bare date.
- **Example amounts** in code, tests, and docs are neutral (`pool=$50`, `credit=$0.02`, `ai-credits=500`), not ours.

- **A stand-in API for the e2e:** the SDK reads `ANTHROPIC_BASE_URL`, so `app/test/assistant-panel.mjs` points the
  real backend at an in-process server that streams scripted answers: the real tools run on the board, no paid call.
- **Turning it on:** `ANTHROPIC_API_KEY` and `AI` go into jackson's stack in the same change: the server doesn't start
  with only one of them.
- **Tool output is the cost:** nearly all of a review's price is the first turn after the checks, which writes their
  output to the cache. `run_erc` returned the editor's marker data (base64), about 80% of its size; without it, and with
  compact JSON, a full review of the small demo board went from 204,000 tokens on that turn to 53,000. Most of what's
  left of DRC and ERC is missing-library warnings (`ISSUES.md`), so fixing those makes it cheaper again.
- **A real board** (ESP-XB2 head, unrouted, 107 DRC violations) used about twice the small demo board's review: 28 tool
  calls, 20 of them "Inspected an item" (one item each), and 164 s.
- **A server admin's own orgs have no limits** (`quotas.ts` `adminsOwn`), credits included: only the pool caps them, and
  the panel then shows no "of N".
- **The pool's holds:** three questions at once held their worst cases and paused AI "until next month" with most of
  the pool unspent. A call now waits for running ones, and is refused only if it wouldn't fit without them.
- **The pool's tail:** a call is refused once its worst case doesn't fit, so the last of a pool (about one large call's
  worst case) goes unspent. Harmless for a monthly pool; a tiny test pool ends early.
- **Mid-answer spend stop** is its own `done` stop, `spend` (not `turns`), so the panel says which limit ended it.

## Things not to do

- Don't use a Claude subscription's credentials on the server.
- Don't make paid model calls in CI or tests; use the stub provider.
- Don't put the amounts in this repo (it's public).
