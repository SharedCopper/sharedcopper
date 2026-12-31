// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Symbols in the library editor (editor.ts): KiCad's symbol library in the core (sharedcopper.symlibdoc.v1.*), one unit
// and body style of a symbol on the canvas, drawn as KiCad's symbol editor draws it.

import type { CoreClient } from "../client";
import { Segmented } from "../collab/controls";
import { iconSvg, type IconName } from "../icons";
import { h } from "../pages/ui";
import type { LibSymbolRow, LibSymbolShown } from "../protocol";
import type { PartEdit, PartKind } from "./editor";

/** Up to this many choices are chips side by side; more step through with arrows. */
const CHIPS = 5;

export class SymbolKind implements PartKind<LibSymbolRow> {
  readonly noun = "symbol";
  readonly surface = "symbol" as const;
  readonly renameNote = "Symbols already placed on schematics keep the old name.";
  readonly newFields = [{ key: "reference" as const, label: "Reference designator", value: "U" }];
  /** Another symbol, unit, or body style is on the canvas. */
  onView: () => void = () => {};
  private shown: LibSymbolShown = { kiid: "", unit: 1, bodyStyle: 1 };

  constructor(
    private readonly client: CoreClient,
    private readonly status: (text: string) => void,
  ) {}

  async rows() {
    return (await this.client.request("sharedcopper.symlibdoc.v1.Symbols", {})).symbols;
  }

  edit(e: PartEdit) {
    return this.client.request("sharedcopper.symlibdoc.v1.Edit", e);
  }

  async copy(row: LibSymbolRow) {
    const r = await this.client.request("sharedcopper.symlibdoc.v1.Edit", { op: "copy", kiid: row.kiid });
    if (!r.text) throw new Error(r.error ?? "Nothing was copied.");
    return r.text;
  }

  show(row: LibSymbolRow | null) {
    return this.view({ kiid: row?.kiid ?? "", unit: 1, bodyStyle: 1 });
  }

  private async view(want: LibSymbolShown) {
    this.shown = (await this.client.request("sharedcopper.symlibdoc.v1.Show", want)).shown;
    this.onView();
  }

  /** The unit and body style shown (PresenceState.drawing). */
  get drawing() {
    return `${this.shown.unit}/${this.shown.bodyStyle}`;
  }

  showDrawing(drawing: string) {
    const [unit, bodyStyle] = drawing.split("/").map(Number);
    return this.view({ ...this.shown, unit, bodyStyle });
  }

  bar(row: LibSymbolRow | null) {
    if (!row) return [];
    // (Someone may have taken away the unit shown)
    if (this.shown.unit > row.units || this.shown.bodyStyle > row.bodyStyles)
      this.go({ kiid: row.kiid, unit: Math.min(this.shown.unit, row.units), bodyStyle: Math.min(this.shown.bodyStyle, row.bodyStyles) });
    const out: HTMLElement[] = [];
    if (row.units > 1) out.push(choice("Unit", row.unitNames, this.shown.unit, (unit) => this.go({ ...this.shown, unit })));
    if (row.bodyStyles > 1) out.push(choice("Body style", row.bodyStyleNames, this.shown.bodyStyle, (bodyStyle) => this.go({ ...this.shown, bodyStyle })));
    return out;
  }

  private go(want: LibSymbolShown) {
    void this.view(want).catch((e) => this.status(String(e)));
  }

  facts(row: LibSymbolRow, rows: LibSymbolRow[]): [string, string][] {
    return [
      ["Description", row.description],
      ["Keywords", row.keywords],
      ["Derived from", rows.find((r) => r.kiid === row.parent)?.name ?? ""],
      ["Pins", String(row.pins)],
      ["Units", row.units > 1 ? String(row.units) : ""],
      ["Body styles", row.bodyStyles > 1 ? row.bodyStyleNames.join(", ") : ""],
      ["Type", row.power ? "Power symbol" : ""],
    ];
  }

  goWith(row: LibSymbolRow, rows: LibSymbolRow[]) {
    const gone = new Set([row.kiid]);
    // (A derived symbol may have its own)
    for (let n = 0; n !== gone.size; ) {
      n = gone.size;
      for (const r of rows) if (gone.has(r.parent)) gone.add(r.kiid);
    }
    return rows.filter((r) => r.kiid !== row.kiid && gone.has(r.kiid));
  }

  async picture(row: LibSymbolRow) {
    const { unit, bodyStyle } = this.shown;
    const { picture } = await this.client.request("sharedcopper.libdoc.v1.Picture", { name: row.name, unit, bodyStyle });
    if (typeof picture !== "string" || !picture) throw new Error("This symbol is empty.");
    // (Which of its drawings it is)
    const which = [...(row.units > 1 ? [row.unitNames[unit - 1]] : []), ...(row.bodyStyles > 1 ? [row.bodyStyleNames[bodyStyle - 1]] : [])];
    return { svg: picture, name: [row.name, ...which].join(" ") };
  }

  /** What the page's dialogs do with a symbol (main.ts). */
  dialogs: { properties(row: LibSymbolRow): unknown; check(row: LibSymbolRow): unknown; derive(row: LibSymbolRow): unknown; updateFields(row: LibSymbolRow): unknown; flatten(row: LibSymbolRow): unknown } | null = null;

  actions(row: LibSymbolRow) {
    const d = this.dialogs;
    if (!d) return [];
    return [
      { label: "Symbol Properties…", run: () => d.properties(row) },
      { label: "Symbol Checker", run: () => d.check(row) },
      { label: "Derive Symbol…", run: () => d.derive(row), edits: true },
      ...(row.parent
        ? [
            { label: "Update Symbol Fields…", run: () => d.updateFields(row), edits: true },
            { label: "Flatten Symbol", run: () => d.flatten(row), edits: true },
          ]
        : []),
    ];
  }

  tag(row: LibSymbolRow) {
    return row.parent ? "derived" : row.power ? "power" : "";
  }
}

/** Which of @a names (from 1) is shown: chips, or Previous and Next around the name when there are many. */
function choice(label: string, names: string[], value: number, pick: (n: number) => void): HTMLElement {
  if (names.length <= CHIPS) {
    const chips = new Segmented<string>(label, names.map((n, i): [string, string] => [String(i + 1), n]), String(value), (v) => pick(Number(v)));
    chips.el.classList.add("compact");
    return h("div", { className: "lib-choice" }, h("span", { className: "lib-choice-label", "aria-hidden": "true", text: label }), chips.el);
  }
  let at = value;
  const text = h("span", { className: "lib-choice-name", role: "status" });
  const step = (by: number, name: string, icon: IconName) => {
    const b = h("button", { type: "button", className: "icon-btn", "aria-label": `${name} ${label.toLowerCase()}`, onclick: () => go(at + by) });
    b.innerHTML = iconSvg(icon);
    return b;
  };
  const back = step(-1, "Previous", "chevronLeft");
  const on = step(1, "Next", "chevronRight");
  const show = () => {
    text.textContent = `${names[at - 1]} (${at} of ${names.length})`;
    back.disabled = at === 1;
    on.disabled = at === names.length;
  };
  const go = (n: number) => {
    at = Math.max(1, Math.min(names.length, n));
    show();
    pick(at);
  };
  show();
  return h("div", { className: "lib-choice", role: "group", "aria-label": label }, h("span", { className: "lib-choice-label", text: label }), back, text, on);
}
