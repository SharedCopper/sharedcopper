// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What is selected in the symbol editor: one item's properties, as KiCad's Properties panel lists them
// (schematic/property-rows.ts), and what KiCad's context menu does with the selection.

import type { CoreClient } from "../client";
import { Segmented } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import { h } from "../pages/ui";
import type { SymArcEditMode, SymEditEvent, SymToolReply } from "../protocol";
import { PropertyRows } from "../schematic/property-rows";
import { reveal, showInstead } from "../phone-panes";

export interface ItemPanelDeps {
  client: CoreClient;
  host: HTMLElement;
  menuHost: HTMLElement;
  editable(): boolean;
  /** An edit of the selection (symbol-tools.ts). */
  act(e: SymEditEvent): Promise<unknown>;
  properties(): Promise<void>;
  /** What an arc's edit points keep, from now on. */
  arcEdit(mode: SymArcEditMode): Promise<void>;
  status(text: string): void;
}

export type ItemAction = [label: string, run: () => unknown];

/** KiCad's arc editing modes: "Keep center, adjust radius", "Keep endpoints or direction of starting point", and "Keep
 *  center and radius, adjust endpoints". */
const ARC_EDIT_MODES: [SymArcEditMode, string][] = [
  ["center", "Center"],
  ["endpoints", "Endpoints"],
  ["angle", "Radius"],
];

export class ItemPanel {
  /** What is shown (tests read it). */
  shown: SymToolReply | null = null;
  private selection: string[] = [];
  private arcEditMode: SymArcEditMode | undefined;
  private seq = 0;
  /** What the panel was made from: it's made again only when that changes (an entry in use stays, with its focus). */
  private key = "";
  private readonly props: PropertyRows;

  constructor(private readonly d: ItemPanelDeps) {
    this.props = new PropertyRows(new PopupMenu(d.menuHost), async (name, value) => {
      await d.act({ op: "setProperties", kiid: this.selection[0], values: { [name]: value } });
      // (Also puts a refused value back)
      this.key = "";
      await this.show(this.selection, this.arcEditMode);
    });
    d.host.hidden = true;
  }

  /** @a arcEditMode: how the edit points of what is selected work, when it's an arc. */
  async show(selection: string[], arcEditMode?: SymArcEditMode) {
    this.selection = selection;
    this.arcEditMode = arcEditMode;
    const seq = ++this.seq;
    const r = selection.length === 1 ? await this.d.client.request("sharedcopper.symtool.v1.Event", { op: "properties", kiid: selection[0] }) : null;
    if (seq !== this.seq) return;
    this.shown = r?.ok ? r : null;
    const key = JSON.stringify([selection, this.shown?.class, this.shown?.description, this.shown?.properties, this.d.editable(), arcEditMode]);
    if (key === this.key) return;
    this.key = key;
    this.render();
  }

  /** The panel's first control, for the keyboard. */
  focus() {
    reveal(this.d.host);
    this.d.host.querySelector<HTMLElement>("input, button")?.focus();
  }

  /** What can be done with the selection, besides its properties. */
  actions(): ItemAction[] {
    const { act } = this.d;
    if (this.selection.length > 1)
      return [
        ["Swap", () => act({ op: "swap" })],
        ["Align to Grid", () => act({ op: "align" })],
        ["Convert Stacked Pins", () => act({ op: "stack" })],
      ];
    const align: ItemAction = ["Align to Grid", () => act({ op: "align" })];
    if (this.shown?.class !== "SCH_PIN") return [align];
    const number = String(this.shown.properties?.find((p) => p.name === "Pin Number")?.value ?? "");
    return [
      ["Pin Properties…", () => this.d.properties()],
      align,
      ["Push Pin Length", () => act({ op: "push", what: "length" })],
      ["Push Pin Name Size", () => act({ op: "push", what: "nameSize" })],
      ["Push Pin Number Size", () => act({ op: "push", what: "numberSize" })],
      // (KiCad's notation for pins stacked in one: [1,2,5-7])
      ...(/^\[.+\]$/.test(number) ? [["Explode Stacked Pin", () => act({ op: "unstack" })] as ItemAction] : []),
    ];
  }

  private render() {
    const { host } = this.d;
    const n = this.selection.length;
    // (It may be scrolled to the history, below)
    if (n && host.hidden) {
      host.closest(".lib-panel")?.scrollTo(0, 0);
      showInstead(host);
    }
    host.hidden = !n;
    if (!n) return host.replaceChildren();
    const p = this.shown;
    const editable = this.d.editable();
    host.replaceChildren(
      h("h3", { className: "props-title", text: n > 1 ? `${n} items selected` : (p?.description ?? "1 item selected") }),
      ...(editable ? [h("div", { className: "props-actions" }, ...this.actions().map(([text, run]) => h("button", { type: "button", text, onclick: () => void run() })))] : []),
      ...(editable && this.arcEditMode ? [this.arcKeeps(this.arcEditMode)] : []),
      ...(p?.properties ? this.props.rows(editable ? p.properties : p.properties.map((x) => ({ ...x, writeable: false }))) : []),
    );
  }

  private arcKeeps(mode: SymArcEditMode) {
    const label = "Dragging a point keeps the arc's";
    const pick = new Segmented<SymArcEditMode>(label, ARC_EDIT_MODES, mode, (m) => void this.d.arcEdit(m));
    pick.el.classList.add("compact");
    return h("div", { className: "lib-arc-keeps" }, h("span", { className: "lib-choice-label", "aria-hidden": "true", text: label }), pick.el);
  }
}
