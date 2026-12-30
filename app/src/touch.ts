// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Fingers on a canvas (view.ts, sheet/view.ts): what they do is read here, and the view does it.
//
//  - Two fingers move and zoom the view, whatever tool is in use. When one is lifted, the other goes on moving it.
//  - One finger's drag moves the view, which glides on after a flick; or takes what is selected; or, with a drawing tool,
//    aims: the pointer is a crosshair above the finger, which would hide it, and lifting the finger clicks there.
//  - A tap is a click, and a second one right after it a double click.
//  - Holding a finger still opens the context menu when it's lifted, or draws a selection box when it moves on.
//
// A mouse and a pen don't come here.

import { edgePan } from "./auto-pan";

/** A place in the page, as a pointer event has it. */
export interface Spot {
  clientX: number;
  clientY: number;
}

/** Taps add to the selection or take away from it, and a box adds (touch-bar.ts). */
export const selectMore = { on: false };

/** What one finger's drag does: move the view, aim, or what the tool says (a drag's start). */
export type TouchDrag = "pan" | "aim" | "start";

export interface TouchTarget {
  pan(dx: number, dy: number): unknown;
  /** @a x and @a y are CSS pixels in the host. */
  zoomAt(factor: number, x: number, y: number): unknown;
  /** What a drag that starts now does. */
  drag(): TouchDrag;
  /** The pointer is at @a at: a tool's preview follows. */
  aim(at: Spot, e: PointerEvent): void;
  tap(at: Spot, e: PointerEvent): void;
  /** Whether it was anything: a tool that has no double click takes two taps. */
  doubleTap(at: Spot, e: PointerEvent): boolean;
  menu(at: Spot, e: PointerEvent): void;
  /** A drag from @a from; @a held: the finger was held first, for a box. What it does. */
  start(from: Spot, e: PointerEvent, held: boolean): Promise<"take" | "pan" | "none">;
  /** ... if it's to "take" what is there. */
  move(at: Spot, e: PointerEvent): void;
  end(at: Spot, e: PointerEvent): void;
  cancel(e: PointerEvent): void;
  /** Something is in hand: the view moves near its edge. */
  autoPan(): boolean;
  /** The view is being moved by a finger, or isn't any more. */
  panning(on: boolean): void;
}

/** A finger is this still in a tap (CSS px). */
const TAP_PX = 10;
const HOLD_MS = 450;
/** Two taps this near in time and place are a double tap. */
const DOUBLE_MS = 300;
const DOUBLE_PX = 24;
/** The crosshair is this far above the finger. */
const AIM_PX = 48;
/** A second finger this soon after a drag began means both were to move the view. */
const PINCH_MS = 250;
/** A flick's speed goes down by e in this time, from at least START to STOP (px/ms). */
const GLIDE_MS = 325;
const GLIDE_START = 0.25;
const GLIDE_STOP = 0.02;
/** The speed is that of the last this many ms. */
const GLIDE_OVER_MS = 80;

/** One finger's press. */
interface Press {
  id: number;
  from: Spot;
  at: Spot;
  e: PointerEvent;
  /** down: still a tap. held: long enough for the menu. asking: the tool hasn't said yet. taken: the tool has the drag.
   *  over: nothing more comes of it. */
  state: "down" | "held" | "pan" | "aim" | "asking" | "taken" | "over";
  began: number;
  /** It stopped the view's glide: no tap comes of it. */
  stops: boolean;
  /** Lifted while asking. */
  lifted?: PointerEvent;
}

const distance = (a: Spot, b: Spot) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
const spot = (e: Spot): Spot => ({ clientX: e.clientX, clientY: e.clientY });

export class TouchGestures {
  private readonly fingers = new Map<number, Spot>();
  private press: Press | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastTap: { at: Spot; time: number } | null = null;
  private lastTouch = -Infinity;
  /** The view's motion of the last moments. */
  private trail: { dx: number; dy: number; time: number }[] = [];
  private frame = 0;
  /** ... which is the view going on by itself, or zooming in. */
  private gliding = false;
  private readonly mark = Object.assign(document.createElement("div"), { className: "touch-mark", hidden: true });

  constructor(
    private readonly host: HTMLElement,
    el: HTMLElement | SVGElement,
    private readonly target: TouchTarget,
  ) {
    this.mark.setAttribute("aria-hidden", "true");
    host.append(this.mark);
    const on = (type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel", take: (e: PointerEvent) => void) =>
      (el as HTMLElement).addEventListener(type, (e) => {
        if (e.pointerType !== "touch") return;
        this.lastTouch = performance.now();
        take(e);
      });
    on("pointerdown", (e) => {
      el.setPointerCapture(e.pointerId);
      this.down(e);
    });
    on("pointermove", (e) => this.move(e));
    on("pointerup", (e) => this.up(e));
    on("pointercancel", (e) => this.lost(e));
  }

  /** A finger was on the canvas a moment ago: the browser's own double click comes of it too. */
  get recent() {
    return performance.now() - this.lastTouch < 700;
  }

  /** Zoom in about @a at, as a double tap does where there's nothing to do. */
  zoomIn(at: Spot) {
    this.still();
    const r = this.host.getBoundingClientRect();
    let left = Math.LN2;
    let last = performance.now();
    const step = (now: number) => {
      const by = Math.min(left, ((now - last) / 180) * Math.LN2);
      last = now;
      left -= by;
      this.target.zoomAt(Math.exp(by), at.clientX - r.left, at.clientY - r.top);
      this.frame = left > 1e-3 ? requestAnimationFrame(step) : 0;
    };
    this.frame = requestAnimationFrame(step);
  }

  // ---- The fingers

  private down(e: PointerEvent) {
    const stops = this.gliding && !!this.frame;
    this.still();
    this.fingers.set(e.pointerId, spot(e));
    if (this.fingers.size === 1) {
      const p: Press = { id: e.pointerId, from: spot(e), at: spot(e), e, state: "down", began: e.timeStamp, stops };
      this.press = p;
      this.timer = setTimeout(() => {
        if (this.press !== p || p.state !== "down") return;
        p.state = "held";
        navigator.vibrate?.(8);
        this.show("hold", p.from);
      }, HOLD_MS);
      return;
    }
    // A second finger: the view, from here on. What the first one holds stays with it, unless both were to move the view
    const p = this.press;
    this.unhold();
    if (!p) return;
    if ((p.state === "taken" || p.state === "asking") && e.timeStamp - p.began > PINCH_MS) return;
    if (p.state === "taken") this.target.cancel(p.e);
    p.state = "over";
    this.show(null);
  }

  private move(e: PointerEvent) {
    const was = this.fingers.get(e.pointerId);
    if (!was) return;
    if (this.fingers.size > 1) {
      const before = this.grip();
      this.fingers.set(e.pointerId, spot(e));
      const now = this.grip();
      this.target.panning(true);
      this.target.pan(now.x - before.x, now.y - before.y);
      if (before.apart > 10 && now.apart > 10) {
        const r = this.host.getBoundingClientRect();
        this.target.zoomAt(now.apart / before.apart, now.x - r.left, now.y - r.top);
      }
      const p = this.press;
      if (p && p.id === e.pointerId) p.at = spot(e);
      // (What is in hand is under its finger, the view having moved)
      if (p?.state === "taken") this.target.move(p.at, p.e);
      return;
    }
    this.fingers.set(e.pointerId, spot(e));
    const p = this.press;
    if (!p || p.id !== e.pointerId) return;
    p.at = spot(e);
    p.e = e;
    if (p.state === "down" || p.state === "held") {
      // (Held or not by when the finger moved: a busy page hears of it later, and its timer may be late too)
      const moved = [...(e.getCoalescedEvents?.() ?? []), e].find((at) => distance(p.from, at) > TAP_PX);
      if (moved) this.begin(p, moved.timeStamp - p.began >= HOLD_MS);
    } else if (p.state === "pan") this.panBy(e.clientX - was.clientX, e.clientY - was.clientY, e.timeStamp);
    else if (p.state === "aim") this.aimAt(p);
    else if (p.state === "taken") this.target.move(p.at, e);
    if (p.state === "aim" || p.state === "taken") this.edge(p);
  }

  private up(e: PointerEvent) {
    if (!this.fingers.delete(e.pointerId)) return;
    const p = this.press;
    if (this.fingers.size) {
      if (p && p.id === e.pointerId) {
        // The finger with something in hand is lifted, the other goes on moving the view
        this.finish(p, e);
        this.press = null;
      }
      if (this.fingers.size === 1 && (!this.press || this.press.state === "over")) {
        const [[id, at]] = this.fingers;
        this.press = { id, from: at, at, e, state: "pan", began: e.timeStamp, stops: false };
        this.trail = [];
      }
      return;
    }
    this.press = null;
    this.target.panning(false);
    if (p && p.id === e.pointerId) this.finish(p, e);
  }

  /** The browser took the finger away. */
  private lost(e: PointerEvent) {
    if (!this.fingers.delete(e.pointerId)) return;
    const p = this.press;
    if (!this.fingers.size) this.target.panning(false);
    if (!p || p.id !== e.pointerId) return;
    this.press = null;
    this.unhold();
    this.show(null);
    if (p.state === "taken") this.target.cancel(p.e);
    p.state = "over";
  }

  // ---- One finger

  /** The finger moved on: what it's for. */
  private begin(p: Press, held: boolean) {
    this.unhold();
    this.show(null);
    p.began = p.e.timeStamp;
    const what = this.target.drag();
    if (what === "aim") {
      p.state = "aim";
      this.aimAt(p);
      return this.edge(p);
    }
    if (what === "pan" && !held) return this.beginPan(p);
    p.state = "asking";
    void this.target.start(p.from, p.e, held).then((does) => {
      if (p.state === "over") {
        // (Two fingers have the view now, or it was lost)
        if (does === "take") this.target.cancel(p.e);
        return;
      }
      if (does === "none") p.state = "over";
      else if (does === "pan") {
        this.beginPan(p);
        if (p.lifted) this.target.panning(false);
      } else {
        p.state = "taken";
        this.target.move(p.at, p.e);
        if (p.lifted) this.target.end(p.at, p.lifted);
      }
    });
  }

  private beginPan(p: Press) {
    p.state = "pan";
    this.trail = [];
    this.target.panning(true);
    // (What it moved before that was known)
    const last = this.fingers.get(p.id) ?? p.at;
    this.panBy(last.clientX - p.from.clientX, last.clientY - p.from.clientY, p.e.timeStamp);
  }

  private finish(p: Press, e: PointerEvent) {
    this.unhold();
    this.show(null);
    if (p.state === "down" || p.state === "held") {
      if (e.timeStamp - p.began >= HOLD_MS) this.target.menu(p.from, e);
      else if (!p.stops) this.tap(p, e);
    }
    else if (p.state === "aim") this.target.tap(this.above(p), e);
    else if (p.state === "taken") this.target.end(p.at, e);
    else if (p.state === "asking") p.lifted = e;
    else if (p.state === "pan") this.glide(e.timeStamp);
  }

  private tap(p: Press, e: PointerEvent) {
    const last = this.lastTap;
    this.lastTap = null;
    if (last && e.timeStamp - last.time < DOUBLE_MS && distance(last.at, p.from) < DOUBLE_PX && this.target.doubleTap(last.at, e)) return;
    this.lastTap = { at: p.from, time: e.timeStamp };
    this.target.tap(p.from, e);
  }

  private above(p: Press): Spot {
    return { clientX: p.at.clientX, clientY: p.at.clientY - AIM_PX };
  }

  private aimAt(p: Press) {
    const at = this.above(p);
    this.show("aim", at);
    this.target.aim(at, p.e);
  }

  // ---- The view

  /** The middle of the two fingers, and how far apart they are. */
  private grip() {
    const [a, b] = this.fingers.values();
    return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, apart: distance(a, b) };
  }

  private panBy(dx: number, dy: number, time: number) {
    if (!dx && !dy) return;
    this.trail.push({ dx, dy, time });
    if (this.trail.length > 20) this.trail.shift();
    this.target.pan(dx, dy);
  }

  /** The view goes on as it was moved last. (By when the finger moved and was lifted, @a up: a busy page hears of it later.) */
  private glide(up: number) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const recent = this.trail.filter((m) => up - m.time < GLIDE_OVER_MS);
    if (recent.length < 2) return;
    const over = Math.max(16, up - recent[0].time);
    let vx = recent.reduce((s, m) => s + m.dx, 0) / over;
    let vy = recent.reduce((s, m) => s + m.dy, 0) / over;
    if (Math.hypot(vx, vy) < GLIDE_START) return;
    let last = performance.now();
    this.gliding = true;
    const step = (at: number) => {
      const dt = Math.max(0, Math.min(50, at - last));
      last = at;
      this.target.pan(vx * dt, vy * dt);
      const slower = Math.exp(-dt / GLIDE_MS);
      vx *= slower;
      vy *= slower;
      this.frame = Math.hypot(vx, vy) > GLIDE_STOP ? requestAnimationFrame(step) : 0;
    };
    this.frame = requestAnimationFrame(step);
  }

  /** The view moves while something in hand is near its edge. */
  private edge(p: Press) {
    if (this.frame) return;
    const step = () => {
      this.frame = 0;
      if (this.press !== p || (p.state !== "aim" && p.state !== "taken") || !this.target.autoPan()) return;
      const by = edgePan(this.host, p.state === "aim" ? this.above(p) : p.at);
      if (!by) return;
      this.target.pan(by.dx, by.dy);
      if (p.state === "aim") this.aimAt(p);
      else this.target.move(p.at, p.e);
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  /** The view stops where it is. */
  private still() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.gliding = false;
  }

  // ---- What shows under or above the finger

  private unhold() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private show(what: "hold" | "aim" | null, at?: Spot) {
    this.mark.hidden = !what;
    if (!what || !at) return;
    const r = this.host.getBoundingClientRect();
    this.mark.dataset.mark = what;
    this.mark.style.transform = `translate(${at.clientX - r.left}px, ${at.clientY - r.top}px)`;
  }
}
