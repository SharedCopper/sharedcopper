# AI allowance: Claude on app.sharedcopper.com, paid from our API account

## Goal

Cameron (2026-12-16): use our Claude API credits on app.sharedcopper.com and give each user a free monthly allowance
out of a fixed monthly pool. The amounts are business numbers: `plans/private/business.md` ("AI allowance"). They live
in the ops repo's compose file, not here.

## Status

**Not live; nothing built.** This is a plan only. Blocked on open question 1. See "Ready to go live?" below.

## Environment

- Server: TypeScript on Node (`server/`), MCP server already in (`@modelcontextprotocol/server`, B5,
  [mcp-agents.md](mcp-agents.md)). No Anthropic SDK yet.
- Quotas: [usage-quotas.md](usage-quotas.md) (`QUOTAS` config, `QuotaPolicy.limits(orgId)`, per-org overrides, the
  Usage card).
- Legal: `docs/legal/terms.md` already covers "an AI feature that calls an outside model provider" and providers that
  don't train on inputs; `docs/legal/privacy.md` lists the model provider as a recipient.

## Decisions already made (don't re-ask)

- Every user gets a monthly AI allowance paid from a fixed monthly pool (Cameron, 2026-12-16). Amounts in the private
  business plan.
- Business plan context (2026-11-25): AI is the first paid feature (Pro raises the allowance); bring-your-own key is
  free on the hosted service and the only option self-hosted; designs never train the provider's models (API terms).

## Design (proposed)

1. **Seam:** a `ModelProvider` interface in the server (`complete(stream, tools, budget) → events + usage`), with
   one real backend: the Anthropic Messages API through `@anthropic-ai/sdk`. Bring-your-own key later is a second
   credential source for the same backend, not a second backend.
2. **Config:** `AI` is required: `off` (self-hosted default: the feature is hidden) or
   `provider=anthropic,model=…,pool=$N`. The key comes from `ANTHROPIC_API_KEY`. Unset or malformed fails at start,
   as `QUOTAS` does.
3. **The agent loop runs on our server** (Messages API with tool use), not Managed Agents. Its tools are the
   handlers B5's MCP tools already call (`EditBackend`, `run_drc`, `run_erc`, `render_*`, reads), acting with the
   signed-in user's access. Edits land as a named collaborator ("Claude · <user>", `source: "agent"`) through B5's
   review step. Why not Managed Agents: the tools sit against the in-process `DocSession`; Managed Agents bills
   session runtime on top of tokens, and isn't eligible for zero data retention, which the Business tier promises.
4. **Model:** `claude-opus-5-5`, with prompt caching on the system prompt and tools and the server-side `fallbacks`
   parameter for refusals. Effort is set for each feature (Opus 5.5 defaults to `medium`). Measure tokens per run
   before launch (business plan: price from measured runs).
5. **Metering:** each response's `usage` (input, output, cache write, cache read) × a price table in config →
   integer micro-dollars, one row per request (user, org, project, feature, model, tokens, cost, time UTC). Once a
   month, reconcile the total against the Anthropic Usage and Cost API.
6. **Allowance = a fifth quota**, `ai-spend`, in `QUOTAS` (`ai-spend=$N`), with the existing per-org overrides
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
9. **Org controls:** an org setting turns AI off for the org's projects (the business plan's org-wide AI off switch).

## Ready to go live?

No. Before launch:

- [ ] Q1 answered: the credits are API credits that may serve other users.
- [ ] Built: provider seam, agent loop, metering, `ai-spend` quota, pool cap, Usage row, the first feature (Q2).
- [ ] B5 step 5 (review of agent edits) merged, if the first feature edits designs.
- [ ] Measured cost per run for the first feature, so the allowance means a known number of runs.
- [ ] Ops (each change needs Cameron's yes): Console workspace and spend limit, the key in jackson's secrets,
      `AI` and `QUOTAS` in jackson's compose.
- [ ] Tests: metering math, reservation and refusal at the limit, pool pause, `AI=off`; an e2e run against a
      stub provider (no paid calls in CI).

## Steps

1. [ ] **(current)** Answer the open questions.
2. [ ] Provider seam, `AI` config, metering table, `ai-spend` quota, pool cap (server only, stub provider in tests).
3. [ ] First feature (Q2) on the server, with the Usage row.
4. [ ] UI surface (after Q3's yes), copy review.
5. [ ] Measure cost per run on a few real boards (paid calls: Cameron's yes first).
6. [ ] Ops changes, deploy, check `/health`, try it on app.sharedcopper.com.

## Open questions (recommendation first)

1. **Where do the credits come from?** The plan needs Anthropic API (Console) credits, which can serve other
   people's requests. A Claude subscription (such as Max) can't power an app for other users. If it's a
   subscription, drop this plan and point users at B5 (they connect their own Claude).
2. **First feature?** Recommend **design review** (the business plan's "can come earliest"): read the schematic and
   board, run DRC/ERC, explain results, flag missing decoupling and pull-ups. It is read-only, so it doesn't wait
   on B5's review step. Natural-language edits come second.
3. **Where does it live in the UI?** Recommend a side panel in the editor (chat with the design open), which is a
   new surface and needs a yes.
4. **Charged to the user or the org?** Recommend the user's personal org, whichever project they're in: the
   allowance is per person; org pools come with paid plans.
5. **When the pool is smaller than the sum of allowances** (more active users than it covers), recommend
   first come, first served until the pool pauses, then revisit the per-user amount.

## Findings / gotchas

- (none yet)

## Things not to do

- Don't use a Claude subscription's credentials on the server.
- Don't make paid model calls in CI or tests; use the stub provider.
- Don't put the amounts in this repo (it's public).
