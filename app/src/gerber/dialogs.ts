// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Gerber viewer's dialogs: a layer's color and place, how a drill file writes its numbers, a layer as an image, two
// layers compared, and a board made from the layers.

import { Entry, labelled, row, Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { hexColor, NetColorDialog } from "../collab/net-color-dialog";
import type { HelpTopic } from "../help";
import { caret, h } from "../pages/ui";
import { saveBlob } from "../save-blob";
import type { GerberDoc } from "./doc";
import { boardLayerTitle, fileName, fromUnit, inUnit, layerTitle, unitName } from "./names";
import type { DrillFormat, GerberCompared, GerberLayer } from "./types";

const note = (text: string) => h("p", { className: "dlg-note", text });

/** A button that has one of many choices on it, and opens them as a menu. */
class Choice<T extends string> {
  readonly el = h("button", { type: "button", className: "gv-choice", "aria-haspopup": "menu", "aria-expanded": "false" });
  private readonly menu: PopupMenu;

  constructor(
    dialog: HTMLElement,
    private readonly name: string,
    private value: T,
    private readonly text: (v: T) => string,
    items: () => MenuItem[],
    private readonly onChange: (v: T) => void = () => undefined,
  ) {
    // (In the dialog: what is outside of a modal one can't be clicked)
    this.menu = new PopupMenu(dialog);
    this.el.addEventListener("click", () => {
      const r = this.el.getBoundingClientRect();
      const d = dialog.getBoundingClientRect();
      const closed = () => this.el.setAttribute("aria-expanded", "false");
      this.el.setAttribute("aria-expanded", "true");
      this.menu.open({
        at: { x: r.left - d.left, y: r.bottom - d.top + dialog.scrollTop + 2 },
        label: name,
        returnFocus: this.el,
        items: items(),
        onChoose: (id) => (closed(), this.set(id as T, true)),
        onCancel: closed,
      });
    });
    this.sync();
  }

  get() {
    return this.value;
  }

  set(v: T, fromUser = false) {
    this.value = v;
    this.sync();
    if (fromUser) this.onChange(v);
  }

  private sync() {
    const text = this.text(this.value);
    this.el.replaceChildren(h("span", { text }), caret());
    this.el.setAttribute("aria-label", `${this.name}: ${text}`);
  }
}

/** The board layers a file can go on, in groups. */
function boardLayers(inner: number): MenuItem[] {
  const entry = (id: string) => ({ id, label: boardLayerTitle(id), key: id, accel: "" });
  const sides = (what: string[]) => what.flatMap((w) => [entry(`F.${w}`), entry(`B.${w}`)]);
  return [
    { id: "", label: "Leave Out", accel: "" },
    { id: "holes", label: "Holes", accel: "" },
    entry("Edge.Cuts"),
    "separator",
    entry("F.Cu"),
    { id: "inner", label: "Inner Copper", accel: "", submenu: Array.from({ length: inner }, (_, i) => entry(`In${i + 1}.Cu`)) },
    entry("B.Cu"),
    "separator",
    { id: "tech", label: "Mask, Paste, and Silkscreen", accel: "", submenu: sides(["Mask", "Paste", "SilkS", "Adhes"]) },
    { id: "more", label: "Drawings and Other", accel: "", submenu: [...sides(["CrtYd", "Fab"]), entry("Dwgs.User"), entry("Cmts.User"), entry("Eco1.User"), entry("Eco2.User"), entry("Margin"), ...Array.from({ length: 9 }, (_, i) => entry(`User.${i + 1}`))] },
  ];
}

export class GerberDialogs {
  private readonly picker = new NetColorDialog({ id: "layer-color", clearable: true, clear: "Use Default Color" });

  constructor(
    private readonly doc: GerberDoc,
    /** What the files are called together, for a file made from them. */
    private readonly title: () => string,
    private readonly status: (text: string) => void,
    /** Two layers are being compared, or not any more (null). */
    private readonly comparing: (c: { from: GerberLayer; to: GerberLayer; result: GerberCompared } | null) => void,
  ) {}

  color(l: GerberLayer) {
    this.picker.open(
      `Color of ${layerTitle(l)}`,
      l.color,
      async (color) => {
        await this.doc.setColor(l, color && hexColor(color));
        return null;
      },
      l.ownColor,
    );
  }

  /** A dialog made for one use. */
  private show(help: HelpTopic, id: string, title: string, ok: string, submit: () => Promise<boolean>, fill: (shell: DialogShell) => void) {
    const shell = new DialogShell(id, title, ok, submit, help);
    fill(shell);
    void shell.closed().then(() => shell.dialog.remove());
    shell.open();
  }

  position(l: GerberLayer) {
    const { units } = this.doc;
    const unit = unitName(units);
    const x = new Entry("Right", "number", inUnit(l.offset[0], units), { unit, reset: { label: "Reset the move to the right", run: () => x.setValue(0) } });
    const y = new Entry("Up", "number", inUnit(-l.offset[1], units), { unit, reset: { label: "Reset the move up", run: () => y.setValue(0) } });
    const turn = new Entry("Rotation (counterclockwise)", "angle", l.rotation, { reset: { label: "Reset the rotation", run: () => turn.setValue(0) } });
    this.show(
      "gerber-position", "layer-position",
      `Position of ${layerTitle(l)}`,
      "Apply",
      async () => {
        const [dx, dy, a] = [x.value(), y.value(), turn.value()];
        if (dx === null || dy === null || a === null) return false;
        await this.doc.place(l, [fromUnit(dx, units), dy ? -fromUnit(dy, units) : 0], a);
        return true;
      },
      ({ body }) => body.append(note("Lines up a file that was made with another origin. Nothing in the file changes."), row(x.el, y.el), turn.el),
    );
  }

  drillFormat(l: GerberLayer) {
    const whole = new Entry("Integer digits", "count", l.format[0]);
    const decimals = new Entry("Decimal digits", "count", l.format[1]);
    const mm = new Segmented<"mm" | "in">(
      "Units",
      [
        ["mm", "Millimeters"],
        ["in", "Inches"],
      ],
      l.mm ? "mm" : "in",
      // (What most tools write)
      (unit) => (whole.setValue(unit === "mm" ? 3 : 2), decimals.setValue(unit === "mm" ? 3 : 4)),
    );
    const zeros = new Segmented<"trailing" | "leading">(
      "Suppressed zeros",
      [
        ["leading", "Leading"],
        ["trailing", "Trailing"],
      ],
      "leading",
    );
    this.show(
      "gerber-drill", "drill-format",
      "Drill File Format",
      "Apply",
      async () => {
        const [integer, mantissa] = [whole.value(), decimals.value()];
        if (!integer || !mantissa || integer > 6 || mantissa > 6) throw new Error("Use 1 to 6 digits on each side of the decimal point.");
        const drill: DrillFormat = { mm: mm.get() === "mm", leadingZeros: zeros.get() === "trailing", integer, mantissa };
        const { ok } = await this.doc.client.request("sharedcopper.gerber.v1.Reread", { layer: l.id, drill });
        if (!ok) throw new Error("The file couldn't be read this way.");
        await this.doc.pick([]);
        await this.doc.refresh();
        return true;
      },
      ({ body }) =>
        body.append(
          note(`${fileName(l.name)} doesn't say how its numbers are written. If the holes are the wrong size or in the wrong place, choose what your design tool wrote.`),
          ...(l.assumed?.includes("units") ? [labelled("Units", mm.el)] : []),
          ...(l.assumed?.includes("zeros") ? [labelled("Suppressed zeros", zeros.el)] : []),
          ...(l.assumed?.includes("digits") ? [row(whole.el, decimals.el)] : []),
        ),
    );
  }

  picture(l: GerberLayer) {
    type Colors = "black" | "white" | "layer";
    const colors = new Segmented<Colors>(
      "Colors",
      [
        ["black", "Black on white"],
        ["white", "White on black"],
        ["layer", "Layer color"],
      ],
      "black",
    );
    const dpi = new Entry("Resolution", "count", 600, { unit: "dpi" });
    const smooth = new Switch("Smooth edges", true);
    const size = note("");
    const pixels = () => {
      const d = dpi.value();
      return d && l.bbox ? ([l.bbox[2], l.bbox[3]].map((nm) => Math.ceil((nm / 25.4e6) * d)) as [number, number]) : null;
    };
    const show = () => {
      const p = pixels();
      size.textContent = p ? `${p[0].toLocaleString("en")} × ${p[1].toLocaleString("en")} pixels` : "";
    };
    this.show(
      "gerber-image", "layer-image",
      `Save ${layerTitle(l)} as an Image`,
      "Save PNG",
      async () => {
        const d = dpi.value();
        const p = pixels();
        if (!d || d < 25 || d > 9600) throw new Error("Use a resolution from 25 to 9,600\u00a0dpi.");
        if (p && p[0] * p[1] > 200e6) throw new Error("That image would be too large. Use a lower resolution.");
        const how = { black: ["#000000", "#ffffff"], white: ["#ffffff", "#000000"], layer: [l.color, null] }[colors.get()] as [string, string | null];
        const { data } = await this.doc.client.request("sharedcopper.gerber.v1.Png", { layer: l.id, dpi: d, antialias: smooth.get(), foreground: how[0], background: how[1] });
        saveBlob(new Blob([data], { type: "image/png" }), `${fileName(l.name).replace(/\.[^.]*$/, "")}.png`);
        return true;
      },
      ({ body }) => {
        dpi.input.addEventListener("input", show);
        show();
        body.append(labelled("Colors", colors.el), note("Layer color has a transparent background."), dpi.el, size, smooth.el);
      },
    );
  }

  /** Compare @a l with another layer, or two layers there are. */
  compare(l?: GerberLayer) {
    const { layers } = this.doc;
    // (Another version of the same layer, when both are open)
    const other = (a: GerberLayer) => layers.find((o) => o !== a && layerTitle(o) === layerTitle(a));
    const from = l ?? this.doc.active ?? layers.find(other) ?? layers[0];
    const to = other(from) ?? layers.find((o) => o !== from)!;
    let before: Choice<string>;
    let after: Choice<string>;
    const align = new Switch("Line up the layers first (for files with different origins)", false);
    this.show(
      "gerber-compare", "compare-layers",
      "Compare Two Layers",
      "Compare",
      async () => {
        const [a, b] = [Number(before.get()), Number(after.get())];
        if (a === b) throw new Error("Choose two different layers.");
        const { compared } = await this.doc.client.request("sharedcopper.gerber.v1.Compare", { from: a, to: b, align: align.get() });
        if (!compared) throw new Error("These layers couldn't be compared.");
        this.comparing({ from: this.doc.layer(a)!, to: this.doc.layer(b)!, result: compared });
        return true;
      },
      ({ body, dialog }) => {
        const text = (id: string) => {
          const o = this.doc.layer(Number(id))!;
          const title = layerTitle(o);
          return title === fileName(o.name) ? title : `${title} (${fileName(o.name)})`;
        };
        const items = () => layers.map((o) => ({ id: String(o.id), label: text(String(o.id)), accel: "" }));
        before = new Choice(dialog, "Before", String(from.id), text, items);
        after = new Choice(dialog, "After", String(to.id), text, items);
        body.append(note("Shows what was added and what was removed. To compare two versions of a board, open both sets of files."), labelled("Before", before.el), labelled("After", after.el), align.el);
      },
    );
  }

  async stopComparing() {
    await this.doc.client.request("sharedcopper.gerber.v1.Compare", null);
    this.comparing(null);
  }

  /** A board from the layers. */
  toBoard() {
    const { layers, job } = this.doc;
    const innerOf = (name: string) => Number(/^In(\d+)\.Cu$/.exec(name)?.[1] ?? 0);
    const choices: [GerberLayer, Choice<string>][] = [];
    this.show(
      "gerber-board", "gerbers-to-board",
      "Make a Board",
      "Save Board",
      async () => {
        const chosen = choices.map(([l, c]) => [l.id, c.get() || null] as const);
        if (!chosen.some(([, to]) => to)) throw new Error("Choose a board layer for at least one file.");
        const inner = Math.max(0, ...chosen.map(([, to]) => innerOf(to ?? "")));
        // (Copper layers come in pairs)
        const copperLayers = Math.max(job?.copperLayers ?? 2, 2, 2 * Math.ceil((inner + 2) / 2));
        const { data } = await this.doc.client.request("sharedcopper.gerber.v1.ToBoard", { layers: Object.fromEntries(chosen), copperLayers });
        const name = `${this.title().replace(/\.(zip|gbrjob)$/i, "").replace(/[\\/:*?"<>|]+/g, "-") || "board"}.kicad_pcb`;
        saveBlob(new Blob([data], { type: "application/octet-stream" }), name);
        this.status(`Saved ${name}`);
        return true;
      },
      ({ body, dialog }) => {
        dialog.classList.add("gv-to-board");
        for (const l of layers) choices.push([l, new Choice<string>(dialog, `Board layer for ${fileName(l.name)}`, l.boardLayer ?? "", (v) => (v ? (v === "holes" ? "Holes" : boardLayerTitle(v)) : "Leave Out"), () => boardLayers(30))]);
        body.append(
          note("Saves the open layers as a KiCad board file (.kicad_pcb), to look things up or redraw the board. It has tracks, vias, and shapes, but no footprints, nets, or schematic."),
          h("div", { className: "gv-board-layer gv-board-head", "aria-hidden": "true" }, h("span", { text: "File" }), h("span", { text: "Board layer" })),
          h("div", { className: "gv-board-layers" }, ...choices.map(([l, c]) => h("div", { className: "gv-board-layer" }, h("span", { className: "gv-path", text: fileName(l.name) }), c.el))),
        );
      },
    );
  }
}
