// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin's sketch (view.ts, "drawing") as SVG. What a shape is made of gives its color, in either theme (plugins.css).

import type { DrawingView, Ink, PanelInput, Shape } from "../../../plugins/api/src/views";
import { h } from "../pages/ui";
import type { Drawn, Room } from "./draw";
import { Tip } from "./tip";

const NS = "http://www.w3.org/2000/svg";

/** An SVG element. */
export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number | undefined> = {}, ...children: (Node | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

const color = (ink: Ink | undefined, otherwise: string) => (ink === undefined ? otherwise : ink.startsWith("#") ? ink : `var(--ink-${ink})`);

export class Drawing implements Drawn<DrawingView> {
  readonly el = h("div", { className: "pv-drawing" });
  private readonly room: Room;
  private readonly tip = new Tip(this.el);
  private view: DrawingView | null = null;
  private was = "";
  /** When and where it was pressed last. */
  private pressed = { time: 0, x: 0, y: 0, clicks: 0 };
  /** The pointer went here, and the plugin hears of it with the next picture. */
  private moved: { x: number; y: number } | null = null;

  constructor(room: Room) {
    this.room = room;
    this.el.addEventListener("pointerdown", (e) => {
      if (e.button || !this.usable()) return;
      this.el.setPointerCapture(e.pointerId);
      const p = this.pressed;
      const again = e.timeStamp - p.time < 400 && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6 && p.clicks === 1;
      this.pressed = { time: e.timeStamp, x: e.clientX, y: e.clientY, clicks: again ? 2 : 1 };
      this.tell("down", this.at(e));
    });
    this.el.addEventListener("pointermove", (e) => {
      if (!this.el.hasPointerCapture(e.pointerId)) return;
      if (!this.moved) requestAnimationFrame(() => this.tellMoved());
      this.moved = this.at(e);
    });
    this.el.addEventListener("pointerup", (e) => {
      if (!this.el.hasPointerCapture(e.pointerId)) return;
      this.tellMoved();
      this.tell("up", this.at(e));
    });
    this.el.addEventListener("pointercancel", () => {
      this.tellMoved();
      this.tell("up", this.pressed);
    });
    this.el.addEventListener("keydown", (e) => {
      if ((e.key !== "Enter" && e.key !== " ") || e.repeat || !this.usable()) return;
      e.preventDefault();
      const middle = { x: this.view!.width / 2, y: this.view!.height / 2 };
      this.pressed.clicks = 1;
      this.tell("down", middle);
      this.tell("up", middle);
    });
  }

  private usable = () => this.view?.id !== undefined && !this.view.disabled;

  /** Where @a e is, in the drawing's units. */
  private at(e: PointerEvent) {
    const r = this.el.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * this.view!.width, y: ((e.clientY - r.top) / r.height) * this.view!.height };
  }

  private tellMoved() {
    if (this.moved) this.tell("move", this.moved);
    this.moved = null;
  }

  private tell(kind: PanelInput["kind"], { x, y }: { x: number; y: number }) {
    if (this.usable()) this.room.input(this.view!.id!, kind, undefined, { x, y, clicks: this.pressed.clicks });
  }

  gone() {
    this.tip.gone();
  }

  update(v: DrawingView) {
    this.view = v;
    this.el.classList.toggle("is-natural", !!v.natural);
    this.el.style.width = v.natural ? `${v.width}px` : "";
    for (const [name, value] of [
      ["role", v.id !== undefined ? "button" : null],
      ["tabindex", v.id !== undefined && !v.disabled ? "0" : null],
      ["aria-disabled", v.id !== undefined && v.disabled ? "true" : null],
    ] as const)
      if (value === null) this.el.removeAttribute(name);
      else this.el.setAttribute(name, value);
    this.tip.set(v.tip);
    const now = JSON.stringify(v);
    if (now === this.was) return;
    this.was = now;
    // (A text is as large as the panel's, whatever the sketch's own units are: it is drawn about 320 wide)
    const unit = v.natural ? 1 : v.width / 320;
    const svg = s("svg", { viewBox: `0 0 ${v.width} ${v.height}`, role: "img", "aria-label": v.label });
    // (A picture that is there already is kept, or it would flicker while it is moved)
    const pictures = new Map([...this.el.querySelectorAll("image")].map((i) => [i.getAttribute("href"), i]));
    svg.append(
      ...v.shapes.map((shape) => {
        const drawn = draw(shape, unit);
        const there = "image" in shape && pictures.get(shape.image);
        if (!there) return drawn;
        pictures.delete(shape.image);
        for (const { name, value } of drawn.attributes) there.setAttribute(name, value);
        return there;
      }),
    );
    this.el.style.aspectRatio = `${v.width} / ${v.height}`;
    this.el.replaceChildren(svg);
  }
}

function draw(shape: Shape, unit: number): SVGElement {
  const line = { "stroke-width": shape.width ?? 1.25 * unit, "stroke-dasharray": shape.dashed ? `${5 * unit} ${3.5 * unit}` : undefined, "stroke-linejoin": "round", "stroke-linecap": "round" };
  const paint = { fill: color(shape.fill, "none"), stroke: color(shape.stroke, shape.fill ? "none" : "var(--ink-ink)"), ...line };
  if ("image" in shape) {
    const [x, y, width, height] = shape.rect;
    return s("image", { href: shape.image, x, y, width: Math.max(0, width), height: Math.max(0, height), preserveAspectRatio: "none" });
  }
  if ("rect" in shape) {
    const [x, y, width, height] = shape.rect;
    return s("rect", { x, y, width: Math.max(0, width), height: Math.max(0, height), rx: shape.r, ...paint });
  }
  if ("circle" in shape) return s("circle", { cx: shape.circle[0], cy: shape.circle[1], r: Math.max(0, shape.circle[2]), ...paint });
  if ("path" in shape) return s("path", { d: `M${shape.path.map((p) => p.join(" ")).join("L")}${shape.closed ? "Z" : ""}`, ...paint });
  if ("dimension" in shape) return dimension(shape.dimension, shape.text, unit);
  return label(shape.text, shape.at, shape.size ?? 11 * unit, color(shape.fill, "var(--ink-ink)"), shape.align);
}

function label(text: string, [x, y]: number[], size: number, fill: string, align = "middle") {
  return s("text", { x, y, "font-size": size, "text-anchor": align, "dominant-baseline": "central", fill }, text);
}

/** A line with an arrow at each end, and its name beside its middle; a short one has its arrows outside. */
function dimension([x1, y1, x2, y2]: number[], text: string, unit: number) {
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
  const head = 5 * unit;
  const outside = length < 3.2 * head;
  const g = s("g", { stroke: "var(--ink-muted)", fill: "var(--ink-muted)", "stroke-width": unit });
  const arrow = (x: number, y: number, way: number) => {
    const at = (along: number, across: number) => `${x + way * along * ux - across * uy} ${y + way * along * uy + across * ux}`;
    return s("path", { d: `M${at(0, 0)}L${at(head, head * 0.36)}L${at(head, -head * 0.36)}Z`, stroke: "none" });
  };
  const reach = outside ? 2.2 * head : 0;
  g.append(
    s("path", { d: `M${x1 - reach * ux} ${y1 - reach * uy}L${x2 + reach * ux} ${y2 + reach * uy}`, fill: "none" }),
    arrow(x1, y1, outside ? -1 : 1),
    arrow(x2, y2, outside ? 1 : -1),
  );
  const size = 11 * unit;
  const upright = Math.abs(uy) > Math.abs(ux);
  const middle = [(x1 + x2) / 2, (y1 + y2) / 2];
  const t = upright ? label(text, [middle[0] + 5 * unit, middle[1]], size, "var(--ink-ink)", "start") : label(text, [middle[0], middle[1] - 8 * unit], size, "var(--ink-ink)");
  t.setAttribute("stroke", "none");
  g.append(t);
  return g;
}
