// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Gerber viewer's left panel: what is measured, what was clicked, the active layer's file, the board as the job file
// has it, and what's in all of the files (nets, parts, functions, apertures). A net, part, function, or aperture named
// anywhere in it is a button that highlights it.

import { Segmented } from "../collab/controls";
import { iconSvg } from "../icons";
import { copyAction, h } from "../pages/ui";
import type { GerberDoc } from "./doc";
import { apertureCode, apertureText, fileName, functionTitle, itemTitle, layerTitle, lengthText, unitName } from "./names";
import type { MeasureTool } from "./tools";
import type { GerberHighlight, GerberItem, GerberLayer, Vec } from "./types";
import { tapText } from "../fingers";

type Tab = "nets" | "components" | "functions" | "apertures";
type Row = { h: GerberHighlight; title: string; note?: string; items: number; search: string; color?: string };

/** At most this many rows of a list are shown: the filter finds the rest. */
const LISTED = 300;

const NO_NET = "No net";
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

export class GerberInspector {
  private readonly rulerCard = h("section", { className: "panel-card", "aria-label": "Measurement", hidden: true });
  private readonly itemCard = h("section", { className: "panel-card gv-item", "aria-label": "Selection" });
  private readonly layerCard = h("section", { className: "panel-card", "aria-label": "Active layer", hidden: true });
  private readonly boardCard = h("section", { className: "panel-card", "aria-label": "Board", hidden: true });
  private readonly list = h("div", { className: "gv-list", role: "group" });
  private readonly count = h("p", { className: "empty-note", role: "status" });
  private readonly filter = h("input", { type: "search", autocomplete: "off", spellcheck: "false" });
  private readonly tabs: Segmented<Tab>;
  private tab: Tab = "nets";

  constructor(
    host: HTMLElement,
    private readonly doc: GerberDoc,
    private readonly measure: MeasureTool,
    private readonly failed: (e: unknown) => void,
  ) {
    this.tabs = new Segmented<Tab>(
      "What to list",
      [
        ["nets", "Nets"],
        ["components", "Parts"],
        ["functions", "Uses"],
        ["apertures", "Apertures"],
      ],
      this.tab,
      (t) => {
        this.tab = t;
        this.filter.value = "";
        this.renderList();
      },
    );
    this.tabs.el.classList.add("compact");
    this.filter.addEventListener("input", () => this.renderList());
    // (A click anywhere in the list highlights: one listener for hundreds of rows)
    host.append(
      this.rulerCard,
      this.itemCard,
      this.layerCard,
      this.boardCard,
      h("section", { className: "panel-card gv-lists", "aria-label": "In These Files" }, h("div", { className: "card-head" }, h("h2", { text: "In These Files" })), this.tabs.el, this.filter, this.count, this.list),
    );
    doc.onChange((what) => {
      if (what === "layers" || what === "picked" || what === "highlight" || what === "options") this.renderItem();
      if (what === "layers" || what === "options") this.renderLayer();
      if (what === "layers") this.renderBoard();
      if (what === "lists") this.renderList();
      if (what === "highlight") this.markList();
    });
    this.renderItem();
  }

  // ---- Pieces

  /** A length in the unit in use. */
  private length(nm: number): (Node | string)[] {
    const { units } = this.doc;
    return [lengthText(nm, units), h("span", { className: "unit", text: `\u00a0${unitName(units)}` })];
  }

  /** A place as the files have it: y up. */
  private place([x, y]: Vec): (Node | string)[] {
    const { units } = this.doc;
    return [lengthText(x, units), ", ", ...this.length(-y)];
  }

  private line(label: string, ...value: (Node | string)[]) {
    return h("div", { className: "health-row" }, h("span", { className: "health-label", text: label }), h("span", { className: "health-val" }, ...value));
  }

  /** What @a h names, as the button that highlights it. */
  private mark(highlight: GerberHighlight, text: string) {
    const on = this.doc.highlights(highlight);
    return h("button", {
      type: "button",
      className: "gv-mark",
      "aria-pressed": String(on),
      "aria-label": `Highlight ${text}`,
      text,
      onclick: () => void this.doc.highlight(highlight).catch(this.failed),
    });
  }

  /** @a kind: what the card is about, over a title that is only a name. */
  private head(title: string, kind: string, ...actions: (Node | null)[]) {
    const name = h("h2", { text: title });
    return h("div", { className: "card-head" }, kind ? h("div", { className: "gv-head" }, h("p", { className: "gv-kind", text: kind }), name) : name, h("span", { className: "gv-head-actions" }, ...actions));
  }

  private iconButton(name: "close", label: string, run: () => void) {
    const b = h("button", { type: "button", className: "icon-btn", "aria-label": label, onclick: run });
    b.innerHTML = iconSvg(name);
    return b;
  }

  // ---- The ruler

  renderRuler(active: boolean) {
    const m = this.measure.measured;
    this.rulerCard.hidden = !active;
    // (A click measures now: nothing to say about selecting)
    this.itemCard.hidden = active && !this.doc.item;
    if (!active) return;
    const { units } = this.doc;
    const angle = m && `${+m.angle.toFixed(2)}`;
    this.rulerCard.replaceChildren(
      this.head("Measurement", "", m && this.measure.done ? copyAction(this.rulerText, "Copy", "Copy the measurement") : null),
      ...(m
        ? [
            this.line("Distance", h("strong", { text: lengthText(m.distance, units, true) }), h("span", { className: "unit", text: `\u00a0${unitName(units)}` })),
            this.line("X", lengthText(m.dx, units, true), h("span", { className: "unit", text: `\u00a0${unitName(units)}` })),
            this.line("Y", lengthText(m.dy, units, true), h("span", { className: "unit", text: `\u00a0${unitName(units)}` })),
            this.line("Angle", angle!, h("span", { className: "unit", text: "°" })),
          ]
        : [h("p", { className: "empty-note", text: tapText("Click two points, or drag between them. The ends snap to centers, line ends, and corners.") })]),
      h("p", { className: "empty-note", text: "Hold Ctrl to measure without snapping, or Shift for 45° steps." }),
    );
  }

  /** The ruler's figures, as text. */
  get rulerText(): string {
    const m = this.measure.measured;
    const { units } = this.doc;
    const len = (nm: number) => `${lengthText(nm, units)} ${unitName(units)}`;
    return m ? `Distance ${len(m.distance)}\nX ${len(m.dx)}\nY ${len(m.dy)}\nAngle ${+m.angle.toFixed(2)}°` : "";
  }

  // ---- What was clicked

  private renderItem() {
    const { doc } = this;
    const { item, picked, at } = doc;
    this.itemCard.hidden = !item && !this.rulerCard.hidden;
    if (!item) {
      this.itemCard.replaceChildren(this.head("Selection", ""), h("p", { className: "empty-note", text: tapText("Click anything in the files to see its net, part, and size.") }));
      return;
    }
    const layer = doc.layer(item.layer);
    const rows: Node[] = [];
    if (layer) rows.push(this.line("Layer", this.layerName(layer)));
    if (item.net !== undefined) rows.push(this.line("Net", this.mark({ net: item.net }, item.net || NO_NET)));
    if (item.component) rows.push(this.line("Part", this.mark({ component: item.component }, item.component)));
    if (item.pad) rows.push(this.line("Pin", item.pinFunction ? `${item.pad} (${item.pinFunction})` : item.pad));
    if (item.function) rows.push(this.line("Use", this.mark({ function: item.function }, functionTitle(item.function))));
    if (item.aperture && item.dcode !== undefined) {
      const text = apertureText(item.aperture, doc.units, layer?.drill);
      rows.push(this.line(layer?.drill ? "Tool" : "Aperture", this.mark({ layer: item.layer, dcode: item.dcode }, apertureCode(item.dcode, layer?.drill)), ` ${text}`));
    }
    if (item.at) rows.push(this.line("Center", ...this.place(item.at)));
    if (item.shape === "circle" || item.shape === "arc") {
      if (item.center) rows.push(this.line("Center", ...this.place(item.center)));
      if (item.radius) rows.push(this.line("Radius", ...this.length(item.radius)));
    }
    if (item.start && item.shape !== "circle") rows.push(this.line("Start", ...this.place(item.start)));
    if (item.end && item.shape !== "circle") rows.push(this.line("End", ...this.place(item.end)));
    if (item.width) rows.push(this.line("Width", ...this.length(item.width)));
    if (item.length) rows.push(this.line("Length", ...this.length(item.length)));
    if (item.shape === "region") rows.push(this.line("Size", lengthText(item.bbox[2], doc.units), " × ", ...this.length(item.bbox[3])));
    this.itemCard.replaceChildren(
      this.head(itemTitle(item, layer), "", this.iconButton("close", "Clear selection", () => void doc.pick([]).catch(this.failed))),
      h("div", { className: "gv-facts" }, ...rows),
      ...(picked.length > 1 ? [h("div", { className: "dock-subhead", text: `${plural(picked.length, "item")} at this point` }), h("div", { className: "gv-stack", role: "group", "aria-label": "Items at this point" }, ...picked.map((p, i) => this.stacked(p, i, i === at)))] : []),
    );
  }

  private layerName(l: GerberLayer) {
    const swatch = h("span", { className: "swatch", "aria-hidden": "true" });
    swatch.style.background = l.color;
    return h("span", { className: "gv-on-layer" }, swatch, h("span", { text: layerTitle(l) }));
  }

  /** One of the items under the click: picked, it's the one shown. */
  private stacked(item: GerberItem, i: number, on: boolean) {
    const layer = this.doc.layer(item.layer);
    const b = h("button", { type: "button", className: "gv-row", "aria-pressed": String(on), onclick: () => void this.doc.pick(this.doc.picked, i).catch(this.failed) });
    if (layer) b.append(this.layerName(layer));
    b.append(h("span", { className: "gv-row-note", text: itemTitle(item, layer) }));
    return b;
  }

  // ---- The active layer's file

  private renderLayer() {
    const l = this.doc.active;
    this.layerCard.hidden = !l;
    if (!l) return;
    const { units } = this.doc;
    const kind = l.drill ? "Drill file" : l.x2 ? "Gerber X2" : "Gerber";
    const [whole, decimals] = l.format;
    const rows = [
      this.line("File", h("span", { className: "gv-path", text: l.archive ? `${l.archive}: ${l.name}` : l.name })),
      this.line("Format", `${kind}, ${l.mm ? "mm" : "in"}, ${whole}.${decimals} format`),
      this.line("Items", l.items.toLocaleString("en")),
    ];
    if (l.bbox) rows.push(this.line("Size", lengthText(l.bbox[2], units), " × ", ...this.length(l.bbox[3])));
    if (l.polarity === "negative") rows.push(this.line("Polarity", "Negative"));
    if (l.offset[0] || l.offset[1]) rows.push(this.line("Moved by", ...this.place(l.offset)));
    if (l.rotation) rows.push(this.line("Rotated by", `${l.rotation}`, h("span", { className: "unit", text: "°" })));
    if (l.part) rows.push(this.line("Part", l.part));
    const troubles = [
      ...(l.missingApertures ? [l.missingApertures === "all" ? "The file doesn't define its apertures, so its shapes and sizes are wrong." : "The file doesn't define some of its apertures, so their shapes and sizes are wrong."] : []),
      ...l.messages,
    ];
    this.layerCard.replaceChildren(
      this.head(layerTitle(l), "Active layer", this.iconButton("close", "Clear active layer", () => void this.doc.activate(null).catch(this.failed))),
      h("div", { className: "gv-facts" }, ...rows),
      ...(troubles.length ? [h("div", { className: "dock-subhead", text: "Problems in the file" }), h("ul", { className: "gv-troubles" }, ...troubles.slice(0, 20).map((t) => h("li", { text: t })), troubles.length > 20 ? h("li", { text: `And ${troubles.length - 20} more` }) : null)] : []),
    );
  }

  // ---- The job file

  private renderBoard() {
    const { job } = this.doc;
    this.boardCard.hidden = !job;
    if (!job) return;
    const missing = job.files.filter((f) => !f.open).map((f) => fileName(f.name));
    const rows: Node[] = [];
    if (job.revision) rows.push(this.line("Revision", job.revision));
    if (job.size[0]) rows.push(this.line("Size", lengthText(job.size[0], this.doc.units), " × ", ...this.length(job.size[1])));
    if (job.copperLayers) rows.push(this.line("Copper layers", String(job.copperLayers)));
    if (job.thickness) rows.push(this.line("Thickness", ...this.length(job.thickness)));
    if (job.finish) rows.push(this.line("Finish", job.finish));
    this.boardCard.replaceChildren(
      this.head(job.name || "Board", job.name ? "Board" : ""),
      h("div", { className: "gv-facts" }, ...rows),
      ...(missing.length ? [h("p", { className: "empty-note", text: `The job file also lists ${plural(missing.length, "file")} that ${missing.length === 1 ? "isn't" : "aren't"} open: ${missing.join(", ")}` })] : []),
    );
  }

  // ---- What's in the files

  private rows(): Row[] {
    const { lists, units } = this.doc;
    switch (this.tab) {
      case "nets":
        return lists.nets.map(({ name, items }) => ({ h: { net: name }, title: name || NO_NET, items, search: name || NO_NET }));
      case "components":
        return lists.components.map(({ name, items }) => ({ h: { component: name }, title: name, items, search: name }));
      case "functions":
        return lists.functions.map(({ name, items }) => ({ h: { function: name }, title: functionTitle(name), items, search: `${name} ${functionTitle(name)}` }));
      case "apertures":
        return lists.apertures.map((a) => {
          const layer = this.doc.layer(a.layer);
          const code = apertureCode(a.dcode, layer?.drill);
          const note = apertureText(a, units, layer?.drill);
          const use = a.function ? functionTitle(a.function) : "";
          return { h: { layer: a.layer, dcode: a.dcode }, title: code, note: [note, use].filter(Boolean).join(" · "), items: a.items, search: `${code} ${note} ${use} ${layer ? layerTitle(layer) : ""}`, color: layer?.color };
        });
    }
  }

  private renderList() {
    const all = this.rows();
    const what = { nets: "nets", components: "parts", functions: "uses", apertures: "apertures" }[this.tab];
    const words = this.filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter((r) => words.every((w) => r.search.toLowerCase().includes(w)));
    this.filter.placeholder = `Find ${what}`;
    this.filter.setAttribute("aria-label", `Find ${what}`);
    this.filter.hidden = !all.length;
    this.list.setAttribute("aria-label", what[0].toUpperCase() + what.slice(1));
    this.count.textContent = !all.length
      ? { nets: "These files don't name their nets. Gerber X2 files do.", components: "These files don't name their parts. Gerber X2 files do.", functions: "These files don't say what their shapes are for. Gerber X2 files do.", apertures: "No apertures." }[this.tab]
      : found.length > LISTED
        ? `The first ${LISTED} of ${found.length.toLocaleString("en")}. Type to narrow it down.`
        : words.length && !found.length
          ? `No ${what} match.`
          : "";
    this.count.hidden = !this.count.textContent;
    this.list.replaceChildren(
      ...found.slice(0, LISTED).map((r) => {
        const b = h("button", { type: "button", className: "gv-row", "aria-pressed": String(this.doc.highlights(r.h)), "data-h": JSON.stringify(r.h), onclick: () => void this.doc.highlight(r.h).catch(this.failed) });
        if (r.color) {
          const swatch = h("span", { className: "swatch", "aria-hidden": "true" });
          swatch.style.background = r.color;
          b.append(swatch);
        }
        b.append(h("span", { className: "gv-row-title", text: r.title }));
        if (r.note) b.append(h("span", { className: "gv-row-note", text: r.note }));
        b.append(h("span", { className: "gv-row-count", "aria-label": plural(r.items, "item"), text: r.items.toLocaleString("en") }));
        return b;
      }),
    );
  }

  private markList() {
    const now = JSON.stringify(this.doc.options.highlight ?? null);
    for (const b of this.list.children as HTMLCollectionOf<HTMLElement>) b.setAttribute("aria-pressed", String(b.dataset.h === now));
  }

  /** Put the pointer in the list's filter, on @a tab. */
  find(tab: Tab) {
    this.tab = tab;
    this.tabs.set(tab);
    this.filter.value = "";
    this.renderList();
    this.filter.focus();
  }
}
