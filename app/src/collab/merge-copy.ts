// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A copy's changes brought back into the project it was made from, or the original's into the copy (B1): each document's
// history shows what would change as it shows a restore (history-panel.ts), and the server works it out
// (server/src/merge.ts). Whoever can edit the project that changes can do it; the other one needs only to be viewed.

import type { RepoOriginal } from "../repo-urls";
import type { Views } from "../views";
import type { HistoryDock, HistoryOf } from "./history-dock";
import type { HistoryPlan } from "./protocol";

/** In a page's address: the path of the repository to merge from. */
const PARAM = "merge";

export class MergeCopy {
  /** What this page's project is a copy of, when this person can view it. */
  private original: RepoOriginal | null = null;
  private busy = false;

  constructor(
    private readonly deps: {
      history: HistoryDock;
      views: Views;
      status(text: string): void;
      /** This person can edit the project open here. */
      writable(): boolean;
    },
  ) {}

  /** The project of the repository at @a path is open: see what it's a copy of, and do what the address asks for. */
  async opened(path: string) {
    const at = new URL(location.href);
    const from = at.searchParams.get(PARAM);
    if (from !== null) {
      at.searchParams.delete(PARAM);
      history.replaceState(history.state, "", at);
    }
    const api = `/api/repos/${path.split("/").map(encodeURIComponent).join("/")}/-/access`;
    this.original = await fetch(api).then(
      async (res) => (res.ok ? ((await res.json()) as { copiedFrom: RepoOriginal | null }).copiedFrom : null),
      () => null,
    );
    if (from) await this.bring(from);
  }

  /** The document menu's entries. */
  menu(): { id: string; label: string }[] {
    if (!this.original) return [];
    return [
      ...(this.original.write ? [{ id: "merge:send", label: "Send Changes to Original…" }] : []),
      ...(this.deps.writable() ? [{ id: "merge:bring", label: "Bring in Changes from Original…" }] : []),
    ];
  }

  /** @a path: the repository open here. */
  async choose(id: string, path: string) {
    const { original } = this;
    if (!original) return;
    if (id === "merge:bring") return this.bring(original.path);
    // (The original's page shows them, and applies them there; what was just done here goes first)
    this.deps.status(`Opening ${original.name}…`);
    try {
      await Promise.all([...this.deps.history.panels.values()].map((p) => p.sent()));
    } catch {
      return this.deps.status("Your last changes aren't saved yet. Try again once this page is connected.");
    }
    location.href = `${original.url}?${PARAM}=${encodeURIComponent(path)}`;
  }

  /** Show what the project in the repository @a repo has changed since it and this one parted, or last merged. */
  async bring(repo: string) {
    const { history, views, status } = this.deps;
    if (this.busy) return;
    if (!this.deps.writable()) return status("You need to be able to edit this project to merge changes into it.");
    this.busy = true;
    status("Looking for changes to merge…");
    try {
      const found: [HistoryOf, HistoryPlan][] = [];
      const errors: Error[] = [];
      await Promise.all(
        [...history.panels].map(async ([of, panel]) => {
          try {
            const plan = await panel.mergePlan(repo);
            if (plan.ops.length || plan.conflicts.length) found.push([of, plan]);
          } catch (e) {
            // (409: the copy has only the other one of the two)
            if ((e as { status?: number }).status !== 409) errors.push(e as Error);
          }
        }),
      );
      if (errors.length) throw errors[0];
      if (!found.length) return status("No changes to merge.");
      if (found.length === 2) views.set("split", false, "sch");
      else if (!views.shows(found[0][0])) views.set(found[0][0], false);
      await Promise.all(found.map(([of, plan]) => history.panels.get(of)!.plan({ mode: "merge", repo }, plan)));
      history.reveal(found.length === 2 ? "sch" : found[0][0], false);
      status("");
    } catch (e) {
      status(`Couldn't find the changes to merge: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.busy = false;
    }
  }
}
