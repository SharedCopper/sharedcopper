// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Annotate Schematic dialog as an inline panel: its scope, order and numbering choices
// and the reset option, with the dialog's defaults (core-harness/src/sch_hierarchy.h). Annotate
// and Clear Annotation run eeschema's own annotation code in the core; each is one edit of the
// schematic's collaboration session (one undo step), and the messages eeschema writes to the
// dialog's message window are listed under it.

import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import type { CollabSession } from "../collab/session";
import type { SchAnnotateMessage, SchAnnotateOptions } from "../protocol";
import { helpLink } from "../help";

export class AnnotatePanel {
  private options: SchAnnotateOptions | null = null;
  private readonly scope: Segmented<SchAnnotateOptions["scope"]>;
  private readonly order: Segmented<SchAnnotateOptions["order"]>;
  private readonly method: Segmented<SchAnnotateOptions["method"]>;
  private readonly existing: Segmented<"keep" | "reset">;
  private readonly recursive: Switch;
  private readonly regroup: Switch;
  private readonly reused: Segmented<SchAnnotateOptions["reusedSheets"]>;
  readonly start: HTMLInputElement;
  private readonly startRow: HTMLDivElement;
  private readonly messages: HTMLUListElement;
  private readonly status: HTMLDivElement;
  readonly annotateButton: HTMLButtonElement;
  readonly clearButton: HTMLButtonElement;
  /** The last run's messages (tests read them). */
  lastMessages: SchAnnotateMessage[] = [];

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    private readonly onMessage: (text: string) => void,
  ) {
    host.setAttribute("aria-labelledby", "sch-annotate-title");
    const head = document.createElement("div");
    head.className = "panel-head";
    const title = document.createElement("h3");
    title.id = "sch-annotate-title";
    title.textContent = "Annotate Schematic";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon-btn";
    close.setAttribute("aria-label", "Close Annotate Schematic");
    close.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
    close.addEventListener("click", () => this.hide());
    head.append(title, helpLink("annotate", "Annotate Schematic"), close);

    this.scope = new Segmented("Scope", [
      ["all", "Entire Schematic"],
      ["sheet", "Current Sheet"],
      ["selection", "Selection"],
    ], "all");
    this.scope.el.classList.add("wrap");
    this.recursive = new Switch("Include sub-sheets", true);
    this.order = new Segmented("Order", [
      ["x", "Sort by X"],
      ["y", "Sort by Y"],
    ], "x");
    this.method = new Segmented("Numbering", [
      ["incremental", "First Free"],
      ["sheet100", "Sheet × 100"],
      ["sheet1000", "Sheet × 1000"],
    ], "incremental", () => this.sync());
    this.method.el.classList.add("wrap");
    this.startRow = document.createElement("div");
    this.startRow.className = "entry";
    const startLabel = document.createElement("label");
    startLabel.htmlFor = "sch-annotate-start";
    startLabel.textContent = "First free after";
    this.start = document.createElement("input");
    this.start.id = "sch-annotate-start";
    this.start.type = "text";
    this.start.inputMode = "numeric";
    this.start.autocomplete = "off";
    const box = document.createElement("div");
    box.className = "entry-box";
    box.append(this.start);
    this.startRow.append(startLabel, box);
    this.existing = new Segmented("Existing references", [
      ["keep", "Keep Existing"],
      ["reset", "Reset Existing"],
    ], "keep", () => this.sync());
    this.regroup = new Switch("Regroup units", false);
    // KiCad 10's Reused Sheets choice: a project setting, so everyone's references follow it
    this.reused = new Segmented("Reused sheets", [
      ["separate", "Number each sheet instance separately (R1, R2 ...)"],
      ["suffix", "Number each file once and add the sheet's reference suffix (R1_M1, R1_M2 ...)"],
    ], "separate");
    this.reused.el.classList.add("wrap", "stack");

    const group = (label: string, ...children: HTMLElement[]) => {
      const g = document.createElement("div");
      g.className = "panel-group";
      const l = document.createElement("div");
      l.className = "props-group";
      l.textContent = label;
      g.append(l, ...children);
      return g;
    };

    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    this.clearButton = document.createElement("button");
    this.clearButton.type = "button";
    this.clearButton.textContent = "Clear Annotation";
    this.clearButton.addEventListener("click", () => void this.run(true));
    this.annotateButton = document.createElement("button");
    this.annotateButton.type = "button";
    this.annotateButton.className = "primary-btn";
    this.annotateButton.textContent = "Annotate";
    this.annotateButton.addEventListener("click", () => void this.run(false));
    actions.append(this.clearButton, this.annotateButton);

    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    this.messages = document.createElement("ul");
    this.messages.className = "panel-messages";
    this.messages.setAttribute("aria-label", "Annotation messages");

    host.append(
      head,
      group("Scope", this.scope.el, this.recursive.el),
      group("Order", this.order.el),
      group("Numbering", this.method.el, this.startRow),
      group("Options", this.existing.el, this.regroup.el),
      group("Reused Sheets", this.reused.el),
      actions,
      this.status,
      this.messages,
    );
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  /** Open it with the dialog's defaults (eeschema's settings and the project's). */
  async show() {
    this.options = await this.core.request("sharedcopper.schannotate.v1.Defaults", {});
    const o = this.options;
    this.scope.set(o.scope);
    this.recursive.set(o.recursive);
    this.order.set(o.order);
    this.method.set(o.method);
    this.start.value = String(o.startNumber);
    this.existing.set(o.reset ? "reset" : "keep");
    this.regroup.set(o.regroup);
    this.reused.set(o.reusedSheets);
    this.sync();
    this.host.hidden = false;
    this.host.scrollIntoView({ block: "nearest" });
    this.annotateButton.focus();
  }

  hide() {
    this.host.hidden = true;
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** What the panel says now. */
  values(): Partial<SchAnnotateOptions> {
    const start = Number.parseInt(this.start.value, 10);
    return {
      scope: this.scope.get(),
      recursive: this.recursive.get(),
      order: this.order.get(),
      method: this.method.get(),
      startNumber: Number.isFinite(start) && start >= 0 ? start : (this.options?.startNumber ?? 0),
      reset: this.existing.get() === "reset",
      regroup: this.existing.get() === "reset" && this.regroup.get(),
      reusedSheets: this.reused.get(),
    };
  }

  /** Annotate (or Clear Annotation): one edit; its messages listed. */
  async run(clear: boolean) {
    const options = this.values();
    this.status.textContent = clear ? "Clearing annotation…" : "Annotating…";
    let messages: SchAnnotateMessage[] = [];
    const r = await this.session.edit(async () => {
      const res = await this.core.request(clear ? "sharedcopper.schannotate.v1.Clear" : "sharedcopper.schannotate.v1.Annotate", options);
      messages = res.messages ?? [];
      return res;
    });
    this.lastMessages = messages;
    const changed = r.ok ? r.ops.length : 0;
    this.status.textContent = !r.ok
      ? `Could not annotate: ${r.error ?? "refused"}`
      : changed
        ? `${changed} item${changed === 1 ? "" : "s"} changed`
        : "No items changed";
    this.messages.replaceChildren(
      ...messages.map((m) => {
        const li = document.createElement("li");
        li.className = `msg-${m.severity}`;
        li.textContent = m.text;
        return li;
      }),
    );
    if (!r.ok && r.error) this.onMessage(r.error);
    return r;
  }

  private sync() {
    this.startRow.hidden = this.method.get() !== "incremental";
    this.regroup.el.hidden = this.existing.get() !== "reset";
  }
}
