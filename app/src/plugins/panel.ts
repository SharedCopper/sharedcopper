// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The window that a plugin's panel is in: over the page, which goes on working beside it. It can be moved and sized, and
// is there again the next time; on a phone it has the whole screen. Its heading names the plugin, so that what a plugin
// shows is never taken for the app's own.

import "./plugins.css";
import type { PanelInput, PanelShow } from "../../../plugins/api/src/views";
import { PopupMenu } from "../collab/menu";
import { icon } from "../icons";
import { h } from "../pages/ui";
import { PHONE } from "../phone-panes";
import { Items, type Room } from "./draw";

/** What a panel is asked to remember: its place, and the units picked in it. */
interface Remembered {
  place?: { x: number; y: number; w: number; h: number };
  units?: Record<string, string>;
}

export interface PanelOptions {
  plugin: { identifier: string; name: string };
  onInput(m: PanelInput): void;
  /** The person closed it. */
  onClose(): void;
  /** The person won't wait for the plugin any longer. */
  onStop(): void;
  /** The person wants the plugin that ended to start again. */
  onAgain(): void;
}

const LEAST = { w: 300, h: 180 };
/** What of a window stays on the page, so that it can be moved back. */
const EDGE = 60;

/** Open windows, the one in front last. */
const open: PluginPanel[] = [];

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
  /** Shows what the person is asked; it stays until they answer. */
  private question: (() => void) | null = null;
  private readonly fit = () => this.place(this.el.getBoundingClientRect());

  constructor(o: PanelOptions) {
    this.o = o;
    this.room = {
      menu: new PopupMenu(document.body),
      seen: 0,
      last: 0,
      units: new Map(),
      input: (id, kind, value) => {
        const n = ++this.room.last;
        if (this.id !== null) o.onInput({ panel: this.id, id, n, kind, value });
        return n;
      },
      unitPicked: () => this.remember({ units: Object.fromEntries(this.room.units) }),
    };
    this.items = new Items(this.room, "pv-stack");
    const close = h("button", { type: "button", className: "icon-btn", "aria-label": `Close ${o.plugin.name}`, onclick: () => this.dismiss() }, icon("close"));
    const head = h("header", {}, h("div", { className: "plugin-panel-names" }, this.title, this.from), close);
    this.el = h("section", { className: "plugin-panel", role: "dialog", "aria-labelledby": this.title.id, tabindex: "-1" }, head, this.message, this.body, ...["e", "s", "se"].map((edge) => h("div", { className: "plugin-panel-size", "data-edge": edge })));
    this.body.append(this.items.el);
    this.title.textContent = o.plugin.name;
    // What is typed here isn't for the editors' shortcuts
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) this.dismiss();
      e.stopPropagation();
    });
    for (const type of ["paste", "copy", "cut"]) this.el.addEventListener(type, (e) => e.stopPropagation());
    this.el.addEventListener("pointerdown", () => this.toFront(), true);
    this.el.addEventListener("focusin", () => this.toFront());
    head.addEventListener("pointerdown", (e) => !(e.target as Element).closest("button") && this.drag(e, (r, dx, dy) => ({ ...r, x: r.x + dx, y: r.y + dy })));
    for (const size of this.el.querySelectorAll<HTMLElement>(".plugin-panel-size")) {
      const edge = size.dataset.edge!;
      size.addEventListener("pointerdown", (e) => this.drag(e, (r, dx, dy) => ({ ...r, w: edge.includes("e") ? r.w + dx : r.w, h: edge.includes("s") ? r.h + dy : r.h })));
    }
    document.body.append(this.el);
    open.push(this);
    this.toFront();
    this.place();
    addEventListener("resize", this.fit);
    this.say("starting", `Starting ${o.plugin.name}\u2026`);
    this.el.focus();
  }

  /** What it holds now. Several in one frame are drawn once, as the last one says. */
  show(p: PanelShow) {
    if (this.id === null) {
      this.id = p.panel;
      this.recall();
    }
    this.next = p;
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.draw(this.next!);
    });
  }

  private draw(p: PanelShow) {
    this.room.seen = p.seen;
    this.title.textContent = p.title;
    // (One that names its panel as itself is named once)
    this.from.textContent = p.title === this.o.plugin.name ? "Plugin" : this.o.plugin.name;
    this.items.update(p.items);
    if (this.drawn) return;
    this.drawn = true;
    this.busy(false);
    // (A finger's first field would bring the keyboard up over what there is to see)
    if (this.el !== document.activeElement || matchMedia(PHONE).matches) return;
    const visible = (what: string) => [...this.body.querySelectorAll<HTMLElement>(what)].find((e) => e.checkVisibility());
    (visible("input:not([readonly], :disabled)") ?? visible("button:not(:disabled)"))?.focus();
  }

  /** The plugin answers nothing for now, because it is busy (or stuck), or does again. */
  busy(on: boolean) {
    if (this.question) this.question();
    else if (on) this.say("busy", `${this.o.plugin.name} isn't responding`, h("button", { type: "button", text: "Stop", onclick: () => this.o.onStop() }));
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
    const focused = this.el.contains(document.activeElement);
    cancelAnimationFrame(this.frame);
    removeEventListener("resize", this.fit);
    this.room.menu.close();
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

  private get key() {
    return `sharedcopper-plugin-panel:${this.o.plugin.identifier}:${this.id}`;
  }

  private recall() {
    try {
      this.remembered = (JSON.parse(localStorage.getItem(this.key) ?? "{}") as Remembered) ?? {};
    } catch {
      this.remembered = {};
    }
    for (const [id, unit] of Object.entries(this.remembered.units ?? {})) this.room.units.set(id, unit);
    const p = this.remembered.place;
    if (p && [p.x, p.y, p.w, p.h].every(Number.isFinite)) this.place(new DOMRect(p.x, p.y, p.w, p.h));
  }

  private remember(what: Remembered) {
    this.remembered = { ...this.remembered, ...what };
    try {
      localStorage.setItem(this.key, JSON.stringify(this.remembered));
    } catch {
      // (No room, or no storage: it is where it is until the page closes)
    }
  }

  /** At @a r, as far as that is on the page; without one, in the middle, a bit beside the window in front of it. */
  private place(r?: DOMRect) {
    const w = Math.min(innerWidth - 16, Math.max(LEAST.w, r?.width ?? 760));
    const height = Math.min(innerHeight - 16, Math.max(LEAST.h, r?.height ?? 580));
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
