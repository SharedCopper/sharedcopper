// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Geographical Reannotate (Tools menu; DIALOG_BOARD_REANNOTATE) on its own code in the core
// (core-harness/src/board_reannotate.h): new references by where the parts are. The changes are listed as the choices
// are made, and the schematic can follow in the same step: one undo takes both back. The dialog keeps its choices for
// the session.

import type { CoreClient } from "../client";
import { h } from "../pages/ui";
import type { ReannotateOptions, ReannotateResult } from "../protocol";
import { Entry, fieldset, labelled, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { CollabSession } from "./session";

export interface ReannotateDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
  /** The page's selection (Selected parts only). */
  selection(): string[];
  /** Does the project have a schematic? (It may not be open yet, or not be this person's to edit.) */
  hasSchematic(): boolean;
}

const parts = (n: number) => `${n} ${n === 1 ? "part" : "parts"}`;

export class ReannotateDialog {
  private readonly shell: DialogShell;
  private state: Required<Omit<ReannotateOptions, "kiids">> = {
    along: "rows",
    corner: "topLeft",
    by: "footprint",
    grid: 1e6,
    scope: "all",
    skipLocked: false,
    skip: "",
    frontStart: 1,
    backStart: 0,
    frontPrefix: "",
    backPrefix: "",
    removeFrontPrefix: false,
    removeBackPrefix: false,
  };
  private follow = true;
  /** The switch, which is off for good if the schematic couldn't follow when the dialog opened. */
  private followSwitch: Switch | null = null;
  private readonly followNote = h("p", { className: "dlg-note ra-follow" });
  private kiids: string[] = [];
  private seq = 0;
  private timer = 0;
  private grid!: Entry;
  private frontStart!: Entry;
  private backStart!: Entry;
  private readonly summary = h("p", { className: "ra-summary", role: "status" });
  private readonly list = h("ol", { className: "ra-list", tabindex: "0", "aria-label": "New references" });
  private readonly notes = h("div", { className: "ra-notes" });
  /** The preview shown, or the last result (tests read it). */
  last: ReannotateResult | null = null;

  constructor(private readonly deps: ReannotateDeps) {
    this.shell = new DialogShell("reannotate", "Reannotate by Position", "Renumber", () => this.submit(), "reannotate");
    this.shell.dialog.classList.add("text-graphics-dialog", "reannotate-dialog");
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    this.kiids = this.deps.selection();
    // (as pcbnew's dialog: what is selected is what is meant)
    if (this.kiids.length) this.state.scope = "selection";
    else if (this.state.scope === "selection") this.state.scope = "all";
    this.render();
    this.summary.textContent = "";
    this.list.replaceChildren();
    this.notes.replaceChildren();
    this.shell.ok.disabled = true;
    this.shell.open();
    await this.preview();
  }

  /** Can the schematic follow, and if not, why. */
  private get schematic(): { session: CollabSession | null; why: string } {
    const { schematic } = this.deps.session;
    if (!schematic) return { session: null, why: "The schematic is still opening. Open this dialog again in a moment, or run Update Schematic from PCB afterward." };
    if (schematic.readOnly || schematic.ended) return { session: null, why: "You can't edit the schematic, so only the board changes." };
    return { session: schematic, why: "" };
  }

  private render() {
    const s = this.state;
    const changed = () => this.soon();
    const choice = <T extends string>(label: string, options: [T, string][], value: T, set: (v: T) => void) =>
      labelled(label, new Segmented<T>(label, options, value, (v) => (set(v), changed())).el);
    const text = (name: string, value: string, placeholder: string, set: (v: string) => void) => {
      const input = h("input", { type: "text", className: "tp-text", autocomplete: "off", spellcheck: "false", placeholder, "data-control": name });
      input.value = value;
      input.addEventListener("input", () => (set(input.value), changed()));
      return input;
    };
    const number = (label: string, value: number, name: string, blank = "") => {
      const e = new Entry(label, "count", value);
      if (blank) e.input.placeholder = blank;
      if (blank && !value) e.input.value = "";
      e.input.dataset.control = name;
      e.input.addEventListener("input", changed);
      return e;
    };
    this.grid = new Entry("Round positions to", "length", s.grid);
    this.grid.input.dataset.control = "grid";
    this.grid.input.addEventListener("input", changed);
    this.frontStart = number("Front starts at", s.frontStart, "frontStart");
    this.backStart = number("Back starts at", s.backStart, "backStart", "After the front");

    const remove = (label: string, key: "removeFrontPrefix" | "removeBackPrefix", prefix: () => string) => {
      const sw = new Switch(label, s[key], (on) => ((s[key] = on), changed()));
      const sync = () => (sw.el.disabled = !prefix().trim());
      sync();
      return { el: sw.el, sync };
    };
    const front = remove("Remove this prefix", "removeFrontPrefix", () => s.frontPrefix);
    const back = remove("Remove this prefix", "removeBackPrefix", () => s.backPrefix);
    front.el.setAttribute("aria-label", "Remove this front prefix");
    back.el.setAttribute("aria-label", "Remove this back prefix");

    const options = h(
      "div",
      { className: "ra-options" },
      choice(
        "Parts",
        [["all", "All"], ["front", "Front"], ["back", "Back"], ...(this.kiids.length ? [["selection", "Selected"] as [typeof s.scope, string]] : [])],
        s.scope,
        (v) => (s.scope = v),
      ),
      fieldset(
        "Order",
        choice("Number along", [["rows", "Rows"], ["columns", "Columns"]], s.along, (v) => (s.along = v)),
        choice("Start at", [["topLeft", "Top left"], ["topRight", "Top right"], ["bottomLeft", "Bottom left"], ["bottomRight", "Bottom right"]], s.corner, (v) => (s.corner = v)),
        choice("Sort by", [["footprint", "Part position"], ["reference", "Reference text"]], s.by, (v) => (s.by = v)),
        this.grid.el,
        h("p", { className: "dlg-note", text: "Parts that are slightly out of line count as one row or column. The back is numbered as seen from the back." }),
      ),
      fieldset(
        "Numbers",
        row(this.frontStart.el, this.backStart.el),
        h("div", { className: "ra-prefix" }, labelled("Front prefix", text("frontPrefix", s.frontPrefix, "Such as F_", (v) => ((s.frontPrefix = v), front.sync()))), front.el),
        h("div", { className: "ra-prefix" }, labelled("Back prefix", text("backPrefix", s.backPrefix, "Such as B_", (v) => ((s.backPrefix = v), back.sync()))), back.el),
      ),
      fieldset(
        "Leave alone",
        labelled("References", text("skip", s.skip, "Such as J, TP, or R1*", (v) => (s.skip = v))),
        new Switch("Locked parts", s.skipLocked, (on) => ((s.skipLocked = on), changed())).el,
      ),
    );
    this.followSwitch = null;
    if (this.deps.hasSchematic()) {
      const { session } = this.schematic;
      const sw = new Switch("Update the schematic too", this.follow && !!session, (on) => {
        this.follow = on;
        this.showFollow();
      });
      sw.el.dataset.control = "follow";
      sw.el.disabled = !session;
      this.followSwitch = sw;
      options.append(h("div", { className: "ra-schematic" }, sw.el, this.followNote));
      this.showFollow();
    }
    const result = h("div", { className: "ra-result" }, this.summary, this.list, this.notes);
    this.shell.body.replaceChildren(h("div", { className: "ra-cols" }, options, result));
  }

  /** The choices, or what is wrong with an entry. */
  private read(): ReannotateOptions | string {
    const s = this.state;
    const grid = this.grid.value();
    if (grid === null || grid < 0 || grid > 1e9) return "Round positions to: enter a length from 0 to 1000 mm.";
    const front = this.frontStart.value();
    if (front === null || front < 1 || front > 1e6) return "Front starts at: enter a whole number from 1 to 1,000,000.";
    const back = this.backStart.input.value.trim() ? this.backStart.value() : 0;
    if (back === null || back < 0 || back > 1e6) return "Back starts at: enter a whole number from 1 to 1,000,000, or leave it blank to continue after the front.";
    Object.assign(s, { grid, frontStart: front, backStart: back });
    return { ...s, frontPrefix: s.frontPrefix.trim(), backPrefix: s.backPrefix.trim(), kiids: s.scope === "selection" ? this.kiids : [] };
  }

  private soon() {
    clearTimeout(this.timer);
    this.shell.ok.disabled = true;
    this.timer = window.setTimeout(() => void this.preview(), 120);
  }

  private async preview() {
    const mine = ++this.seq;
    const options = this.read();
    if (typeof options === "string") return this.show(null, options);
    const r = await this.deps.client.request("sharedcopper.project.v1.Reannotate", { options, dryRun: true, follow: false });
    if (mine === this.seq && this.shown) this.show(r);
  }

  private show(r: ReannotateResult | null, error = "") {
    this.last = r;
    if (r && !r.ok) error = r.duplicates?.length ? duplicatesError(r.duplicates) : (r.error ?? "Couldn't calculate the new references. Try again.");
    this.shell.error.textContent = error;
    const changes = r?.ok ? r.changes : [];
    this.shell.ok.disabled = !changes.length;
    this.shell.ok.textContent = changes.length ? `Renumber ${parts(changes.length)}` : "Renumber";
    this.list.hidden = !changes.length;
    this.list.replaceChildren(
      ...changes.map((c) =>
        h("li", {}, h("span", { text: c.from }), h("span", { className: "ra-arrow", "aria-label": "becomes", text: "→" }), h("b", { text: c.to }), c.front ? null : h("span", { className: "ra-side", text: "Back" })),
      ),
    );
    if (!r?.ok) {
      this.summary.textContent = "";
      this.notes.replaceChildren();
      return;
    }
    this.summary.textContent = !r.parts ? "There are no parts to number." : changes.length ? `${changes.length} of ${parts(r.parts)} ${changes.length === 1 ? "gets" : "get"} a new reference.` : `${parts(r.parts)} checked. All are numbered this way already.`;
    this.notes.replaceChildren(
      ...[
        r.bad ? `${parts(r.bad)} ${r.bad === 1 ? "has no number in its reference and is" : "have no number in their reference and are"} left alone.` : "",
        r.unknownSuffix ? `${parts(r.unknownSuffix)} on reused sheets ${r.unknownSuffix === 1 ? "keeps its reference" : "keep their references"}, because ${r.unknownSuffix === 1 ? "its" : "their"} sheet's suffix isn't known. Run Update PCB from Schematic first.` : "",
      ]
        .filter(Boolean)
        .map((text) => h("p", { className: "dlg-note", text })),
    );
  }

  /** What happens to the schematic, under the switch. */
  private showFollow() {
    if (!this.followSwitch) return;
    this.followNote.textContent = this.followSwitch.el.disabled
      ? this.schematic.why
      : this.follow
        ? "The symbols get the same references in the same step. One undo reverts both."
        : "The schematic keeps its old references until you run Update Schematic from PCB. Until then, Update PCB from Schematic would change the board's references back.";
  }

  private async submit() {
    const options = this.read();
    if (typeof options === "string") {
      this.shell.error.textContent = options;
      return false;
    }
    this.seq++;
    const { session } = this.deps;
    const follows = this.follow && !!this.followSwitch && !this.followSwitch.el.disabled;
    const schematic = follows ? this.schematic.session : null;
    const run = (follow: boolean) => () => this.deps.client.request("sharedcopper.project.v1.Reannotate", { options, dryRun: false, follow });
    const r = schematic ? await session.editBoth("new references", "Reannotate by position", run(true)) : await session.edit(run(false));
    this.last = r;
    if (!r.ok) {
      this.shell.error.textContent = r.duplicates?.length ? duplicatesError(r.duplicates) : (r.error ?? "Couldn't renumber the parts. Try again.");
      return false;
    }
    const kept = !schematic && this.schematic.session ? " Run Update Schematic from PCB to update the schematic." : "";
    this.deps.status(`Renumbered ${parts(r.changes.length)}${schematic ? " on the board and schematic" : ""}.${kept}${r.notes?.length ? ` ${r.notes.join(" ")}` : ""}`);
    return true;
  }
}

function duplicatesError(refs: string[]) {
  const fix = "Include them, or give them different references first.";
  if (refs.length === 1) return `More than one part that is left alone has the reference ${refs[0]}. ${fix}`;
  const shown = refs.slice(0, 6);
  const list = refs.length > 6 ? `${shown.join(", ")}, and ${refs.length - 6} more` : refs.length === 2 ? refs.join(" and ") : `${shown.slice(0, -1).join(", ")}, and ${shown.at(-1)}`;
  return `Several parts that are left alone share these references: ${list}. ${fix}`;
}
