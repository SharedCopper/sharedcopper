// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Footprint Checker (DIALOG_FOOTPRINT_CHECKER) and Cleanup Graphics (DIALOG_CLEANUP_GRAPHICS) for the footprint
// shown; the core runs both (core-harness/src/fp_properties.h). The checker's list stays beside the canvas, and follows
// the footprint while it is open.

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { h } from "../pages/ui";
import type { EditResult, FpCleanupOptions, FpViolation, LibFootprintRow } from "../protocol";
import type { LibraryEditor } from "./editor";
import { iconButton, plural } from "./properties-parts";
import { reveal } from "../phone-panes";

export class FootprintChecker {
  /** What it lists. */
  violations: FpViolation[] = [];
  /** The one gone to. */
  at: FpViolation | null = null;
  private row: LibFootprintRow | null = null;
  private readonly list = h("ul", { className: "symbol-check-list" });
  private readonly summary = h("p", { className: "dlg-note", role: "status" });

  /** @a goTo shows a violation on the canvas (null: none anymore). */
  constructor(
    private readonly host: HTMLElement,
    private readonly client: CoreClient,
    private readonly goTo: (v: FpViolation | null) => unknown,
  ) {
    host.append(h("div", { className: "lib-check-head" }, h("h2", { className: "props-title", text: "Footprint Checker" }), iconButton("Close the Footprint Checker", "remove", () => this.close())), this.summary, this.list);
  }

  async open(row: LibFootprintRow) {
    this.row = row;
    this.host.hidden = false;
    await this.refresh(row);
    reveal(this.host);
  }

  close() {
    this.host.hidden = true;
    this.row = null;
    this.mark(null);
  }

  /** @a row is shown now, or it changed. */
  async refresh(row: LibFootprintRow | null) {
    if (this.host.hidden) return;
    // (Another footprint is another check)
    if (!row || row.kiid !== this.row?.kiid) return this.close();
    const r = await this.client.request("sharedcopper.fplibdoc.v1.Properties", { op: "check", kiid: row.kiid });
    if (!r.ok) throw new Error(r.error);
    this.violations = r.violations ?? [];
    const errors = this.violations.filter((v) => v.severity === "error").length;
    const warnings = this.violations.length - errors;
    this.summary.textContent = this.violations.length ? [errors && plural(errors, "error"), warnings && plural(warnings, "warning")].filter(Boolean).join(", ") : "No footprint issues found.";
    this.list.hidden = !this.violations.length;
    this.list.replaceChildren(
      ...this.violations.map((v) =>
        h(
          "li",
          { className: v.severity },
          h("button", { type: "button", className: "lib-violation", "aria-pressed": String(this.isAt(v)), onclick: () => this.mark(v) }, h("strong", { text: `${v.severity === "error" ? "Error" : "Warning"}: ${v.description}` }), ...v.items.map((i) => h("span", { className: "dlg-note", text: i.description }))),
        ),
      ),
    );
    if (this.at && !this.violations.some((v) => this.isAt(v))) this.mark(null);
  }

  private isAt(v: FpViolation) {
    return !!this.at && v.code === this.at.code && v.x === this.at.x && v.y === this.at.y;
  }

  private mark(v: FpViolation | null) {
    this.at = v;
    this.list.querySelectorAll(".lib-violation").forEach((b, i) => b.setAttribute("aria-pressed", String(this.violations[i] === v)));
    void this.goTo(v);
  }
}

/** The choices, for the next time (KiCad's dialog starts with none). */
const choices: FpCleanupOptions = { rectangles: false, redundant: false, pads: false };

export async function cleanupGraphics(client: CoreClient, editor: LibraryEditor<LibFootprintRow>, row: LibFootprintRow, status: (text: string) => void) {
  const run = (dryRun: boolean) => client.request("sharedcopper.fplibdoc.v1.Properties", { op: "cleanup", kiid: row.kiid, dryRun, ...choices });
  const list = h("ul", { className: "symbol-check-list" });
  const summary = h("p", { className: "dlg-note", role: "status" });
  let asked = 0;
  const preview = async () => {
    const n = ++asked;
    const r = await run(true);
    if (n !== asked) return;
    const items = r.items ?? [];
    shell.error.textContent = r.ok ? "" : (r.error ?? "");
    summary.textContent = items.length ? `${plural(items.length, "change")}:` : Object.values(choices).some(Boolean) ? "Nothing to clean up." : "Choose what to clean up.";
    list.hidden = !items.length;
    list.replaceChildren(...items.map((i) => h("li", { text: i.text })));
    shell.ok.disabled = !items.length;
  };
  const sw = (label: string, key: keyof FpCleanupOptions) => new Switch(label, choices[key], (on) => ((choices[key] = on), void preview().catch((e) => (shell.error.textContent = String(e))))).el;
  const shell: DialogShell = new DialogShell(
    "cleanup-graphics",
    `Cleanup Graphics: ${row.name}`,
    "Update Footprint",
    async () => {
      let n = 0;
      const error = await editor.apply(async () => {
        const r = await run(false);
        n = r.items?.length ?? 0;
        return r as EditResult;
      });
      shell.error.textContent = error;
      if (!error) status(`Cleaned up the graphics: ${plural(n, "change")}.`);
      return !error;
    },
    "footprint-checks",
  );
  shell.body.append(
    h(
      "div",
      { className: "dlg-stack" },
      sw("Merge lines into rectangles", "rectangles"),
      sw("Delete redundant graphics", "redundant"),
      sw("Merge overlapping graphics into pads", "pads"),
      h("p", { className: "dlg-note", text: "Graphics aren't merged into pads that are in a net tie." }),
    ),
    summary,
    list,
  );
  shell.ok.disabled = true;
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  shell.open();
  await preview();
}
