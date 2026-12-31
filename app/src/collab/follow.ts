// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who is here, and follow mode: a click on somebody in the toolbar shows what they look at, on the board or on their
// sheet, until this user moves the view, presses on a canvas, or presses Esc. Each page tells the others what its
// canvases show (PresenceState: tab, on, view, follows). A project's page is on two documents, its board and its
// schematic, so a person is known by their page (`tab`), not by a session's client.

import { icon } from "../icons";
import { PopupMenu, type MenuEntry } from "./menu";
import { attachTooltip } from "../tooltip";
import type { Viewport } from "../view";
import type { PresenceState } from "./protocol";
import type { CollabSession } from "./session";

/** A canvas that people can be on, and its document's session. */
export interface FollowPlace {
  id: "board" | "sch" | "doc";
  session: Pick<CollabSession, "peers" | "presence" | "onChange">;
  /** The canvas's element (its size). */
  host: HTMLElement;
  viewport(): Viewport | null;
  setViewport(vp: Viewport): Promise<void>;
  /** How often this person has moved it themselves. */
  turns(): number;
  /** A schematic: the sheet shown, and showing another. A library: the part, and which of its drawings. */
  sheet?(): { sheet?: string; drawing?: string };
  showSheet?(sheet: string, drawing?: string): Promise<void>;
}

export interface FollowDeps {
  me: { name: string; color: string };
  /** The toolbar's people, and the Settings menu's list of them (a board's page). */
  avatars: HTMLElement;
  list?: HTMLElement;
  /** What the canvases are in: the frame goes around them. */
  stages: HTMLElement;
  /** Is this canvas shown, and the one this user works on ("3d": none of the places'). */
  shows(id: FollowPlace["id"]): boolean;
  active(): FollowPlace["id"] | "3d";
  /** Show this canvas. */
  reveal(id: FollowPlace["id"]): void;
  /** The page's status line. */
  say(text: string): void;
  /** What a click on this user's own circle offers (areas.ts). */
  mine?: { menu(): MenuEntry[]; choose(id: string): unknown };
}

/** Somebody else's page. */
interface Person {
  tab: string;
  name: string;
  color: string;
  on?: PresenceState["on"];
  follows?: string | null;
  /** What it shows, by place. */
  seen: Partial<Record<FollowPlace["id"], { view: NonNullable<PresenceState["view"]>; sheet?: string; drawing?: string }>>;
}

/** Avatars shown before the rest are a count, and on a phone. */
const SHOWN = 5;
const SHOWN_NARROW = 2;
/** How fast the view catches up: the time to close about two thirds of what is left, ms. */
const CATCH_UP_MS = 90;

/** The viewport that shows all of @a view in a canvas of @a w by @a h CSS pixels. */
export const viewportFor = (view: NonNullable<PresenceState["view"]>, w: number, h: number): Viewport => ({
  cx: view.x,
  cy: view.y,
  nmPerCssPixel: Math.max(view.w / w, view.h / h),
});

/** Between @a from and @a to, at @a t of the way (the zoom in equal factors, as a wheel zooms). */
export const between = (from: Viewport, to: Viewport, t: number): Viewport => ({
  cx: from.cx + (to.cx - from.cx) * t,
  cy: from.cy + (to.cy - from.cy) * t,
  nmPerCssPixel: from.nmPerCssPixel * (to.nmPerCssPixel / from.nmPerCssPixel) ** t,
});

/** Do they show the same, to within half a pixel? */
export const same = (a: Viewport, b: Viewport): boolean => {
  const half = Math.max(a.nmPerCssPixel, b.nmPerCssPixel) / 2;
  return Math.abs(a.cx - b.cx) <= half + 1 && Math.abs(a.cy - b.cy) <= half + 1 && Math.abs(a.nmPerCssPixel / b.nmPerCssPixel - 1) < 1e-3;
};

/** Whose view to show when following @a tab: the one at the end, when they follow somebody too; null when that is this
 *  page (@a me), or a ring of people who follow each other. */
export function leaderOf(tab: string, me: string, follows: (tab: string) => string | null | undefined): string | null {
  const passed = new Set<string>();
  for (let at = tab; ; ) {
    if (at === me || passed.has(at)) return null;
    passed.add(at);
    const next = follows(at);
    if (!next) return at;
    at = next;
  }
}

export class Follow {
  /** This page, to the others. */
  private readonly tab = crypto.randomUUID();
  private readonly places: FollowPlace[] = [];
  private readonly d: FollowDeps;
  private readonly frame = document.createElement("div");
  private readonly label = document.createElement("span");
  private tab_: string | null = null;
  /** The name of the person followed. */
  private name = "";
  /** Where each canvas is going, and those on their way. */
  private readonly targets = new Map<FollowPlace, { vp: Viewport; sheet?: string; drawing?: string }>();
  private readonly moving = new Set<FollowPlace>();
  /** What each canvas was last set to, with its size then: a view that is elsewhere was moved by this user. */
  private readonly left = new Map<FollowPlace, { vp: Viewport; w: number; h: number; sheet?: string }>();
  /** What was last told, by place. */
  private readonly told = new Map<FollowPlace, string>();
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)");
  private drawnPeople = "";
  /** Who follows this page. */
  private followers = new Set<string>();
  private tips: HTMLElement[] = [];
  private readonly narrow = matchMedia("(max-width: 760px)");
  private readonly menu = new PopupMenu(document.body);

  constructor(d: FollowDeps) {
    this.d = d;
    this.frame.className = "follow-frame";
    this.frame.hidden = true;
    const chip = document.createElement("div");
    chip.className = "follow-chip";
    this.label.setAttribute("role", "status");
    const stop = document.createElement("button");
    stop.type = "button";
    stop.className = "follow-stop";
    stop.setAttribute("aria-label", "Stop following");
    stop.append(icon("close"));
    stop.addEventListener("click", () => this.stop());
    attachTooltip(stop, "Stop following (Esc)", document.body);
    chip.append(this.label, stop);
    this.frame.append(chip);
    d.stages.append(this.frame);

    // This user takes the view back
    for (const type of ["pointerdown", "wheel"] as const)
      d.stages.addEventListener(
        type,
        (e) => {
          if (!(e.target as Element).closest(".follow-frame, .plugin-panel")) this.stop();
        },
        { capture: true, passive: true },
      );
    // (In Split, the canvas pressed is the one worked on now)
    d.stages.addEventListener("pointerup", () => this.viewChanged());
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || !this.tab_ || (e.target as HTMLElement | null)?.closest?.("dialog, .popup-menu, .plugin-panel")) return;
        e.stopImmediatePropagation();
        this.stop();
      },
      true,
    );
  }

  /** The person this page follows (their page), if any. */
  get following(): string | null {
    return this.tab_;
  }

  /** A canvas of this page, once its document is open. */
  add(place: FollowPlace) {
    this.places.push(place);
    place.session.onChange(() => this.changed());
    // (At once, with what is there, and at every other size)
    new ResizeObserver(() => {
      this.viewChanged();
      this.changed();
    }).observe(place.host);
  }

  /** A canvas moved, another one is shown, or this user turned to another: the others are told. */
  viewChanged() {
    for (const place of this.places) {
      const vp = this.d.shows(place.id) ? place.viewport() : null;
      const { clientWidth: w, clientHeight: h } = place.host;
      if (this.tab_ && vp && !this.moving.has(place)) {
        const last = this.left.get(place);
        if (last && (last.sheet !== place.sheet?.().sheet || (last.w === w && last.h === h && !same(last.vp, vp)))) this.stop();
      }
      const view = vp && w && h ? { x: vp.cx, y: vp.cy, w: Math.round(w * vp.nmPerCssPixel), h: Math.round(h * vp.nmPerCssPixel) } : null;
      const state: PresenceState = { tab: this.tab, on: this.d.active(), view, follows: this.tab_, ...place.sheet?.() };
      const text = JSON.stringify(state);
      if (this.told.get(place) === text) continue;
      this.told.set(place, text);
      place.session.presence(state);
    }
  }

  follow(tab: string) {
    const p = this.people().get(tab);
    if (!p) return;
    this.tab_ = tab;
    this.name = p.name;
    this.left.clear();
    this.frame.style.setProperty("--follow", p.color);
    this.frame.hidden = false;
    this.viewChanged();
    this.changed();
  }

  stop() {
    if (!this.tab_) return;
    this.tab_ = null;
    this.targets.clear();
    this.left.clear();
    this.frame.hidden = true;
    this.viewChanged();
    this.changed();
  }

  /** Everybody else here, by their page. */
  private people(): Map<string, Person> {
    const all = new Map<string, Person>();
    for (const place of this.places)
      for (const { clientId, name, color, presence } of place.session.peers.values()) {
        const tab = presence.tab ?? clientId;
        const p: Person = all.get(tab) ?? { tab, name, color, seen: {} };
        all.set(tab, p);
        p.on = presence.on ?? p.on;
        p.follows = presence.follows ?? p.follows;
        if (presence.view) p.seen[place.id] = { view: presence.view, sheet: presence.sheet, drawing: presence.drawing };
      }
    return all;
  }

  /** Somebody came, went, or moved. */
  private changed() {
    const people = this.people();
    if (this.tab_) {
      const p = people.get(this.tab_);
      if (!p) {
        this.stop();
        this.d.say(`${this.name} left, so you stopped following`);
        return;
      }
      this.catchUp(p, people);
    }
    const followers = [...people.values()].filter((p) => p.follows === this.tab);
    for (const p of followers) if (!this.followers.has(p.tab)) this.d.say(`${p.name} is following you`);
    this.followers = new Set(followers.map((p) => p.tab));
    this.draw([...people.values()]);
  }

  private catchUp(p: Person, people: Map<string, Person>) {
    const leader = leaderOf(p.tab, this.tab, (t) => people.get(t)?.follows);
    const at = leader ? people.get(leader) : undefined;
    const says =
      p.follows === this.tab ? `You and ${p.name} follow each other`
      : !leader ? `${p.name} and others follow each other`
      : at?.on === "3d" ? `${at.name} is in the 3D view`
      : `Following ${p.name}`;
    if (this.label.textContent !== says) this.label.textContent = says;
    if (!at) return;
    const on = this.places.find((x) => x.id === at.on);
    if (on && at.seen[on.id] && !this.d.shows(on.id)) this.d.reveal(on.id);
    for (const place of this.places) {
      const seen = at.seen[place.id];
      if (seen && this.d.shows(place.id)) void this.move(place, seen);
    }
  }

  /** Bring a canvas to what somebody sees, smoothly, and keep going while they move. */
  private async move(place: FollowPlace, seen: NonNullable<Person["seen"][FollowPlace["id"]]>) {
    const { clientWidth: w, clientHeight: h } = place.host;
    if (!w || !h) return;
    this.targets.set(place, { vp: viewportFor(seen.view, w, h), sheet: seen.sheet, drawing: seen.drawing });
    if (this.moving.has(place)) return;
    this.moving.add(place);
    // What this person does on the way takes the view back: Fit, for one, or another sheet or part (not a press on the canvas)
    const turns = place.turns();
    const on = () => place.sheet?.().sheet;
    let mine = this.left.get(place)?.sheet ?? on();
    const arrived = (vp: Viewport) => this.left.set(place, { vp, w, h, sheet: place.sheet?.().sheet });
    try {
      for (let then = performance.now(); ; ) {
        const target = this.targets.get(place);
        if (!target || !this.tab_) break;
        if (place.turns() !== turns || on() !== mine) {
          this.stop();
          break;
        }
        const { vp: to, sheet, drawing } = target;
        // (They may turn to another sheet while this canvas is on its way. It isn't a place to glide from)
        const here = place.sheet?.();
        if (sheet && place.showSheet && here && (sheet !== here.sheet || drawing !== here.drawing)) {
          await place.showSheet(sheet, drawing);
          mine = on();
          const last = this.targets.get(place);
          if (!last || (last === target && place.sheet?.().sheet !== sheet)) break;
          await place.setViewport(last.vp);
        }
        const from = place.viewport();
        if (!from) break;
        if (same(from, to)) {
          // (Unless they went on meanwhile)
          if (this.targets.get(place) !== target) continue;
          arrived(from);
          break;
        }
        const now = performance.now();
        const t = this.still.matches ? 1 : 1 - Math.exp(-Math.max(now - then, 16) / CATCH_UP_MS);
        then = now;
        const next = between(from, to, t);
        const step = same(next, to) ? to : next;
        await place.setViewport(step);
        // (As far as this canvas zooms)
        const got = place.viewport();
        if (got && same(got, from) && !same(got, step)) {
          arrived(got);
          break;
        }
      }
    } catch (e) {
      // (Their sheet isn't here yet, or not any more: the next thing they do tries again)
      console.warn("follow:", e);
    } finally {
      this.moving.delete(place);
    }
  }

  private draw(others: Person[]) {
    const followable = (p: Person) => Object.keys(p.seen).length > 0 || p.on === "3d";
    const room = this.narrow.matches ? SHOWN_NARROW : SHOWN;
    const offers = !!this.d.mine?.menu().length;
    const key = JSON.stringify([room, offers, this.tab_, others.map((p) => [p.tab, p.name, p.color, followable(p), p.follows === this.tab])]);
    if (key === this.drawnPeople) return;
    this.drawnPeople = key;
    const { avatars, list, me } = this.d;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.tab;
    for (const tip of this.tips) tip.remove();
    this.tips = [];
    const tooltip = (el: HTMLElement, text: string) => void this.tips.push(attachTooltip(el, text, document.body));
    const avatar = (tag: "span" | "button", name: string, color: string) => {
      const a = document.createElement(tag);
      a.className = "peer-avatar";
      a.style.background = color;
      a.textContent = (name.trim()[0] || "?").toUpperCase();
      return a;
    };
    const mine = avatar(offers ? "button" : "span", me.name, me.color);
    mine.setAttribute("aria-label", `${me.name} (you)`);
    tooltip(mine, offers ? "You: reserve an area" : `${me.name} (you)`);
    if (mine instanceof HTMLButtonElement) {
      mine.type = "button";
      mine.dataset.tab = "me";
      mine.setAttribute("aria-haspopup", "menu");
      mine.addEventListener("click", () => {
        const b = mine.getBoundingClientRect();
        this.menu.open({
          at: { x: b.left, y: b.bottom + 4 },
          label: `${me.name} (you)`,
          returnFocus: mine,
          items: this.d.mine!.menu(),
          onChoose: (id) => void this.d.mine!.choose(id),
        });
      });
    } else mine.setAttribute("role", "img");
    const shown = others.slice(0, room);
    // (The one followed stays in sight)
    const followed = others.find((p) => p.tab === this.tab_);
    if (followed && !shown.includes(followed)) shown[room - 1] = followed;
    const row: HTMLElement[] = [mine];
    for (const p of shown) {
      const a = avatar(followable(p) ? "button" : "span", p.name, p.color);
      a.dataset.tab = p.tab;
      const on = p.tab === this.tab_;
      const says = p.follows === this.tab ? `${p.name} is following you` : p.name;
      if (a instanceof HTMLButtonElement) {
        a.type = "button";
        a.setAttribute("aria-pressed", String(on));
        a.setAttribute("aria-label", `Follow ${p.name}`);
        a.addEventListener("click", () => (this.tab_ === p.tab ? this.stop() : this.follow(p.tab)));
        tooltip(a, on ? `Stop following ${p.name}` : p.follows === this.tab ? says : `Follow ${p.name}`);
      } else {
        a.setAttribute("role", "img");
        a.setAttribute("aria-label", says);
        tooltip(a, says);
      }
      row.push(a);
    }
    const more = others.filter((p) => !shown.includes(p));
    if (more.length) {
      const n = document.createElement("button");
      n.type = "button";
      n.className = "peers-more";
      n.textContent = `+${more.length}`;
      n.dataset.tab = "more";
      n.setAttribute("aria-haspopup", "menu");
      n.setAttribute("aria-label", `${more.length} more ${more.length === 1 ? "person" : "people"} here`);
      n.addEventListener("click", () => {
        const b = n.getBoundingClientRect();
        this.menu.open({
          at: { x: b.left, y: b.bottom + 4 },
          label: "More people here",
          returnFocus: n,
          items: more.map((p) => ({ id: p.tab, label: followable(p) ? `Follow ${p.name}` : p.name, disabled: !followable(p) })),
          onChoose: (tab) => this.follow(tab),
        });
      });
      tooltip(n, more.map((p) => p.name).join(", "));
      row.push(n);
    }
    avatars.replaceChildren(...row);
    if (focused) avatars.querySelector<HTMLElement>(`[data-tab="${CSS.escape(focused)}"]`)?.focus();
    list?.replaceChildren(
      ...[{ name: `${me.name} (you)`, color: me.color }, ...others].map((p) => {
        const li = document.createElement("li");
        const dot = document.createElement("span");
        dot.className = "swatch";
        dot.style.background = p.color;
        li.append(dot, document.createTextNode(p.name));
        return li;
      }),
    );
  }
}
