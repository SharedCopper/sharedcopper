// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's Properties panel: one selected item's properties as eeschema's Properties panel
// lists them (KiCad's property system in the core, core-harness/src/sch_properties.h), grouped as
// KiCad groups them, and a symbol's or sheet's fields (text and visibility, and a field to add).
// It stands in for eeschema's properties dialogs (symbol, field, label, sheet), which the headless
// core leaves out. For the selection it also offers what eeschema's context menus do (Swap, Swap Pins,
// Swap Pin Labels, Swap Unit Labels, the Attributes toggles, Change / Update Symbol, grouping), and for a symbol
// pin its function (the pin's alternates). Every change is a commit through the collaboration session:
// one op group, one undo step. Text entries apply on Enter or when they lose focus; Esc puts the value back.
// The properties' controls: property-rows.ts.

import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import type { ChooseFootprint } from "../collab/footprint-chooser";
import { groupingActions, runGrouping, type GroupingState, type GroupingTool } from "../collab/groups";
import { PopupMenu } from "../collab/menu";
import type { CollabSession } from "../collab/session";
import { variantNote } from "../collab/variant-picker";
import type { CommandId } from "../keys/commands";
import { commandOn } from "../keys/controls";
import type { DesignBlockRef, EditResult, SchAttribute, SchCommandName, SchLink, SchProperties, SchSelectionActions, SchSwapKind } from "../protocol";
import { iconSvg, type IconName } from "../icons";
import { attachTooltip } from "../tooltip";
import { PropertyRows, addChooseButton, entry, labelled } from "./property-rows";
import { reveal } from "../phone-panes";

/** What the selection's actions run (the page's tools and panels). */
export interface InspectorActions {
  swap(kind: SchSwapKind): Promise<unknown>;
  toggleAttribute(name: SchAttribute): Promise<unknown>;
  /** Align the selection: to the locked item, or the outermost one. */
  align(command: SchCommandName): Promise<unknown>;
  /** Groups: what the selection allows, and what does it. */
  grouping: GroupingState & GroupingTool;
  /** eeschema's Convert to Outlines…, on an image. */
  imageToOutlines(kiid: string): void;
  /** eeschema's Table Properties…, on a table or its cells. */
  tableProperties(kiid: string): void;
  /** eeschema's Change Symbol… / Update Symbol… (the dialog on the selection). */
  changeSymbols(mode: "change" | "update"): void;
  /** eeschema's Compare Symbol with Library. */
  compareSymbol(kiid: string): void;
  /** The design variant shown ("" the default). */
  variant(): string;
  /** Choose the library symbol that this one has in the variant that is shown, or give it its own again. */
  setVariantSymbol(kiid: string, variant: string): void;
  clearVariantSymbol(kiid: string): void;
  /** Follow a link of the selected item (links.ts). */
  openLink(link: SchLink): unknown;
  openDatasheet(): unknown;
  /** eeschema's Assign Netclass…, for the selection's nets. */
  assignNetClass(): unknown;
  /** Save the selection as a design block (collab/design-block-dialogs.ts), or over @a into. */
  saveDesignBlock(into?: DesignBlockRef): void;
  placeDesignBlock(block: DesignBlockRef): void;
  /** What the plugins do with one selected symbol. */
  plugins(): { id: string; label: string; run(): void }[];
  /** A symbol's footprint, picked in the chooser. */
  chooseFootprint: ChooseFootprint;
  /** The page of a library's symbol in the symbol editor, or null: the library isn't here. */
  symbolPage(symbol: { lib: string; name: string }, kiid: string): Promise<string | null>;
  /** The chip a symbol is, if the pin planner knows it (its reference). */
  chipOf(kiid: string): Promise<string | null>;
  planPins(ref: string): void;
  /** eeschema's "allow unconstrained pin swaps" preference (this browser's). */
  allowPinSwaps(on: boolean): Promise<unknown>;
}

const SWAPS: [SchSwapKind, string, cmd?: CommandId][] = [
  ["swap", "Swap", "sch.swap"],
  ["swapPins", "Swap Pins"],
  ["swapPinLabels", "Swap Pin Labels"],
  ["swapUnitLabels", "Swap Unit Labels"],
];

// eeschema's Attributes menu, in its order and with its labels
const ATTRIBUTES: [SchAttribute, string][] = [
  ["excludeFromSim", "Exclude from Simulation"],
  ["excludeFromBOM", "Exclude from Bill of Materials"],
  ["excludeFromBoard", "Exclude from Board"],
  ["excludeFromPosFiles", "Exclude from Position Files"],
  ["dnp", "Do not populate"],
];

/** eeschema's align actions, in its menu's order: across, then up and down. */
export const ALIGN_COMMANDS: [SchCommandName & IconName, string][] = [
  ["alignLeft", "Left"],
  ["alignCenterX", "Horizontal Center"],
  ["alignRight", "Right"],
  ["alignTop", "Top"],
  ["alignCenterY", "Vertical Center"],
  ["alignBottom", "Bottom"],
];

/** One of what can be done with the selection, beyond moving and turning it. */
export interface SelectionAction {
  id: string;
  label: string;
  icon: IconName;
  cmd?: CommandId;
  run(): unknown;
}

/** What the selected item leads to. This changes nothing, so someone who only watches has it too. */
export function linkActions(a: SchSelectionActions, run: InspectorActions): SelectionAction[] {
  const links = a.links ?? [];
  const out: SelectionAction[] = links.map((link, i) => ({
    id: `link:${i}`,
    label: link.page ? `Go to ${link.label}` : links.length > 1 ? `Open ${link.label}` : "Open Link",
    icon: link.page ? "sheet" : link.file ? "download" : "newTab",
    run: () => run.openLink(link),
  }));
  if (a.datasheet) out.push({ id: "datasheet", label: "Open Datasheet", icon: "datasheet", cmd: "sch.datasheet", run: () => run.openDatasheet() });
  return out;
}

/** What the selection allows of eeschema's context menus, in the panel (as buttons) and in the menu. */
export function selectionActions(a: SchSelectionActions, kiids: string[], run: InspectorActions): SelectionAction[] {
  const out: SelectionAction[] = SWAPS.filter(([kind]) => a[kind]).map(([kind, label, cmd]) => ({ id: kind, label, icon: "swap", cmd, run: () => run.swap(kind) }));
  if (a.table) out.push({ id: "tableProperties", label: "Table Properties…", icon: "sliders", cmd: "sch.properties", run: () => run.tableProperties(a.table) });
  if (a.image) out.push({ id: "imageOutlines", label: "Convert to Outlines…", icon: "outline", run: () => run.imageToOutlines(kiids[0]) });
  if (a.commands.includes("assignNetClass")) out.push({ id: "assignNetClass", label: "Assign Net Class…", icon: "tag", run: () => run.assignNetClass() });
  out.push(...linkActions(a, run));
  const s = a.symbols > 1 ? "s" : "";
  if (a.symbols > 0) {
    out.push({ id: "changeSymbols", label: `Change Symbol${s}…`, icon: "changeSymbols", run: () => run.changeSymbols("change") });
    out.push({ id: "updateSymbols", label: `Update Symbol${s}…`, icon: "refresh", run: () => run.changeSymbols("update") });
    if (kiids.length === 1) out.push({ id: "compareSymbol", label: "Compare with Library…", icon: "compare", run: () => run.compareSymbol(kiids[0]) });
    if (a.variantSymbol) {
      const { variant, libId } = a.variantSymbol;
      out.push({ id: "setVariantSymbol", label: "Set Variant Symbol…", icon: "variants", run: () => run.setVariantSymbol(kiids[0], variant) });
      if (libId) out.push({ id: "clearVariantSymbol", label: "Clear Variant Symbol", icon: "undo", run: () => run.clearVariantSymbol(kiids[0]) });
    }
  }
  if (a.symbols === 1 && kiids.length === 1) out.push(...run.plugins().map((p) => ({ ...p, icon: "plugin" as const })));
  for (const { id, label, cmd, icon } of groupingActions(run.grouping, "sch")) out.push({ id, label, cmd, icon: icon ?? "group", run: () => runGrouping(run.grouping, id) });
  if (a.block) {
    const { block } = a;
    out.push({ id: "placeLinkedBlock", label: `Place Another “${block.name}”`, icon: "designBlock", run: () => run.placeDesignBlock(block) });
    out.push({ id: "updateLinkedBlock", label: `Update “${block.name}”…`, icon: "designBlock", run: () => run.saveDesignBlock(block) });
  }
  if (run.grouping.groups + run.grouping.loose > 0) out.push({ id: "saveDesignBlock", label: "Save as Design Block…", icon: "designBlock", run: () => run.saveDesignBlock() });
  return out;
}

export class SchematicInspector {
  /** What is shown (tests read it). */
  shown: SchProperties | null = null;
  /** What the selection's context menus offer (tests read it). */
  actions: SchSelectionActions | null = null;
  /** The selected symbol's reference, if the pin planner knows the chip. */
  private chip: string | null = null;
  private kiid = "";
  private selection: string[] = [];
  private readonly menu: PopupMenu;
  private readonly props: PropertyRows;
  private readonly editorLink = Object.assign(document.createElement("a"), { className: "sym-open", target: "_blank", rel: "noopener", textContent: "Open in Symbol Editor", hidden: true });

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    menuHost: HTMLElement,
    private readonly status: (text: string) => void,
    private readonly run: InspectorActions | null = null,
  ) {
    this.menu = new PopupMenu(menuHost);
    this.props = new PropertyRows(this.menu, (name, value) => this.setProperty(name, value));
    this.host.hidden = true;
  }

  /** The selection changed: its actions, and the properties of the one item selected. */
  async select(selection: string[]) {
    this.selection = selection;
    const actions = selection.length && this.run ? await this.core.request("sharedcopper.schselect.v1.Actions", {}) : null;
    const chip = actions?.ok && actions.symbols === 1 && selection.length === 1 ? await this.run!.chipOf(selection[0]) : null;
    if (this.selection !== selection) return;
    this.actions = actions?.ok ? actions : null;
    this.chip = chip;
    await this.show(selection.length === 1 ? selection[0] : "");
  }

  /** Show the item (a KIID; "" or several items: no properties). */
  async show(kiid: string) {
    this.kiid = kiid;
    if (!kiid) {
      this.shown = null;
      this.render();
      return;
    }
    const p = await this.core.request("sharedcopper.schprops.v1.Get", { kiid });
    if (this.kiid !== kiid) return;
    this.shown = p.ok ? p : null;
    this.render();
    void this.linkEditor(this.shown);
  }

  /** The link to the symbol @a p in its library's editor. */
  private async linkEditor(p: SchProperties | null) {
    const href = p?.symbol && this.run ? await this.run.symbolPage(p.symbol, p.kiid).catch(() => null) : null;
    if (this.shown !== p) return;
    this.editorLink.hidden = !href;
    if (href) this.editorLink.href = href;
  }

  /** eeschema's Edit Library Symbol (Ctrl+Shift+E): the symbol shown in its library, in a new tab. */
  openInLibrary() {
    if (this.shown?.symbol && !this.editorLink.hidden) this.editorLink.click();
    else this.status(this.shown?.symbol ? "This symbol's library isn't one of the libraries in use here" : "Select one symbol to open it in the Symbol Editor");
  }

  /** The item changed (an edit, someone else's ops): read it again. */
  refresh() {
    return this.selection.length ? this.select(this.selection) : this.kiid ? this.show(this.kiid) : Promise.resolve();
  }

  /** A pin's alternate function (the pin's context menu's Pin Function). */
  setPinFunction(kiid: string, alt: string) {
    return this.apply(() => this.core.request("sharedcopper.schedit.v1.SetPinAlt", { kiid, alt }));
  }

  /** Set a property by KiCad's name (the panel's own path; tests use it too). */
  setProperty(name: string, value: string | number | boolean) {
    const kiid = this.shown?.kiid;
    if (!kiid) return Promise.resolve(null);
    return this.apply(() => this.core.request("sharedcopper.schedit.v1.SetProps", { kiid, values: { [name]: value } }));
  }

  /** Edit a field of the one symbol (or sheet, or label) selected: its entry, once it is shown. */
  async editField(name: string, selection: string[]) {
    await this.select(selection);
    const i = this.shown?.fields?.findIndex((f) => f.name === name) ?? -1;
    const input = this.host.querySelectorAll<HTMLInputElement>(".props-field input")[i];
    if (!input) {
      this.status(`Select one symbol to edit its ${name.toLowerCase()}.`);
      return;
    }
    reveal(input);
    input.focus();
    input.select();
  }

  setField(name: string, change: { text?: string; visible?: boolean }) {
    const kiid = this.shown?.kiid;
    if (!kiid) return Promise.resolve(null);
    return this.apply(() => this.core.request("sharedcopper.schedit.v1.SetField", { kiid, field: { name, ...change } }));
  }

  private async apply(fn: () => Promise<EditResult>) {
    const r = await this.session.edit(fn);
    if (!r.ok) this.status(r.error ? `Change not applied: ${r.error}` : "Change not applied");
    await this.refresh();
    return r;
  }

  /** The selection's context-menu actions: the swaps it allows, the Attributes toggles (checked when
   *  every item has the flag), Change / Update Symbol. */
  private actionRows(a: SchSelectionActions): HTMLElement[] {
    const out: HTMLElement[] = [];
    const run = this.run!;
    const buttons = document.createElement("div");
    buttons.className = "props-actions";
    for (const { id, label, cmd, run: act } of selectionActions(a, this.selection, run)) {
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: label });
      b.dataset.action = id;
      if (cmd) commandOn(b, cmd);
      b.addEventListener("click", () => void act());
      buttons.append(b);
    }
    if (this.chip) {
      const ref = this.chip;
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: "Plan Pins…" });
      b.dataset.action = "planPins";
      b.addEventListener("click", () => run.planPins(ref));
      buttons.append(b);
    }
    // (one item: its properties have the same switches, as eeschema's Properties panel)
    const attrs = this.selection.length > 1 ? ATTRIBUTES.filter(([name]) => name in a.attributes) : [];
    const aligns = a.commands.includes("alignLeft");
    if (!buttons.childElementCount && !attrs.length && !aligns) return out;
    out.push(Object.assign(document.createElement("div"), { className: "props-group", textContent: "Selection" }));
    if (aligns) out.push(this.alignRow());
    if (buttons.childElementCount) out.push(buttons);
    // Pins selected: eeschema's preference that offers Swap Pins (this browser's, off as KiCad's default)
    if (a.swapPinLabels) {
      const pref = new Switch("Allow unconstrained pin swaps", a.swapPins, (on) => void run.allowPinSwaps(on));
      pref.el.dataset.pref = "allowPinSwaps";
      const row = document.createElement("div");
      row.className = "props-row props-switch";
      row.append(pref.el, Object.assign(document.createElement("span"), { className: "dlg-note", textContent: "May cause invalid design changes; use with caution." }));
      out.push(row);
    }
    for (const [name, label] of attrs) {
      const sw = new Switch(label, !!a.attributes[name], () => void run.toggleAttribute(name));
      sw.el.dataset.attribute = name;
      const row = document.createElement("div");
      row.className = "props-row props-switch";
      row.append(sw.el);
      out.push(row);
    }
    return out;
  }

  private alignRow() {
    const row = document.createElement("div");
    row.className = "props-align";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Align");
    for (const [command, to] of ALIGN_COMMANDS) {
      const label = `Align to ${to}`;
      const b = Object.assign(document.createElement("button"), { type: "button", innerHTML: iconSvg(command) });
      b.dataset.action = command;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", () => void this.run!.align(command));
      b.classList.toggle("group-start", command === "alignTop");
      row.append(b);
      attachTooltip(b, label, row, "above");
    }
    return row;
  }

  /** A symbol pin's function: its own name or one of its alternates (ALT_PIN_FUNCTION_MENU's list). */
  private pinRows(pin: NonNullable<SchProperties["pin"]>): HTMLElement[] {
    if (pin.functions.length < 2) return [];
    const group = Object.assign(document.createElement("div"), { className: "props-group", textContent: `Pin ${pin.number}` });
    const current = pin.alt || pin.functions[0];
    const choose = (fn: string) => void this.setPinFunction(pin.kiid, fn === pin.functions[0] ? "" : fn);
    if (pin.functions.length <= 5) {
      const seg = new Segmented<string>("Pin function", pin.functions.map((f) => [f, f]), current, choose);
      seg.el.classList.add("compact", "wrap");
      return [group, labelled("Pin Function", seg.el)];
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "props-menu-btn";
    b.textContent = current;
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `Pin function: ${current}`);
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Pin function",
        items: pin.functions.map((f) => ({ id: f, label: f })),
        onChoose: choose,
      });
    });
    return [group, labelled("Pin Function", b)];
  }

  private render() {
    const p = this.shown;
    const actions = this.actions && this.run ? this.actionRows(this.actions) : [];
    this.host.hidden = !p && !actions.length;
    if (!p) {
      this.host.replaceChildren(...actions);
      return;
    }
    const out: HTMLElement[] = [];
    const head = Object.assign(document.createElement("div"), { className: "props-title", textContent: p.description });
    const variant = p.symbol && this.run ? this.run.variant() : "";
    if (variant) head.append(Object.assign(document.createElement("p"), { className: "dlg-note variant-note", textContent: variantNote(variant) }));
    out.push(head, ...(p.symbol ? [this.editorLink] : []), ...actions);
    if (p.pin) out.push(...this.pinRows(p.pin));
    out.push(...this.props.rows(p.properties));
    if (p.fields) {
      out.push(Object.assign(document.createElement("div"), { className: "props-group", textContent: "Fields" }));
      for (const f of p.fields) out.push(this.fieldRow(f));
      out.push(this.addFieldRow());
    }
    this.host.replaceChildren(...out);
  }

  private fieldRow(f: NonNullable<SchProperties["fields"]>[number]) {
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const { box, input } = entry(f.text, (text) => this.setField(f.name, { text }));
    const { symbol } = this.shown!;
    if (symbol && f.mandatory && f.name === "Footprint" && this.run) addChooseButton(box, () => void this.chooseFootprint(f.text, symbol));
    const label = Object.assign(document.createElement("label"), { className: "props-label", textContent: f.name });
    label.htmlFor = input.id;
    const shown = new Switch("Show", f.visible, (on) => void this.setField(f.name, { visible: on }));
    shown.el.classList.add("props-shown");
    shown.el.setAttribute("aria-label", `Show ${f.name}`);
    row.append(label, box, shown.el);
    return row;
  }

  private async chooseFootprint(value: string, symbol: NonNullable<SchProperties["symbol"]>) {
    const { kiid } = this.shown!;
    try {
      const text = await this.run!.chooseFootprint(value, symbol);
      // (Someone else's edit can have changed what is shown meanwhile, not which symbol this is for)
      if (text && text !== value) await this.apply(() => this.core.request("sharedcopper.schedit.v1.SetField", { kiid, field: { name: "Footprint", text } }));
    } catch (e) {
      this.status(e instanceof Error ? e.message : String(e));
    }
  }

  private addFieldRow() {
    const row = document.createElement("div");
    row.className = "props-row props-add";
    const name = entry("", async () => undefined);
    name.input.placeholder = "Name";
    name.input.setAttribute("aria-label", "New field name");
    const value = entry("", async () => undefined);
    value.input.placeholder = "Value";
    value.input.setAttribute("aria-label", "New field value");
    const add = Object.assign(document.createElement("button"), { type: "button", textContent: "Add Field" });
    add.addEventListener("click", () => {
      const n = name.input.value.trim();
      if (!n) {
        name.input.setAttribute("aria-invalid", "true");
        name.input.focus();
        return;
      }
      void this.setField(n, { text: value.input.value, visible: true });
    });
    row.append(name.box, value.box, add);
    return row;
  }
}
