// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin's plot (view.ts, "plot"): lines over one pair of axes, with every line's value where the pointer is (or where
// the arrow keys put it), and the same numbers as a table. The colors are plugins.css's --series-1 to -8, in that order.

import type { Axis, PlotView } from "../../../plugins/api/src/views";
import { h } from "../pages/ui";
import type { Drawn } from "./draw";
import { s } from "./drawing";
import { show } from "./quantity";

const HEIGHT = 220;
const PAD = { top: 12, right: 14, bottom: 38 };
const seriesColor = (i: number) => `var(--series-${(i % 8) + 1})`;
/** Do @a axis's values get prefixes? */
export const prefixed = (axis: Axis) => axis.si ?? (!!axis.unit && !/[%°²³/]|^dB/.test(axis.unit));
/** A value with its unit, and the prefix that suits it. */
export const read = (v: number, axis: Axis, digits = 4) => {
  const r = show(v, axis.unit, prefixed(axis), digits);
  return r.unit ? `${r.number} ${r.unit}` : r.number;
};

/** The same on an axis: 0 needs no unit. */
const tick = (v: number, axis: Axis) => (v === 0 ? "0" : read(v, axis, 3));

/** One axis: where a value goes (0 to 1), and round values on it. */
export class Scale {
  private readonly from: number;
  private readonly to: number;
  private readonly log: boolean;

  constructor(values: number[], axis: Axis) {
    // (One line without end would take the others' room)
    const all = values.filter((v) => Number.isFinite(v) && (!axis.log || v > 0));
    this.log = !!axis.log && all.length > 0;
    const low = all.length ? Math.min(...all) : 0;
    const high = all.length ? Math.max(...all) : 1;
    [this.from, this.to] = low === high ? (this.log ? [low / 2, high * 2] : [low - (Math.abs(low) || 1) / 2, high + (Math.abs(high) || 1) / 2]) : [low, high];
  }

  /** With round ends, for the values' own axis. */
  static rounded(values: number[], axis: Axis) {
    if (axis.log) return new Scale(values, axis);
    const plain = new Scale(values, axis);
    const step = plain.step();
    // (From 0, unless the values are all far from it)
    const from = plain.from > 0 && plain.from < plain.to * 0.4 ? 0 : Math.floor(plain.from / step) * step;
    return new Scale([from, Math.ceil(plain.to / step - 1e-9) * step], axis);
  }

  at(v: number) {
    return this.log ? Math.log(v / this.from) / Math.log(this.to / this.from) : (v - this.from) / (this.to - this.from);
  }

  value(at: number) {
    return this.log ? this.from * (this.to / this.from) ** at : this.from + at * (this.to - this.from);
  }

  private step(about = 5) {
    const raw = (this.to - this.from) / about;
    const size = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map((m) => m * size).find((v) => v >= raw * 0.999)!;
  }

  ticks(most: number): number[] {
    if (this.log) {
      const all: number[] = [];
      const first = Math.floor(Math.log10(this.from));
      const last = Math.ceil(Math.log10(this.to));
      // (1, 2, and 5 of each decade where there are few of them)
      for (const digits of [[1, 2, 5], [1]]) {
        all.length = 0;
        for (let d = first; d <= last; d++) for (const m of digits) all.push(m * 10 ** d);
        const inside = all.filter((v) => v >= this.from * 0.999 && v <= this.to * 1.001);
        if (inside.length <= most) return inside;
      }
      const inside = all.filter((v) => v >= this.from * 0.999 && v <= this.to * 1.001);
      const each = Math.ceil(inside.length / most);
      return inside.filter((_, i) => i % each === 0);
    }
    const step = this.step(most);
    const ticks: number[] = [];
    for (let i = Math.ceil(this.from / step - 1e-9); i * step <= this.to + step * 1e-9; i++) ticks.push(Number((i * step).toPrecision(12)));
    return ticks;
  }
}

export class Plot implements Drawn<PlotView> {
  readonly el = h("figure", { className: "pv-plot" });
  private readonly caption = h("figcaption");
  private readonly legend = h("div", { className: "pv-legend" });
  private readonly stage = h("div", { className: "pv-plot-stage", tabindex: "0", role: "img" });
  private readonly tip = h("div", { className: "pv-plot-tip", hidden: true });
  private readonly table = h("div", { className: "pv-table", hidden: true, tabindex: "0", role: "region" });
  private readonly asTable = h("button", { type: "button", className: "pv-plot-table", "aria-pressed": "false", text: "Table" });
  private v: PlotView | null = null;
  private was = "";
  private width = 0;
  private place: { x: Scale; y: Scale; left: number; cross: SVGGElement } | null = null;
  /** The x that is pointed out, as a place in xs. */
  private at: number | null = null;
  private xs: number[] = [];

  constructor() {
    this.stage.append(this.tip);
    this.el.append(h("div", { className: "pv-plot-head" }, this.caption, this.asTable), this.legend, this.stage, this.table);
    this.asTable.addEventListener("click", () => {
      const on = this.table.hidden;
      this.asTable.setAttribute("aria-pressed", String(on));
      this.table.hidden = !on;
      this.stage.hidden = on;
      if (on) this.fillTable();
    });
    new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width);
      if (!w || w === this.width) return;
      this.width = w;
      this.draw();
    }).observe(this.stage);
    this.stage.addEventListener("pointermove", (e) => this.toward(e.clientX));
    this.stage.addEventListener("pointerdown", (e) => this.toward(e.clientX));
    this.stage.addEventListener("pointerleave", () => this.stage.matches(":focus-visible") || this.point(null));
    this.stage.addEventListener("blur", () => this.point(null));
    this.stage.addEventListener("focus", () => this.stage.matches(":focus-visible") && this.point(this.at ?? Math.floor(this.xs.length / 2)));
    this.stage.addEventListener("keydown", (e) => {
      const at = this.at ?? 0;
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1, PageDown: at + 10, PageUp: at - 10, Home: 0, End: this.xs.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      this.point(Math.min(this.xs.length - 1, Math.max(0, to)));
    });
  }

  update(v: PlotView) {
    const now = JSON.stringify(v);
    if (now === this.was) return;
    this.was = now;
    this.v = v;
    this.xs = [...new Set(v.series.flatMap((l) => l.points.map((p) => p[0])))].filter((x) => !v.x.log || x > 0).sort((a, b) => a - b);
    this.caption.textContent = v.label;
    this.stage.setAttribute("aria-label", `${v.label}: ${v.y.label} against ${v.x.label}. The arrow keys read its values; Table lists them.`);
    this.table.setAttribute("aria-label", v.label);
    // (One line is named by the title)
    this.legend.hidden = v.series.length < 2;
    this.legend.replaceChildren(...v.series.map((l, i) => h("span", {}, key(i), l.label)));
    if (!this.table.hidden) this.fillTable();
    this.draw();
  }

  private draw() {
    const v = this.v;
    if (!v || !this.width) return;
    const x = new Scale([...this.xs, ...(v.marks ?? []).map((m) => m.x)], v.x);
    const y = Scale.rounded([...v.series.flatMap((l) => l.points.map((p) => p[1])), ...(v.marks ?? []).map((m) => m.y)], v.y);
    const yTicks = y.ticks(5);
    const names = yTicks.map((t) => tick(t, v.y));
    const left = Math.min(90, 14 + 6.4 * Math.max(1, ...names.map((n) => n.length)));
    const w = Math.max(40, this.width - left - PAD.right);
    const height = HEIGHT - PAD.top - PAD.bottom;
    const X = (value: number) => left + x.at(value) * w;
    const Y = (value: number) => PAD.top + (1 - y.at(value)) * height;
    const svg = s("svg", { width: this.width, height: HEIGHT, "aria-hidden": "true" });
    yTicks.forEach((t, i) => {
      svg.append(s("line", { x1: left, x2: left + w, y1: Y(t), y2: Y(t), class: "pv-grid" }));
      svg.append(s("text", { x: left - 7, y: Y(t), "text-anchor": "end", "dominant-baseline": "central" }, names[i]));
    });
    for (const t of x.ticks(Math.max(2, Math.floor(w / 62)))) svg.append(s("text", { x: X(t), y: PAD.top + height + 14, "text-anchor": "middle" }, tick(t, v.x)));
    svg.append(s("text", { x: left + w / 2, y: HEIGHT - 7, "text-anchor": "middle", class: "pv-axis" }, v.x.label));
    v.series.forEach((l, i) => {
      const points = l.points.filter(([px, py]) => (!v.x.log || px > 0) && (!v.y.log || py > 0));
      if (points.length) svg.append(s("path", { d: `M${points.map(([px, py]) => `${X(px).toFixed(1)} ${Y(py).toFixed(1)}`).join("L")}`, stroke: seriesColor(i), class: "pv-line" }));
    });
    for (const m of v.marks ?? []) {
      const [mx, my] = [X(m.x), Y(m.y)];
      const start = mx < left + w * 0.7;
      svg.append(s("circle", { cx: mx, cy: my, r: 5, class: "pv-dot", fill: seriesColor(m.series ?? 0) }));
      // (Above its line, or below where there is no room)
      svg.append(s("text", { x: mx + (start ? 9 : -9), y: my + (my < PAD.top + 22 ? 14 : -11), "text-anchor": start ? "start" : "end", class: "pv-mark" }, m.label));
    }
    const cross = s("g", { class: "pv-cross" });
    svg.append(cross);
    this.stage.querySelector("svg")?.remove();
    this.stage.prepend(svg);
    this.place = { x, y, left, cross };
    this.point(this.at === null ? null : Math.min(this.at, this.xs.length - 1));
  }

  private toward(clientX: number) {
    const p = this.place;
    if (!p || !this.xs.length) return;
    const w = this.width - p.left - PAD.right;
    const at = p.x.at.bind(p.x);
    const want = (clientX - this.stage.getBoundingClientRect().left - p.left) / w;
    let near = 0;
    this.xs.forEach((v, i) => Math.abs(at(v) - want) < Math.abs(at(this.xs[near]) - want) && (near = i));
    this.point(near);
  }

  private point(at: number | null) {
    this.at = at !== null && this.xs.length ? at : null;
    this.tip.hidden = this.at === null;
    const p = this.place;
    if (!p) return;
    p.cross.replaceChildren();
    if (this.at === null) return;
    const v = this.v!;
    const x = this.xs[this.at];
    const px = p.left + p.x.at(x) * (this.width - p.left - PAD.right);
    const bottom = HEIGHT - PAD.bottom;
    p.cross.append(s("line", { x1: px, x2: px, y1: PAD.top, y2: bottom }));
    const rows = v.series.map((l, i) => {
      const y = l.points.find((q) => q[0] === x)?.[1];
      if (y !== undefined) p.cross.append(s("circle", { cx: px, cy: PAD.top + (1 - p.y.at(y)) * (bottom - PAD.top), r: 4, class: "pv-dot", fill: seriesColor(i) }));
      return h("div", {}, v.series.length > 1 ? key(i) : null, h("strong", { text: y === undefined ? "\u2013" : read(y, v.y) }), v.series.length > 1 ? h("span", { text: l.label }) : null);
    });
    this.tip.replaceChildren(h("div", { className: "pv-plot-x", text: read(x, v.x) }), ...rows);
    const room = this.width - this.tip.offsetWidth - 4;
    this.tip.style.left = `${Math.max(4, Math.min(room, px + 12 + this.tip.offsetWidth > this.width ? px - this.tip.offsetWidth - 12 : px + 12))}px`;
  }

  private fillTable() {
    const v = this.v!;
    const name = (a: Axis) => a.label;
    this.table.replaceChildren(
      h(
        "table",
        {},
        h("thead", {}, h("tr", {}, h("th", { scope: "col", text: name(v.x) }), ...v.series.map((l) => h("th", { scope: "col", text: v.series.length > 1 ? l.label : name(v.y) })))),
        h("tbody", {}, ...this.xs.map((x) => h("tr", {}, h("th", { scope: "row", text: read(x, v.x) }), ...v.series.map((l) => {
          const y = l.points.find((q) => q[0] === x)?.[1];
          return h("td", { text: y === undefined ? "" : read(y, v.y) });
        })))),
      ),
    );
  }
}

/** A line's key, beside its name. */
function key(i: number) {
  const k = h("i", { className: "pv-key" });
  k.style.background = seriesColor(i);
  return k;
}
