// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The agent review switch (plans/mcp-agents.md step 5a): an org's, a folder's, a repo's, an API token's, or a
// connected app's (step 8). Review anywhere wins: an agent's edit (MCP, with an API token or an app) waits as a proposal for an editor to accept in the board
// editor's Proposals panel. The server keeps the setting (an org's column, the others' settings records) and
// takes a change only from a signed-in session, never a token.

import type { AgentReviewRule } from "../account-types";
import { h, statusLine, toggle } from "./ui";

export const AGENT_REVIEW_LABEL = "Require review for agent and plugin edits";

const where = (r: AgentReviewRule) =>
  r.level === "org" ? `the ${r.name} organization` : r.level === "folder" ? `the ${r.name} folder` : r.level === "repo" ? `the ${r.name} repository` : r.level === "app" ? `the app ${r.name}` : `the token ${r.name}`;

/**
 * The switch, its explanation, and where else review is already on (@a inherited, nearest first). @a save sets it
 * (true: saved); the switch goes back when it fails, saying why. @a label names it (one app's or token's row says so).
 */
export function agentReviewControl(on: boolean, inherited: AgentReviewRule[], save: (on: boolean) => Promise<void>, hint: string, label = AGENT_REVIEW_LABEL) {
  const saved = statusLine();
  const sw = toggle(label, on, async (next) => {
    saved.set("");
    try {
      await save(next);
      saved.set("Saved.");
    } catch (e) {
      sw.set(!next);
      saved.set(`Not saved: ${(e as Error).message}`, true);
    }
  });
  const el = h("div", { className: "agent-review" }, sw.el);
  if (hint) el.append(h("p", { className: "muted small", text: hint }));
  if (inherited.length) el.append(h("p", { className: "muted small", text: `Already on for ${new Intl.ListFormat("en-US").format(inherited.map(where))}, so edits here wait for review even when this is off.` }));
  el.append(saved.el);
  return { el, set: sw.set };
}
