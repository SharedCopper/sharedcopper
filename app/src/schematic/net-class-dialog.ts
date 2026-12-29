// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Assign Netclass… (DIALOG_ASSIGN_NETCLASS): the selection's nets, as patterns that can be widened, and the
// net class they take. The assignments are Schematic Setup's (its Net Classes page lists them), so the board has them too.

import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu } from "../collab/menu";
import { button, labelled, note, textEntry } from "../setup/panel";
import { setSchematicSetup, type SetupDeps } from "./setup-panel";

interface NetSettings {
  classes?: Record<string, { name: string; priority: number }>;
  netclass_patterns?: { pattern: string; netclass: string }[];
}

export class NetClassDialog {
  private readonly shell = new DialogShell("assign-net-class", "Assign Net Class", "Assign", () => this.submit(), "schematic-setup");
  private readonly menu = new PopupMenu(this.shell.dialog);
  private readonly choice = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
  private patterns: string[] = [];
  private classes: string[] = [];
  private netclass = "";

  /** @a editClasses: show Schematic Setup's Net Classes. */
  constructor(
    private readonly deps: SetupDeps,
    private readonly editClasses: () => void,
  ) {
    this.choice.setAttribute("aria-haspopup", "menu");
    this.choice.addEventListener("click", () => {
      const r = this.choice.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom + 2 },
        label: "Net class",
        returnFocus: this.choice,
        items: this.classes.map((c) => ({ id: c, label: c, checked: c === this.netclass })),
        onChoose: (c) => this.choose(c),
      });
    });
  }

  /** For the nets that @a patterns match. */
  async open(patterns: string[]) {
    const settings = await this.settings();
    if (!settings) return;
    const order = Object.values(settings.classes ?? {}).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
    const others = order.map((c) => c.name).filter((n) => n !== "Default");
    this.classes = [...others, "Default"];
    this.patterns = [...patterns];
    const now = settings.netclass_patterns?.find((p) => patterns.includes(p.pattern))?.netclass;
    this.choose(now && this.classes.includes(now) ? now : this.classes[0]);
    const rows = patterns.map((p, i) => {
      const { row, input } = textEntry(patterns.length > 1 ? `Net ${i + 1}` : "Net", p, (v) => (this.patterns[i] = v.trim()));
      // (textEntry() keeps the keys: Enter is the dialog's)
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        this.shell.form.requestSubmit();
      });
      return row;
    });
    const edit = button("Edit Net Classes", () => {
      this.shell.dialog.close("cancel");
      this.editClasses();
    });
    const choice = document.createElement("div");
    choice.className = "assign-net-class-choice";
    choice.append(this.choice, edit);
    this.shell.body.replaceChildren(
      ...rows,
      note("Use * for any characters and ? for a single one: /DATA* matches /DATA0 and /DATA1."),
      labelled("Net class", choice),
      ...(others.length ? [] : [note("No custom net classes yet. Click Edit Net Classes to add one.")]),
    );
    this.shell.open();
  }

  private choose(netclass: string) {
    this.netclass = netclass;
    this.choice.textContent = netclass;
    this.choice.setAttribute("aria-label", `Net class: ${netclass}`);
  }

  private async settings() {
    const r = await this.deps.core.request("sharedcopper.schsetup.v1.Get", {});
    if (!r.ok) this.deps.onMessage(r.error ?? "Couldn't load the net classes.");
    return r.ok ? (r.pages["net-settings"] as NetSettings) : null;
  }

  private async submit() {
    const wanted = [...new Set(this.patterns)];
    if (wanted.includes("")) {
      this.shell.error.textContent = "Enter a net name or a pattern.";
      return false;
    }
    const settings = await this.settings();
    if (!settings) return false;
    // A name has one assignment: the last one made here
    const assigned = [...(settings.netclass_patterns ?? []).filter((p) => !wanted.includes(p.pattern)), ...wanted.map((pattern) => ({ pattern, netclass: this.netclass }))];
    const r = await setSchematicSetup(this.deps, [{ kiid: "net-settings", changes: { "/netclass_patterns": assigned } }]);
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Couldn't assign the net class.";
      return false;
    }
    this.deps.onMessage(`Assigned ${wanted.length > 1 ? `${wanted.length} nets` : wanted[0]} to ${this.netclass}.`);
    return true;
  }
}
