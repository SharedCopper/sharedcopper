// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin's views (view.ts) with the app's own controls. The plugin sends the whole panel each time; what is there
// already is kept and brought up to date, so that a field keeps its focus and what is being typed in it.

import type { BarView, ButtonView, CellView, ChoiceView, ColumnsView, EntryView, GroupView, NumberView, PagesView, PanelInput, PointAt, ProgressView, ResultsView, Shown, SplitView, SwitchView, TableView, TextView, View } from "../../../plugins/api/src/views";
import { Segmented, Switch, unitSpan } from "../collab/controls";
import { MenuPick } from "../collab/menu-pick";
import type { MenuItem, PopupMenu } from "../collab/menu";
import { icon } from "../icons";
import { h } from "../pages/ui";
import { Chart } from "./chart";
import type { Curves } from "./curves";
import { Drawing } from "./drawing";
import { Listed } from "./listed";
import { Plot } from "./plot";
import { parseQuantity, show, significant } from "./quantity";
import { Slide } from "./slide";
import { Tip } from "./tip";

/** What a view needs of the panel that it is in. */
export interface Room {
  menu: PopupMenu;
  /** Tell the plugin what a person did; gives the number of it. */
  input(id: string, kind: PanelInput["kind"], value?: PanelInput["value"], at?: PointAt): number;
  /** The last input that the plugin has taken in, and the last there was. */
  seen: number;
  last: number;
  /** The unit that a number is shown in, where a person picked one. */
  units: Map<string, string>;
  unitPicked(): void;
  /** The numbers that the plugin gave. */
  curves: Curves;
}

/** A view on the page. */
export interface Drawn<V> {
  readonly el: HTMLElement;
  update(v: V): void;
  /** It is off the page for good. */
  gone?(): void;
}

let ids = 0;
const uid = () => `plugin-field-${++ids}`;
const setText = (el: Element, text: string) => {
  if (el.textContent !== text) el.textContent = text;
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const described = (el: HTMLElement, ...by: (string | undefined)[]) => {
  const ids = by.filter(Boolean).join(" ");
  if (ids) el.setAttribute("aria-describedby", ids);
  else el.removeAttribute("aria-describedby");
};

/** Views, one under the other. */
export class Items {
  readonly el: HTMLElement;
  private readonly room: Room;
  private drawn = new Map<string, Drawn<View>>();

  constructor(room: Room, className: string) {
    this.room = room;
    this.el = h("div", { className });
  }

  update(items: View[]) {
    const before = this.drawn;
    this.drawn = new Map();
    let at = this.el.firstElementChild;
    items.forEach((v, i) => {
      // (One without an id is known by its place)
      const key = `${v.type} ${"id" in v && v.id !== undefined ? `#${v.id}` : i}`;
      const d = before.get(key) ?? make(v, this.room);
      before.delete(key);
      this.drawn.set(key, d);
      d.update(v);
      // (One that moves in the document loses its focus: only what isn't in its place does)
      if (d.el === at) at = at.nextElementSibling;
      else this.el.insertBefore(d.el, at);
    });
    for (const d of before.values()) {
      d.el.remove();
      d.gone?.();
    }
  }

  gone() {
    for (const d of this.drawn.values()) d.gone?.();
  }
}

function make(v: View, room: Room): Drawn<View> {
  const kinds: { [T in View["type"]]: () => Drawn<Extract<View, { type: T }>> } = {
    text: () => new Text(),
    group: () => new Group(room),
    columns: () => new Columns(room),
    pages: () => new Pages(room),
    number: () => new NumberField(room),
    slider: () => new Slide(room),
    entry: () => new TextField(room, (v as EntryView).lines),
    choice: () => new Choice(room),
    switch: () => new Toggle(room),
    button: () => new Button(room),
    results: () => new Results(room),
    table: () => new Table(room),
    plot: () => new Plot(),
    chart: () => new Chart(room),
    list: () => new Listed(room),
    split: () => new Split(room),
    bar: () => new Bar(room),
    progress: () => new Progress(),
    drawing: () => new Drawing(room),
  };
  return kinds[v.type]() as Drawn<View>;
}

class Text implements Drawn<TextView> {
  readonly el = h("p", { className: "pv-text" });
  update(v: TextView) {
    this.el.dataset.tone = v.tone ?? "";
    this.el.classList.toggle("is-code", !!v.code);
    setText(this.el, v.text);
  }
}

class Group implements Drawn<GroupView> {
  readonly el = h("section", { className: "pv-group" });
  private readonly title = h("h4", { id: uid() });
  private readonly items: Items;
  constructor(room: Room) {
    this.items = new Items(room, "pv-stack");
    this.el.append(this.title, this.items.el);
    this.el.setAttribute("aria-labelledby", this.title.id);
  }
  update(v: GroupView) {
    setText(this.title, v.title ?? "");
    this.title.hidden = !v.title;
    this.items.update(v.items);
  }
  gone() {
    this.items.gone();
  }
}

class Split implements Drawn<SplitView> {
  readonly el = h("div", { className: "pv-split" });
  private readonly side: Items;
  private readonly items: Items;
  constructor(room: Room) {
    this.side = new Items(room, "pv-stack pv-side");
    this.items = new Items(room, "pv-stack pv-main");
    this.el.append(this.side.el, this.items.el);
  }
  update(v: SplitView) {
    this.side.update(v.side);
    this.items.update(v.items);
  }
  gone() {
    this.side.gone();
    this.items.gone();
  }
}

class Bar implements Drawn<BarView> {
  readonly el: HTMLElement;
  private readonly items: Items;
  constructor(room: Room) {
    this.items = new Items(room, "pv-bar");
    this.el = this.items.el;
  }
  update(v: BarView) {
    this.items.update(v.items);
  }
  gone() {
    this.items.gone();
  }
}

class Progress implements Drawn<ProgressView> {
  private readonly bar = h("i");
  readonly el = h("div", { className: "pv-progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" }, this.bar);
  update({ label, value }: ProgressView) {
    this.el.setAttribute("aria-label", label);
    this.el.classList.toggle("is-unknown", value === null);
    const at = Math.min(100, Math.max(0, (value ?? 0) * 100));
    if (value === null) this.el.removeAttribute("aria-valuenow");
    else this.el.setAttribute("aria-valuenow", at.toFixed(0));
    this.bar.style.width = value === null ? "" : `${at.toFixed(1)}%`;
  }
}

class Columns implements Drawn<ColumnsView> {
  readonly el: HTMLElement;
  private readonly items: Items;
  constructor(room: Room) {
    this.items = new Items(room, "pv-columns");
    this.el = this.items.el;
  }
  update(v: ColumnsView) {
    this.items.update(v.items);
  }
  gone() {
    this.items.gone();
  }
}

/** A list of pages at the side, and the page; without the room for a list, a button that opens it. */
class Pages implements Drawn<PagesView> {
  readonly el = h("div", { className: "pv-pages" });
  private readonly nav = h("nav", { className: "pv-nav" });
  private readonly pick = h("button", { type: "button", className: "props-menu-btn pv-nav-menu", "aria-haspopup": "menu" });
  private readonly items: Items;
  private v: PagesView | null = null;

  constructor(private readonly room: Room) {
    this.items = new Items(room, "pv-stack pv-page");
    this.el.append(this.pick, this.nav, this.items.el);
    this.nav.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("button");
      if (b) this.go(b.dataset.page!);
    });
    this.nav.addEventListener("keydown", (e) => {
      const all = [...this.nav.querySelectorAll("button")];
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      all[(to + all.length) % all.length].focus();
    });
    this.pick.addEventListener("click", () => {
      const v = this.v!;
      const r = this.pick.getBoundingClientRect();
      room.menu.open({
        at: { x: r.left, y: r.bottom + 2 },
        label: v.label,
        items: v.groups.flatMap<MenuItem>((g, i) => [...(i ? ["separator" as const] : []), ...g.pages.map((p) => ({ id: p.value, label: p.label, checked: p.value === v.value }))]),
        returnFocus: this.pick,
        onChoose: (id) => this.go(id),
      });
    });
  }

  private go(page: string) {
    if (page === this.v!.value) return;
    this.mark(page);
    this.room.input(this.v!.id, "change", page);
  }

  private mark(page: string) {
    for (const b of this.nav.querySelectorAll<HTMLElement>("button")) {
      if (b.dataset.page === page) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    }
    const label = this.v!.groups.flatMap((g) => g.pages).find((p) => p.value === page)?.label ?? "";
    setText(this.pick, label);
    this.pick.setAttribute("aria-label", `${this.v!.label}: ${label}`);
  }

  update(v: PagesView) {
    const was = this.v;
    this.v = v;
    if (!was || !same(was.groups, v.groups)) {
      this.nav.setAttribute("aria-label", v.label);
      this.nav.replaceChildren(
        ...v.groups.map((g) =>
          h("div", { className: "pv-nav-group", role: "group", "aria-label": g.label }, g.label ? h("div", { className: "pv-nav-title", text: g.label }) : null, ...g.pages.map((p) => h("button", { type: "button", "data-page": p.value, text: p.label }))),
        ),
      );
    }
    this.mark(v.value);
    this.items.update(v.items);
    if (was?.value !== v.value) {
      this.items.el.scrollTop = 0;
      this.nav.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
    }
  }

  gone() {
    this.items.gone();
  }
}

/** A field's row: its label, what it holds, and what there is to say about it. */
class Row {
  readonly label = h("label");
  readonly control = h("div", { className: "pv-control" });
  readonly note = h("div", { className: "pv-note", id: uid() });
  readonly el = h("div", { className: "pv-field" }, this.label, this.control, this.note);
  readonly tip = new Tip(this.el);

  say({ label, note, problem, tip, quiet }: { label: string; note?: string; problem?: string; tip?: string; quiet?: boolean }, input: HTMLElement) {
    setText(this.label, label);
    this.label.classList.toggle("visually-hidden", !!quiet);
    this.el.classList.toggle("is-quiet", !!quiet);
    this.tip.set(tip);
    setText(this.note, problem ?? note ?? "");
    this.note.classList.toggle("is-problem", problem !== undefined);
    if (problem !== undefined) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    described(input, this.note.textContent ? this.note.id : undefined, this.tip.id);
  }
}

function openAt(room: Room, button: HTMLElement, label: string, items: MenuItem[], onChoose: (id: string) => void) {
  const r = button.getBoundingClientRect();
  room.menu.open({ at: { x: r.left, y: r.bottom + 2 }, label, items, onChoose, returnFocus: button });
}

class NumberField implements Drawn<NumberView> {
  private readonly row = new Row();
  readonly el = this.row.el;
  private readonly input = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", spellcheck: "false", id: uid() });
  private readonly unit = h("button", { type: "button", className: "pv-unit", "aria-haspopup": "menu" });
  private readonly presets = h("button", { type: "button", className: "pv-presets", "aria-haspopup": "menu" }, icon("chevronDown"));
  private v: NumberView = { type: "number", id: "", label: "", value: null };
  /** It is being typed in, so the text stays as it is. */
  private typing = false;
  /** What was typed isn't a number. */
  private wrong = false;
  /** What was typed last is a number without a unit of its own. */
  private bare = false;
  /** The last input that came from here. */
  private n = 0;

  constructor(private readonly room: Room) {
    this.row.label.htmlFor = this.input.id;
    this.row.control.append(this.input, this.unit, this.presets);
    this.input.addEventListener("focus", () => !this.v.computed && this.input.select());
    this.input.addEventListener("input", () => {
      this.typing = true;
      const text = this.input.value.trim();
      const value = text ? parseQuantity(text, this.v.units, this.shown?.label) : null;
      this.wrong = value === undefined;
      this.bare = Number.isFinite(value) && !/[^\d.,\s+-]/.test(text);
      this.say();
      this.tell(value ?? null);
    });
    this.input.addEventListener("blur", () => this.settle());
    this.input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      this.settle();
      if (!this.v.computed) this.input.select();
    });
    this.unit.addEventListener("click", () =>
      openAt(this.room, this.unit, `Unit of ${this.v.label}`, (this.v.units ?? []).map((u) => ({ id: u.label, label: u.label, checked: u === this.shown })), (label) => this.pickUnit(label)),
    );
    this.presets.addEventListener("click", () => {
      const all = this.v.presets ?? [];
      openAt(this.room, this.presets, `Values for ${this.v.label}`, all.map((p, i) => ({ id: String(i), label: p.label, checked: p.value === this.v.value })), (id) => {
        this.typing = this.wrong = this.bare = false;
        this.tell(all[Number(id)].value);
        this.write();
        this.say();
      });
    });
  }

  /** The unit it is shown in. */
  private get shown() {
    const units = this.v.units ?? [];
    const label = this.room.units.get(this.v.id) ?? this.v.unit;
    return units.find((u) => u.label === label) ?? units[0];
  }

  private pickUnit(label: string) {
    // A bare number that was typed right before stays as it is, in the unit it was meant in; any other is converted
    const stays = !this.v.computed && this.bare && this.n === this.room.last;
    const value = stays && this.shown && this.v.value !== null ? this.v.value / this.shown.scale : null;
    this.room.units.set(this.v.id, label);
    this.room.unitPicked();
    if (value !== null) this.tell(value * this.shown!.scale);
    this.typing = false;
    this.write();
  }

  private tell(value: number | null) {
    this.v = { ...this.v, value };
    this.n = this.room.input(this.v.id, "change", value);
  }

  /** Typed to the end: the number as it is taken. */
  private settle() {
    if (this.wrong) return;
    this.typing = false;
    this.write();
  }

  private write() {
    const { value, computed, digits } = this.v;
    const scale = this.shown?.scale ?? 1;
    const text = value === null ? "" : significant(value / scale, digits ?? (computed ? 5 : 10));
    if (this.input.value !== text) this.input.value = text;
    setText(this.unit, this.shown?.label ?? "");
    this.unit.setAttribute("aria-label", `Unit of ${this.v.label}: ${this.shown?.label ?? ""}`);
  }

  private say() {
    this.row.say({ ...this.v, ...(this.wrong ? { problem: "This isn't a number, or its unit doesn't fit" } : {}) }, this.input);
  }

  gone() {
    this.row.tip.gone();
  }

  update(v: NumberView) {
    // (The plugin hasn't seen the last of what was typed here: its value is an older one)
    const late = this.room.seen < this.n;
    this.v = late ? { ...v, value: this.v.value } : v;
    const units = v.units ?? [];
    this.unit.hidden = !units.length;
    this.unit.disabled = units.length < 2;
    this.presets.hidden = !v.presets?.length;
    this.presets.disabled = !!v.disabled;
    this.presets.setAttribute("aria-label", `Values for ${v.label}`);
    this.input.readOnly = !!v.computed;
    this.input.disabled = !!v.disabled;
    this.el.classList.toggle("is-computed", !!v.computed);
    if (v.computed) this.typing = this.wrong = false;
    if (!this.typing && !this.wrong) this.write();
    this.say();
  }
}

class TextField implements Drawn<EntryView> {
  private readonly room: Room;
  private readonly row = new Row();
  readonly el = this.row.el;
  private readonly input: HTMLInputElement | HTMLTextAreaElement;
  private readonly unit = h("span", { className: "pv-after", id: uid() });
  private readonly presets = h("button", { type: "button", className: "pv-presets", "aria-haspopup": "menu" }, icon("chevronDown"));
  private v: EntryView = { type: "entry", id: "", label: "", value: "" };
  private n = 0;

  constructor(room: Room, lines?: number) {
    this.room = room;
    const plain = { autocomplete: "off", spellcheck: "false", id: uid() };
    this.input = lines ? h("textarea", { ...plain, rows: Math.min(40, lines), wrap: "off" }) : h("input", { ...plain, type: "text" });
    this.el.classList.toggle("is-long", !!lines);
    this.row.label.htmlFor = this.input.id;
    this.row.control.append(this.input, this.unit, this.presets);
    this.input.addEventListener("input", () => (this.n = room.input(this.v.id, "change", this.input.value)));
    if (!lines) this.input.addEventListener("keydown", (e) => (e as KeyboardEvent).key === "Enter" && !(e as KeyboardEvent).isComposing && room.input(this.v.id, "done", this.input.value));
    this.input.addEventListener("blur", () => this.v.leaves && room.input(this.v.id, "leave", this.input.value));
    this.presets.addEventListener("click", () =>
      openAt(room, this.presets, `Values for ${this.v.label}`, (this.v.presets ?? []).map((label, i) => ({ id: String(i), label, checked: label === this.input.value })), (i) => room.input(this.v.id, "pick", Number(i))),
    );
  }

  update(v: EntryView) {
    // (Once it is in the page)
    if (v.focus && !this.v.focus) setTimeout(() => this.input.focus());
    this.v = v;
    this.presets.hidden = !v.presets?.length;
    this.presets.setAttribute("aria-label", `Values for ${v.label}`);
    this.presets.disabled = this.input.disabled = !!v.disabled;
    this.input.placeholder = v.placeholder ?? "";
    this.unit.hidden = !v.unit;
    if (this.unit.textContent !== (v.unit ?? "")) this.unit.replaceChildren(...(v.unit ? [unitSpan(v.unit)] : []));
    if (this.room.seen >= this.n && this.input.value !== v.value) this.fill(v.value);
    this.row.say(v, this.input);
  }

  /** Show @a value: of a log whose end is in view, the new end. */
  private fill(value: string) {
    const { input } = this;
    const follows = value.startsWith(input.value) && input.scrollTop + input.clientHeight > input.scrollHeight - 8;
    input.value = value;
    if (follows) input.scrollTop = input.scrollHeight;
  }

  gone() {
    this.row.tip.gone();
  }
}

/** Up to five short ones beside each other, more in a menu. */
class Choice implements Drawn<ChoiceView> {
  private readonly label = h("span", { className: "pv-label", id: uid() });
  private readonly control = h("div", { className: "pv-control" });
  readonly el = h("div", { className: "pv-field pv-choice" }, this.label, this.control);
  private v: ChoiceView | null = null;
  private set: (value: string) => void = () => undefined;
  private n = 0;
  private readonly tip = new Tip(this.el);

  constructor(private readonly room: Room) {}

  gone() {
    this.tip.gone();
  }

  update(v: ChoiceView) {
    const was = this.v;
    this.v = v;
    if (!was || was.label !== v.label || was.menu !== v.menu || !same(was.options, v.options)) this.build(v);
    if (this.room.seen >= this.n) this.set(v.value);
    this.label.classList.toggle("visually-hidden", !!v.quiet);
    this.el.classList.toggle("is-quiet", !!v.quiet);
    this.tip.set(v.tip);
    for (const b of this.control.querySelectorAll("button")) b.disabled = !!v.disabled || !v.options.length;
    described(this.control.firstElementChild as HTMLElement, this.tip.id);
  }

  private build(v: ChoiceView) {
    setText(this.label, v.label);
    const focused = this.control.contains(document.activeElement);
    const tell = (value: string) => (this.n = this.room.input(this.v!.id, "change", value));
    const inline = !v.menu && v.options.length > 0 && v.options.length <= 5 && v.options.reduce((n, o) => n + o.label.length + 3, 0) <= 48;
    this.el.classList.toggle("is-inline", inline);
    if (inline) {
      const s = new Segmented(v.label, v.options.map((o): [string, string] => [o.value, o.label]), v.value, tell);
      this.set = (value) => s.set(value);
      this.control.replaceChildren(s.el);
    } else {
      const at = (value: string) => v.options.findIndex((o) => o.value === value);
      const m = new MenuPick(this.room.menu, v.label, v.options.map((o) => o.label), at(v.value), (i) => tell(v.options[i].value));
      this.set = (value) => m.set(at(value));
      this.control.replaceChildren(m.el);
    }
    if (focused) this.control.querySelector<HTMLElement>('[tabindex="0"], button')?.focus();
  }
}

class Toggle implements Drawn<SwitchView> {
  readonly el = h("div", { className: "pv-switch" });
  private control: Switch | null = null;
  private v: SwitchView | null = null;
  private n = 0;
  private readonly tip = new Tip(this.el);
  constructor(private readonly room: Room) {}
  gone() {
    this.tip.gone();
  }
  update(v: SwitchView) {
    if (this.v?.label !== v.label) {
      const focused = this.el.contains(document.activeElement);
      this.control = new Switch(v.label, v.value, (on) => (this.n = this.room.input(this.v!.id, "change", on)));
      this.el.replaceChildren(this.control.el);
      if (focused) this.control.el.focus();
    }
    this.v = v;
    const { el } = this.control!;
    if (this.room.seen >= this.n) this.control!.set(v.value);
    el.disabled = !!v.disabled;
    el.lastElementChild!.classList.toggle("visually-hidden", !!v.quiet);
    this.tip.set(v.tip);
    described(el, this.tip.id);
  }
}

class Button implements Drawn<ButtonView> {
  private readonly name = h("span");
  readonly el = h("button", { type: "button", className: "pv-button" }, this.name);
  private id = "";
  private shown: string | undefined;
  private readonly tip = new Tip(this.el);
  constructor(room: Room) {
    this.el.addEventListener("click", () => room.input(this.id, "press"));
  }
  gone() {
    this.tip.gone();
  }
  update(v: ButtonView) {
    this.id = v.id;
    this.el.classList.toggle("primary-btn", !!v.primary);
    this.el.disabled = !!v.disabled;
    if (v.pressed === undefined) this.el.removeAttribute("aria-pressed");
    else this.el.setAttribute("aria-pressed", String(v.pressed));
    const look = v.picture ?? v.icon;
    if (this.shown !== look) this.el.replaceChildren(...(v.picture ? [h("img", { src: v.picture, alt: "", draggable: false })] : v.icon ? [icon(v.icon)] : []), this.name);
    this.shown = look;
    setText(this.name, v.label);
    const small = !!v.small && !!look;
    this.el.classList.toggle("is-small", small);
    this.name.className = small ? "visually-hidden" : "";
    this.tip.set(v.tip ?? (small ? v.label : undefined));
    // (Where it says what the button's name says already, it describes nothing)
    described(this.el, v.tip ? this.tip.id : undefined);
  }
}

/** @a s as text (for the clipboard) and as elements: a unit is styled apart from its number. */
function read(s: Shown): { text: string; parts: (Node | string)[] } {
  if (s.value === null) return { text: "", parts: ["\u2013"] };
  const { number, unit } = typeof s.value === "string" ? { number: s.value, unit: s.unit ?? "" } : show(s.value, s.unit, s.si, s.digits);
  return { text: unit ? `${number} ${unit}` : number, parts: unit ? [`${number}\u00a0`, unitSpan(unit)] : [number] };
}

/** Names and values; a press on a value copies it. */
class Results implements Drawn<ResultsView> {
  readonly el = h("div", { className: "pv-results" });
  private readonly rows: { el: HTMLElement; label: HTMLElement; value: HTMLButtonElement; remove: HTMLButtonElement; text: string }[] = [];
  private v: ResultsView | null = null;

  constructor(private readonly room: Room) {}

  private add() {
    const label = h("span", { className: "pv-label" });
    const value = h("button", { type: "button", className: "pv-value" });
    const remove = h("button", { type: "button", className: "pv-remove" }, icon("close"));
    const row = { el: h("div", { className: "pv-result" }, label, value, remove), label, value, remove, text: "" };
    remove.addEventListener("click", () => {
      const { id, rows } = this.v!;
      if (id) this.room.input(id, "remove", rows[this.rows.indexOf(row)].removes);
    });
    value.addEventListener("click", () => {
      void navigator.clipboard.writeText(row.text).then(
        () => this.said(row.value, "Copied"),
        () => this.said(row.value, "Can't copy here"),
      );
    });
    this.rows.push(row);
    this.el.append(row.el);
  }

  private said(value: HTMLElement, what: string) {
    value.dataset.said = what;
    setTimeout(() => value.dataset.said === what && delete value.dataset.said, 1200);
  }

  update(v: ResultsView) {
    this.v = v;
    while (this.rows.length < v.rows.length) this.add();
    while (this.rows.length > v.rows.length) this.rows.pop()!.el.remove();
    v.rows.forEach((s, i) => {
      const row = this.rows[i];
      const { text, parts } = read(s);
      setText(row.label, s.label);
      row.el.dataset.tone = s.tone ?? "";
      row.value.disabled = !text;
      if (row.text !== text || !row.value.childNodes.length) row.value.replaceChildren(...parts);
      row.text = text;
      row.value.setAttribute("aria-label", text ? `${s.label}: ${text}. Copy` : `${s.label}: none`);
      row.remove.hidden = s.removes === undefined;
      row.remove.setAttribute("aria-label", `Remove ${s.label}`);
    });
  }
}

type Cell = TableView["rows"][number]["cells"][number];
const control = (c: Cell): CellView | null => (typeof c === "object" && "view" in c ? c.view : null);

/** Its rows can be pressed, and its cells can hold controls. */
class Table implements Drawn<TableView> {
  private readonly room: Room;
  readonly el = h("div", { className: "pv-table", tabindex: "0", role: "region" });
  private v: TableView | null = null;
  private rows: HTMLTableRowElement[] = [];
  private controls = new Map<string, Drawn<View>>();

  constructor(room: Room) {
    this.room = room;
    const rowOf = (e: Event) => (e.target as Element).closest<HTMLElement>("tr[data-row]");
    const tell = (row: HTMLElement | null, kind: "pick" | "done") => {
      if (row && this.v?.id) room.input(this.v.id, kind, Number(row.dataset.row));
    };
    const inControl = (e: Event) => !!(e.target as Element).closest(".pv-cell");
    this.el.addEventListener("click", (e) => !inControl(e) && tell(rowOf(e), "pick"));
    this.el.addEventListener("dblclick", (e) => !inControl(e) && tell(rowOf(e), "done"));
    // (Where one types, that is the row that is picked)
    this.el.addEventListener("focusin", (e) => {
      const row = rowOf(e);
      if (row && inControl(e) && (e.target as Element).matches("input") && !this.v!.rows[Number(row.dataset.row)].picked) tell(row, "pick");
    });
    this.el.addEventListener("keydown", (e) => {
      const { target, key } = e;
      const row = (target as Element).closest("tr");
      if (!row) return;
      const next = (key === "ArrowDown" ? row.nextElementSibling : key === "ArrowUp" ? row.previousElementSibling : null) as HTMLTableRowElement | null;
      if (target === row) {
        if (key === "Enter" || key === " ") {
          tell(row, "pick");
          if (key === "Enter") tell(row, "done");
        } else if (next) this.focus(next);
        else return;
      } else {
        // (From a field to the one in the row below or above it)
        const at = (target as Element).matches("input") ? (target as Element).closest<HTMLTableCellElement>("td, th") : null;
        const to = at && next?.cells[at.cellIndex]?.querySelector<HTMLInputElement>("input");
        if (!to) return;
        to.focus();
        to.select();
      }
      e.preventDefault();
    });
  }

  /** (One row is the table's place for Tab) */
  private focus(row: HTMLElement) {
    for (const r of this.rows) r.tabIndex = r === row ? 0 : -1;
    row.focus();
  }

  private fill(td: HTMLElement, c: Cell, controls: Map<string, Drawn<View>>) {
    const v = control(c);
    if (v) {
      const key = `${v.type} ${v.id}`;
      const d = this.controls.get(key) ?? make(v, this.room);
      controls.set(key, d);
      // (What it is, the table's headings say)
      d.update(v.type === "button" || v.type === "number" ? v : { ...v, quiet: true });
      // (Put in anew, a field would lose the focus)
      if (d.el.parentElement?.parentElement !== td) td.replaceChildren(h("div", { className: "pv-cell" }, d.el));
      return;
    }
    const { tone } = typeof c === "string" ? {} : (c as Shown);
    if (tone) td.dataset.tone = tone;
    else delete td.dataset.tone;
    td.replaceChildren(...(typeof c === "string" ? [c] : read(c as Shown).parts));
  }

  update(v: TableView) {
    const was = this.v;
    if (same(was, v)) return;
    this.v = v;
    const kinds = (t: TableView) => [t.label, t.id, t.columns, t.rows.map((r) => [r.head, r.cells.map((c) => control(c)?.id ?? null)])];
    const controls = new Map<string, Drawn<View>>();
    if (was && same(kinds(was), kinds(v))) {
      v.rows.forEach((r, i) => {
        r.cells.forEach((c, j) => {
          const old = was.rows[i].cells[j];
          if (control(c) || !same(old, c)) this.fill(this.rows[i].cells[j], c, controls);
        });
        if (v.id) this.rows[i].setAttribute("aria-selected", String(!!r.picked));
        else this.rows[i].toggleAttribute("data-picked", !!r.picked);
      });
    } else this.build(v, controls);
    for (const [key, d] of this.controls) if (!controls.has(key)) d.gone?.();
    this.controls = controls;
    this.el.classList.toggle("is-disabled", !!v.disabled);
    this.el.querySelector("tbody")!.inert = !!v.disabled;
    // (The first time: the picked one is in sight)
    if (!was) requestAnimationFrame(() => this.el.querySelector<HTMLElement>("tr[aria-selected=true]")?.scrollIntoView({ block: "nearest" }));
  }

  private build(v: TableView, controls: Map<string, Drawn<View>>) {
    const active = this.el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const at = active?.dataset.row;
    this.el.setAttribute("aria-label", v.label);
    // (Where its rows are places for the focus, it needs none of its own to be scrolled)
    if (v.id) this.el.removeAttribute("tabindex");
    const picked = Math.max(0, v.rows.findIndex((r) => r.picked));
    this.rows = v.rows.map((r, i) =>
      h(
        "tr",
        v.id ? { "data-row": i, tabindex: i === picked ? 0 : -1, "aria-selected": String(!!r.picked) } : { "data-picked": r.picked ? "" : null },
        ...r.cells.map((c, j) => {
          const td = h(r.head && j === 0 ? "th" : "td", { "data-align": v.columns[j]?.align, scope: r.head && j === 0 ? "row" : null });
          this.fill(td, c, controls);
          return td;
        }),
      ),
    );
    this.el.replaceChildren(
      h(
        "table",
        { role: v.id ? "grid" : null, "aria-label": v.id ? v.label : null },
        h("thead", { hidden: v.columns.every((c) => !c.label) }, h("tr", {}, ...v.columns.map((c) => h("th", { scope: "col", "data-align": c.align, text: c.label })))),
        h("tbody", {}, ...this.rows),
      ),
    );
    // (A control that is still there is the same one, in a new row)
    if (at !== undefined) this.rows[Number(at)] && this.focus(this.rows[Number(at)]);
    else if (active && this.el.contains(active)) active.focus({ preventScroll: true });
  }

  gone() {
    for (const d of this.controls.values()) d.gone?.();
  }
}
