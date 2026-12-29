// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The drawing sheet editor's properties (KiCad's PL_ITEM_PROPERTIES and PL_PAGE_PROPERTIES): the selected items', what
// they have in common when there are several; the margins and defaults when nothing is selected. The page follows what is
// typed, and Enter or leaving the field makes it one edit.

import { Entry, Segmented, Switch, type EntryKind } from "../collab/controls";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { NetColorDialog } from "../collab/net-color-dialog";
import { iconSvg, type IconName } from "../icons";
import { h } from "../pages/ui";
import { SHEET_SETUP, type SheetChoices, type SheetCorner, type SheetDrawnItem, type SheetItemPatch, type SheetItemState, type SheetPatches, type SheetSetup } from "../protocol";
import { attachTooltip } from "../tooltip";
import { CORNERS, placeOf, pointAt, round, type Box } from "./geometry";

export interface SheetPanelDeps {
  host: HTMLElement;
  choices: SheetChoices;
  editable(): boolean;
  /** The page inside its margins. */
  frame(): Box;
  preview(set: SheetPatches): void;
  /** What was typed isn't wanted: the page as it is. */
  dropPreview(): void;
  /** Why it's refused, or null. */
  commit(set: SheetPatches): Promise<string | null>;
  rotate(): void;
  duplicate(): void;
  remove(): void;
}

const NM = 1e6;
const MIXED = "Mixed";

const VARIABLES: Record<string, string> = {
  "#": "Page number",
  "##": "Number of pages",
  TITLE: "Title",
  ISSUE_DATE: "Date",
  CURRENT_DATE: "Today's date",
  REVISION: "Revision",
  COMPANY: "Company",
  FILENAME: "File name",
  FILEPATH: "File path",
  PROJECTNAME: "Project name",
  SHEETNAME: "Sheet name",
  SHEETPATH: "Sheet path",
  PAPER: "Paper size",
  LAYER: "Layer",
  KICAD_VERSION: "KiCad version",
  VARIANT: "Variant",
  VARIANT_DESC: "Variant description",
};

const NOUN: Record<SheetItemState["type"], string> = { line: "Line", rect: "Rectangle", text: "Text", polygon: "Shape", bitmap: "Image" };

type Get<T> = (item: SheetDrawnItem) => T;
type Patch<T> = (value: T, item: SheetDrawnItem) => SheetItemPatch;

export class SheetPanel {
  private items: SheetDrawnItem[] = [];
  private setup!: SheetSetup;
  private key = "";
  private fields: (() => void)[] = [];
  /** The field typed in, whose text isn't an edit yet. */
  private typed: { commit(): Promise<void>; drop(): void } | null = null;
  private readonly menu = new PopupMenu(document.body);
  private colors: NetColorDialog | null = null;
  private text: HTMLTextAreaElement | null = null;

  constructor(private readonly d: SheetPanelDeps) {}

  show(items: SheetDrawnItem[], setup: SheetSetup) {
    this.setup = setup;
    const key = JSON.stringify([items.map((i) => [i.kiid, i.state.type]), this.d.editable()]);
    if (key !== this.key) {
      void this.typed?.commit();
      this.typed = null;
      this.key = key;
      this.items = items;
      this.fields = [];
      this.text = null;
      this.d.host.replaceChildren(...(items.length ? this.itemFields() : this.setupFields()));
    }
    this.items = items;
    for (const sync of this.fields) sync();
  }

  /** The item's text, to type over. */
  editText() {
    this.text?.focus();
    this.text?.select();
  }

  /** The keyboard is in a field here, whose text is what the drawing sheet has. */
  idle(target: EventTarget | null) {
    return !this.typed && this.d.host.contains(target as Node);
  }

  /** The first control, for the keyboard. */
  focus() {
    (this.text ?? this.d.host.querySelector<HTMLElement>("input, textarea, .segmented button"))?.focus();
  }

  // ---- The parts

  private group(title: string, ...children: (HTMLElement | null)[]) {
    const there = children.filter((c) => c !== null);
    return there.length ? h("fieldset", { className: "sheet-group" }, h("legend", { text: title }), ...there) : null;
  }

  private hint(text: string) {
    return h("p", { className: "sheet-hint", text });
  }

  private pair(...children: (HTMLElement | null)[]) {
    const there = children.filter((c) => c !== null);
    return there.length ? h("div", { className: "sheet-pair" }, ...there) : null;
  }

  private has(key: keyof SheetItemState) {
    return this.items.every((i) => i.state[key] !== undefined);
  }

  /** What they all have, or undefined. */
  private common<T>(get: Get<T>): T | undefined {
    const [first, ...rest] = this.items.map(get);
    return rest.every((v) => v === first) ? first : undefined;
  }

  private patches<T>(value: T, patch: Patch<T>): SheetPatches {
    return Object.fromEntries(this.items.map((i) => [i.kiid, patch(value, i)]));
  }

  private async commit(set: SheetPatches, invalid?: HTMLElement) {
    const error = await this.d.commit(set);
    this.note(error ?? "");
    if (error) invalid?.setAttribute("aria-invalid", "true");
    return !error;
  }

  private note(text: string) {
    let el = this.d.host.querySelector<HTMLElement>(".sheet-problem");
    if (!el && text) this.d.host.querySelector("h3")?.after((el = h("p", { className: "sheet-problem", role: "alert" })));
    if (el) el.textContent = text;
    if (el) el.hidden = !text;
  }

  /** A text field's life: the page follows it, Enter or leaving it is the edit, and Escape gives it up. */
  private typing(input: HTMLInputElement | HTMLTextAreaElement, set: () => SheetPatches | null, sync: () => void) {
    const mine = {
      commit: async () => {
        if (this.typed !== mine) return;
        this.typed = null;
        const patches = set();
        if (!patches) {
          this.d.dropPreview();
          return sync();
        }
        if (!(await this.commit(patches, input))) this.d.dropPreview();
      },
      drop: () => {
        this.typed = null;
        input.removeAttribute("aria-invalid");
        this.note("");
        this.d.dropPreview();
        sync();
      },
    };
    input.addEventListener("input", () => {
      this.typed = mine;
      const patches = set();
      if (patches) this.d.preview(patches);
    });
    input.addEventListener("blur", () => void mine.commit());
    input.addEventListener("keydown", (ev) => {
      const e = ev as KeyboardEvent;
      // (The page's keys aren't the field's)
      if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        mine.drop();
        input.blur();
      } else if (e.key === "Enter" && (input instanceof HTMLInputElement || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void mine.commit();
        if (input instanceof HTMLTextAreaElement) input.blur();
        else input.select();
      }
    });
    this.fields.push(() => this.typed !== mine && sync());
  }

  private number(label: string, kind: EntryKind, get: () => number | undefined, set: (v: number) => SheetPatches, control: string, matters?: () => boolean) {
    const e = new Entry(label, kind, 0);
    const { input } = e;
    input.dataset.control = control;
    e.disabled = !this.d.editable();
    if (matters) this.fields.push(() => (e.disabled = !this.d.editable() || !matters()));
    const f = kind === "length" ? NM : 1;
    const value = () => {
      if (!input.value.trim()) return null;
      const v = e.value();
      return v === null ? null : set(kind === "length" ? round(v / f) : v);
    };
    this.typing(input, value, () => {
      const v = get();
      if (v === undefined) {
        input.value = "";
        input.placeholder = MIXED;
      } else e.setValue(v * f);
    });
    // Up and down: by 1, with Shift by 10, with Alt by 0.1
    input.addEventListener("keydown", (ev) => {
      const by = ev.key === "ArrowUp" ? 1 : ev.key === "ArrowDown" ? -1 : 0;
      const v = by && input.value.trim() ? e.value() : null;
      if (v === null || !by) return;
      ev.preventDefault();
      e.setValue(v + by * f * (ev.shiftKey ? 10 : ev.altKey && kind !== "count" ? 0.1 : 1));
      input.dispatchEvent(new Event("input"));
    });
    return e.el;
  }

  private itemNumber(label: string, kind: EntryKind, key: keyof SheetItemState, matters?: () => boolean) {
    if (!this.has(key)) return null;
    return this.number(label, kind, () => this.common((i) => i.state[key] as number), (v) => this.patches(v, () => ({ [key]: v })), key, matters);
  }

  /** @a set: a click is the edit. */
  private choice<T extends string>(label: string, options: [T, string][], get: () => T | undefined, set: (v: T) => SheetPatches, control: string, shown = true) {
    const pick = new Segmented<T | "">(label, options, "", (v) => v && void this.commit(set(v)).then((ok) => !ok && sync()));
    pick.el.dataset.control = control;
    pick.el.inert = !this.d.editable();
    const sync = () => pick.set(get() ?? "");
    this.fields.push(sync);
    if (!shown) return pick.el;
    return h("div", { className: "sheet-choice" }, h("span", { className: "sheet-label", "aria-hidden": "true", text: label }), pick.el);
  }

  private itemChoice<T extends string>(label: string, options: [T, string][], key: keyof SheetItemState, shown = true) {
    if (!this.has(key)) return null;
    return this.choice(label, options, () => this.common((i) => i.state[key] as T), (v) => this.patches(v, () => ({ [key]: v })), key, shown);
  }

  private toggle(label: string, key: "bold" | "italic") {
    if (!this.has(key)) return null;
    const s = new Switch(label, false, (on) => void this.commit(this.patches(on, () => ({ [key]: on }))));
    s.el.dataset.control = key;
    s.el.disabled = !this.d.editable();
    this.fields.push(() => s.set(this.common((i) => i.state[key]) ?? false));
    return s.el;
  }

  private point(title: string, which: "start" | "end") {
    if (!this.has(which)) return null;
    const axis = (a: "x" | "y") =>
      this.number(a.toUpperCase(), "length", () => this.common((i) => i.state[which]![a]), (v) => this.patches(v, () => ({ [which]: { [a]: v } })), `${which}.${a}`);
    // (Measured from another corner, it stays where it is)
    const corner = this.choice(
      "Measured from",
      CORNERS,
      () => this.common((i) => i.state[which]!.corner),
      (c: SheetCorner) => this.patches(c, (_, i) => ({ [which]: pointAt(placeOf(i.state[which]!, this.d.frame()), c, this.d.frame()) })),
      `${which}.corner`,
    );
    corner.classList.add("sheet-corners");
    return this.group(title, this.pair(axis("x"), axis("y")), corner);
  }

  private menuButton(label: string, control: string, items: () => MenuItem[], choose: (id: string) => void) {
    const b = h("button", { type: "button", className: "props-menu-btn", "aria-haspopup": "menu" });
    b.dataset.control = control;
    b.disabled = !this.d.editable();
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items: items(), returnFocus: b, onChoose: choose });
    });
    return b;
  }

  // ---- The items'

  private itemFields(): HTMLElement[] {
    const types = new Set(this.items.map((i) => i.state.type));
    const n = this.items.length;
    const title = n > 1 ? `${n} ${types.size === 1 ? `${NOUN[this.items[0].state.type].toLowerCase()}s` : "items"}` : NOUN[this.items[0].state.type];
    const step = this.has("labelStep");
    const text = types.size === 1 && types.has("text");
    // (A step means something from the second one on, also while the count is typed: Tab goes there)
    const repeat = this.itemNumber("Count", "count", "repeat");
    const count = repeat?.querySelector("input");
    const repeats = () => this.items.some((i) => (i.state.repeat ?? 1) > 1) || Number(count?.value) > 1;
    count?.addEventListener("input", () => this.fields.forEach((sync) => sync()));
    const parts = [
      this.itemHead(title),
      text ? this.textFields() : null,
      this.point(this.has("end") ? "Start" : types.has("bitmap") && types.size === 1 ? "Center" : "Position", "start"),
      this.point("End", "end"),
      this.group("Size", ...this.imageSize()),
      this.group(
        "Style",
        text ? null : this.pair(this.itemNumber("Line width", "length", "lineWidth"), this.itemNumber("Rotation", "angle", "rotation")),
        !text && this.has("lineWidth") ? this.hint("A line width of 0 is the drawing sheet's default.") : null,
      ),
      this.group("Show on", this.itemChoice("Show on", [["all", "All pages"], ["first", "First page"], ["later", "Other pages"]], "page", false)),
      this.group(
        "Repeat",
        this.pair(repeat, step ? this.itemNumber("Increment by", "count", "labelStep", repeats) : null),
        this.pair(this.itemNumber("Step X", "length", "stepX", repeats), this.itemNumber("Step Y", "length", "stepY", repeats)),
      ),
      this.group("Comment", this.comment()),
    ];
    return parts.filter((p) => p !== null);
  }

  private itemHead(title: string) {
    const head = h("div", { className: "sheet-panel-head" }, h("h3", { className: "props-title", text: title }));
    const icon = (name: IconName, label: string, run: () => void) => {
      const b = h("button", { type: "button", className: "icon-btn", "aria-label": label, onclick: run });
      b.innerHTML = iconSvg(name);
      head.append(b);
      attachTooltip(b, label, head);
    };
    if (this.d.editable()) {
      if (this.has("rotation")) icon("rotateCcw", "Rotate 90°", () => this.d.rotate());
      icon("duplicate", "Duplicate", () => this.d.duplicate());
      icon("trash", "Delete", () => this.d.remove());
    }
    return head;
  }

  private textFields() {
    const { choices } = this.d;
    const text = (this.text = h("textarea", { rows: "3", spellcheck: "false", "aria-label": "Text" }));
    text.dataset.control = "text";
    text.disabled = !this.d.editable();
    this.typing(
      text,
      () => this.patches(text.value, () => ({ text: text.value })),
      () => {
        const v = this.common((i) => i.state.text!);
        text.value = v ?? "";
        text.placeholder = v === undefined ? MIXED : "";
      },
    );
    const variable = this.menuButton(
      "Insert variable",
      "variable",
      () => {
        const comment = /^COMMENT(\d)$/;
        const items = choices.vars.map((v) => ({ id: v, label: VARIABLES[v] ?? (comment.test(v) ? `Comment ${comment.exec(v)![1]}` : v), key: `\${${v}}`, accel: "" }));
        return [...items.filter((i) => !comment.test(i.id)), { id: "comments", label: "Comments", submenu: items.filter((i) => comment.test(i.id)) }];
      },
      (v) => {
        text.focus();
        text.setRangeText(`\${${v}}`, text.selectionStart, text.selectionEnd, "end");
        text.dispatchEvent(new Event("input"));
      },
    );
    variable.textContent = "Insert variable";
    const [kicad] = choices.fonts;
    const font = this.menuButton(
      "Font",
      "font",
      () => choices.fonts.map((f) => ({ id: f, label: f, accel: "", icon: this.common((i) => i.state.font || kicad) === f ? ("check" as const) : undefined })),
      (f) => void this.commit(this.patches(f, () => ({ font: f === kicad ? "" : f }))),
    );
    this.fields.push(() => {
      font.textContent = this.common((i) => i.state.font || kicad) ?? MIXED;
      font.setAttribute("aria-label", `Font: ${font.textContent}`);
    });
    const color = h("button", { type: "button", className: "sheet-color", "aria-haspopup": "dialog" });
    color.dataset.control = "color";
    color.disabled = !this.d.editable();
    const chip = h("span", { className: "sheet-color-chip", "aria-hidden": "true" });
    const says = h("span");
    color.append(chip, says);
    color.addEventListener("click", () => {
      this.colors ??= new NetColorDialog({ id: "sheet-text-color", clearable: true, clear: "Default Color" });
      const now = this.common((i) => i.state.color!);
      this.colors.open("Text Color", now || undefined, (c) => this.d.commit(this.patches(c, () => ({ color: c ?? "" }))));
    });
    this.fields.push(() => {
      const c = this.common((i) => i.state.color!);
      chip.style.background = c || "";
      says.textContent = c === undefined ? MIXED : c ? c : "Default color…";
      color.setAttribute("aria-label", `Text color: ${says.textContent}`);
    });
    return h(
      "div",
      { className: "sheet-text-fields" },
      h("div", { className: "sheet-group" }, text, variable),
      this.group(
        "Font",
        font,
        this.pair(this.itemNumber("Width", "length", "width"), this.itemNumber("Height", "length", "height")),
        this.pair(this.itemNumber("Thickness", "length", "lineWidth")),
        this.hint("0 is the drawing sheet's default."),
        h("div", { className: "sheet-switches" }, this.toggle("Bold", "bold"), this.toggle("Italic", "italic")),
        this.itemChoice("Horizontal alignment", [["left", "Left"], ["center", "Center"], ["right", "Right"]], "h", false),
        this.itemChoice("Vertical alignment", [["top", "Top"], ["center", "Middle"], ["bottom", "Bottom"]], "v", false),
        this.pair(this.itemNumber("Rotation", "angle", "rotation")),
        color,
      ),
      this.group("Shrink to fit", this.pair(this.itemNumber("Maximum width", "length", "maxWidth"), this.itemNumber("Maximum height", "length", "maxHeight")), this.hint("0 is no limit.")),
    );
  }

  /** An image's, which its scale follows. */
  private imageSize() {
    if (!this.has("scale")) return [];
    const side = (label: string, key: "width" | "height") => {
      const natural = (i: SheetDrawnItem) => (i.image![key] / i.image!.ppi) * 25.4;
      return this.number(label, "length", () => this.common((i) => round(natural(i) * i.state.scale!)), (v) => this.patches(v, (_, i) => ({ scale: Math.max(0.01, +(v / natural(i)).toFixed(6)) })), `image.${key}`);
    };
    return [this.pair(side("Width", "width"), side("Height", "height"))];
  }

  private comment() {
    const input = h("input", { type: "text", autocomplete: "off", "aria-label": "Comment" });
    input.dataset.control = "comment";
    input.disabled = !this.d.editable();
    this.typing(
      input,
      () => this.patches(input.value, () => ({ comment: input.value })),
      () => {
        const v = this.common((i) => i.state.comment);
        input.value = v ?? "";
        input.placeholder = v === undefined ? MIXED : "Not drawn on the page";
      },
    );
    return input;
  }

  // ---- The sheet's

  private setupFields(): HTMLElement[] {
    const field = (label: string, key: keyof SheetSetup) => this.number(label, "length", () => this.setup[key], (v) => ({ [SHEET_SETUP]: { [key]: v } }), `setup.${key}`);
    const reset = h("button", { type: "button", text: "Reset to KiCad's defaults", onclick: () => void this.commit({ [SHEET_SETUP]: this.d.choices.defaults }) });
    reset.dataset.control = "reset";
    this.fields.push(() => (reset.hidden = !this.d.editable() || JSON.stringify(this.setup) === JSON.stringify(this.d.choices.defaults)));
    return [
      h("div", { className: "sheet-panel-head" }, h("h3", { className: "props-title", text: "Drawing sheet" })),
      this.group("Margins", this.pair(field("Left", "left"), field("Right", "right")), this.pair(field("Top", "top"), field("Bottom", "bottom")))!,
      this.group("Defaults for new items", this.pair(field("Line width", "lineWidth"), field("Text thickness", "textThickness")), this.pair(field("Text width", "textWidth"), field("Text height", "textHeight")))!,
      reset,
    ];
  }
}
