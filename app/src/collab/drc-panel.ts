// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Design Rules Checker (DIALOG_DRC) as a card in the left panel: Run DRC on this page's copy of the
// board, or Run on Server (a job on the document at its seq). The core runs DRC_ENGINE with the board's rules and
// puts its markers on the board, where pcbnew's painter draws them (core-harness/src/pcb_drc.h); a server job's
// markers are shown the same way on every page. The lists are the dialog's tabs (Violations, Unconnected Items,
// Schematic Parity, Ignored Tests) filtered by severity; a violation goes to its marker and selects its items, and
// its menu is the dialog's: exclude (with a comment) or include again, one violation or all of a custom rule's,
// and the check's severity. Exclusions and severities are the project's settings: an edit everyone gets and can
// undo. The server also checks by itself while people work; those results come quietly (auto-check.ts). A result older than
// the document is marked outdated. What plugins find is among the violations, with their names;
// those that check boards run after DRC.

import type { CoreClient } from "../client";
import { helpLink } from "../help";
import { iconSvg } from "../icons";
import type { PluginFindings } from "../protocol";
import type { DrcViolation, PcbDrcReport } from "./protocol";
import { type CheckSource, CommentEditor, checkStatus, refill, replaces, RowWalk } from "./auto-check";
import { Switch } from "./controls";
import { PopupMenu, type MenuItem } from "./menu";
import type { CollabSession } from "./session";
import { reveal } from "../phone-panes";

export interface DrcPanelHost {
  /** Centre the view on a violation's marker and select its items. */
  goTo(v: DrcViolation): Promise<void>;
  /** Fill every zone as an edit everyone gets (pcbnew's Refill all zones before performing DRC). */
  fillAll(): Promise<{ ok: boolean; error?: string }>;
  /** Compare a footprint with its library's (a violation about that). */
  compare(kiid: string): void;
  /** Have the libraries the board's footprints name, which DRC compares them with. */
  libraries(): Promise<void>;
  /** Open Board Setup at a page. */
  boardSetup(page: "board-severities" | "design-rules"): void;
  /** The violation's resolution report (BOARD_INSPECTION_TOOL::InspectDRCError). */
  inspect(v: DrcViolation): void;
  /** Run the plugins that check boards. */
  checks(): Promise<unknown>;
  /** Whether a fix can be made here (a board alone has no schematic to update it from). */
  canFix(kind: DrcFix): boolean;
  /** Open what puts a violation right. */
  fix(kind: DrcFix, v: DrcViolation): void;
  onMessage(text: string): void;
}

export type DrcFix = "libraries" | "updateFootprint" | "changeFootprint" | "updatePcb" | "properties" | "cleanup";

/** What puts a violation right, by its settings key (DRC_TOOL::FixDRCErrorMenuText). */
const FIXES: Record<string, DrcFix> = {
  lib_footprint_issues: "libraries",
  lib_footprint_mismatch: "updateFootprint",
  footprint_filters_mismatch: "changeFootprint",
  footprint_symbol_mismatch: "updatePcb",
  footprint_symbol_field_mismatch: "updatePcb",
  missing_footprint: "updatePcb",
  duplicate_footprints: "updatePcb",
  extra_footprint: "updatePcb",
  net_conflict: "updatePcb",
  footprint: "properties",
  footprint_type_mismatch: "properties",
  padstack: "properties",
  padstack_invalid: "properties",
  text_height: "properties",
  line_width: "properties",
  mirrored_text_on_front_layer: "properties",
  nonmirrored_text_on_back_layer: "properties",
  track_dangling: "cleanup",
  via_dangling: "cleanup",
};

const FIX_LABELS: Record<DrcFix, string> = {
  libraries: "Manage Footprint Libraries…",
  updateFootprint: "Update Footprint from Library",
  changeFootprint: "Change Footprint…",
  updatePcb: "Update PCB from Schematic…",
  properties: "Edit Properties…",
  cleanup: "Cleanup Tracks & Vias…",
};

/** Which violations have the Inspect entry, and its label (BOARD_INSPECTION_TOOL::InspectDRCErrorMenuText). */
const INSPECT_LABELS = { clearance: "Clearance Resolution", constraints: "Constraints Resolution" } as const;

/** Which plugin found it, in a violation's row. */
export function foundBy(plugin: string) {
  const by = document.createElement("span");
  by.className = "erc-where erc-by";
  by.textContent = `Found by ${plugin}`;
  return by;
}

type Tab = "violations" | "unconnected" | "footprints" | "ignored";
type Severity = "error" | "warning" | "excluded";

const TABS: [Tab, string][] = [
  ["violations", "Violations"],
  ["unconnected", "Unconnected Items"],
  ["footprints", "Schematic Parity"],
  ["ignored", "Ignored Tests"],
];

const SEVERITIES: [Severity, string][] = [
  ["error", "Errors"],
  ["warning", "Warnings"],
  ["excluded", "Exclusions"],
];

export class DrcPanel {
  /** What the lists show: this page's markers now. */
  report: PcbDrcReport | null = null;
  /** The document seq the markers were found at, and where. */
  source: CheckSource | null = null;
  /** The last result of an action (tests read it). */
  last: { ok: boolean; error?: string } | null = null;
  private tab: Tab = "violations";
  private readonly shown = new Set<Severity>(["error", "warning", "excluded"]);
  private readonly status: HTMLDivElement;
  private readonly tabs = new Map<Tab, HTMLButtonElement>();
  private readonly chips: HTMLDivElement;
  private readonly walk: RowWalk;
  private readonly list: HTMLDivElement;
  private readonly runButton: HTMLButtonElement;
  private readonly serverButton: HTMLButtonElement;
  private readonly refill = new Switch("Refill all zones before DRC", false);
  private readonly allTrackErrors = new Switch("Report all errors for each track", false);
  private readonly parity = new Switch("Test for parity between PCB and schematic", true);
  private readonly menu = new PopupMenu(document.body);
  /** The violations whose exclusion comment is being written (their keys), and the text to start from. */
  private commenting: CommentEditor | null = null;
  /** This page asked the server for DRC and waits for the report. */
  private waiting = false;
  private running = false;
  /** The person deleted the markers: automatic results stay away until they open the panel or run DRC again. */
  private cleared = false;
  /** An automatic result came while an exclusion's comment was being written. */
  private later = false;

  /** The settings keys of the violations with an Inspect entry (pcb_inspect.h's PcbInspectDrcCodes). */
  private inspectCodes: Record<string, "clearance" | "constraints"> = {};

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    private readonly ui: DrcPanelHost,
  ) {
    void core.request("sharedcopper.pcbinspect.v1.DrcCodes", {}).then((c) => (this.inspectCodes = c));
    host.setAttribute("aria-labelledby", "drc-title");
    const head = document.createElement("div");
    head.className = "panel-head";
    const title = document.createElement("h3");
    title.id = "drc-title";
    title.textContent = "Design Rules Checker";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon-btn";
    close.setAttribute("aria-label", "Close Design Rules Checker");
    close.innerHTML = iconSvg("close");
    close.addEventListener("click", () => this.hide());
    head.append(title, helpLink("drc", "Design Rules Checker"), close);

    const options = document.createElement("div");
    options.className = "drc-options";
    options.append(this.refill.el, this.allTrackErrors.el, this.parity.el);

    const actions = document.createElement("div");
    actions.className = "dlg-actions erc-actions";
    this.serverButton = document.createElement("button");
    this.serverButton.type = "button";
    this.serverButton.textContent = "Run on Server";
    this.serverButton.addEventListener("click", () => void this.runOnServer());
    this.runButton = document.createElement("button");
    this.runButton.type = "button";
    this.runButton.className = "primary-btn";
    this.runButton.textContent = "Run DRC";
    this.runButton.addEventListener("click", () => void this.run());
    actions.append(this.serverButton, this.runButton);

    this.status = document.createElement("div");
    this.status.className = "dlg-note erc-status";
    this.status.setAttribute("role", "status");

    const tabs = document.createElement("div");
    tabs.className = "segmented wrap drc-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "DRC results");
    for (const [t, label] of TABS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "drc-tab";
      b.setAttribute("role", "tab");
      b.dataset.tab = t;
      b.textContent = label;
      b.addEventListener("click", () => this.select(t));
      // The tablist's keys: arrows move between the tabs
      b.addEventListener("keydown", (e) => {
        const shown = TABS.map(([k]) => k);
        const i = shown.indexOf(t);
        const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? shown.length - 1 : null;
        if (next === null) return;
        e.preventDefault();
        const to = shown[(next + shown.length) % shown.length];
        this.select(to);
        this.tabs.get(to)!.focus();
      });
      this.tabs.set(t, b);
      tabs.append(b);
    }

    this.chips = document.createElement("div");
    this.chips.className = "chips";
    this.chips.setAttribute("role", "group");
    this.chips.setAttribute("aria-label", "Filter by severity");
    for (const [sev, label] of SEVERITIES) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.dataset.severity = sev;
      b.setAttribute("aria-pressed", "true");
      b.textContent = label;
      b.addEventListener("click", () => {
        if (this.shown.has(sev)) this.shown.delete(sev);
        else this.shown.add(sev);
        b.setAttribute("aria-pressed", String(this.shown.has(sev)));
        this.render();
      });
      this.chips.append(b);
    }

    this.list = document.createElement("div");
    this.list.className = "erc-list drc-list";
    this.list.setAttribute("role", "tabpanel");
    this.walk = new RowWalk(this.list, ui.onMessage);

    const footer = document.createElement("div");
    footer.className = "dlg-actions drc-footer";
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "Delete All Markers";
    clear.addEventListener("click", () => void this.clear());
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = "Save Report…";
    save.setAttribute("aria-haspopup", "menu");
    save.addEventListener("click", () => {
      const r = save.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Save Report",
        items: [
          { id: "text", label: "Text report (.rpt)" },
          { id: "json", label: "JSON report (.json)" },
        ],
        onChoose: (id) => void this.save(id as "text" | "json"),
        returnFocus: save,
      });
    });
    footer.append(clear, save);

    host.append(head, options, actions, this.status, tabs, this.chips, this.list, footer);
    host.hidden = true;

    // A server job's report arrives for everyone: its markers are shown here (the newest result replaces the
    // markers there were)
    let seen: unknown = session.drc;
    session.onChange(() => {
      if (session.drc && session.drc !== seen) {
        seen = session.drc;
        void this.arrived();
      }
      if (session.job?.status === "error" && this.waiting) {
        this.waiting = false;
        this.ui.onMessage(session.job.error ? `Server DRC failed: ${session.job.error}` : "Server DRC failed.");
      }
      this.renderStatus();
    });
  }

  private select(t: Tab) {
    this.tab = t;
    this.render();
  }

  get visible() {
    return !this.host.hidden;
  }

  async show() {
    this.host.hidden = false;
    this.cleared = false;
    // A server report from before this page opened: shown at once
    if (!this.report && this.session.drc?.report) await this.showServer();
    this.render();
    reveal(this.host);
  }

  /** KiCad's Next Marker (1) and Previous Marker (-1), in the order of the list. */
  async step(by: 1 | -1) {
    if (!this.visible) await this.show();
    this.walk.step(by, this.report ? "No violations to go to." : "Run DRC first.");
  }

  hide() {
    this.host.hidden = true;
    this.menu.close();
  }

  toggle() {
    return this.visible ? this.hide() : this.show();
  }

  /** Run DRC on this page's copy (pcbnew's Run DRC). */
  async run() {
    if (this.running) return this.report;
    this.running = true;
    this.runButton.disabled = true;
    try {
      if (this.refill.get()) {
        this.status.textContent = "Filling zones…";
        const f = await this.ui.fillAll();
        if (!f.ok) throw new Error(`Could not fill zones: ${f.error ?? "unknown error"}.`);
      }
      this.status.textContent = "Loading footprint libraries…";
      await this.ui.libraries();
      const seq = this.session.serverSeq;
      this.status.textContent = "Running DRC…";
      const r = await this.session.exclusive(() =>
        this.core.request("sharedcopper.pcbdrc.v1.Run", {
          allTrackErrors: this.allTrackErrors.get(),
          parity: this.parity.get(),
        }),
      );
      if (!r.ok) throw new Error(r.error ? `DRC failed: ${r.error}` : "DRC failed.");
      this.report = r;
      this.source = { seq, where: "page" };
      this.last = { ok: true };
      // (a parity test that could not run says why on its tab)
      if (r.rulesError) this.ui.onMessage("DRC could not run: error in custom rules.");
      await this.checks();
    } catch (e) {
      this.last = { ok: false, error: String(e) };
      this.ui.onMessage(e instanceof Error ? e.message : String(e));
    } finally {
      this.running = false;
      this.runButton.disabled = false;
    }
    this.render();
    return this.report;
  }

  /** Run DRC as a server job; its report comes back to every page. */
  runOnServer() {
    if (!this.session.runDrc()) {
      this.ui.onMessage("Could not run DRC on the server: not connected.");
      return false;
    }
    this.waiting = true;
    this.renderStatus();
    return true;
  }

  /** The server's last report has come. */
  private async arrived() {
    const drc = this.session.drc;
    const watching = () => !this.running && (!!this.report || (this.visible && !this.cleared));
    if (!drc || !replaces(drc, this.source, watching())) return;
    if (drc.auto && this.commenting) {
      this.later = true;
      return;
    }
    await this.showServer(() => replaces(drc, this.source, watching()));
  }

  /** The server's last report, its markers shown on this page's board, if it's still @a wanted when it's this one's turn. */
  async showServer(wanted = () => true) {
    const drc = this.session.drc;
    if (!drc?.report) return;
    const r = await this.session.exclusive(async () => (wanted() ? this.core.request("sharedcopper.pcbdrc.v1.Show", { report: drc.report! }) : null));
    if (!r) return;
    const asked = this.waiting && !drc.auto;
    if (asked) this.waiting = false;
    if (!r.ok) return;
    // (Whether the parity tests ran isn't in the markers)
    this.report = { ...r, parity: drc.report.parity, parityError: drc.report.parityError };
    this.source = { seq: drc.seq, where: "server", ...(drc.auto ? { auto: true } : {}) };
    // (Only where the person asked for it: on the others' pages theirs would start by themselves)
    if (asked) await this.checks();
    this.render();
  }

  private async checks() {
    this.render();
    this.status.textContent = "Running plugins\u2026";
    await this.ui.checks();
  }

  /** What a plugin found, or null where it has said so already (KiCad's own command does). @a show: open the panel for it. */
  async found(findings: PluginFindings | null, show: boolean) {
    // (A server's report from before this page opened comes first: they are beside it)
    if (!this.report && this.session.drc?.report) await this.showServer();
    const r = await this.session.exclusive(() => (findings ? this.core.request("sharedcopper.pcbdrc.v1.Findings", findings) : this.core.request("sharedcopper.pcbdrc.v1.Report", {})));
    if (!r.ok) throw new Error(r.error ?? "The findings couldn't be shown");
    this.report = { ...r, parity: this.report?.parity, parityError: this.report?.parityError };
    if (show && !this.visible && r.violations.some((v) => v.by)) {
      this.tab = "violations";
      await this.show();
    } else this.render();
  }

  /** The markers again (an exclusion or a severity changed, by anyone). */
  async refresh() {
    if (!this.report) return;
    const r = await this.core.request("sharedcopper.pcbdrc.v1.Report", {});
    if (r.ok) this.report = { ...r, parity: this.report.parity };
    this.render();
  }

  /** Exclude violations (with a comment) or include them again: one edit of the project's exclusions. */
  async exclude(keys: string[], exclude: boolean, comment = "") {
    const r = await this.session.edit(async () => {
      const res = await this.core.request("sharedcopper.pcbdrc.v1.Exclude", { keys, exclude, comment });
      if (res.ok) this.report = { ...res, parity: this.report?.parity };
      return res;
    });
    this.last = { ok: r.ok, error: r.error };
    if (!r.ok) this.ui.onMessage(r.error ?? "Could not update the exclusion.");
    this.commenting = null;
    this.render();
    return r;
  }

  /** A check's severity for every violation of it (the dialog's Change severity / Ignore all): Board Setup's
   *  Violation Severity, an edit everyone gets. */
  async setSeverity(code: string, severity: "error" | "warning" | "ignore") {
    const r = await this.session.edit(() =>
      this.core.request("sharedcopper.boardsetup.v1.Set", { kiid: "board-severities", changes: { [`/rule_severities/${code}`]: severity } }),
    );
    this.last = { ok: r.ok, error: r.error };
    if (!r.ok) this.ui.onMessage(r.error ?? "Could not change the severity.");
    await this.refresh();
    return r;
  }

  /** Delete All Markers (on this page: the exclusions stay the project's). */
  async clear() {
    this.cleared = true;
    await this.session.exclusive(() => this.core.request("sharedcopper.pcbdrc.v1.Clear", {}));
    this.report = null;
    this.source = null;
    this.render();
  }

  /** KiCad's DRC report of the markers shown, downloaded. */
  async save(format: "text" | "json") {
    const r = await this.core.request("sharedcopper.pcbdrc.v1.SaveReport", { format });
    this.last = { ok: r.ok, error: r.error };
    if (!r.ok || r.text === undefined) {
      this.ui.onMessage(r.error ?? "Could not save the report.");
      return r;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([r.text], { type: format === "json" ? "application/json" : "text/plain" }));
    a.download = `drc-report.${format === "json" ? "json" : "rpt"}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    return r;
  }

  private severity(v: DrcViolation): Severity {
    return v.excluded ? "excluded" : v.severity;
  }

  private renderStatus() {
    const r = this.report;
    if (this.waiting || this.session.job?.status === "running") {
      this.status.textContent = "Running DRC on the server…";
      return;
    }
    if (this.running) return;
    if (!r || !this.source) {
      const found = r?.violations.filter((v) => v.by).length;
      const plugins = found ? ` Plugins found ${found}.` : "";
      this.status.textContent = (this.session.checking ? "Checking…" : this.session.drc ? `Last server DRC: version ${this.session.drc.seq}.` : "Not run yet.") + plugins;
      this.status.classList.remove("stale");
      return;
    }
    if (r.rulesError) {
      this.status.textContent = `DRC could not run: error in custom rules. ${r.rulesError}`;
      return;
    }
    const n = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`;
    const counts = `${n(r.errors, "error")}, ${n(r.warnings, "warning")}, ${r.excluded} excluded`;
    const { text, stale } = checkStatus(counts, this.source, { seq: this.session.serverSeq, checking: this.session.checking, what: "board" });
    this.status.textContent = text;
    this.status.classList.toggle("stale", stale);
    this.host.dataset.stale = String(stale);
  }

  private items(t: Exclude<Tab, "ignored">) {
    return this.report?.[t] ?? [];
  }

  private render() {
    if (this.later && !this.commenting) {
      this.later = false;
      void this.arrived();
    }
    this.renderStatus();
    const r = this.report;
    for (const [t, b] of this.tabs) {
      const count = !r ? null : t === "ignored" ? r.ignored.length : r[t].filter((v) => !v.excluded).length;
      const label = TABS.find(([k]) => k === t)![1];
      b.textContent = count === null ? label : `${label} (${count})`;
      b.setAttribute("aria-selected", String(t === this.tab));
      b.tabIndex = t === this.tab ? 0 : -1;
    }
    this.chips.hidden = this.tab === "ignored";
    if (!r) {
      this.list.replaceChildren();
      return;
    }
    if (this.tab === "ignored") {
      this.list.replaceChildren(this.ignoredList(r));
      return;
    }
    const all = this.items(this.tab);
    const shown = all.filter((v) => this.shown.has(this.severity(v)));
    const ul = document.createElement("ul");
    ul.className = "erc-group";
    ul.setAttribute("aria-label", TABS.find(([k]) => k === this.tab)![1]);
    ul.append(...shown.map((v) => this.row(v)));
    if (!shown.length) {
      const none = document.createElement("div");
      none.className = "dlg-note";
      none.textContent =
        this.tab === "footprints" && !r.parity
          ? r.parityError
            ? `Parity tests skipped: ${r.parityError}`
            : "Parity tests were not run."
          : all.length
            ? "No items match these filters."
            : this.tab === "unconnected"
              ? "No unconnected items."
              : "No violations.";
      this.list.replaceChildren(none);
      return;
    }
    refill(this.list, ul);
    this.walk.mark();
  }

  private ignoredList(r: PcbDrcReport) {
    if (!r.ignored.length) {
      const none = document.createElement("div");
      none.className = "dlg-note";
      none.textContent = "No ignored tests.";
      return none;
    }
    const ul = document.createElement("ul");
    ul.className = "erc-group";
    ul.setAttribute("aria-label", "Ignored Tests");
    for (const t of r.ignored) {
      const li = document.createElement("li");
      li.className = "erc-row drc-ignored";
      li.dataset.code = t.code;
      const name = document.createElement("span");
      name.className = "erc-title";
      name.textContent = t.title;
      const more = this.menuButton(`Severity of ${t.title}`, (at, button) =>
        this.menu.open({
          at,
          label: `Severity of ${t.title}`,
          items: [
            { id: "error", label: "Change severity to Error" },
            { id: "warning", label: "Change severity to Warning" },
          ],
          onChoose: (id) => void this.setSeverity(t.code, id as "error" | "warning"),
          returnFocus: button,
        }),
      );
      li.append(name, more);
      ul.append(li);
    }
    return ul;
  }

  private menuButton(label: string, open: (at: { x: number; y: number }, button: HTMLButtonElement) => void) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "icon-btn drc-more";
    b.setAttribute("aria-label", label);
    b.setAttribute("aria-haspopup", "menu");
    b.innerHTML = iconSvg("more");
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      open({ x: r.left, y: r.bottom }, b);
    });
    return b;
  }

  /** The dialog's right-click menu of a violation. */
  private violationMenu(v: DrcViolation): MenuItem[] {
    const ruleKeys = (excluded: boolean) =>
      v.rule ? this.items(this.tab as Exclude<Tab, "ignored">).filter((x) => x.rule === v.rule && x.excluded === excluded) : [];
    const items: MenuItem[] = v.excluded
      ? [
          { id: "include", label: "Remove exclusion for this violation" },
          { id: "comment", label: "Edit exclusion comment…" },
          ...(v.rule ? [{ id: "includeRule", label: `Remove all exclusions for violations of rule '${v.rule}'`, disabled: !ruleKeys(true).length }] : []),
        ]
      : [
          { id: "exclude", label: "Exclude this violation" },
          { id: "excludeComment", label: "Exclude with comment…" },
          ...(v.rule ? [{ id: "excludeRule", label: `Exclude all violations of rule '${v.rule}'…`, disabled: !ruleKeys(false).length }] : []),
        ];
    const inspect = this.inspectCodes[v.code];
    if (inspect) items.push("separator", { id: "inspect", label: INSPECT_LABELS[inspect] });
    if (v.code === "lib_footprint_mismatch" && v.items.length) items.push("separator", { id: "compare", label: "Compare with Library…" });
    const fix = this.fixOf(v);
    if (fix) items.unshift({ id: "fix", label: FIX_LABELS[fix] }, "separator");
    // (A plugin's have no severity in the project's settings)
    if (v.code && !v.by) {
      items.push("separator");
      items.push(
        v.severity === "warning"
          ? { id: "toError", label: `Change severity to Error for all '${v.title}' violations` }
          : { id: "toWarning", label: `Change severity to Warning for all '${v.title}' violations` },
      );
      items.push({ id: "ignore", label: `Ignore all '${v.title}' violations` });
    }
    items.push("separator", { id: "severities", label: "Edit violation severities…" });
    return items;
  }

  private fixOf(v: DrcViolation): DrcFix | null {
    const fix = v.by ? undefined : FIXES[v.code];
    return fix && this.ui.canFix(fix) && (v.items.some((i) => i.description !== undefined) || fix === "updatePcb") ? fix : null;
  }

  private choose(v: DrcViolation, id: string) {
    const ruleKeys = (excluded: boolean) =>
      this.items(this.tab as Exclude<Tab, "ignored">)
        .filter((x) => x.rule === v.rule && x.excluded === excluded)
        .map((x) => x.key);
    switch (id) {
      case "exclude":
        return void this.exclude([v.key], true);
      case "excludeComment":
        this.comment([v.key], v.key);
        return this.render();
      case "comment":
        this.comment([v.key], v.key, v.comment);
        return this.render();
      case "excludeRule":
        this.comment(ruleKeys(false), v.key);
        return this.render();
      case "include":
        return void this.exclude([v.key], false);
      case "includeRule":
        return void this.exclude(ruleKeys(true), false);
      case "toError":
        return void this.setSeverity(v.code, "error");
      case "toWarning":
        return void this.setSeverity(v.code, "warning");
      case "ignore":
        return void this.setSeverity(v.code, "ignore");
      case "severities":
        return this.ui.boardSetup("board-severities");
      case "fix":
        this.walk.mark(v.key);
        return this.ui.fix(this.fixOf(v)!, v);
      case "inspect":
        return this.ui.inspect(v);
      case "compare":
        return this.ui.compare(v.items[0].kiid);
    }
  }

  private row(v: DrcViolation) {
    const li = document.createElement("li");
    li.className = `erc-row erc-${this.severity(v) === "excluded" ? "excluded" : v.severity}`;
    li.dataset.key = v.key;
    li.dataset.code = v.code;
    const go = document.createElement("button");
    go.type = "button";
    go.className = "erc-go";
    const t = document.createElement("span");
    t.className = "erc-title";
    t.textContent = v.title;
    const d = document.createElement("span");
    d.className = "erc-desc";
    d.textContent = v.description !== v.title ? v.description : "";
    go.append(t, d);
    for (const i of v.items) {
      const w = document.createElement("span");
      w.className = "erc-where";
      w.textContent = i.description ?? "(item no longer on the board)";
      go.append(w);
    }
    if (v.by) go.append(foundBy(v.by));
    go.addEventListener("click", () => {
      this.walk.mark(v.key);
      void this.ui.goTo(v);
    });
    const more = this.menuButton(`Actions for ${v.title}`, (at, button) =>
      this.menu.open({
        at,
        label: `Actions for ${v.title}`,
        items: this.violationMenu(v),
        onChoose: (id) => this.choose(v, id),
        returnFocus: button,
      }),
    );
    const top = document.createElement("div");
    top.className = "drc-row-top";
    top.append(go, more);
    li.append(top);
    if (v.excluded && v.comment) {
      const c = document.createElement("span");
      c.className = "erc-comment";
      c.textContent = v.comment;
      li.append(c);
    }
    if (this.commenting?.row === v.key) li.append(this.commenting.place());
    return li;
  }

  /** Ask for the comment of excluding @a keys, under the violation @a row; @a text: the one it has, to change it. */
  private comment(keys: string[], row: string, text?: string) {
    this.commenting = new CommentEditor({
      keys,
      row,
      text,
      label: text !== undefined ? "Save" : keys.length > 1 ? `Exclude ${keys.length}` : "Exclude",
      save: (comment) => void this.exclude(keys, true, comment),
      cancel: () => {
        this.commenting = null;
        this.render();
      },
    });
  }
}
