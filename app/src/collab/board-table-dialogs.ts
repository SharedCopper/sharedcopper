// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What KiCad makes of a board for its fabrication drawing (core-harness/src/board_tables.h): the entries that add a
// characteristics table, a stackup table, a drill chart, or a drill map; pcbnew's Generated Table Properties
// (DIALOG_GENERATED_TABLE_PROPERTIES) of the two that follow the board; and the drill symbols (DIALOG_DRILL_GROUPS)
// charts and maps mark the holes with. Each OK is one op group.

import type { CoreClient } from "../client";
import { iconSvg } from "../icons";
import { h } from "../pages/ui";
import type { BoardTableColumn, BoardTableControls, BoardTableDialog, BoardTableKind, DrillSymbol, DrillSymbolGroup, DrillSymbols } from "../protocol";
import { Entry, fieldset, labelled, mmValue, parseLength, row, Segmented, Switch, unitSpan } from "./controls";
import { DialogShell } from "./dialog-shell";
import { type MenuItem, PopupMenu } from "./menu";
import type { ToolSession } from "./session";

/** PCB_STACKUP_TABLE and PCB_DRILL_CHART (GetClass()): their cells say what the board is, so nothing types in them. */
export const BOARD_TABLE_CLASSES = new Set(["PCB_STACKUP_TABLE", "PCB_DRILL_CHART"]);
/** What the drill symbols show on. */
export const DRILL_SYMBOL_CLASSES = new Set(["PCB_DRILL_CHART", "PCB_DRILL_MAP"]);

/** The Draw menu's entries (pcbnew's Place menu: Add Board Characteristics, Add Stackup Table, …). */
export const boardTableMenu = (): MenuItem => ({
  id: "board-tables",
  label: "Board Information",
  icon: "table",
  submenu: [
    { id: "board-table:characteristics", label: "Board Characteristics", icon: "table" },
    { id: "board-table:stackup", label: "Stackup Table", icon: "layers" },
    { id: "board-table:drillChart", label: "Drill Chart", icon: "drillChart" },
    { id: "drill-map", label: "Drill Map", icon: "drillMap" },
    "separator",
    { id: "drill-symbols", label: "Drill Symbols…", icon: "sliders" },
  ],
});

export const BOARD_TABLE_NAMES: Record<BoardTableKind, string> = {
  characteristics: "board characteristics table",
  stackup: "stackup table",
  drillChart: "drill chart",
};

const FILTERS: [keyof NonNullable<BoardTableControls["filter"]>, string][] = [
  ["plated", "Plated holes"],
  ["nonPlated", "Non-plated holes"],
  ["vias", "Vias"],
  ["slots", "Slots"],
  ["backdrills", "Backdrills"],
  ["castellated", "Castellated holes"],
];

const SVG = "http://www.w3.org/2000/svg";

export interface BoardTableDialogDeps {
  client: CoreClient;
  session: ToolSession;
  status(text: string): void;
  /** Open Board Setup > Drill Chart: which holes share a symbol. */
  grouping(): void;
  drillSymbols(): void;
}

export class BoardTablePropertiesDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private d: BoardTableDialog | null = null;
  private c!: BoardTableControls;
  private kiid = "";
  private precision!: Entry;
  private borderWidth!: Entry;
  private separatorsWidth!: Entry;
  /** The controls as they were opened, to tell what has changed. */
  private before = "";
  private links: { button: HTMLButtonElement; text: string; changed: string }[] = [];
  private readonly columns = h("div", { className: "bt-columns", role: "group", "aria-label": "Columns" });

  constructor(private readonly deps: BoardTableDialogDeps) {
    this.shell = new DialogShell("board-table-props", "Table Properties", "OK", () => this.ok(), "boardTables");
    this.shell.dialog.classList.add("text-props-dialog", "board-table-dialog");
    const menuHost = h("div", { className: "tg-menu-host" });
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
    for (const type of ["input", "click"]) this.shell.body.addEventListener(type, () => this.nameLinks());
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open(kiid: string) {
    const d = await this.deps.client.request("sharedcopper.edit.v1.BoardTableProperties", { kiid });
    if (!d.ok) return this.deps.status(d.error ?? "Could not open the table's properties. Try again.");
    this.d = d;
    this.kiid = kiid;
    this.c = structuredClone(d.controls);
    this.shell.dialog.querySelector("h3")!.textContent = d.type === "stackup" ? "Stackup Table Properties" : "Drill Chart Properties";
    this.render();
    this.before = JSON.stringify(this.read());
    this.shell.open();
  }

  private async ok() {
    const c = this.read();
    if (typeof c === "string") {
      this.shell.error.textContent = c;
      return false;
    }
    const r = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.SetBoardTableProperties", { kiid: this.kiid, controls: c }));
    if (!r.ok) this.shell.error.textContent = r.error ?? "Could not save the table properties. Try again.";
    return r.ok;
  }

  private get changed() {
    return JSON.stringify(this.read()) !== this.before;
  }

  /** The buttons that lead to another dialog save first, and say so. */
  private nameLinks() {
    const { changed } = this;
    for (const l of this.links) l.button.textContent = changed ? l.changed : l.text;
  }

  /** The controls, or the first entry's error. */
  private read(): BoardTableControls | string {
    const precision = this.precision.value();
    if (precision === null || precision < 0 || precision > 6) return "Decimal places: enter a whole number from 0 to 6.";
    const bad = this.columns.querySelector<HTMLInputElement>('[aria-invalid="true"]:not(:disabled)');
    if (bad) return `${bad.getAttribute("aria-label")}: enter a length from 0 to 1000 mm, or leave it blank for Auto.`;
    if (!this.c.columns.some((c) => c.shown)) return "Show at least one column.";
    const width = (e: Entry) => (e.input.disabled ? null : e.value());
    const [borderWidth, separatorsWidth] = [width(this.borderWidth), width(this.separatorsWidth)];
    for (const [e, v] of [[this.borderWidth, borderWidth], [this.separatorsWidth, separatorsWidth]] as const)
      if (!e.input.disabled && (v === null || v < 0)) return `${e.label}: enter a length of 0 mm or more.`;
    return { ...this.c, precision, borderWidth, separatorsWidth };
  }

  private switchOf(key: "locked" | "border" | "headerBorder" | "rowSeparators" | "colSeparators" | "totals", label: string, change: () => void = () => undefined) {
    const s = new Switch(label, !!this.c[key], (on) => {
      this.c[key] = on;
      change();
    });
    s.el.dataset.control = key;
    return s.el;
  }

  private render() {
    const d = this.d!;
    const { c } = this;
    const layerName = () => d.layers.find((l) => l.id === c.layer)?.name ?? String(c.layer);
    const layer = h("button", { type: "button", className: "props-menu-btn", "aria-haspopup": "menu", "data-chooser": "Layer", text: layerName(), "aria-label": `Layer: ${layerName()}` });
    layer.addEventListener("click", () => {
      const r = layer.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Layer",
        items: d.layers.map((l) => ({ id: String(l.id), label: l.name, checked: l.id === c.layer })),
        returnFocus: layer,
        onChoose: (id) => {
          c.layer = Number(id);
          layer.textContent = layerName();
          layer.setAttribute("aria-label", `Layer: ${layerName()}`);
        },
      });
    });
    const units = new Segmented<BoardTableControls["units"]>("Units", [["mm", "mm"], ["inch", "in"], ["mils", "mils"]], c.units, (v) => (c.units = v));
    this.precision = new Entry("Decimal places", "count", c.precision);
    this.precision.input.dataset.control = "precision";

    this.renderColumns();
    const reset = h("button", { type: "button", text: "Reset Columns" });
    reset.addEventListener("click", () => {
      c.columns = structuredClone(d.defaults);
      this.renderColumns();
    });

    // (a line that is turned on is as wide as the layer's lines until another width is entered)
    const width = (key: "borderWidth" | "separatorsWidth", label: string) => {
      const e = new Entry(label, "length", c[key] ?? d.lineWidth);
      e.input.dataset.control = key;
      return e;
    };
    this.borderWidth = width("borderWidth", "Border width");
    this.separatorsWidth = width("separatorsWidth", "Separator width");
    const enable = () => {
      this.borderWidth.disabled = !(c.border || c.headerBorder);
      this.separatorsWidth.disabled = !(c.rowSeparators || c.colSeparators);
    };
    enable();

    const lines = (...controls: HTMLElement[]) => {
      const r = row(...controls);
      r.classList.add("bt-lines");
      return r;
    };
    const body: HTMLElement[] = [
      h("p", { className: "dlg-note", text: d.type === "stackup" ? "Filled in from Board Setup > Physical Stackup. It updates as the board changes." : "Counts the board's holes, and updates as they change." }),
      labelled("Layer", layer),
      labelled("Units", units.el),
      row(this.precision.el, this.switchOf("locked", "Locked")),
    ];
    this.links = [];
    if (d.type === "drillChart") {
      const filter = c.filter!;
      const switches = FILTERS.map(([key, label]) => {
        const s = new Switch(label, filter[key], (on) => (filter[key] = on));
        s.el.dataset.control = key;
        return s.el;
      });
      const link = (text: string, changed: string, run: () => void) => {
        const b = h("button", { type: "button", text });
        b.addEventListener("click", async () => {
          if (this.changed && !(await this.ok())) return;
          this.shell.dialog.close("ok");
          run();
        });
        this.links.push({ button: b, text, changed });
        return b;
      };
      const totals = this.switchOf("totals", "Show totals row");
      totals.classList.add("bt-totals");
      body.push(
        fieldset("Holes", row(...switches.slice(0, 2)), row(...switches.slice(2, 4)), row(...switches.slice(4)), totals),
        h("div", { className: "bt-links" }, link("Drill Symbols…", "Save and Edit Drill Symbols…", this.deps.drillSymbols), link("Group Holes By…", "Save and Group Holes By…", this.deps.grouping)),
      );
    }
    body.push(
      fieldset("Columns", this.columns, reset),
      fieldset(
        "Borders and separators",
        lines(this.switchOf("border", "External border", enable), this.switchOf("headerBorder", "Header border", enable), this.borderWidth.el),
        lines(this.switchOf("rowSeparators", "Row lines", enable), this.switchOf("colSeparators", "Column lines", enable), this.separatorsWidth.el),
      ),
    );
    this.shell.body.replaceChildren(...body);
  }

  /** The columns in their order: shown or not, their heading, alignment, and least width. @a focus: a control to return to. */
  private renderColumns(focus = "") {
    const { columns } = this.c;
    const move = (i: number, by: number, id: string) => {
      const [col] = columns.splice(i, 1);
      columns.splice(i + by, 0, col);
      this.renderColumns(`${id}:${by < 0 ? "up" : "down"}`);
    };
    this.columns.replaceChildren(
      ...["Column", "Heading", "Align", "Min width", ""].map((text) => h("span", { className: "bt-head", "aria-hidden": "true", text })),
      ...columns.flatMap((col, i) => this.columnRow(col, i, (by) => move(i, by, col.id))),
    );
    if (!focus) return;
    const b = this.columns.querySelector<HTMLButtonElement>(`[data-key="${focus}"]`);
    // (at the end of the list its button is off: the other one, then)
    (b?.disabled ? this.columns.querySelector<HTMLButtonElement>(`[data-key^="${focus.split(":")[0]}:"]:not(:disabled)`) : b)?.focus();
  }

  private columnRow(col: BoardTableColumn, i: number, move: (by: number) => void) {
    const shown = new Switch(col.label, col.shown, (on) => {
      col.shown = on;
      sync();
    });
    shown.el.dataset.column = col.id;
    const heading = h("input", { type: "text", "aria-label": `Heading of ${col.label}`, autocomplete: "off", spellcheck: "false" });
    heading.value = col.heading;
    heading.addEventListener("input", () => (col.heading = heading.value));
    const align = new Segmented<BoardTableColumn["align"]>(`Alignment of ${col.label}`, [["left", ""], ["center", ""], ["right", ""]], col.align, (v) => (col.align = v));
    for (const [v, icon] of [["left", "justifyLeft"], ["center", "justifyCenter"], ["right", "justifyRight"]] as const) {
      const b = align.el.querySelector<HTMLButtonElement>(`[data-value="${v}"]`)!;
      b.innerHTML = iconSvg(icon);
      b.setAttribute("aria-label", v[0].toUpperCase() + v.slice(1));
    }
    const width = h("input", { type: "text", inputmode: "decimal", placeholder: "Auto", "aria-label": `Minimum width of ${col.label}`, autocomplete: "off" });
    width.value = col.width ? mmValue(col.width) : "";
    width.addEventListener("input", () => {
      const v = width.value.trim() ? parseLength(width.value) : 0;
      const ok = v !== null && v >= 0 && v <= 1e9;
      width.toggleAttribute("aria-invalid", !ok);
      if (!ok) return width.setAttribute("aria-invalid", "true");
      col.width = v;
    });
    const step = (by: number, icon: "up" | "down", label: string, end: boolean) => {
      const b = h("button", { type: "button", className: "bt-move", "aria-label": `Move ${col.label} ${label}`, "data-key": `${col.id}:${icon}`, disabled: end });
      b.innerHTML = iconSvg(icon === "up" ? "chevronUp" : "chevronDown");
      b.addEventListener("click", () => move(by));
      return b;
    };
    const cells = [heading, align.el, h("span", { className: "bt-width" }, width, unitSpan("mm"))];
    const sync = () => {
      for (const el of cells) el.classList.toggle("off", !col.shown);
      for (const el of [heading, width, ...align.el.querySelectorAll("button")]) el.disabled = !col.shown;
    };
    sync();
    return [shown.el, ...cells, h("span", { className: "bt-moves" }, step(-1, "up", "up", i === 0), step(1, "down", "down", i === this.c.columns.length - 1))];
  }
}

export interface DrillSymbolsDeps {
  client: CoreClient;
  session: ToolSession;
  status(text: string): void;
  grouping(): void;
  select(kiids: string[]): Promise<unknown>;
}

const MARKS: [DrillSymbol["mark"], string][] = [
  ["shape", "Shape"],
  ["letter", "Letter"],
  ["size_text", "Hole size"],
];

/** The holes in the groups a drill chart has, and the symbol each group is marked with. */
export class DrillSymbolsDialog {
  private readonly shell: DialogShell;
  private d: DrillSymbols | null = null;
  private groups: DrillSymbolGroup[] = [];
  private at = 0;
  private freeze!: Switch;
  private changed = false;
  private readonly list = h("div", { className: "ds-list", role: "listbox", "aria-label": "Holes" });
  private readonly detail = h("fieldset", { className: "dlg-group ds-detail" });
  private readonly grouping = h("button", { type: "button" });

  constructor(private readonly deps: DrillSymbolsDeps) {
    this.shell = new DialogShell("drill-symbols", "Drill Symbols", "OK", () => this.ok(), "drillSymbols");
    this.shell.dialog.classList.add("drill-symbols-dialog");
    this.grouping.addEventListener("click", async () => {
      if (!(await this.ok())) return;
      this.shell.dialog.close("ok");
      this.deps.grouping();
    });
    this.list.addEventListener("keydown", (e) => {
      const to = { ArrowDown: this.at + 1, ArrowUp: this.at - 1, Home: 0, End: this.groups.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      this.choose(Math.max(0, Math.min(this.groups.length - 1, to)), true);
    });
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    const d = await this.deps.client.request("sharedcopper.edit.v1.DrillSymbols", {});
    if (!d.ok) return this.deps.status(d.error ?? "Could not read the board's holes. Try again.");
    this.d = d;
    this.groups = structuredClone(d.groups);
    this.changed = false;
    this.at = 0;
    this.freeze = new Switch("Keep these symbols when holes change", d.frozen, () => this.touch());
    this.freeze.el.dataset.control = "freeze";
    this.grouping.textContent = "Group Holes By…";
    this.shell.ok.disabled = !this.groups.length;
    this.shell.body.replaceChildren(
      ...(this.groups.length
        ? [this.list, this.detail, this.freeze.el]
        : [h("p", { className: "dlg-note", text: "This board has no holes yet. Add through-hole pads or vias, then choose their symbols here." })]),
      h("div", { className: "bt-links" }, this.grouping),
    );
    this.render();
    this.shell.open();
    this.list.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }

  private async ok() {
    const error = await this.save();
    this.shell.error.textContent = error;
    return !error;
  }

  /** "" once the board has the symbols, or why not. */
  private async save() {
    if (!this.changed) return "";
    const bad = this.groups.find((g) => g.mark === "letter" && !/^.{1,3}$/u.test(g.letter.trim()));
    if (bad) {
      this.choose(this.groups.indexOf(bad));
      return `${sizeOf(bad)}: enter one to three characters.`;
    }
    const keep = this.freeze.get();
    const changes: Record<string, unknown> = { "/freeze_assignments": keep };
    if (keep) changes["/assignments"] = Object.fromEntries(this.groups.map((g) => [g.key, { mark: g.mark, shape: g.shape, letter: g.letter.trim(), description: g.description }]));
    const r = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.boardsetup.v1.Set", { kiid: "board-drill-chart", changes: changes as never }));
    return r.ok ? "" : (r.error ?? "Could not save the drill symbols. Try again.");
  }

  /** The holes of the chosen group, on the canvas. */
  private async selectHoles() {
    const g = this.groups[this.at];
    const error = await this.save();
    this.shell.error.textContent = error;
    if (error) return;
    this.shell.dialog.close("ok");
    await this.deps.select(g.items);
    this.deps.status(`${sizeOf(g)}: ${g.items.length} ${g.items.length === 1 ? "item" : "items"} selected`);
  }

  /** Something changed: the buttons that leave the dialog save it. */
  private touch() {
    this.changed = true;
    this.grouping.textContent = "Save and Group Holes By…";
    const select = this.detail.querySelector("[data-select]");
    if (select) select.textContent = "Save and Select Holes";
  }

  private choose(i: number, focus = false) {
    this.at = i;
    this.render();
    if (focus) this.list.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }

  /** What a symbol looks like, as the chart and the map draw it. */
  private mark(s: DrillSymbol, g: DrillSymbolGroup) {
    if (s.mark !== "shape") return h("span", { className: "ds-text", text: s.mark === "letter" ? s.letter || "?" : mmValue(g.diameter) });
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "-1150 -1150 2300 2300");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", this.d!.shapes[s.shape] ?? "");
    svg.append(path);
    return svg;
  }

  /** Two groups that look the same can't be told apart on the drawing. */
  private same(a: DrillSymbolGroup) {
    const look = (g: DrillSymbolGroup) => `${g.mark}:${g.mark === "shape" ? g.shape : g.mark === "letter" ? g.letter.trim() : mmValue(g.diameter)}`;
    return this.groups.find((g) => g !== a && look(g) === look(a));
  }

  private render() {
    this.list.replaceChildren(
      ...this.groups.map((g, i) => {
        const on = i === this.at;
        const twin = this.same(g);
        const el = h(
          "div",
          { className: "ds-row", role: "option", "aria-selected": String(on), tabindex: on ? "0" : "-1", "data-key": g.key },
          h("span", { className: "ds-mark" }, this.mark(g, g)),
          h("span", { className: "ds-size" }, h("b", { text: sizeOf(g) }), g.description ? h("span", { className: "ds-desc", text: ` · ${g.description}` }) : null),
          h("span", { className: "ds-about", text: aboutOf(g) }),
          h("span", { className: "ds-count", text: `${g.sites} ${g.sites === 1 ? "hole" : "holes"}` }),
          twin ? h("span", { className: "ds-same", text: `Same symbol as ${sizeOf(twin) === sizeOf(g) ? `${sizeOf(twin)} (${aboutOf(twin)})` : sizeOf(twin)}. Choose another mark.` }) : null,
        );
        el.addEventListener("click", () => this.choose(i, true));
        return el;
      }),
    );
    const g = this.groups[this.at];
    if (g) this.renderDetail(g);
  }

  private renderDetail(g: DrillSymbolGroup) {
    // An edited symbol is kept from now on: otherwise the next change to the holes would give out new ones
    const edited = (again = false) => {
      this.touch();
      this.shell.error.textContent = "";
      this.freeze.set(true);
      if (again) return this.render();
      const [from, to] = [this.list.children[this.at], () => this.render()];
      if (from) {
        const at = document.activeElement as HTMLElement | null;
        const key = at?.dataset.control;
        const caret = at instanceof HTMLInputElement ? at.selectionStart : null;
        to();
        const next = key ? this.detail.querySelector<HTMLInputElement>(`[data-control="${key}"]`) : null;
        next?.focus();
        if (next && caret !== null) next.setSelectionRange(caret, caret);
      }
    };
    const mark = new Segmented("Mark", MARKS, g.mark, (v) => {
      g.mark = v;
      edited(true);
      this.detail.querySelector<HTMLElement>(`[data-value="${v}"]`)?.focus();
    });
    const shapes = h("div", { className: "ds-shapes", role: "radiogroup", "aria-label": "Shape" });
    this.d!.shapes.forEach((_, i) => {
      const b = h("button", { type: "button", role: "radio", "aria-checked": String(i === g.shape), "aria-label": `Shape ${i + 1}`, tabindex: i === g.shape ? "0" : "-1" });
      b.append(this.mark({ ...g, mark: "shape", shape: i }, g));
      const pick = (to: number) => {
        g.shape = to;
        edited(true);
        this.detail.querySelectorAll<HTMLElement>(".ds-shapes button")[to]?.focus();
      };
      b.addEventListener("click", () => pick(i));
      b.addEventListener("keydown", (e) => {
        const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!by) return;
        e.preventDefault();
        pick((i + by + this.d!.shapes.length) % this.d!.shapes.length);
      });
      shapes.append(b);
    });
    const text = (key: "letter" | "description", max: number) => {
      const input = h("input", { type: "text", className: "tp-text", maxlength: String(max), "data-control": key, autocomplete: "off", spellcheck: "false", "aria-label": key === "letter" ? "Letter" : "Description", placeholder: key === "letter" ? "1–3 characters" : "Optional note for the chart" });
      input.value = g[key];
      input.addEventListener("input", () => {
        g[key] = input.value;
        edited();
      });
      return input;
    };
    const select = h("button", { type: "button", "data-select": "", text: this.changed ? "Save and Select Holes" : "Select Holes" });
    select.addEventListener("click", () => void this.selectHoles());
    this.detail.replaceChildren(
      h("legend", { text: `Symbol for ${sizeOf(g)}` }),
      labelled("Mark", mark.el),
      ...(g.mark === "shape" ? [labelled("Shape", shapes)] : g.mark === "letter" ? [labelled("Letter", text("letter", 3))] : []),
      labelled("Description", text("description", 200)),
      h("div", { className: "bt-links" }, select),
    );
  }
}

/** "0.3 mm" or "0.6 × 1.2 mm". */
function sizeOf(g: DrillSymbolGroup) {
  return `${g.slot ? g.slot.map(mmValue).join(" × ") : mmValue(g.diameter)} mm`;
}

function aboutOf(g: DrillSymbolGroup) {
  return [g.plated ? "Plated" : "Non-plated", g.backdrill ? "Backdrill" : g.slot ? "Slot" : "", `${g.from} to ${g.to}`].filter(Boolean).join(", ");
}
