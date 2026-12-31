// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Electrical Rules Checker as a panel in the dock: Run ERC on this page's copy of the
// schematic, or Run on Server (a job on the document at its seq, as the board's DRC). The core runs
// eeschema's ERC_TESTER with the project's ERC settings and severities and puts its markers on the
// sheets (core-harness/src/sch_erc.h); a server job's markers are shown the same way. The list is
// grouped by severity (errors, warnings, excluded), each violation goes to its marker (showing its
// sheet), and excluding one (with a comment) or including it again is an edit of the project's
// exclusions everyone gets and can undo. A result older than the document is marked stale. What plugins find is in the
// list too, as on the board (collab/drc-panel.ts), and so is what the server finds by itself while people work
// (collab/auto-check.ts).

import type { CoreClient } from "../client";
import { type CheckSource, CommentEditor, checkStatus, refill, replaces, RowWalk } from "../collab/auto-check";
import type { CollabSession } from "../collab/session";
import { foundBy } from "../collab/drc-panel";
import type { ErcViolation } from "../collab/protocol";
import { iconSvg } from "../icons";
import type { PluginFindings, SchErcReport } from "../protocol";
import { helpLink } from "../help";
import { reveal } from "../phone-panes";

export interface ErcPanelHost {
  /** Show a violation's marker: its sheet, centred and zoomed in on it. */
  goTo(v: ErcViolation): Promise<void>;
  /** Run the plugins that check schematics. */
  checks(): Promise<unknown>;
  /** Bring the libraries that the schematic names into the core. */
  libraries(): Promise<void>;
  /** The files of the project that simulation models are in, by their paths, as they are now. */
  simulationModels(): Promise<Record<string, ArrayBuffer>>;
  /** Compare a symbol with its library's (a violation about that). */
  compare(kiid: string): void;
  /** Whether the sheets can't be changed here. */
  readOnly(): boolean;
  /** Open what puts a violation right, or do it. */
  fix(kind: ErcFix, v: ErcViolation): void;
  onMessage(text: string): void;
}

export type ErcFix = "libraries" | "updateSymbol" | "annotate" | "netClasses" | "footprint" | "properties" | "remove";

/** What puts a violation right, by its settings key, and its label (SCH_EDIT_TOOL::FixERCErrorMenuText). */
const FIXES: Record<string, [ErcFix, string]> = {
  simulation_model_issue: ["properties", "Edit Properties…"],
  footprint_link_issues: ["footprint", "Edit Footprint…"],
  footprint_filter: ["footprint", "Edit Footprint…"],
  lib_symbol_issues: ["libraries", "Manage Symbol Libraries…"],
  lib_symbol_mismatch: ["updateSymbol", "Update Symbol…"],
  unannotated: ["annotate", "Annotate…"],
  duplicate_reference: ["annotate", "Annotate…"],
  undefined_netclass: ["netClasses", "Edit Net Classes…"],
  empty_label_name: ["remove", "Remove Label"],
};

type Group = "error" | "warning" | "excluded";

const GROUPS: [Group, string][] = [
  ["error", "Errors"],
  ["warning", "Warnings"],
  ["excluded", "Excluded"],
];

export class ErcPanel {
  /** What the list shows: this page's markers now, and where they came from. */
  report: SchErcReport | null = null;
  /** The document seq the markers were found at, and where. */
  source: CheckSource | null = null;
  private readonly status: HTMLDivElement;
  private readonly list: HTMLDivElement;
  private readonly runButton: HTMLButtonElement;
  private readonly serverButton: HTMLButtonElement;
  private readonly shown = new Set<Group>(["error", "warning", "excluded"]);
  private readonly filters: HTMLDivElement;
  private readonly walk: RowWalk;
  /** The violation whose exclusion comment is being written (its key). */
  private commenting: CommentEditor | null = null;
  /** This page asked the server for ERC and waits for the report. */
  private waiting = false;
  private running = false;
  /** An automatic result came while an exclusion's comment was being written. */
  private later = false;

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
    close.innerHTML = iconSvg("close");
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
    this.walk = new RowWalk(this.list, ui.onMessage);
    host.append(head, actions, this.status, this.filters, this.list);
    host.hidden = true;

    // A server job's report arrives for everyone: its markers are shown here (the newest result
    // replaces the markers there were)
    let seen: unknown = session.erc;
    session.onChange(() => {
      if (session.erc && session.erc !== seen) {
        seen = session.erc;
        void this.arrived();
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
    reveal(this.host);
  }

  /** KiCad's Next Marker (1) and Previous Marker (-1), in the order of the list. */
  async step(by: 1 | -1) {
    if (!this.visible) await this.show();
    this.walk.step(by, this.report ? "No violations to go to." : "Run ERC first.");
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
    this.running = true;
    this.status.textContent = "Running ERC…";
    this.runButton.disabled = true;
    try {
      const [models] = await Promise.all([this.ui.simulationModels(), this.ui.libraries()]);
      const r = await this.session.exclusive(() => this.core.request("sharedcopper.scherc.v1.Run", { models }, Object.values(models)));
      if (!r.ok) throw new Error(r.error ?? "ERC failed");
      this.report = r;
      this.source = { seq, where: "page" };
      await this.checks();
    } catch (e) {
      this.ui.onMessage(`ERC failed: ${String(e)}`);
    } finally {
      this.running = false;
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

  /** The server's last report has come. */
  private async arrived() {
    const erc = this.session.erc;
    const watching = () => !this.running && (!!this.report || this.visible);
    if (!erc || !replaces(erc, this.source, watching())) return;
    if (erc.auto && this.commenting) {
      this.later = true;
      return;
    }
    await this.showServer(() => replaces(erc, this.source, watching()));
  }

  /** The server's last report, its markers shown on this page's sheets, if it's still @a wanted when it's this one's turn. */
  async showServer(wanted = () => true) {
    const erc = this.session.erc;
    if (!erc) return;
    const r = await this.session.exclusive(async () => (wanted() ? this.core.request("sharedcopper.scherc.v1.Show", { report: { violations: erc.violations } }) : null));
    if (!r) return;
    const asked = this.waiting && !erc.auto;
    if (asked) this.waiting = false;
    this.report = r;
    this.source = { seq: erc.seq, where: "server", ...(erc.auto ? { auto: true } : {}) };
    if (asked) await this.checks();
    this.render();
  }

  private async checks() {
    this.render();
    this.status.textContent = "Running plugins\u2026";
    await this.ui.checks();
  }

  /** What a plugin found. @a show: open the panel for it. */
  async found(findings: PluginFindings, show: boolean) {
    if (!this.report && this.session.erc) await this.showServer();
    const r = await this.session.exclusive(() => this.core.request("sharedcopper.scherc.v1.Findings", findings));
    if (!r.ok) throw new Error(r.error ?? "The findings couldn't be shown");
    this.report = r;
    if (show && !this.visible && r.violations.some((v) => v.by)) await this.show();
    else this.render();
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
    if (this.running) return;
    if (!r || !this.source) {
      const found = r?.violations.filter((v) => v.by).length;
      const plugins = found ? ` Plugins found ${found}.` : "";
      this.status.textContent = (this.session.checking ? "Checking…" : this.session.erc ? `Last server ERC: version ${this.session.erc.seq}.` : "Not run yet.") + plugins;
      return;
    }
    const counts = `${r.errors} error${r.errors === 1 ? "" : "s"}, ${r.warnings} warning${r.warnings === 1 ? "" : "s"}, ${r.excluded} excluded`;
    const { text, stale } = checkStatus(counts, this.source, { seq: this.session.serverSeq, checking: this.session.checking, what: "schematic" });
    this.status.textContent = text;
    this.status.classList.toggle("stale", stale);
    this.host.dataset.stale = String(stale);
  }

  private render() {
    if (this.later && !this.commenting) {
      this.later = false;
      void this.arrived();
    }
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
    refill(this.list, ...sections);
    this.walk.mark();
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
    if (v.by) go.append(foundBy(v.by));
    go.addEventListener("click", () => {
      this.walk.mark(v.key);
      void this.ui.goTo(v);
    });
    li.append(go);
    if (v.excluded && v.comment) {
      const c = document.createElement("span");
      c.className = "erc-comment";
      c.textContent = v.comment;
      li.append(c);
    }

    const actions = document.createElement("div");
    actions.className = "erc-row-actions";
    if (this.commenting?.row === v.key) {
      li.append(this.commenting.place());
      return li;
    }
    // As eeschema's Inspect does for it
    if (v.code === "lib_symbol_mismatch" && v.items.length) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Compare with Library…";
      b.addEventListener("click", () => this.ui.compare(v.items[0].kiid));
      actions.append(b);
    }
    const fix = v.by || this.ui.readOnly() ? undefined : FIXES[v.code];
    if (fix && v.items.length) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = fix[1];
      b.addEventListener("click", () => {
        this.walk.mark(v.key);
        this.ui.fix(fix[0], v);
      });
      actions.append(b);
    }
    if (v.excluded) {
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
        this.commenting = new CommentEditor({
          keys: [v.key],
          row: v.key,
          label: "Exclude",
          save: (comment) => void this.exclude(v.key, true, comment),
          cancel: () => {
            this.commenting = null;
            this.render();
          },
        });
        this.render();
      });
      actions.append(b);
    }
    li.append(actions);
    return li;
  }
}
