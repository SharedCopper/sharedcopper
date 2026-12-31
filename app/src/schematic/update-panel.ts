// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Update PCB from Schematic and eeschema's Update Schematic from PCB dialogs as inline
// panels in the project page's dock (core-harness/src/project_sync.h): the dialogs' options with
// KiCad's labels and defaults, the report panel (KiCad's WX_HTML_REPORT_PANEL: every line with its
// severity, the severities as filter chips), a preview of the changes (KiCad's dry run) as the
// options change, and the update itself as one edit of the board's (or the schematic's) session.
//
// Update PCB's op group names the schematic's seq it was computed from (its "source"), so the
// board's journal records which schematic each update reflects: it runs only when this page's
// schematic edits are all on the server, and no one else's apply while it runs.

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import { FootprintLibrary } from "../collab/footprints";
import { acrossDocuments, type CollabSession } from "../collab/session";
import { iconSvg } from "../icons";
import type { ReportLine, UpdatePcbOptions, UpdatePcbResult, UpdateSchematicOptions, UpdateSchematicResult } from "../protocol";
import { helpLink, type HelpTopic } from "../help";
import { reveal } from "../phone-panes";

const SEVERITIES: [ReportLine["severity"], string][] = [
  ["error", "Errors"],
  ["warning", "Warnings"],
  ["action", "Actions"],
  ["info", "Infos"],
];

/** KiCad's report panel: the lines in order, filtered by severity (at first, all, or those given). */
export class ReportView {
  readonly el: HTMLDivElement;
  readonly label: HTMLDivElement;
  private readonly list: HTMLUListElement;
  private readonly shown: Set<string>;
  private lines: ReportLine[] = [];

  constructor(name: string, shown = SEVERITIES.map(([s]) => s)) {
    this.shown = new Set(shown);
    this.el = document.createElement("div");
    this.el.className = "report";
    this.label = document.createElement("div");
    this.label.className = "props-group";
    const chips = document.createElement("div");
    chips.className = "chips";
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", "Show");
    for (const [sev, text] of SEVERITIES) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.dataset.severity = sev;
      b.setAttribute("aria-pressed", String(this.shown.has(sev)));
      b.textContent = text;
      b.addEventListener("click", () => {
        if (this.shown.has(sev)) this.shown.delete(sev);
        else this.shown.add(sev);
        b.setAttribute("aria-pressed", String(this.shown.has(sev)));
        this.render();
      });
      chips.append(b);
    }
    this.list = document.createElement("ul");
    this.list.className = "panel-messages report-lines";
    this.list.setAttribute("aria-label", name);
    this.list.setAttribute("aria-live", "polite");
    this.el.append(this.label, chips, this.list);
  }

  set(label: string, lines: ReportLine[]) {
    this.label.textContent = label;
    this.lines = lines;
    this.render();
  }

  private render() {
    // Lines of other severities (exclusions, debug) are shown with the infos, as KiCad's panel does
    const visible = this.lines.filter((l) => this.shown.has(SEVERITIES.some(([s]) => s === l.severity) ? l.severity : "info"));
    this.list.replaceChildren(
      ...visible.map((l) => {
        const li = document.createElement("li");
        li.className = `msg-${l.severity}`;
        const sev = document.createElement("span");
        sev.className = "report-sev";
        sev.textContent = l.severity === "action" ? "Action" : l.severity === "error" ? "Error" : l.severity === "warning" ? "Warning" : "Info";
        li.append(sev, document.createTextNode(` ${l.text}`));
        return li;
      }),
    );
  }
}

/** The panel's frame: title, close button, option groups, actions, status line, report. */
export function panelFrame(host: HTMLElement, id: string, title: string, onClose: () => void, help?: HelpTopic) {
  host.setAttribute("aria-labelledby", `${id}-title`);
  const head = document.createElement("div");
  head.className = "panel-head";
  const h = document.createElement("h3");
  h.id = `${id}-title`;
  h.textContent = title;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "icon-btn";
  close.setAttribute("aria-label", `Close ${title}`);
  close.innerHTML = iconSvg("close");
  close.addEventListener("click", onClose);
  head.append(h, ...(help ? [helpLink(help, title)] : []), close);
  return head;
}

export function group(label: string, ...children: HTMLElement[]) {
  const g = document.createElement("div");
  g.className = "panel-group";
  const l = document.createElement("div");
  l.className = "props-group";
  l.textContent = label;
  g.append(l, ...children);
  return g;
}

export interface UpdatePanelDeps {
  core: CoreClient;
  /** The project's schematic session (sch:<project id>). */
  schematic: CollabSession;
  /** The project's board session, if the project has a board. */
  board: CollabSession | null;
  /** Open the Annotate panel (KiCad opens its Annotate dialog when the schematic needs it). */
  annotate(): void;
  /** Select items on the board (the footprints an update added). */
  selectOnBoard(kiids: string[]): Promise<void>;
  onMessage(text: string): void;
}

/** pcbnew's Update PCB from Schematic (F8). */
export class UpdatePcbPanel {
  private readonly relink = new Switch("Re-link footprints to schematic symbols based on their reference designators", false, () => this.preview());
  private readonly transferGroups = new Switch("Group footprints based on symbol group", false, () => {
    this.blockLayouts.el.disabled = !this.transferGroups.get();
    return this.preview();
  });
  private readonly blockLayouts = new Switch("Apply design block layouts to new groups", false, () => this.preview());
  private readonly replace = new Switch("Replace footprints with those specified by symbols", true, () => this.preview());
  private readonly deleteExtra = new Switch("Delete footprints with no symbols", false, () => this.preview());
  private readonly overrideLocks = new Switch("Override locks", false, () => this.preview());
  private readonly updateFields = new Switch("Update footprint fields from symbols", true, () => this.preview());
  private readonly removeFields = new Switch("Remove footprint fields not found in symbols", false, () => this.preview());
  private readonly status: HTMLDivElement;
  private readonly confirm: HTMLDivElement;
  private readonly report = new ReportView("Update PCB report");
  readonly updateButton: HTMLButtonElement;
  private readonly fplib: FootprintLibrary;
  private allowDuplicateSheetNames = false;
  private previewSeq = 0;
  /** The last result (tests read it). */
  last: UpdatePcbResult | null = null;

  constructor(
    private readonly deps: UpdatePanelDeps,
    private readonly host: HTMLElement,
  ) {
    this.fplib = new FootprintLibrary(deps.core, new URL("/fplib/", location.href).href);
    const head = panelFrame(host, "sch-update-pcb", "Update PCB from Schematic", () => this.hide(), "update-pcb");

    this.updateButton = document.createElement("button");
    this.updateButton.type = "button";
    this.updateButton.className = "primary-btn";
    this.updateButton.textContent = "Update PCB";
    this.updateButton.addEventListener("click", () => void this.apply());
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    actions.append(this.updateButton);

    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    this.confirm = document.createElement("div");
    this.confirm.className = "dlg-note";
    this.confirm.hidden = true;

    host.append(
      head,
      group("Options", this.relink.el, this.transferGroups.el, this.blockLayouts.el),
      group("Footprints", this.replace.el, this.deleteExtra.el, this.overrideLocks.el),
      group("Fields", this.updateFields.el, this.removeFields.el),
      actions,
      this.status,
      this.confirm,
      this.report.el,
    );
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  async show() {
    const o = await this.deps.core.request("sharedcopper.project.v1.UpdatePcbDefaults", {});
    this.relink.set(o.relink);
    this.transferGroups.set(o.transferGroups);
    this.blockLayouts.set(o.applyBlockLayouts);
    this.blockLayouts.el.disabled = !o.transferGroups;
    this.replace.set(o.replaceFootprints);
    this.deleteExtra.set(o.deleteExtraFootprints);
    this.overrideLocks.set(o.overrideLocks);
    this.updateFields.set(o.updateFields);
    this.removeFields.set(o.removeExtraFields);
    this.allowDuplicateSheetNames = false;
    this.host.hidden = false;
    this.opened(true);
    reveal(this.host);
    this.updateButton.focus();
    await this.preview();
  }

  hide() {
    this.host.hidden = true;
    this.opened(false);
  }

  /** With only the board shown, the page keeps this panel of the schematic's column (style.css). */
  private opened(on: boolean) {
    document.body.classList.toggle("updating-pcb", on);
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  options(): Partial<UpdatePcbOptions> {
    return {
      relink: this.relink.get(),
      transferGroups: this.transferGroups.get(),
      applyBlockLayouts: this.transferGroups.get() && this.blockLayouts.get(),
      replaceFootprints: this.replace.get(),
      deleteExtraFootprints: this.deleteExtra.get(),
      overrideLocks: this.overrideLocks.get(),
      updateFields: this.updateFields.get(),
      removeExtraFields: this.removeFields.get(),
      allowDuplicateSheetNames: this.allowDuplicateSheetNames,
    };
  }

  /** The libraries the symbols name, in the core before the updater asks for them. */
  private async ensureLibraries() {
    await this.fplib.libraries.ready();
    const libs = await this.deps.core.request("sharedcopper.project.v1.FootprintLibs", {});
    if (!libs.ok || !libs.libs) return;
    // A library the server does not have stays missing: the updater reports its footprints
    await Promise.all(libs.libs.filter((l) => l.official && !l.available).map((l) => this.fplib.fetch(l.official!).catch(() => undefined)));
  }

  /** KiCad's question or error before the dialog (annotation, duplicate sheet names). */
  private refused(r: UpdatePcbResult) {
    this.confirm.replaceChildren();
    this.confirm.hidden = true;
    if (r.annotation) {
      this.status.textContent = r.error ?? "";
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Annotate…";
      b.addEventListener("click", () => this.deps.annotate());
      this.confirm.append(b);
      this.confirm.hidden = false;
    } else if (r.duplicateSheetNames) {
      this.status.textContent = r.error ?? "";
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Continue Anyway";
      b.addEventListener("click", () => {
        this.allowDuplicateSheetNames = true;
        void this.preview();
      });
      this.confirm.append(b);
      this.confirm.hidden = false;
    } else {
      this.status.textContent = `Could not update the PCB: ${r.error ?? "refused"}`;
    }
    // The symbols at fault (each not annotated, then KiCad's other annotation errors)
    const faults = (r.annotationErrors ?? []).map((text): ReportLine => ({ severity: "error", text }));
    this.report.set(faults.length ? "Annotation Errors" : "", faults);
    this.updateButton.disabled = true;
  }

  /** The dialog's dry run: what would change, nothing changed. */
  async preview() {
    if (this.host.hidden) return;
    if (!this.deps.board) {
      this.status.textContent = "This project has no PCB.";
      this.updateButton.disabled = true;
      return;
    }
    const mine = ++this.previewSeq;
    this.status.textContent = "Checking…";
    await this.ensureLibraries();
    const r = await this.deps.core.request("sharedcopper.project.v1.UpdatePcb", { options: this.options(), dryRun: true });
    if (mine !== this.previewSeq) return;
    this.last = r;
    if (!r.ok) return this.refused(r);
    this.confirm.hidden = true;
    this.updateButton.disabled = false;
    this.status.textContent = "";
    this.report.set("Changes to Be Applied", r.report ?? []);
  }

  /** Update PCB: one op group on the board, computed from the schematic at its server seq. */
  async apply(): Promise<UpdatePcbResult> {
    const { board, schematic } = this.deps;
    if (!board) return { ok: false, error: "no board", ops: [] };
    this.status.textContent = "Updating PCB…";
    this.updateButton.disabled = true;
    await this.ensureLibraries();
    // The schematic as the server has it: this page's edits sent and acknowledged first, and no one
    // else's applied while the update is computed
    if (!(await schematic.settled())) {
      this.status.textContent = "Your schematic edits haven't synced yet. Try again in a moment.";
      this.updateButton.disabled = false;
      return { ok: false, error: "schematic edits pending", ops: [] };
    }
    let result: UpdatePcbResult = { ok: false, error: "not run", ops: [] };
    await acrossDocuments(() =>
      schematic.exclusive(() =>
        board.edit(async () => {
          if (schematic.pendingCount) return (result = { ok: false, error: "schematic edits pending", ops: [] });
          const seq = schematic.serverSeq;
          const r = await this.deps.core.request("sharedcopper.project.v1.UpdatePcb", { options: this.options(), dryRun: false });
          result = r.ok ? { ...r, source: { doc: schematic.doc, seq, what: "Update PCB from Schematic" } } : r;
          return result;
        }),
      ),
    );
    this.last = result;
    if (!result.ok) {
      this.refused(result);
      return result;
    }
    this.report.set("Changes Applied to PCB", result.report ?? []);
    const n = result.ops.length;
    this.status.textContent = n ? `PCB updated: ${n} change${n === 1 ? "" : "s"} applied.` : "No changes to the PCB.";
    // pcbnew then moves the new footprints with the pointer; here they are selected, ready to move
    if (result.added?.length) await this.deps.selectOnBoard(result.added);
    return result;
  }
}

/** eeschema's Update Schematic from PCB. */
export class UpdateSchematicPanel {
  private readonly relink = new Switch("Re-link footprints to schematic symbols based on their reference designators", false, () => {
    this.sync();
    void this.preview();
  });
  private readonly references = new Switch("Reference designators", true, () => this.preview());
  private readonly footprints = new Switch("Footprint assignments", true, () => this.preview());
  private readonly values = new Switch("Values", true, () => this.preview());
  private readonly netNames = new Switch("Net names", true, () => this.preview());
  private readonly attributes = new Switch("Attributes", true, () => this.preview());
  private readonly otherFields = new Switch("Other fields", true, () => this.preview());
  private readonly unitSwaps = new Switch("Prefer symbol unit swaps over label swaps", true, () => this.preview());
  private readonly pinSwaps = new Switch("Prefer symbol pin swaps over label swaps", true, () => this.preview());
  private readonly status: HTMLDivElement;
  private readonly report = new ReportView("Update Schematic report");
  readonly updateButton: HTMLButtonElement;
  private previewSeq = 0;
  last: UpdateSchematicResult | null = null;

  constructor(
    private readonly deps: UpdatePanelDeps,
    private readonly host: HTMLElement,
  ) {
    const head = panelFrame(host, "sch-update-sch", "Update Schematic from PCB", () => this.hide(), "update-schematic");
    this.updateButton = document.createElement("button");
    this.updateButton.type = "button";
    this.updateButton.className = "primary-btn";
    this.updateButton.textContent = "Update Schematic";
    this.updateButton.addEventListener("click", () => void this.apply());
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    actions.append(this.updateButton);
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    host.append(
      head,
      group("Options", this.relink.el),
      group(
        "Update",
        this.references.el,
        this.footprints.el,
        this.values.el,
        this.netNames.el,
        this.unitSwaps.el,
        this.pinSwaps.el,
        this.attributes.el,
        this.otherFields.el,
      ),
      actions,
      this.status,
      this.report.el,
    );
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  async show() {
    const o = await this.deps.core.request("sharedcopper.project.v1.UpdateSchematicDefaults", {});
    this.relink.set(o.relink);
    this.references.set(o.processReferences);
    this.footprints.set(o.processFootprints);
    this.values.set(o.processValues);
    this.netNames.set(o.processNetNames);
    this.attributes.set(o.processAttributes);
    this.otherFields.set(o.processOtherFields);
    this.unitSwaps.set(o.preferUnitSwaps);
    this.pinSwaps.set(o.preferPinSwaps);
    this.sync();
    this.host.hidden = false;
    reveal(this.host);
    this.updateButton.focus();
    await this.preview();
  }

  hide() {
    this.host.hidden = true;
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** The dialog greys out "Reference designators" while re-linking. */
  private sync() {
    const relink = this.relink.get();
    if (relink) this.references.set(false);
    this.references.el.disabled = relink;
  }

  options(): Partial<UpdateSchematicOptions> {
    return {
      relink: this.relink.get(),
      processReferences: this.references.get(),
      processFootprints: this.footprints.get(),
      processValues: this.values.get(),
      processNetNames: this.netNames.get(),
      processAttributes: this.attributes.get(),
      processOtherFields: this.otherFields.get(),
      preferUnitSwaps: this.unitSwaps.get(),
      preferPinSwaps: this.pinSwaps.get(),
    };
  }

  async preview() {
    if (this.host.hidden) return;
    if (!this.deps.board) {
      this.status.textContent = "This project has no board.";
      this.updateButton.disabled = true;
      return;
    }
    const mine = ++this.previewSeq;
    const r = await this.deps.core.request("sharedcopper.project.v1.UpdateSchematic", { options: this.options(), dryRun: true });
    if (mine !== this.previewSeq) return;
    this.last = r;
    this.updateButton.disabled = !r.ok;
    this.status.textContent = "";
    this.report.set("Changes to Be Applied", r.report ?? []);
  }

  /** Update Schematic: one op group on the schematic (and with re-linking, one on the board). */
  async apply(): Promise<UpdateSchematicResult> {
    const { board, schematic } = this.deps;
    if (!board) return { ok: false, error: "no board", ops: [] };
    this.status.textContent = "Updating schematic…";
    this.updateButton.disabled = true;
    let result: UpdateSchematicResult = { ok: false, error: "not run", ops: [] };
    const options = this.options();
    await acrossDocuments(() =>
      board.exclusive(() =>
        schematic.edit(async () => (result = await this.deps.core.request("sharedcopper.project.v1.UpdateSchematic", { options, dryRun: false }))),
      ),
    );
    this.last = result;
    this.report.set("Changes Applied to Schematic", result.report ?? []);
    if (!result.ok) {
      this.status.textContent = `Could not update the schematic: ${result.error ?? "refused"}`;
      return result;
    }
    // Re-linking ends with the board's footprints linked to their symbols again
    if (options.relink) await board.edit(() => this.deps.core.request("sharedcopper.project.v1.RelinkFootprints", {}));
    const n = result.ops.length;
    this.status.textContent = n ? `Schematic updated: ${n} change${n === 1 ? "" : "s"} applied.` : "No changes to the schematic.";
    return result;
  }
}
