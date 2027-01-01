// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The window that a plugin's panel is in: over the page, which goes on working beside it. It can be moved and sized, and
// is there again the next time; on a phone it has the whole screen. One that is used together with the design is under it
// instead, and shares its room. Its heading names the plugin, so that what a plugin shows is never taken for the app's own.

import "./plugins.css";
import type { PanelInput, PanelShow } from "../../../plugins/api/src/views";
import { PopupMenu } from "../collab/menu";
import { icon } from "../icons";
import { h } from "../pages/ui";
import { PHONE } from "../phone-panes";
import { attachTooltip } from "../tooltip";
import type { Curves } from "./curves";
import { Items, type Room } from "./draw";

/** What a panel is asked to remember: its place, and the units picked in it. */
interface Remembered {
  place?: { x: number; y: number; w: number; h: number };
  /** The person made it a window. */
  window?: boolean;
  /** How high it is under the design, as a part of the room for both. */
  share?: number;
  units?: Record<string, string>;
  /** The person gave it a size, so it no longer has the height of what it holds. */
  sized?: boolean;
}

export interface PanelOptions {
  plugin: { key: string; name: string };
  /** The numbers it gave for its charts. */
  curves: Curves;
  onInput(m: PanelInput): void;
  /** The person closed it. */
  onClose(): void;
  /** The person won't wait for the plugin any longer. */
  onStop(): void;
  /** What to say of it while it doesn't answer. */
  quiet: string;
  /** The person wants the plugin that ended to start again. */
  onAgain(): void;
}

const LEAST = { w: 300, h: 180 };
/** One that is as high as what it holds is at least this high, px. */
const LOW = 110;
/** What of a window stays on the page, so that it can be moved back. */
const EDGE = 60;

/** Under the design it has this part of the room at first, at least so much, and leaves the design at least so much, px. */
const SHARE = 0.46;
const UNDER = { least: 150, leaves: 140 };
/** What an arrow key moves the edge between them, px. */
const STEP = 24;

/** Open windows, the one in front last. */
const open: PluginPanel[] = [];
/** The one that is under the design. */
let under: PluginPanel | null = null;

/** Where an editor's page has its canvases; null: this page has none, or is a phone's, where one thing has the screen. */
const roomForBoth = () => (matchMedia(PHONE).matches ? null : stages());
const stages = () => document.getElementById("stages");

export class PluginPanel {
  readonly el: HTMLElement;
  /** Which of the plugin's panels it is; null until it said so. */
  id: string | null = null;
  private readonly o: PanelOptions;
  private readonly title = h("h3", { id: `plugin-panel-${Math.random().toString(36).slice(2)}` });
  private readonly from = h("span", { className: "plugin-panel-from" });
  private readonly body = h("div", { className: "plugin-panel-body", tabindex: "-1" });
  private readonly message = h("div", { className: "plugin-panel-message", role: "status" });
  private readonly items: Items;
  private readonly room: Room;
  private readonly before = document.activeElement as HTMLElement | null;
  private remembered: Remembered = {};
  private next: PanelShow | null = null;
  private frame = 0;
  private drawn = false;
  /** It is as high as what it holds. */
  private fits = false;
  /** Shows what the person is asked; it stays until they answer. */
  private question: (() => void) | null = null;
  private readonly fit = () => {
    const room = roomForBoth();
    if (under === this && !room) {
      // (Too narrow for both now: it has the screen, until there is room again)
      this.setUnder(false);
      this.narrowed = true;
      this.moves.under.hidden = true;
    } else if (this.narrowed && room) {
      this.narrowed = false;
      if (under) this.moves.under.hidden = false;
      else this.setUnder(true);
    } else if (under === this) this.share();
    else this.place(this.el.getBoundingClientRect());
  };
  private narrowed = false;
  /** For one that is used with the design: to be a window, or under it. */
  private readonly moves = {
    window: h("button", { type: "button", className: "icon-btn", "aria-label": "Float over the design", hidden: true }, icon("toWindow")),
    under: h("button", { type: "button", className: "icon-btn", "aria-label": "Dock under the design", hidden: true }, icon("toUnder")),
  };
  private readonly edge = h("div", { className: "plugin-panel-edge", role: "separator", tabindex: "0", "aria-orientation": "horizontal", "aria-label": "Panel height" });

  constructor(o: PanelOptions) {
    this.o = o;
    this.room = {
      menu: new PopupMenu(document.body),
      seen: 0,
      last: 0,
      units: new Map(),
      curves: o.curves,
      input: (id, kind, value, at) => {
        const n = ++this.room.last;
        if (this.id !== null) o.onInput({ panel: this.id, id, n, kind, value, at });
        return n;
      },
      unitPicked: () => this.remember({ units: Object.fromEntries(this.room.units) }),
    };
    this.items = new Items(this.room, "pv-stack");
    const close = h("button", { type: "button", className: "icon-btn", "aria-label": `Close ${o.plugin.name}`, onclick: () => this.dismiss() }, icon("close"));
    const head = h("header", {}, h("div", { className: "plugin-panel-names" }, this.title, this.from), h("div", { className: "plugin-panel-actions" }, this.moves.window, this.moves.under, close));
    this.el = h("section", { className: "plugin-panel", role: "dialog", "aria-labelledby": this.title.id, tabindex: "-1" }, this.edge, head, this.message, this.body, ...["e", "s", "se"].map((edge) => h("div", { className: "plugin-panel-size", "data-edge": edge })));
    this.body.append(this.items.el);
    this.title.textContent = o.plugin.name;
    // What is typed here isn't for the editors' shortcuts
    this.el.addEventListener("keydown", (e) => {
      // (Under the design it's a part of the page: Esc only gives the keys back to the canvas)
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (under === this) (document.activeElement as HTMLElement).blur();
        else this.dismiss();
      }
      e.stopPropagation();
    });
    for (const type of ["paste", "copy", "cut"]) this.el.addEventListener(type, (e) => e.stopPropagation());
    this.el.addEventListener("pointerdown", () => this.toFront(), true);
    this.el.addEventListener("focusin", () => this.toFront());
    head.addEventListener("pointerdown", (e) => under !== this && !(e.target as Element).closest("button") && this.drag(e, (r, dx, dy) => ({ ...r, x: r.x + dx, y: r.y + dy })));
    for (const size of this.el.querySelectorAll<HTMLElement>(".plugin-panel-size")) {
      const edge = size.dataset.edge!;
      size.addEventListener("pointerdown", (e) => {
        this.fits = false;
        this.remember({ sized: true });
        this.drag(e, (r, dx, dy) => ({ ...r, w: edge.includes("e") ? r.w + dx : r.w, h: edge.includes("s") ? r.h + dy : r.h }));
      });
    }
    for (const [to, button] of Object.entries(this.moves)) {
      attachTooltip(button, button.getAttribute("aria-label")!, this.el);
      button.addEventListener("click", () => {
        this.setUnder(to === "under");
        this.remember({ window: to === "window" });
        this.moves[to === "under" ? "window" : "under"].focus({ focusVisible: false } as FocusOptions);
      });
    }
    this.edge.addEventListener("pointerdown", (e) => this.dragEdge(e));
    this.edge.addEventListener("keydown", (e) => {
      const by = { ArrowUp: STEP, ArrowDown: -STEP }[e.key];
      if (!by) return;
      e.preventDefault();
      this.share(this.el.offsetHeight + by, true);
    });
    document.body.append(this.el);
    open.push(this);
    this.toFront();
    this.place();
    addEventListener("resize", this.fit);
    this.grows.observe(this.items.el);
    this.say("starting", `Starting ${o.plugin.name}\u2026`);
    this.el.focus();
  }

  /** What it holds now. Several in one frame are drawn once, as the last one says. */
  show(p: PanelShow) {
    this.next = p;
    if (this.id === null) {
      this.id = p.panel;
      this.recall(p.size);
      if (p.below && roomForBoth()) {
        if (this.remembered.window) this.moves.under.hidden = false;
        else this.setUnder(true);
      }
    }
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.draw(this.next!);
    });
  }

  private draw(p: PanelShow) {
    this.room.seen = p.seen;
    this.title.textContent = p.title;
    // (Always said to be a plugin's, whatever it calls itself. One that names its panel as itself is named once)
    this.from.textContent = p.title === this.o.plugin.name ? "Plugin" : `Plugin · ${this.o.plugin.name}`;
    this.items.update(p.items);
    // (A dialog of the plugin's is in front of it, and has to be answered first)
    this.body.inert = !!p.waits;
    this.el.classList.toggle("is-waiting", !!p.waits);
    const first = !this.drawn;
    this.drawn = true;
    if (first) this.busy(false);
    if (this.fits) this.fitted(first);
    if (!first) return;
    // (A finger's first field would bring the keyboard up over what there is to see)
    if (this.el !== document.activeElement || matchMedia(PHONE).matches) return;
    // (One further down would take what the window starts with out of sight)
    const { bottom } = this.body.getBoundingClientRect();
    const visible = (what: string) => [...this.body.querySelectorAll<HTMLElement>(what)].find((e) => e.checkVisibility() && e.getBoundingClientRect().bottom <= bottom);
    (visible("input:not([readonly], :disabled)") ?? visible(".primary-btn:not(:disabled)") ?? visible("button:not(:disabled)"))?.focus();
  }

  /** The plugin answers nothing for now, because it is busy (or stuck), or does again. */
  busy(on: boolean) {
    if (this.question) this.question();
    else if (on) this.say("busy", this.o.quiet, h("button", { type: "button", text: "Stop", onclick: () => this.o.onStop() }));
    else if (this.drawn) this.say();
    else this.say("starting", `Starting ${this.o.plugin.name}\u2026`);
  }

  /** Ask the person something about the plugin. */
  ask(text: string, answer: (yes: boolean) => void) {
    const reply = (yes: boolean) => {
      this.question = null;
      this.busy(false);
      answer(yes);
    };
    this.question = () =>
      this.say(
        "asks",
        text,
        h("button", { type: "button", text: "Continue", onclick: () => reply(true) }),
        h("button", { type: "button", text: "Stop", onclick: () => reply(false) }),
      );
    this.question();
    this.focus();
  }

  /** The plugin ended: @a why. What it showed stays, but does nothing. */
  ended(why: string) {
    cancelAnimationFrame(this.frame);
    this.room.menu.close();
    this.body.inert = true;
    this.question = null;
    this.say("ended", why, h("button", { type: "button", text: "Start again", onclick: () => this.o.onAgain() }));
  }

  private say(state = "", text = "", ...more: HTMLElement[]) {
    const focused = this.message.contains(document.activeElement);
    this.el.dataset.state = state;
    this.message.hidden = !state;
    this.message.replaceChildren(h("span", { text }), ...more);
    // (The button that was pressed is gone)
    if (focused) (more[0] ?? this.el).focus();
  }

  focus() {
    this.toFront();
    if (!this.el.contains(document.activeElement)) this.el.focus();
  }

  private dismiss() {
    this.close();
    this.o.onClose();
  }

  close() {
    if (!this.el.isConnected) return;
    this.items.gone();
    const focused = this.el.contains(document.activeElement);
    cancelAnimationFrame(this.frame);
    removeEventListener("resize", this.fit);
    this.grows.disconnect();
    cancelAnimationFrame(this.fitting);
    this.room.menu.close();
    if (under === this) {
      under = null;
      this.el.parentElement!.classList.remove("has-under");
    }
    this.el.remove();
    open.splice(open.indexOf(this), 1);
    if (!focused) return;
    // (Back to the one behind it, or to where the person was)
    if (open.length) open[open.length - 1].focus();
    else if (this.before?.isConnected) this.before.focus();
  }

  private toFront() {
    if (!open.includes(this)) return;
    open.splice(open.indexOf(this), 1);
    open.push(this);
    open.forEach((p, i) => (p.el.style.zIndex = String(20 + Math.min(i, 8))));
  }

  // ---- Its place

  /** Under the design, or a window again. */
  private setUnder(on: boolean) {
    if (on && under && under !== this) under.setUnder(false);
    const focused = this.el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const both = stages();
    under = on ? this : null;
    this.el.classList.toggle("is-under", on);
    this.el.setAttribute("role", on ? "region" : "dialog");
    both?.classList.toggle("has-under", on);
    (on ? both! : document.body).append(this.el);
    this.moves.window.hidden = !on;
    this.moves.under.hidden = on;
    if (on) this.share();
    else {
      both?.style.removeProperty("--under");
      const p = this.remembered.place;
      this.place(p ? new DOMRect(p.x, p.y, p.w, p.h) : this.next?.size);
    }
    // (It has another parent, and lost the focus with that)
    focused?.focus();
  }

  /** Give it @a height of the room that the design and it have, px (or what it had). */
  private share(height?: number, keep = false) {
    const both = roomForBoth()!;
    const all = both.clientHeight;
    const part = Math.min(all - UNDER.leaves, Math.max(UNDER.least, height ?? all * (this.remembered.share ?? SHARE)));
    both.style.setProperty("--under", `${Math.round(part)}px`);
    this.edge.setAttribute("aria-valuenow", String(Math.round((part / all) * 100)));
    if (keep) this.remember({ share: part / all });
  }

  private dragEdge(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    this.edge.setPointerCapture(e.pointerId);
    const from = this.el.offsetHeight + e.clientY;
    const move = (m: PointerEvent) => this.share(from - m.clientY);
    const stop = () => {
      this.edge.removeEventListener("pointermove", move);
      this.edge.removeEventListener("lostpointercapture", stop);
      this.share(this.el.offsetHeight, true);
    };
    this.edge.addEventListener("pointermove", move);
    this.edge.addEventListener("lostpointercapture", stop);
  }

  private get key() {
    return `sharedcopper-plugin-panel:${this.o.plugin.key}:${this.id}`;
  }

  private recall(size?: PanelShow["size"]) {
    try {
      this.remembered = (JSON.parse(localStorage.getItem(this.key) ?? "{}") as Remembered) ?? {};
    } catch {
      this.remembered = {};
    }
    for (const [id, unit] of Object.entries(this.remembered.units ?? {})) this.room.units.set(id, unit);
    const p = this.remembered.place;
    this.fits = !!size && size.height === undefined && !this.remembered.sized;
    if (p && [p.x, p.y, p.w, p.h].every(Number.isFinite)) this.place(new DOMRect(p.x, p.y, p.w, p.h));
    else if (size) this.place(size);
  }

  /** (A picture has its size only once it is read.) In the next frame: a new height can take the scroll bar away, and so change what is being watched. */
  private readonly grows = new ResizeObserver(() => {
    cancelAnimationFrame(this.fitting);
    this.fitting = requestAnimationFrame(() => this.fits && this.next && this.fitted(false));
  });
  private fitting = 0;

  /** As high as what it holds, as far as the page has room. @a first: it wasn't seen yet, and goes in the middle. */
  private fitted(first: boolean) {
    if (under === this || matchMedia(PHONE).matches) return;
    const now = this.el.getBoundingClientRect();
    const high = Math.ceil(now.height - this.body.clientHeight + this.items.el.offsetHeight + parseFloat(getComputedStyle(this.body).paddingTop) * 2);
    const height = Math.min(innerHeight - 16, Math.max(LOW, high));
    if (Math.abs(height - now.height) < 2) return;
    const middle = first && !this.remembered.place;
    this.place({ x: now.x, y: middle ? now.y + (now.height - height) / 2 : Math.max(8, Math.min(now.y, innerHeight - 8 - height)), width: now.width, height });
  }

  private remember(what: Remembered) {
    this.remembered = { ...this.remembered, ...what };
    try {
      localStorage.setItem(this.key, JSON.stringify(this.remembered));
    } catch {
      // (No room, or no storage: it is where it is until the page closes)
    }
  }

  /** At @a r, as far as that is on the page; without a place, in the middle, a bit beside the window in front of it. */
  private place(r?: { x?: number; y?: number; width: number; height?: number }) {
    const w = Math.min(innerWidth - 16, Math.max(LEAST.w, r?.width ?? 760));
    const height = Math.min(innerHeight - 16, Math.max(this.fits ? LOW : LEAST.h, r?.height ?? 580));
    const beside = 28 * ((open.length - 1) % 6);
    const x = r?.x ?? (innerWidth - w) / 2 + beside;
    const y = r?.y ?? (innerHeight - height) / 2 + beside;
    const { style } = this.el;
    style.width = `${w}px`;
    style.height = `${height}px`;
    style.left = `${Math.min(innerWidth - EDGE, Math.max(EDGE - w, x))}px`;
    style.top = `${Math.min(innerHeight - 40, Math.max(0, y))}px`;
  }

  private drag(e: PointerEvent, to: (r: { x: number; y: number; w: number; h: number }, dx: number, dy: number) => { x: number; y: number; w: number; h: number }) {
    if (e.button !== 0 || matchMedia(PHONE).matches) return;
    const grip = e.currentTarget as HTMLElement;
    const b = this.el.getBoundingClientRect();
    grip.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      const r = to({ x: b.x, y: b.y, w: b.width, h: b.height }, m.clientX - e.clientX, m.clientY - e.clientY);
      this.place(new DOMRect(r.x, r.y, r.w, r.h));
    };
    const stop = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("lostpointercapture", stop);
      const now = this.el.getBoundingClientRect();
      if (this.id !== null) this.remember({ place: { x: now.x, y: now.y, w: now.width, h: now.height } });
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", stop);
  }
}
