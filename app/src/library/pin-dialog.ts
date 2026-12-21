// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Pin Properties dialog (DIALOG_PIN_PROPERTIES), for a pin of the symbol shown or a new one. The core lists the
// pin's values and KiCad's names for the choices, and sets what was changed here (core-harness/src/sym_tools.h): only
// that, so someone else's change of another value meanwhile stays.

import { Entry, Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu } from "../collab/menu";
import { MenuPick } from "../collab/menu-pick";
import { h } from "../pages/ui";
import type { SymPin, SymToolReply } from "../protocol";

/** Off this grid, a pin is hard to connect a wire to (KiCad's own check): 50 mil, in nm. */
const WIRE_GRID = 1_270_000;

/** Ask for @a reply's pin: the values changed (all of them for a new pin), or null when it's cancelled. */
export async function askPin(reply: SymToolReply, isNew: boolean): Promise<Partial<SymPin> | null> {
  const pin = reply.pin!;
  const choices = reply.choices!;
  let result: Partial<SymPin> | null = null;

  const shell = new DialogShell("pin-properties", isNew ? "New Pin" : "Pin Properties", isNew ? "Place Pin" : "OK", async () => {
    result = read();
    return !!result;
  }, "symbol-pins");
  const menuHost = h("div", { className: "tg-menu-host" });
  shell.dialog.append(menuHost);
  const menu = new PopupMenu(menuHost);

  const text = (label: string, value: string) => {
    const input = h("input", { type: "text", value, autocomplete: "off", spellcheck: "false" });
    return { input, el: h("label", { className: "field" }, h("span", { text: label }), input) };
  };
  const name = text("Name", pin.name);
  const number = text("Number", pin.number);
  const lengths = {
    x: new Entry("X position", "length", pin.x),
    y: new Entry("Y position", "length", pin.y),
    length: new Entry("Pin length", "length", pin.length),
    nameSize: new Entry("Name text size", "length", pin.nameSize),
    numberSize: new Entry("Number text size", "length", pin.numberSize),
  };
  const type = new MenuPick(menu, "Electrical type", choices.types, pin.type);
  const shape = new MenuPick(menu, "Graphic style", choices.shapes, pin.shape);
  const orientation = new Segmented<string>("Orientation", choices.orientations.map((o, i): [string, string] => [String(i), o]), String(pin.orientation));
  orientation.el.classList.add("compact", "wrap");
  const visible = new Switch("Visible", pin.visible);
  const allUnits = new Switch("Common to all units", pin.allUnits);
  const allBodyStyles = new Switch("Common to all body styles", pin.allBodyStyles);

  const offGrid = h("p", { className: "dlg-note", role: "status" });
  const checkGrid = () => {
    const at = [lengths.x.value(), lengths.y.value()];
    offGrid.textContent = at.every((v) => v === null || v % WIRE_GRID === 0) ? "" : "Off the 1.27 mm (50 mil) grid, a pin is hard to connect wires to.";
    offGrid.hidden = !offGrid.textContent;
  };
  for (const e of [lengths.x, lengths.y]) e.input.addEventListener("input", checkGrid);
  checkGrid();

  // ---- Alternate functions (a symbol has these or body styles, not both)
  type Alt = { row: HTMLElement; name: HTMLInputElement; type: MenuPick; shape: MenuPick };
  const alts: Alt[] = [];
  const altRows = h("div", { className: "pin-alts" });
  const addAlt = (a: SymPin["alternates"][number]) => {
    const input = h("input", { type: "text", value: a.name, autocomplete: "off", spellcheck: "false", "aria-label": "Alternate function's name" });
    const t = new MenuPick(menu, "Electrical type", choices.types, a.type);
    const s = new MenuPick(menu, "Graphic style", choices.shapes, a.shape);
    const remove = h("button", { type: "button", className: "icon-btn danger-hover", "aria-label": "Remove Alternate Function" });
    remove.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
    const row = h("div", { className: "pin-alt" }, input, t.el, s.el, remove);
    const alt = { row, name: input, type: t, shape: s };
    remove.addEventListener("click", () => {
      alts.splice(alts.indexOf(alt), 1);
      row.remove();
      add.focus();
    });
    alts.push(alt);
    altRows.append(row);
    return input;
  };
  for (const a of pin.alternates) addAlt(a);
  const add = h("button", { type: "button", text: "Add Alternate Function", onclick: () => addAlt({ name: "", type: type.get(), shape: shape.get() }).focus() });

  const labelled = (label: string, control: HTMLElement) => h("div", { className: "field" }, h("span", { "aria-hidden": "true", text: label }), control);
  shell.body.append(
    h("div", { className: "pin-pair" }, number.el, name.el),
    h("div", { className: "pin-pair" }, labelled("Electrical type", type.el), labelled("Graphic style", shape.el)),
    labelled("Orientation", orientation.el),
    h("div", { className: "pin-pair" }, lengths.x.el, lengths.y.el),
    offGrid,
    h("div", { className: "pin-three" }, lengths.length.el, lengths.nameSize.el, lengths.numberSize.el),
    h("div", { className: "pin-switches" }, visible.el, (reply.units ?? 1) > 1 && allUnits.el, (reply.bodyStyles ?? 1) > 1 && allBodyStyles.el),
  );
  const hasAlts = (reply.bodyStyles ?? 1) === 1;
  if (hasAlts) shell.body.append(h("div", { className: "props-group", text: "Alternate functions" }), altRows, h("div", {}, add));
  if (reply.synchronized && !isNew && !pin.allUnits)
    shell.body.append(h("p", { className: "dlg-note", text: "Sync Pins is on: matching pins in the other units change too." }));

  /** The values, or null when one isn't right (it's marked). */
  function read(): Partial<SymPin> | null {
    const nm: Partial<SymPin> = {};
    for (const [key, e] of Object.entries(lengths) as [keyof typeof lengths, Entry][]) {
      const v = e.value();
      if (v === null || (v < 0 && key !== "x" && key !== "y")) {
        shell.error.textContent = v === null ? `${e.label}: enter a length, such as 2.54 or 100 mil.` : `${e.label} can't be negative.`;
        e.input.setAttribute("aria-invalid", "true");
        e.input.focus();
        return null;
      }
      nm[key] = v;
    }
    const unnamed = alts.find((a) => !a.name.value.trim());
    if (unnamed) {
      shell.error.textContent = "Give each alternate function a name.";
      unnamed.name.focus();
      return null;
    }
    const now: Partial<SymPin> = {
      ...nm,
      name: name.input.value,
      number: number.input.value,
      type: type.get(),
      shape: shape.get(),
      orientation: Number(orientation.get()),
      visible: visible.get(),
      allUnits: allUnits.get(),
      allBodyStyles: allBodyStyles.get(),
      ...(hasAlts ? { alternates: alts.map((a) => ({ name: a.name.value.trim(), type: a.type.get(), shape: a.shape.get() })) } : {}),
    };
    if (isNew) return now;
    // (An entry shows a length to 0.0001 mm: one that wasn't touched isn't a change)
    for (const [key, e] of Object.entries(lengths) as [keyof typeof lengths, Entry][]) if (e.input.value === e.input.defaultValue) delete now[key];
    return Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(pin[k as keyof SymPin])));
  }
  for (const e of Object.values(lengths)) e.input.defaultValue = e.input.value;

  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  const closed = shell.closed();
  shell.open();
  number.input.select();
  return (await closed) === "ok" ? result : null;
}
