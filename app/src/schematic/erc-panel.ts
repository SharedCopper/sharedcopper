// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Electrical Rules Checker as a panel in the dock: Run ERC on this page's copy of the
// schematic, or Run on Server (a job on the document at its seq, as the board's DRC). The core runs
// eeschema's ERC_TESTER with the project's ERC settings and severities and puts its markers on the
// sheets (core-harness/src/sch_erc.h); a server job's markers are shown the same way. The list is
// grouped by severity (errors, warnings, excluded), each violation goes to its marker (showing its
// sheet), and excluding one (with a comment) or including it again is an edit of the project's
// exclusions everyone gets and can undo. A result older than the document is marked stale.

import type { CoreClient } from "../client";
import type { CollabSession } from "../collab/session";
import type { ErcViolation } from "../collab/protocol";
import type { SchErcReport } from "../protocol";
import { helpLink } from "../help";

export interface ErcPanelHost {
  /** Show a violation's marker: its sheet, centred and zoomed in on it. */
  goTo(v: ErcViolation): Promise<void>;
  onMessage(text: string): void;
}

type Group = "error" | "warning" | "excluded";

const GROUPS: [Group, string][] = [
  ["error", "Errors"],
  ["warning", "Warnings"],
  ["excluded", "Excluded"],
];

export class ErcPanel {
  /** What the list shows: this page's markers now, and where they came from. */
  report: SchErcReport | null = null;
  /** The document seq the markers were found at, and where ("page" or "server"). */
  source: { seq: number; where: "page" | "server" } | null = null;
  private readonly status: HTMLDivElement;
  private readonly list: HTMLDivElement;
  private readonly runButton: HTMLButtonElement;
  private readonly serverButton: HTMLButtonElement;
  private readonly shown = new Set<Group>(["error", "warning", "excluded"]);
  private readonly filters: HTMLDivElement;
  /** The violation whose exclusion comment is being written (its key). */
  private commenting: string | null = null;
  /** This page asked the server for ERC and waits for the report. */
  private waiting = false;

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    private readonly ui: ErcPanelHost,
  ) {
    host.setAttribute("aria-labelledby", "sch-erc-title");
    const head = document.createElement("div");
    head.className = "panel-head";
    const title = document.createElement("h3");
    title.id = "sch-erc-title";
    title.textContent = "Electrical Rules Checker";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon-btn";
    close.setAttribute("aria-label", "Close Electrical Rules Checker");
    close.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
    close.addEventListener("click", () => this.hide());
    head.append(title, helpLink("erc", "Electrical Rules Checker"), close);

    const actions = document.createElement("div");
    actions.className = "dlg-actions erc-actions";
    this.serverButton = document.createElement("button");
    this.serverButton.type = "button";
    this.serverButton.textContent = "Run on Server";
    this.serverButton.addEventListener("click", () => void this.runOnServer());
    this.runButton = document.createElement("button");
    this.runButton.type = "button";
    this.runButton.className = "primary-btn";
    this.runButton.textContent = "Run ERC";
    this.runButton.addEventListener("click", () => void this.run());
    actions.append(this.serverButton, this.runButton);

    this.status = document.createElement("div");
    this.status.className = "dlg-note erc-status";
    this.status.setAttribute("role", "status");

    this.filters = document.createElement("div");
    this.filters.className = "chips";
    this.filters.setAttribute("role", "group");
    this.filters.setAttribute("aria-label", "Show");
    for (const [g, label] of GROUPS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.dataset.group = g;
      b.setAttribute("aria-pressed", "true");
      b.textContent = label;
      b.addEventListener("click", () => {
        if (this.shown.has(g)) this.shown.delete(g);
        else this.shown.add(g);
        b.setAttribute("aria-pressed", String(this.shown.has(g)));
        this.render();
      });
      this.filters.append(b);
    }

    this.list = document.createElement("div");
    this.list.className = "erc-list";
    host.append(head, actions, this.status, this.filters, this.list);
    host.hidden = true;

    // A server job's report arrives for everyone: its markers are shown here (the newest result
    // replaces the markers there were)
    let seen: unknown = session.erc;
    session.onChange(() => {
      if (session.erc && session.erc !== seen) {
        seen = session.erc;
        void this.showServer();
      }
      if (session.ercJob?.status === "error" && this.waiting) {
        this.waiting = false;
        this.ui.onMessage(`Server ERC failed: ${session.ercJob.error ?? ""}`);
      }
      this.renderStatus();
    });
  }

  get visible() {
    return !this.host.hidden;
  }

  async show() {
    this.host.hidden = false;
    // A server report from before this page opened: shown at once
    if (!this.report && this.session.erc) await this.showServer();
    this.render();
    this.host.scrollIntoView({ block: "nearest" });
  }

  hide() {
    this.host.hidden = true;
  }

  toggle() {
    return this.visible ? this.hide() : this.show();
  }

  /** Run ERC on this page's copy. */
  async run() {
    const seq = this.session.serverSeq;
    this.status.textContent = "Running ERC…";
    this.runButton.disabled = true;
    try {
      const r = await this.session.exclusive(() => this.core.request("sharedcopper.scherc.v1.Run", {}));
      if (!r.ok) throw new Error(r.error ?? "ERC failed");
      this.report = r;
      this.source = { seq, where: "page" };
    } catch (e) {
      this.ui.onMessage(`ERC failed: ${String(e)}`);
    } finally {
      this.runButton.disabled = false;
    }
    this.render();
    return this.report;
  }

  /** Run ERC as a server job; its report comes back to every page. */
  runOnServer() {
    if (!this.session.runErcOnServer()) {
      this.ui.onMessage("Could not run ERC on the server: not connected");
      return false;
    }
    this.waiting = true;
    this.status.textContent = "Running ERC on the server…";
    return true;
  }

  /** The server's last report, its markers shown on this page's sheets. */
  async showServer() {
    const erc = this.session.erc;
    if (!erc) return;
    const r = await this.session.exclusive(() => this.core.request("sharedcopper.scherc.v1.Show", { report: { violations: erc.violations } }));
    this.waiting = false;
    this.report = r;
    this.source = { seq: erc.seq, where: "server" };
    this.render();
  }

  /** The markers again (an exclusion changed, by anyone). */
  async refresh() {
    if (!this.report) return;
    this.report = await this.core.request("sharedcopper.scherc.v1.Report", {});
    this.render();
  }

  /** Exclude a violation (with a comment) or include it again: one edit of the project's exclusions. */
  async exclude(key: string, exclude: boolean, comment = "") {
    const r = await this.session.edit(async () => {
      const res = await this.core.request("sharedcopper.scherc.v1.Exclude", { key, exclude, comment });
      if (res.ok) this.report = res;
      return res;
    });
    if (!r.ok) this.ui.onMessage(r.error ?? "Not changed");
    this.commenting = null;
    this.render();
    return r;
  }

  private group(v: ErcViolation): Group {
    return v.excluded ? "excluded" : v.severity;
  }

  private renderStatus() {
    const r = this.report;
    if (this.waiting || this.session.ercJob?.status === "running") {
      this.status.textContent = "Running ERC on the server…";
      return;
    }
    if (!r || !this.source) {
      this.status.textContent = this.session.erc ? `The server's last ERC was at revision ${this.session.erc.seq}.` : "Not run yet.";
      return;
    }
    const stale = this.source.seq < this.session.serverSeq;
    const counts = `${r.errors} error${r.errors === 1 ? "" : "s"}, ${r.warnings} warning${r.warnings === 1 ? "" : "s"}, ${r.excluded} excluded`;
    const where = this.source.where === "server" ? "on the server" : "in the browser";
    this.status.textContent = `${counts} (run ${where}, revision ${this.source.seq})${stale ? " · outdated: the schematic has changed since this run" : ""}`;
    this.status.classList.toggle("stale", stale);
    this.host.dataset.stale = String(stale);
  }

  private render() {
    this.renderStatus();
    const r = this.report;
    if (!r) {
      this.list.replaceChildren();
      return;
    }
    const sections: HTMLElement[] = [];
    for (const [g, label] of GROUPS) {
      const items = r.violations.filter((v) => this.group(v) === g);
      if (!this.shown.has(g) || !items.length) continue;
      const head = document.createElement("div");
      head.className = "props-group";
      head.textContent = `${label} (${items.length})`;
      const ul = document.createElement("ul");
      ul.className = "erc-group";
      ul.setAttribute("aria-label", label);
      ul.append(...items.map((v) => this.row(v)));
      sections.push(head, ul);
    }
    if (!sections.length) {
      const none = document.createElement("div");
      none.className = "dlg-note";
      none.textContent = r.violations.length ? "No violations match these filters." : "No violations.";
      sections.push(none);
    }
    this.list.replaceChildren(...sections);
  }

  private row(v: ErcViolation) {
    const li = document.createElement("li");
    li.className = `erc-row erc-${this.group(v)}`;
    li.dataset.key = v.key;
    const go = document.createElement("button");
    go.type = "button";
    go.className = "erc-go";
    const t = document.createElement("span");
    t.className = "erc-title";
    t.textContent = v.title;
    const d = document.createElement("span");
    d.className = "erc-desc";
    d.textContent = v.description !== v.title ? v.description : "";
    const where = document.createElement("span");
    where.className = "erc-where";
    where.textContent = `${v.sheetName}${v.page ? ` (page ${v.page})` : ""}${v.items[0]?.description ? ` · ${v.items[0].description}` : ""}`;
    go.append(t, d, where);
    go.addEventListener("click", () => void this.ui.goTo(v));
    li.append(go);
    if (v.excluded && v.comment) {
      const c = document.createElement("span");
      c.className = "erc-comment";
      c.textContent = v.comment;
      li.append(c);
    }

    const actions = document.createElement("div");
    actions.className = "erc-row-actions";
    if (this.commenting === v.key) {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "erc-comment-input";
      input.setAttribute("aria-label", "Exclusion comment");
      input.placeholder = "Comment (optional)";
      const ok = document.createElement("button");
      ok.type = "button";
      ok.className = "primary-btn";
      ok.textContent = "Exclude";
      ok.addEventListener("click", () => void this.exclude(v.key, true, input.value.trim()));
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") void this.exclude(v.key, true, input.value.trim());
        if (e.key === "Escape") {
          this.commenting = null;
          this.render();
        }
      });
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => {
        this.commenting = null;
        this.render();
      });
      actions.append(input, cancel, ok);
      queueMicrotask(() => input.focus());
    } else if (v.excluded) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Remove Exclusion";
      b.addEventListener("click", () => void this.exclude(v.key, false));
      actions.append(b);
    } else {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Exclude…";
      b.addEventListener("click", () => {
        this.commenting = v.key;
        this.render();
      });
      actions.append(b);
    }
    li.append(actions);
    return li;
  }
}
