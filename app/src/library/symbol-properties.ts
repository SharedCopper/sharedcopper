// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Symbol Properties dialog (DIALOG_LIB_SYMBOL_PROPERTIES): a symbol's name, fields, units and body styles, flags,
// footprint filters, pin maps, and embedded files. The core reads and sets them (core-harness/src/sym_properties.h); OK
// sends only what was changed here, as one edit, so someone else's change of another value meanwhile stays.

import type { CoreClient } from "../client";
import { Combo } from "../collab/combo";
import { Entry, Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import type { ChooseFootprint } from "../collab/footprint-chooser";
import { h } from "../pages/ui";
import type { EditResult, LibSymbolRow, SymPinMap, SymProperties, SymPropertyChanges, SymPropertyField } from "../protocol";
import { addChooseButton } from "../schematic/property-rows";
import type { LibraryEditor } from "./editor";
import { field, FilesPage, group, iconButton, note, plural, same, TextList, textInput } from "./properties-parts";

export interface PropertiesDeps {
  client: CoreClient;
  editor: LibraryEditor<LibSymbolRow>;
  row: LibSymbolRow;
  status(text: string): void;
  chooseFootprint: ChooseFootprint;
}

/** Picks a footprint for @a input, which gets it as if it was typed. */
type PickFootprint = (input: HTMLInputElement) => void;

function withChooser(input: HTMLInputElement, pick: PickFootprint, label?: string) {
  const box = h("div", { className: "entry-box" }, input);
  addChooseButton(box, () => pick(input), label);
  return box;
}

const PAGES = [
  ["general", "General"],
  ["fields", "Fields"],
  ["units", "Units"],
  ["footprints", "Footprints"],
  ["pin-map", "Pin Map"],
  ["files", "Files"],
] as const;
type Page = (typeof PAGES)[number][0];

/** The page each of the core's refusals is about ("at"). */
const PAGE_OF: Record<string, Page> = { name: "general", parent: "general", fields: "fields", units: "units", unitNames: "units", bodyStyleNames: "units", jumperGroups: "footprints", pinMaps: "pin-map", embedded: "files" };

/** KiCad's name for a unit without one of its own (LIB_SYMBOL::LetterSubReference()). */
const letter = (unit: number): string => (unit > 26 ? letter(Math.floor((unit - 1) / 26)) : "") + String.fromCharCode(65 + ((unit - 1) % 26));
// ---- Fields

interface FieldRow extends SymPropertyField {
  was: SymPropertyField | null;
}

class FieldsPage {
  readonly el = h("div", { className: "dlg-stack" });
  private rows: FieldRow[];
  private removed: string[] = [];
  private readonly body = h("tbody");

  constructor(
    private readonly before: SymPropertyField[],
    private readonly pickFootprint: PickFootprint,
  ) {
    const fields = before;
    this.rows = fields.map((f) => ({ ...f, was: f }));
    const head = ["Name", "Value", "Show", "Show Name", ""].map((t) => h("th", { scope: "col", text: t }));
    head[4].setAttribute("aria-label", "Order and delete");
    this.el.append(
      h("div", { className: "net-table-scroll symbol-fields" }, h("table", { className: "net-table", "aria-label": "Fields" }, h("thead", {}, h("tr", {}, ...head)), this.body)),
      h("div", {}, h("button", { type: "button", text: "Add Field", onclick: () => this.add() })),
      note("To set a field's size, alignment, or position, click it on the canvas."),
    );
    this.render();
  }

  private add() {
    this.rows.push({ kiid: "", name: "", text: "", visible: false, nameShown: false, mandatory: false, inheritedFrom: "", was: null });
    this.render();
    this.body.querySelector<HTMLInputElement>("tr:last-child input")?.focus();
  }

  private changed(r: FieldRow) {
    return !r.was || r.name !== r.was.name || r.text !== r.was.text || r.visible !== r.was.visible || r.nameShown !== r.was.nameShown;
  }

  private render() {
    const firstUser = this.rows.findIndex((r) => !r.mandatory);
    this.body.replaceChildren(
      ...this.rows.map((r, i) => {
        const tr = h("tr");
        const label = r.name || "New field";
        const from = h("span", { className: "dlg-note" });
        const sync = () => {
          const inherited = !!r.inheritedFrom && !this.changed(r);
          tr.classList.toggle("inherited", inherited);
          // (Its name is the parent's, and it can't be deleted)
          from.textContent = inherited ? `From ${r.inheritedFrom}` : r.mandatory || !r.inheritedFrom ? "" : `Overrides ${r.inheritedFrom}`;
          from.hidden = !from.textContent;
        };
        const name = r.mandatory || r.inheritedFrom ? h("span", { text: r.name }) : textInput("Field name", r.name);
        if (name instanceof HTMLInputElement) name.addEventListener("input", () => ((r.name = name.value), sync()));
        const text = textInput(`${label}: value`, r.text);
        text.addEventListener("input", () => ((r.text = text.value), sync()));
        const toggle = (what: string, key: "visible" | "nameShown") => {
          const s = new Switch(`${what} ${label}`, r[key], (on) => ((r[key] = on), sync()));
          s.el.classList.add("symbol-bare-switch");
          return s.el;
        };
        const buttons: HTMLElement[] = [];
        if (!r.mandatory) {
          const up = iconButton(`Move ${label} up`, "up", () => this.move(i, -1));
          const down = iconButton(`Move ${label} down`, "down", () => this.move(i, 1));
          up.disabled = i === firstUser;
          down.disabled = i === this.rows.length - 1;
          const remove = iconButton(`Delete ${label}`, "remove", () => {
            if (r.kiid) this.removed.push(r.kiid);
            this.rows.splice(i, 1);
            this.render();
          });
          // (The parent's field: there is nothing of its own to delete)
          remove.disabled = !!r.inheritedFrom;
          buttons.push(up, down, remove);
        }
        tr.append(h("td", {}, name, from), h("td", {}, r.mandatory && r.name === "Footprint" ? withChooser(text, this.pickFootprint) : text), h("td", {}, toggle("Show", "visible")), h("td", {}, toggle("Show the name of", "nameShown")), h("td", {}, h("div", { className: "symbol-row-buttons" }, ...buttons)));
        sync();
        return tr;
      }),
    );
  }

  private move(i: number, by: number) {
    [this.rows[i], this.rows[i + by]] = [this.rows[i + by], this.rows[i]];
    this.render();
    (this.body.children[i + by].querySelector<HTMLElement>(`button[aria-label$=${by < 0 ? "up" : "down"}]:not(:disabled)`) ?? this.body.children[i + by].querySelector("input"))?.focus();
  }

  changes(): SymPropertyChanges["fields"] | undefined {
    const values = (r: FieldRow) =>
      Object.fromEntries((["name", "text", "visible", "nameShown"] as const).filter((k) => !r.was || r[k] !== r.was[k]).map((k) => [k, k === "name" ? r[k].trim() : r[k]]));
    const set = this.rows.filter((r) => r.was && this.changed(r)).map((r) => ({ ...(r.kiid ? { kiid: r.kiid } : { inherited: r.name }), ...values(r) }));
    // (An empty row is no field: KiCad drops it too)
    const add = this.rows.filter((r) => !r.was && (r.name.trim() || r.text)).map(values);
    const left = this.rows.flatMap((r) => r.was ?? []);
    const moved = !same(left, this.before.filter((b) => left.includes(b)));
    const addedInside = this.rows.some((r, i) => !r.was && this.rows.slice(i + 1).some((x) => x.was));
    if (!set.length && !add.length && !this.removed.length && !moved) return undefined;
    return {
      ...(set.length ? { set } : {}),
      ...(add.length ? { add } : {}),
      ...(this.removed.length ? { remove: this.removed } : {}),
      ...(moved || addedInside ? { order: this.rows.filter((r) => !r.mandatory && (r.kiid || !r.was || this.changed(r)) && r.name.trim()).map((r) => r.name.trim()) } : {}),
    };
  }
}

// ---- Pin maps

class PinMapPage {
  readonly el = h("div", { className: "dlg-stack" });
  private maps: SymPinMap[];
  private readonly table = h("table", { className: "net-table", "aria-label": "Pin maps" });
  private readonly scroll = h("div", { className: "net-table-scroll symbol-pin-maps" }, this.table);

  constructor(
    private readonly p: SymProperties,
    symbol: string,
    private readonly pickFootprint: PickFootprint,
  ) {
    this.maps = structuredClone(p.pinMaps);
    this.el.append(
      note(p.pinMapsFrom && !p.pinMaps.length ? `${symbol} uses the pin maps of ${p.pinMapsFrom} until it has its own.` : "Map pins to pads for a footprint whose pad numbers don't match the pin numbers. A pin left empty goes to the pad with its own number."),
      this.scroll,
      h("div", {}, h("button", { type: "button", text: "Add Pin Map", onclick: () => this.add() })),
    );
    this.render();
  }

  private add() {
    let n = 1;
    while (this.maps.some((m) => m.name === `map${n}`)) n++;
    this.maps.push({ name: `map${n}`, footprint: "", pads: {} });
    this.render();
    this.table.querySelector<HTMLInputElement>("thead th:last-child input")?.focus();
  }

  private render() {
    this.scroll.hidden = !this.maps.length;
    const cell = (label: string, value: string, set: (v: string) => void, placeholder = "") => {
      const input = textInput(label, value, placeholder ? { placeholder } : {});
      input.addEventListener("input", () => set(input.value.trim()));
      return input;
    };
    this.table.replaceChildren(
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", { scope: "row", colspan: 2, text: "Map name" }),
          ...this.maps.map((m, i) =>
            h("th", { scope: "col" }, h("div", { className: "symbol-map-head" }, cell("Pin map name", m.name, (v) => (m.name = v)), iconButton(`Remove ${m.name}`, "remove", () => (this.maps.splice(i, 1), this.render())))),
          ),
        ),
        h("tr", {}, h("th", { scope: "row", colspan: 2, text: "Footprint" }), ...this.maps.map((m) => h("td", {}, withChooser(cell(`${m.name}: footprint`, m.footprint, (v) => (m.footprint = v), "Library:Footprint"), this.pickFootprint, `Choose the footprint of ${m.name}`)))),
        h("tr", {}, h("th", { scope: "col", text: "Pin" }), h("th", { scope: "col", text: "Name" }), ...this.maps.map(() => h("th", { scope: "col", text: "Pad" }))),
      ),
      h(
        "tbody",
        {},
        ...this.p.pins.map((pin) =>
          h(
            "tr",
            {},
            h("th", { scope: "row", text: pin.number }),
            h("td", { text: pin.name }),
            // (KiCad: a pin with no pad of its own here is on the pad of its number)
            ...this.maps.map((m) =>
              h("td", {}, cell(`${m.name}: pad of pin ${pin.number}`, m.pads[pin.number] ?? "", (v) => (v && v !== pin.number ? (m.pads[pin.number] = v) : delete m.pads[pin.number]), pin.number)),
            ),
          ),
        ),
      ),
    );
  }

  changes(): SymPinMap[] | undefined {
    return same(this.maps, this.p.pinMaps) ? undefined : this.maps;
  }
}

/** Show @a row's properties, and change them if the library can be edited. */
export async function symbolProperties({ client, editor, row, status, chooseFootprint }: PropertiesDeps) {
  const request = (step: Parameters<typeof client.request<"sharedcopper.symlibdoc.v1.Properties">>[1]) => client.request("sharedcopper.symlibdoc.v1.Properties", step);
  const r = await request({ op: "get", kiid: row.kiid });
  if (!r.ok) throw new Error(r.error);
  const p = r as unknown as SymProperties;
  const editable = editor.editable;
  const derived = p.parent;

  // ---- General
  const name = textInput("Name", p.name);
  const parent = derived && new Combo("Derived from", p.parents.map((x) => x.name), derived.name);
  const keywords = textInput("Keywords", p.keywords, p.keywordsFrom ? { placeholder: p.keywordsFrom.text } : {});
  const power = new Segmented<"" | "global" | "local">("Power symbol", [["", "No"], ["global", "Global"], ["local", "Local"]], p.power, () => syncPower(true));
  power.el.classList.add("compact");
  const flags = {
    excludeFromSim: new Switch("Exclude from simulation", p.excludeFromSim),
    excludeFromBOM: new Switch("Exclude from bill of materials", p.excludeFromBOM),
    excludeFromBoard: new Switch("Exclude from board", p.excludeFromBoard),
    excludeFromPosFiles: new Switch("Exclude from position files", p.excludeFromPosFiles),
  };
  // (KiCad: a power symbol is excluded from all of them)
  const syncPower = (set: boolean) => {
    const on = power.get() !== "";
    for (const s of Object.values(flags)) {
      if (on && set) s.set(true);
      s.el.disabled = on;
    }
  };
  syncPower(false);
  const pins = {
    showPinNumbers: new Switch("Show pin numbers", p.showPinNumbers),
    showPinNames: new Switch("Show pin names", p.showPinNames),
    pinNamesInside: new Switch("Place pin names inside", p.pinNamesInside, (on) => (offset.disabled = !on)),
  };
  const offset = new Entry("Pin name offset", "length", p.pinNameOffset || 508_000);
  offset.disabled = !p.pinNamesInside;
  const general = h(
    "div",
    { className: "dlg-stack" },
    field("Name", name),
    parent && parent.el,
    field("Keywords", keywords, p.keywordsFrom && !p.keywords ? `From ${p.keywordsFrom.name}` : ""),
    ...(derived
      ? [note("Its pins, graphics, units, and attributes come from the parent symbol.")]
      : [
          h("div", { className: "field" }, h("span", { "aria-hidden": "true", text: "Power symbol" }), power.el),
          group("Pin text", h("div", { className: "symbol-switches" }, ...Object.values(pins).map((s) => s.el)), offset.el),
          group("Attributes", h("div", { className: "symbol-switches" }, ...Object.values(flags).map((s) => s.el))),
        ]),
  );

  // (The filters as they are in this dialog now)
  const pickFootprint: PickFootprint = (input) =>
    void chooseFootprint(input.value.trim(), { filters: filters.get(), pins: new Set(p.pins.map((pin) => pin.number)).size }).then(
      (id) => {
        if (!id) return;
        input.value = id;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      (e) => (shell.error.textContent = e instanceof Error ? e.message : String(e)),
    );
  const fields = new FieldsPage(p.fields, pickFootprint);

  // ---- Units and body styles
  const count = new Entry("Number of units", "count", p.units);
  const interchangeable = new Switch("All units are interchangeable", p.interchangeable);
  const unitNames = new Map(Object.entries(p.unitNames).map(([k, v]) => [Number(k), v]));
  const unitRows = h("div", { className: "symbol-units" });
  const unitNote = h("p", { className: "dlg-note", role: "status" });
  const bodyStyles = new Segmented<SymProperties["bodyStyles"]>("Body styles", [["single", "Single"], ["demorgan", "Standard and De Morgan"], ["custom", "Custom"]], p.bodyStyles, () => syncStyles());
  bodyStyles.el.classList.add("compact", "wrap");
  const styleNames = new TextList("Body Style", p.bodyStyleNames, true, () => syncStyles());
  const styleNote = h("p", { className: "dlg-note", role: "status" });
  const unitCount = () => Math.max(1, Math.min(256, count.value() ?? p.units));
  const syncUnits = () => {
    const n = unitCount();
    interchangeable.el.disabled = n < 2;
    unitRows.replaceChildren(
      ...(n < 2
        ? []
        : Array.from({ length: n }, (_, i) => {
            const input = textInput(`Unit ${letter(i + 1)}`, unitNames.get(i + 1) ?? "", { placeholder: letter(i + 1) });
            input.addEventListener("input", () => unitNames.set(i + 1, input.value));
            return field(`Unit ${letter(i + 1)}`, input);
          })),
    );
    const gone = p.units - n;
    unitNote.textContent =
      gone > 0 ? `This deletes ${gone === 1 ? `unit ${letter(p.units)}` : `units ${letter(n + 1)} to ${letter(p.units)}`} and everything in ${gone === 1 ? "it" : "them"}.`
      : gone < 0 ? `Each new unit starts as a copy of unit A.` : "";
    unitNote.hidden = !gone;
  };
  const styleCount = (kind = bodyStyles.get(), names = styleNames.get()) => (kind === "single" ? 1 : kind === "demorgan" ? 2 : names.length);
  const syncStyles = () => {
    styleNames.el.hidden = bodyStyles.get() !== "custom";
    const gone = styleCount(p.bodyStyles, p.bodyStyleNames) - styleCount();
    styleNote.textContent = gone > 0 ? `This deletes the last ${plural(gone, "body style")} and everything in ${gone === 1 ? "it" : "them"}.` : "";
    styleNote.hidden = !styleNote.textContent;
  };
  count.input.addEventListener("input", syncUnits);
  syncUnits();
  syncStyles();
  const units = h(
    "div",
    { className: "dlg-stack" },
    ...(derived
      ? [note("The units and body styles come from the parent symbol.")]
      : [group("Units", count.el, unitNote, interchangeable.el, unitRows), group("Body styles", bodyStyles.el, styleNames.el, styleNote)]),
  );

  // ---- Footprints
  const filters = new TextList("Filter", p.filters, false);
  const duplicates = new Switch("All pins with duplicate numbers are jumpers", p.duplicatePinsAreJumpers);
  const jumpers = new TextList("Jumper Group", p.jumperGroups, false);
  const footprints = h(
    "div",
    { className: "dlg-stack" },
    group("Footprint filters", note(p.filtersFrom ? `From ${p.filtersFrom}, until you change them.` : "Which footprints to offer for this symbol, by name. Use * for any text and ? for a single character, as in SOIC*."), filters.el),
    !derived && group("Pin connections", duplicates.el, note("A jumper group lists pins that are connected inside the part, such as 1, 2."), jumpers.el),
  );

  const pinMap = new PinMapPage(p, row.name, pickFootprint);
  const files = new FilesPage(p.embedded, async (file) => {
    const f = await request({ op: "file", kiid: row.kiid, name: file });
    if (f.data === undefined) throw new Error(f.error);
    return f.data;
  }, status);

  // ---- The dialog
  const pages: Record<Page, HTMLElement> = { general, fields: fields.el, units, footprints, "pin-map": pinMap.el, files: files.el };
  const show = (page: Page) => {
    for (const [k, el] of Object.entries(pages)) el.hidden = k !== page;
    tabs.set(page);
  };
  const tabs = new Segmented<Page>("Pages", PAGES.map(([k, t]): [Page, string] => [k, t]), "general", show);
  tabs.el.classList.add("compact", "wrap");

  /** What was changed, or null when a value isn't right (it's marked, and the error says why). */
  const read = (): SymPropertyChanges | null => {
    const refuse = (page: Page, text: string, input?: HTMLInputElement) => {
      show(page);
      shell.error.textContent = text;
      input?.setAttribute("aria-invalid", "true");
      input?.focus();
      return null;
    };
    const c: SymPropertyChanges = {};
    if (name.value.trim() !== p.name) c.name = name.value.trim();
    if (keywords.value !== p.keywords) c.keywords = keywords.value;
    const changedFields = fields.changes();
    if (changedFields) c.fields = changedFields;
    if (!same(filters.get(), p.filters)) c.filters = filters.get();
    const maps = pinMap.changes();
    if (maps) c.pinMaps = maps;
    const embedded = files.changes();
    if (embedded) c.embedded = embedded;
    if (parent && derived) {
      const picked = parent.get();
      if (picked === null) return refuse("general", "Choose a symbol from this library to derive from.", parent.input);
      const to = p.parents.find((x) => x.name === picked)!;
      if (to.kiid !== derived.kiid) c.parent = to.kiid;
      return c;
    }
    const n = count.value();
    if (n === null || n < 1 || n > 256) return refuse("units", "Enter a number of units from 1 to 256.", count.input);
    if (n !== p.units) c.units = n;
    const names = Object.fromEntries([...unitNames].filter(([u, v]) => u <= n && v.trim()).map(([u, v]) => [String(u), v.trim()]));
    if (!same(Object.entries(names).sort(), Object.entries(p.unitNames).filter(([u]) => Number(u) <= n).sort())) c.unitNames = names;
    if (n > 1 && interchangeable.get() !== p.interchangeable) c.interchangeable = interchangeable.get();
    const kind = bodyStyles.get();
    if (kind !== p.bodyStyles || (kind === "custom" && !same(styleNames.get(), p.bodyStyleNames))) {
      c.bodyStyles = kind;
      c.bodyStyleNames = kind === "custom" ? styleNames.get() : [];
    }
    if (power.get() !== p.power) c.power = power.get();
    for (const [key, s] of Object.entries({ ...flags, ...pins }) as [keyof typeof flags | keyof typeof pins, Switch][]) if (s.get() !== p[key]) c[key] = s.get();
    if (pins.pinNamesInside.get()) {
      const v = offset.value();
      if (v === null || v < 0) return refuse("general", "Pin name offset: enter a length, such as 0.508 mm or 20 mil.", offset.input);
      if (!p.pinNamesInside || offset.input.value !== offsetWas) c.pinNameOffset = v;
    }
    if (duplicates.get() !== p.duplicatePinsAreJumpers) c.duplicatePinsAreJumpers = duplicates.get();
    if (!same(jumpers.get(), p.jumperGroups)) c.jumperGroups = jumpers.get();
    return c;
  };
  const offsetWas = offset.input.value;

  const shell: DialogShell = new DialogShell(
    "symbol-properties",
    `Symbol Properties: ${row.name}`,
    editable ? "OK" : "Done",
    async () => {
      if (!editable) return true;
      shell.error.textContent = "";
      shell.dialog.querySelectorAll("[aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
      const changes = read();
      if (!changes) return false;
      if (!Object.keys(changes).length) return true;
      let at: string | undefined;
      const error = await editor.apply(async () => {
        const done = await request({ op: "set", kiid: row.kiid, changes });
        at = done.at;
        return done as EditResult;
      });
      if (error && at && PAGE_OF[at]) show(PAGE_OF[at]);
      const input = error ? (at === "name" ? name : at === "parent" && parent ? parent.input : at === "units" ? count.input : null) : null;
      input?.setAttribute("aria-invalid", "true");
      input?.focus();
      shell.error.textContent = error && !/[.!?]$/.test(error) ? `${error}.` : error;
      return !error;
    },
    "symbol-properties",
  );
  shell.dialog.classList.add("symbol-properties-dialog");
  shell.body.append(tabs.el, ...Object.values(pages));
  // (What was wrong is being changed)
  shell.body.addEventListener("input", (e) => {
    shell.error.textContent = "";
    (e.target as HTMLElement).removeAttribute("aria-invalid");
  });
  show("general");
  if (!editable) {
    shell.cancel.remove();
    for (const el of Object.values(pages)) for (const c of el.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) if (c.textContent !== "Download") c.disabled = true;
  }
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  shell.open();
  name.focus();
}
