// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin's charts (view.ts, "chart"): one or more over one x axis, of curves that the page keeps (curves.ts), so that
// zooming, moving, and reading values never waits for the plugin. The names above a chart have the values where the
// pointer is.
//
//   wheel, or two fingers     zooms where the pointer is; with Shift, or sideways, moves
//   drag                      zooms in to what is dragged over; the middle button moves; so does a finger
//   double-click              shows it all
//   cursors A and B           stay where they are put, with what is between them
//   arrow keys                read values; + and - zoom, 0 shows it all, A and B put the cursors there

import type { Axis, ChartView } from "../../../plugins/api/src/views";
import { unitSpan } from "../collab/controls";
import { icon } from "../icons";
import { h } from "../pages/ui";
import { attachTooltip } from "../tooltip";
import type { Curve } from "./curves";
import type { Drawn, Room } from "./draw";
import { prefixed, read, Scale } from "./plot";
import { show } from "./quantity";

const PAD = { left: 62, right: 14, top: 8, bottom: 6 };
/** Under the last chart: the x axis's values and its name. */
const FOOT = 36;
/** The strip that shows where the view is. */
const STRIP = 26;
/** What a press has to move to be a drag, CSS px. */
const SLOP = 4;
/** How near a cursor has to be to be taken, CSS px. */
const GRIP = 7;
/** Points for each px, beyond which a px's least and largest values are drawn. */
const DENSE = 3;
/** The closest zoom, of the whole. */
const CLOSEST = 1e-9;
/** The least height of a y axis, of its largest value: anything closer is the simulator's rounding, not a signal. */
const FLATTEST = 1e-7;

type Range = [number, number];
type Line = ChartView["charts"][number]["lines"][number];

interface One {
  el: HTMLElement;
  legend: HTMLElement;
  canvas: HTMLCanvasElement;
  view: ChartView["charts"][number];
  chips: Map<string, { el: HTMLElement; value: HTMLElement; was: string }>;
  /** The y axis as it is drawn, on its way to what it should be. */
  y: Range | null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** The lines that are there to be read. */
const legible = (lines: Line[]) => lines.filter((l) => !l.faint);
const colorOf = (l: Line, i: number) => `--series-${((l.color ?? i) % 8) + 1}`;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The curve through @a x and @a y, for the x values from @a a to @a b: its stretches of places, and where they are seen. */
function* stretches(x: Curve, y: Curve, a: number, b: number): Generator<Range> {
  const length = Math.min(x.length, y.length);
  for (let s = 0; s < x.starts.length; s++) {
    const [from, to] = [x.starts[s], Math.min(length, x.starts[s + 1] ?? length)];
    if (from >= to) return;
    // (With one point on each side, so that the line leaves the picture)
    const first = Math.max(from, x.place(x.falls ? b : a, from, to) - 1);
    let last = x.place(x.falls ? a : b, first, to);
    last = Math.min(to, last + 1);
    if (last > first) yield [first, last];
  }
}

/** What @a y is at @a at on @a x, between two of its points; null: it isn't there. */
function valueAt(x: Curve, y: Curve, at: number): number | null {
  const v = between(x, y, at);
  return Number.isFinite(v) ? v : null;
}

function between(x: Curve, y: Curve, at: number): number | null {
  const length = Math.min(x.length, y.length);
  for (let s = x.starts.length - 1; s >= 0; s--) {
    const [from, to] = [x.starts[s], Math.min(length, x.starts[s + 1] ?? length)];
    if (from >= to) continue;
    const i = x.place(at, from, to);
    if (i < to && x.values[i] === at) return y.values[i];
    if (i === from || i === to) continue;
    const f = (at - x.values[i - 1]) / (x.values[i] - x.values[i - 1]);
    return y.values[i - 1] + f * (y.values[i] - y.values[i - 1]);
  }
  return null;
}

export class Chart implements Drawn<ChartView> {
  private readonly stage = h("div", { className: "pv-chart-stage", tabindex: "0", role: "application" });
  private readonly strip = h("canvas", { className: "pv-chart-strip", "aria-hidden": "true" });
  private readonly empty = h("p", { className: "pv-chart-empty" });
  private readonly between = h("div", { className: "pv-chart-between" });
  private readonly said = h("div", { className: "visually-hidden", "aria-live": "polite" });
  private readonly buttons: Record<"cursors" | "out" | "in" | "fit", HTMLButtonElement>;
  readonly el: HTMLElement;
  private v: ChartView | null = null;
  private charts: One[] = [];
  /** What is in view, on x's own scale (its logarithm, for a logarithmic one); null: all of it. */
  private view: Range | null = null;
  /** Where the pointer or the arrow keys are, as an x. */
  private at: number | null = null;
  private pointed: { chart: number; y: number } | null = null;
  private cursors: number[] = [];
  /** What is being dragged over, as x values. */
  private band: Range | null = null;
  /** There is no line. */
  private bare = true;
  /** What the table of the cursors says now. */
  private compared = "";
  private width = 0;
  private frame = 0;
  private readonly fingers = new Map<number, { x: number; y: number }>();
  private readonly tips: HTMLElement[] = [];
  private readonly stop: () => void;

  constructor(private readonly room: Room) {
    const button = (name: Parameters<typeof icon>[0], label: string, tip: string, press: () => void) => {
      const b = h("button", { type: "button", className: "icon-btn", "aria-label": label, onclick: press }, icon(name));
      this.tips.push(attachTooltip(b, tip, document.body, "above"));
      return b;
    };
    this.buttons = {
      cursors: button("cursors", "Cursors", "Cursors (A and B)", () => this.toggleCursors()),
      out: button("minus", "Zoom out", "Zoom out (\u2212)", () => this.zoom(2)),
      in: button("plus", "Zoom in", "Zoom in (+)", () => this.zoom(0.5)),
      fit: button("fit", "Show all", "Show all (0)", () => this.look(null)),
    };
    const bar = h("div", { className: "pv-chart-bar", role: "toolbar", "aria-label": "Chart" }, ...Object.values(this.buttons));
    this.el = h("div", { className: "pv-chart" }, bar, this.empty, this.stage, this.strip, this.between, this.said);
    const resized = new ResizeObserver(() => this.redraw());
    resized.observe(this.stage);
    const theme = matchMedia("(prefers-color-scheme: dark)");
    const redraw = () => this.redraw();
    theme.addEventListener("change", redraw);
    const heard = room.curves.onChange(redraw);
    this.stop = () => {
      resized.disconnect();
      theme.removeEventListener("change", redraw);
      heard();
      cancelAnimationFrame(this.frame);
    };
    this.stage.addEventListener("keydown", (e) => this.key(e));
    this.stage.addEventListener("focus", () => this.stage.matches(":focus-visible") && this.at === null && this.point(this.value((this.seen[0] + this.seen[1]) / 2)));
    this.stage.addEventListener("blur", () => this.point(null));
    this.strip.addEventListener("pointerdown", (e) => this.dragStrip(e));
    this.redraw();
  }

  gone() {
    this.stop();
    for (const tip of this.tips) tip.remove();
  }

  update(v: ChartView) {
    const was = this.v;
    if (same(was, v)) return;
    this.v = v;
    this.stage.setAttribute("aria-label", `${v.label}. The arrow keys read its values, + and \u2212 zoom, 0 shows all of it, and A and B put the cursors.`);
    // (Another kind of x: what was in view there says nothing here)
    if (was && (was.x.label !== v.x.label || !!was.x.log !== !!v.x.log)) {
      this.view = null;
      this.cursors = [];
      this.at = null;
    }
    this.bare = !v.charts.some((c) => c.lines.length);
    this.empty.textContent = v.empty ?? "";
    this.empty.hidden = !this.bare || !v.empty;
    this.stage.hidden = this.bare;
    while (this.charts.length > v.charts.length) this.charts.pop()!.el.remove();
    v.charts.forEach((c, i) => this.one(c, i));
    this.redraw();
  }

  private one(view: ChartView["charts"][number], i: number) {
    let c = this.charts[i];
    if (!c) {
      const legend = h("div", { className: "pv-chart-legend" });
      const canvas = h("canvas", { className: "pv-chart-canvas" });
      c = { el: h("div", { className: "pv-chart-one" }, legend, canvas), legend, canvas, view, chips: new Map(), y: null };
      this.charts.push(c);
      this.stage.append(c.el);
      this.listen(canvas, i);
    }
    // (Another quantity: its axis starts anew)
    if (!same(c.view.y, view.y)) c.y = null;
    const named = same(c.view, view) && c.legend.childElementCount > 0;
    c.view = view;
    if (named) return;
    c.chips = new Map(
      legible(view.lines).map((l, n) => {
        const key = h("i", { className: "pv-key" });
        key.style.background = `var(${colorOf(l, n)})`;
        const value = h("span", { className: "pv-chart-value" });
        const el = h("span", { className: "pv-chart-chip" }, key, h("span", { className: "pv-chart-name", text: l.label }), value);
        if (this.v!.removable) {
          const remove = h("button", { type: "button", className: "pv-chart-remove", "aria-label": `Remove ${l.label}`, onclick: () => this.room.input(this.v!.id, "remove", l.id) }, icon("close"));
          el.append(remove);
        }
        return [l.id, { el, value, was: "" }];
      }),
    );
    c.legend.replaceChildren(h("span", { className: "pv-chart-axis", text: view.y.label }), ...[...c.chips.values()].map((chip) => chip.el));
  }

  // ---- x: its values, its scale (which may be a logarithm), and the px on the canvas

  private get log() {
    return !!this.v?.x.log;
  }
  private scale(x: number) {
    return this.log ? Math.log10(x) : x;
  }
  private value(s: number) {
    return this.log ? 10 ** s : s;
  }

  /** All that there is of x, on its scale. */
  private get whole(): Range {
    const { x, charts } = this.v!;
    let [from, to] = [x.from ?? Infinity, x.to ?? -Infinity];
    if (x.from === undefined || x.to === undefined)
      for (const l of new Set(charts.flatMap((c) => c.lines.map((l) => l.x)))) {
        const c = this.room.curves.get(l);
        if (!c?.length) continue;
        const [low, high] = c.extent(0, c.length);
        if (x.from === undefined) from = Math.min(from, low);
        if (x.to === undefined) to = Math.max(to, high);
      }
    if (this.log && !(from > 0)) from = to > 0 ? to / 1e6 : 1;
    if (!(to > from)) [from, to] = Number.isFinite(from) ? (this.log ? [from / 2, from * 2] : [from - (Math.abs(from) || 1) / 2, from + (Math.abs(from) || 1) / 2]) : [0, 1];
    return [this.scale(from), this.scale(to)];
  }

  /** What is in view, on x's scale. */
  private get seen(): Range {
    return this.view ?? this.whole;
  }

  private get plotWidth() {
    return Math.max(20, this.width - PAD.left - PAD.right);
  }
  private px(x: number, [a, b] = this.seen) {
    return PAD.left + ((this.scale(x) - a) / (b - a)) * this.plotWidth;
  }
  private under(px: number, [a, b] = this.seen) {
    return this.value(a + ((px - PAD.left) / this.plotWidth) * (b - a));
  }

  /** Show from @a view[0] to @a view[1] (on x's scale), as near as that can be. */
  private look(view: Range | null) {
    const [a, b] = this.whole;
    if (view) {
      const size = Math.min(b - a, Math.max((b - a) * CLOSEST, view[1] - view[0]));
      const middle = (view[0] + view[1]) / 2;
      const from = Math.min(b - size, Math.max(a, middle - size / 2));
      view = size >= (b - a) * 0.9999 ? null : [from, from + size];
    }
    this.view = view;
    this.redraw();
  }

  /** Show @a by times as much, and what is at @a px stays there. */
  private zoom(by: number, px?: number) {
    const [a, b] = this.seen;
    const at = px === undefined ? (this.at !== null ? this.scale(this.at) : (a + b) / 2) : a + ((px - PAD.left) / this.plotWidth) * (b - a);
    this.look([at - (at - a) * by, at + (b - at) * by]);
  }

  private move(byPx: number) {
    if (!this.view) return;
    const [a, b] = this.view;
    const by = (byPx / this.plotWidth) * (b - a);
    this.look([a + by, b + by]);
  }

  // ---- What a person does

  private point(x: number | null, chart?: number, y?: number) {
    this.at = x;
    this.pointed = x === null || chart === undefined ? null : { chart, y: y! };
    this.redraw();
  }

  private toggleCursors() {
    const [a, b] = this.seen;
    this.cursors = this.cursors.length ? [] : [a + (b - a) / 3, a + (2 * (b - a)) / 3].map((s) => this.value(s));
    this.redraw();
  }

  private put(cursor: number, x: number) {
    // (B alone would have nothing to be compared with)
    if (cursor > this.cursors.length) this.cursors.push(x);
    this.cursors[cursor] = x;
    this.redraw();
  }

  private key(e: KeyboardEvent) {
    if (e.target !== this.stage || e.ctrlKey || e.metaKey || e.altKey) return;
    const [a, b] = this.seen;
    const step = (by: number) => {
      const s = Math.min(b, Math.max(a, (this.at === null ? (a + b) / 2 : this.scale(this.at)) + by * (b - a) * (e.shiftKey ? 0.1 : 0.01)));
      this.point(this.value(s));
      this.say();
    };
    const does: Record<string, () => void> = {
      ArrowRight: () => step(1),
      ArrowLeft: () => step(-1),
      Home: () => step(-1000),
      End: () => step(1000),
      "+": () => this.zoom(0.5),
      "=": () => this.zoom(0.5),
      "-": () => this.zoom(2),
      "0": () => this.look(null),
      a: () => this.at !== null && this.put(0, this.at),
      b: () => this.at !== null && this.put(1, this.at),
    };
    const act = does[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!act) return;
    e.preventDefault();
    act();
  }

  /** The values at the arrow keys' place, for a screen reader. */
  private say() {
    const { x, charts } = this.v!;
    const all = charts.flatMap((c) => legible(c.lines).map((l) => `${l.label} ${this.text(l, c.y)}`));
    this.said.textContent = `${read(this.at!, x)}: ${all.join(", ")}`;
  }

  private listen(canvas: HTMLCanvasElement, chart: number) {
    const at = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
        const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
        if (Math.abs(dx) > Math.abs(dy)) this.move(dx * unit);
        // (A pinch on a touchpad comes as a wheel with Ctrl, in small steps)
        else this.zoom(1.0018 ** (Math.max(-300, Math.min(300, dy * unit)) * (e.ctrlKey ? 5 : 1)), at(e).x);
        this.point(this.under(at(e).x), chart, at(e).y);
      },
      { passive: false },
    );
    canvas.addEventListener("dblclick", () => this.look(null));
    canvas.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && !this.fingers.size && this.point(null));
    canvas.addEventListener("pointermove", (e) => {
      if (this.fingers.size) return;
      const p = at(e);
      canvas.style.cursor = this.cursorAt(p.x) >= 0 ? "ew-resize" : "";
      this.point(this.clamped(p.x), chart, p.y);
    });
    canvas.addEventListener("pointerdown", (e) => {
      if (e.button > 1) return;
      if (e.button === 1) e.preventDefault();
      this.fingers.set(e.pointerId, at(e));
      // (The second finger: the first one's drag has become a pinch)
      if (this.fingers.size === 1) this.drag(canvas, chart, e, at);
      else canvas.setPointerCapture(e.pointerId);
    });
  }

  /** An x that is in view, under @a px. */
  private clamped(px: number) {
    return this.under(Math.min(PAD.left + this.plotWidth, Math.max(PAD.left, px)));
  }

  /** The cursor at @a px, or -1. */
  private cursorAt(px: number, reach = GRIP) {
    let near = -1;
    this.cursors.forEach((x, i) => {
      const d = Math.abs(this.px(x) - px);
      if (d <= reach && (near < 0 || d < Math.abs(this.px(this.cursors[near]) - px))) near = i;
    });
    return near;
  }

  private drag(canvas: HTMLCanvasElement, chart: number, e: PointerEvent, at: (e: MouseEvent) => { x: number; y: number }) {
    const touch = e.pointerType === "touch";
    const start = at(e);
    const cursor = this.cursorAt(start.x, touch ? 22 : GRIP);
    const moves = e.button === 1 || touch;
    let last = start.x;
    let far = false;
    let pinched = false;
    canvas.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      const was = this.fingers.get(m.pointerId);
      if (!was) return;
      const p = at(m);
      if (this.fingers.size > 1) {
        pinched = true;
        this.band = null;
        const other = [...this.fingers].find(([id]) => id !== m.pointerId)![1];
        const [before, now] = [Math.abs(was.x - other.x), Math.abs(p.x - other.x)];
        if (before > 12 && now > 12) this.zoom(before / now, other.x);
        last = NaN;
        this.fingers.set(m.pointerId, p);
        return;
      }
      this.fingers.set(m.pointerId, p);
      far ||= Math.abs(p.x - start.x) >= SLOP;
      if (cursor >= 0) this.put(cursor, this.clamped(p.x));
      else if (moves && this.view && far && !Number.isNaN(last)) this.move(last - p.x);
      else if (!moves && far) this.band = [this.clamped(start.x), this.clamped(p.x)];
      last = p.x;
      this.point(this.clamped(p.x), chart, p.y);
    };
    const end = (m: PointerEvent) => {
      this.fingers.delete(m.pointerId);
      if (this.fingers.size) return;
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("lostpointercapture", end);
      const { band } = this;
      this.band = null;
      if (band && !pinched) this.look([Math.min(...band), Math.max(...band)].map((x) => this.scale(x)) as Range);
      this.redraw();
    };
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("lostpointercapture", end);
    if (touch) this.point(this.clamped(start.x), chart, start.y);
  }

  /** The strip: the window that is in view goes where it is dragged, or comes to where it is pressed. */
  private dragStrip(e: PointerEvent) {
    if (e.button !== 0 || !this.view) return;
    const [a, b] = this.whole;
    const at = (m: PointerEvent) => a + ((m.clientX - this.strip.getBoundingClientRect().left - PAD.left) / this.plotWidth) * (b - a);
    const from = at(e);
    const size = this.view[1] - this.view[0];
    const inside = from >= this.view[0] && from <= this.view[1];
    const off = inside ? this.view[0] - from : -size / 2;
    const go = (m: PointerEvent) => this.look([at(m) + off, at(m) + off + size]);
    if (!inside) go(e);
    this.strip.setPointerCapture(e.pointerId);
    this.strip.addEventListener("pointermove", go);
    this.strip.addEventListener("lostpointercapture", () => this.strip.removeEventListener("pointermove", go), { once: true });
  }

  // ---- Drawing

  private redraw() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private curves(l: Line): [Curve, Curve] | null {
    const [x, y] = [this.room.curves.get(l.x), this.room.curves.get(l.y)];
    return x?.length && y?.length ? [x, y] : null;
  }

  private draw() {
    const v = this.v;
    this.buttons.cursors.setAttribute("aria-pressed", String(this.cursors.length > 0));
    this.el.classList.toggle("is-empty", this.bare);
    for (const b of Object.values(this.buttons)) b.disabled = this.bare;
    if (!this.view) this.buttons.fit.disabled = this.buttons.out.disabled = true;
    this.strip.hidden = this.bare || !this.view;
    this.between.hidden = this.bare || !this.cursors.length;
    if (!v || this.bare || !this.stage.clientWidth) return;
    this.width = this.stage.clientWidth;
    const style = getComputedStyle(this.el);
    const color = (name: string) => style.getPropertyValue(name).trim();
    const at = this.at === null ? null : Math.min(this.value(this.seen[1]), Math.max(this.value(this.seen[0]), this.at));
    let moving = false;
    this.charts.forEach((c, i) => {
      const near = at !== null && this.pointed?.chart === i ? this.nearest(c, at, this.pointed.y) : null;
      if (this.drawOne(c, i === this.charts.length - 1, at, near, color)) moving = true;
      for (const l of legible(c.view.lines)) {
        const chip = c.chips.get(l.id)!;
        chip.el.classList.toggle("is-near", near === l.id);
        const text = at === null ? "" : this.text(l, c.view.y, at);
        if (chip.was === text) continue;
        chip.was = text;
        chip.value.textContent = text;
      }
    });
    if (!this.strip.hidden) this.drawStrip(color);
    if (!this.between.hidden) this.compare();
    if (moving) this.redraw();
  }

  private text(l: Line, axis: Axis, at = this.at!) {
    const c = this.curves(l);
    const value = c && valueAt(...c, at);
    return value === null ? "\u2013" : read(value, axis);
  }

  /** The canvas's context, in CSS px, and its height. */
  private fresh(canvas: HTMLCanvasElement, height: number) {
    const ratio = devicePixelRatio || 1;
    const [w, hh] = [Math.round(this.width * ratio), Math.round(height * ratio)];
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== hh) canvas.height = hh;
    const g = canvas.getContext("2d")!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, this.width, height);
    g.font = `11px ${getComputedStyle(this.el).fontFamily}`;
    return g;
  }

  /** The least and the largest value in view. */
  private extent(c: One, [from, to]: Range): Range {
    let [low, high] = [Infinity, -Infinity];
    for (const l of c.view.lines) {
      const both = this.curves(l);
      if (!both) continue;
      for (const [a, b] of stretches(...both, this.value(from), this.value(to))) {
        const [least, most] = both[1].extent(a, b);
        low = Math.min(low, least);
        high = Math.max(high, most);
      }
    }
    return [low, high];
  }

  private yRange(c: One): Range {
    let [low, high] = this.extent(c, this.seen);
    if (c.view.y.log) return high > 0 ? [Math.max(low, high / 1e9) / 1.2, high * 1.2] : [0.1, 1];
    if (!(high >= low)) return [0, 1];
    const least = Math.max(Math.abs(low), Math.abs(high)) * FLATTEST || 1;
    if (high - low < least) {
      const middle = (low + high) / 2;
      // (A line that is level gets room that is easy to read)
      const room = Math.max(least, Math.abs(middle) * 0.1);
      [low, high] = [middle - room, middle + room];
    }
    const room = (high - low) * 0.07;
    return [low - room, high + room];
  }

  /** Gives whether its y axis is still on its way. */
  private drawOne(c: One, last: boolean, at: number | null, near: string | null, color: (name: string) => string): boolean {
    const height = c.canvas.clientHeight;
    if (!height) return false;
    const g = this.fresh(c.canvas, height);
    const bottom = height - (last ? FOOT : PAD.bottom);
    const right = PAD.left + this.plotWidth;
    const { y } = c.view;

    const want = this.yRange(c);
    let moving = false;
    if (!c.y || calm()) c.y = want;
    else {
      const size = want[1] - want[0];
      c.y = c.y.map((v, i) => (Math.abs(want[i] - v) < size * 0.002 ? want[i] : v + (want[i] - v) * 0.35)) as Range;
      moving = c.y[0] !== want[0] || c.y[1] !== want[1];
    }
    const [low, high] = c.y;
    const up = y.log ? (v: number) => Math.log(v / low) / Math.log(high / low) : (v: number) => (v - low) / (high - low);
    const Y = (v: number) => Math.min(1e4, Math.max(-1e4, bottom - up(v) * (bottom - PAD.top)));

    // The grid, and the axes' values
    g.lineWidth = 1;
    g.strokeStyle = color("--border-subtle");
    g.fillStyle = color("--muted");
    g.textBaseline = "middle";
    g.textAlign = "right";
    const row = (v: number) => Math.round(Y(v)) + 0.5;
    const rows = new Scale([low, high], y).ticks(Math.max(3, Math.min(8, Math.floor((bottom - PAD.top) / 34))));
    const rowNames = names(rows, y);
    g.beginPath();
    rows.forEach((t, i) => {
      g.moveTo(PAD.left, row(t));
      g.lineTo(right, row(t));
      g.fillText(rowNames[i], PAD.left - 7, row(t), PAD.left - 10);
    });
    const [from, to] = [this.value(this.seen[0]), this.value(this.seen[1])];
    const ticks = new Scale([from, to], this.v!.x).ticks(Math.max(2, Math.floor(this.plotWidth / 78)));
    for (const t of ticks) {
      const x = Math.round(this.px(t)) + 0.5;
      g.moveTo(x, PAD.top);
      g.lineTo(x, bottom);
    }
    g.stroke();
    if (last) {
      g.textAlign = "center";
      const tickNames = names(ticks, this.v!.x);
      ticks.forEach((t, i) => g.fillText(tickNames[i], Math.min(right - 8, this.px(t)), bottom + 11));
      g.fillText(this.v!.x.label, PAD.left + this.plotWidth / 2, bottom + 27);
    }

    // What there is to see
    g.save();
    g.beginPath();
    g.rect(PAD.left, 0, this.plotWidth, bottom + 1);
    g.clip();
    if (this.band) {
      const [a, b] = this.band.map((x) => this.px(x));
      g.fillStyle = color("--accent");
      g.globalAlpha = 0.16;
      g.fillRect(Math.min(a, b), PAD.top, Math.abs(b - a), bottom - PAD.top);
      g.globalAlpha = 1;
    }
    this.lines(g, c.view.lines, color, (l) => (near === l.id ? 2.5 : 1.75), (x) => this.px(x), Y, this.seen);
    this.cursors.forEach((x, i) => {
      const at = Math.round(this.px(x)) + 0.5;
      g.strokeStyle = g.fillStyle = color("--accent");
      g.lineWidth = 1;
      g.setLineDash([4, 3]);
      g.beginPath();
      g.moveTo(at, PAD.top);
      g.lineTo(at, bottom);
      g.stroke();
      g.setLineDash([]);
      if (c !== this.charts[0]) return;
      g.beginPath();
      g.roundRect(at - 8, 0, 16, 15, 4);
      g.fill();
      g.fillStyle = color("--panel");
      g.textAlign = "center";
      g.fillText("AB"[i], at, 8);
    });
    if (at !== null) {
      const x = Math.round(this.px(at)) + 0.5;
      g.strokeStyle = color("--muted");
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, PAD.top);
      g.lineTo(x, bottom);
      g.stroke();
      c.view.lines.forEach((l, i) => {
        const both = this.curves(l);
        const value = both && valueAt(...both, at);
        if (value === null || (y.log && value <= 0)) return;
        g.beginPath();
        g.arc(x, Y(value), 3.5, 0, 7);
        g.fillStyle = color(colorOf(l, i));
        g.strokeStyle = color("--panel");
        g.lineWidth = 1.5;
        g.fill();
        g.stroke();
      });
    }
    g.restore();
    // Where the pointer is, on the x axis
    if (last && at !== null) {
      const text = read(at, this.v!.x, 5);
      const w = g.measureText(text).width + 12;
      const x = Math.min(this.width - w - 2, Math.max(2, this.px(at) - w / 2));
      g.fillStyle = color("--text");
      g.beginPath();
      g.roundRect(x, bottom + 2, w, 18, 5);
      g.fill();
      g.fillStyle = color("--panel");
      g.textAlign = "center";
      g.fillText(text, x + w / 2, bottom + 11.5);
    }
    return moving;
  }

  /** Draw @a lines, the calm ones over those that go up and down so often that they fill what is behind them. */
  private lines(g: CanvasRenderingContext2D, lines: Line[], color: (name: string) => string, width: (l: Line) => number, X: (x: number) => number, Y: (y: number) => number, view: Range) {
    const all = lines.map((l, i) => ({ l, i, ...this.path(l, X, Y, view) }));
    const back = (l: Line) => (l.faint ? 0 : 1);
    const before = g.globalAlpha;
    g.lineJoin = "bevel";
    for (const { l, i, path } of all.sort((a, b) => back(a.l) - back(b.l) || b.travel - a.travel || a.i - b.i)) {
      g.globalAlpha = before * (l.faint ? 0.35 : 1);
      g.strokeStyle = color(colorOf(l, i));
      g.lineWidth = width(l);
      g.setLineDash(l.dashed ? [6, 4] : []);
      g.stroke(path);
    }
    g.globalAlpha = before;
    g.setLineDash([]);
  }

  /** @a l from @a a to @a b, and how far it goes up and down there where it is drawn as what each px has of it. */
  private path(l: Line, X: (x: number) => number, Y: (y: number) => number, [a, b]: Range) {
    const g = new Path2D();
    let travel = 0;
    const both = this.curves(l);
    if (!both) return { path: g, travel };
    const [x, y] = both;
    const width = this.plotWidth;
    for (const [from, to] of stretches(x, y, this.value(a), this.value(b))) {
      let on = false;
      const to_ = (px: number, v: number) => {
        // (What is no number leaves a gap)
        if (!Number.isFinite(v)) return void (on = false);
        if (on) g.lineTo(px, Y(v));
        else g.moveTo(px, Y(v));
        on = true;
      };
      if (to - from <= width * DENSE) {
        for (let i = from; i < to; i++) to_(X(x.values[i]), y.values[i]);
        continue;
      }
      // More points than there is room for: in each px, where the line comes in, how far it goes, and where it leaves
      for (let i = from, p = 0; i < to; p++) {
        const edge = this.value(x.falls ? b - ((p + 1) / width) * (b - a) : a + ((p + 1) / width) * (b - a));
        const next = p >= width ? to : Math.max(i, x.place(edge, i, to));
        if (next === i) continue;
        const px = X(x.values[i]);
        to_(px, y.values[i]);
        if (next - i > 1) {
          const [least, most] = y.extent(i, next);
          if (least <= most) {
            to_(px, least);
            to_(px, most);
            travel += Math.abs(Y(least) - Y(most));
          }
          to_(px, y.values[next - 1]);
        }
        i = next;
      }
    }
    return { path: g, travel };
  }

  /** The line of @a c that the pointer is on. */
  private nearest(c: One, at: number, y: number): string | null {
    const [low, high] = c.y ?? [0, 1];
    const lines = legible(c.view.lines);
    if (lines.length < 2) return null;
    const bottom = c.canvas.clientHeight - (c === this.charts[this.charts.length - 1] ? FOOT : PAD.bottom);
    let near: string | null = null;
    let least = 18;
    for (const l of lines) {
      const both = this.curves(l);
      const value = both && valueAt(...both, at);
      if (value === null) continue;
      const up = c.view.y.log ? Math.log(value / low) / Math.log(high / low) : (value - low) / (high - low);
      const d = Math.abs(bottom - up * (bottom - PAD.top) - y);
      if (d < least) [least, near] = [d, l.id];
    }
    return near;
  }

  private drawStrip(color: (name: string) => string) {
    const g = this.fresh(this.strip, STRIP);
    const whole = this.whole;
    const X = (x: number) => this.px(x, whole);
    const c = this.charts[0];
    const [low, high] = this.extent(c, whole);
    const Y = (v: number) => STRIP - 4 - ((v - low) / (high - low || 1)) * (STRIP - 8);
    g.fillStyle = color("--hover");
    g.beginPath();
    g.roundRect(PAD.left, 0, this.plotWidth, STRIP, 5);
    g.fill();
    g.globalAlpha = 0.55;
    this.lines(g, legible(c.view.lines), color, () => 1, X, Y, whole);
    g.globalAlpha = 1;
    const [a, b] = this.view!.map((s) => X(this.value(s)));
    // (However far in: it can still be seen, and taken)
    const w = Math.max(6, b - a);
    g.beginPath();
    g.roundRect((a + b - w) / 2, 0.75, w, STRIP - 1.5, 4);
    g.fillStyle = color("--accent");
    g.globalAlpha = 0.14;
    g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = color("--accent");
    g.lineWidth = 1.5;
    g.stroke();
  }

  /** The values at the cursors, and between them. */
  private compare() {
    const v = this.v!;
    const [a, b] = this.cursors;
    const shown = JSON.stringify([a, b, v.x, v.charts, v.charts.flatMap((c) => c.lines.map((l) => this.room.curves.get(l.y)?.version))]);
    if (shown === this.compared) return;
    this.compared = shown;
    const cell = (value: number | null, axis: Axis) => {
      if (value === null) return h("td", { text: "\u2013" });
      const { number, unit } = show(value, axis.unit, prefixed(axis), 5);
      return unit ? h("td", {}, `${number}\u00a0`, unitSpan(unit)) : h("td", { text: number });
    };
    const line = (name: (Node | string)[], axis: Axis, at: (x: number) => number | null, more?: string) => {
      const [first, second] = [at(a), b === undefined ? null : at(b)];
      const apart = first === null || second === null ? null : second - first;
      const last = cell(apart, axis);
      if (more) last.append(h("span", { className: "pv-chart-rate", text: more }));
      return h("tr", {}, h("th", { scope: "row" }, ...name), cell(first, axis), ...(b === undefined ? [] : [cell(second, axis), last]));
    };
    const apart = b === undefined ? 0 : Math.abs(b - a);
    const rate = apart && v.x.unit === "s" ? show(1 / apart, "Hz", true, 4) : null;
    this.between.replaceChildren(
      h(
        "table",
        {},
        h("thead", {}, h("tr", {}, h("th"), h("th", { scope: "col", text: "A" }), ...(b === undefined ? [] : [h("th", { scope: "col", text: "B" }), h("th", { scope: "col", text: "B \u2212 A" })]))),
        h(
          "tbody",
          {},
          line([v.x.label], v.x, (x) => x, rate ? `${rate.number} ${rate.unit}` : undefined),
          ...v.charts.flatMap((c) =>
            legible(c.lines).map((l, i) => {
              const key = h("i", { className: "pv-key" });
              key.style.background = `var(${colorOf(l, i)})`;
              const both = this.curves(l);
              return line([key, l.label], c.y, (x) => both && valueAt(...both, x));
            }),
          ),
        ),
      ),
    );
  }
}

/** The values on an axis: all with the prefix that suits the largest, and as many digits as tell them apart. */
function names(ticks: number[], axis: Axis): string[] {
  const most = Math.max(...ticks.map(Math.abs));
  if (ticks.length < 2 || axis.log) return ticks.map((t) => read(t, axis, 3));
  const { number, unit } = show(most, axis.unit, prefixed(axis), 15);
  const scale = most / Number(number) || 1;
  const step = Math.abs(ticks[1] - ticks[0]) / scale;
  const decimals = Math.min(9, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)));
  return ticks.map((t) => (Math.abs(t) < 1e-9 * most ? "0" : `${(t / scale).toFixed(decimals)}${unit ? `\u00a0${unit}` : ""}`));
}
