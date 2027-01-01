// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Areas that somebody keeps to themselves for a while: they reserve a part of the board, or of a sheet, and everybody
// sees it in their color with their name on it. Whoever changes something in it is asked first (Edit Anyway); so is
// whoever takes hold of what somebody else is moving just then. Nothing is locked: an area is part of what a page tells
// the others about its user (PresenceState.area), so it goes when they release it or leave, and the server doesn't
// check it. New items can go into an area, since they change nothing of what is there.

import type { MenuEntry } from "./menu";
import type { Overlay } from "./overlay";
import { StepHint } from "./point-picker";
import type { CapturedOp, PresenceState } from "./protocol";
import type { CollabSession, Held } from "./session";

type Box = [number, number, number, number];
type Point = { x: number; y: number };
type Area = NonNullable<PresenceState["area"]>;

/** Something selected: the items that a change of it changes (itself, and what it is part of), and where it is. */
export interface Target {
  ids: string[];
  box: Box;
}

/** A canvas with areas. */
export interface AreaPlace {
  id: "board" | "sch";
  session: Pick<CollabSession, "doc" | "peers" | "presence" | "onChange" | "readOnly" | "guard" | "anyway" | "exclusive">;
  host: HTMLElement;
  overlay: Pick<Overlay, "draw" | "painters">;
  view: { worldToCss(x: number, y: number): Point | null; worldAt(x: number, y: number): Point | null };
  /** Is anything selected, and what. */
  selected(): boolean;
  targets(): Promise<Target[]> | Target[];
  /** Read the selection again: a change to it was taken back. */
  refresh(): unknown;
  /** The sheet shown. */
  sheet?(): string | undefined;
}

export interface AreaDeps {
  me: { color: string };
  /** Is this peer another page of this user? */
  mine(peer: { userId?: string }): boolean;
  /** The canvas this user works on ("3d": neither). */
  active(): AreaPlace["id"] | "3d";
  status(text: string): void;
}

/** Who keeps something, and what: their area, or what they are moving. */
export interface Keeper {
  client: string;
  name: string;
  what: "area" | "drag";
  /** The same until they reserve another area, or move something else. */
  key: string;
}

/** A drag shorter than this reserves nothing, CSS pixels. */
const LEAST_DRAG_PX = 6;
/** Space around the selection, for Reserve Around Selection, nm. */
const MARGIN = 1e6;
/** How long the question stays. */
const ASK_MS = 10000;

/** Is the middle of @a item in @a box? */
const inside = (box: Box, item: Box) => {
  const x = item[0] + item[2] / 2;
  const y = item[1] + item[3] / 2;
  return x >= box[0] && x <= box[0] + box[2] && y >= box[1] && y <= box[1] + box[3];
};

/** The box with corners @a a and @a b. */
export const boxOf = (a: Point, b: Point): Box => [
  Math.round(Math.min(a.x, b.x)),
  Math.round(Math.min(a.y, b.y)),
  Math.round(Math.abs(a.x - b.x)),
  Math.round(Math.abs(a.y - b.y)),
];

/**
 * Who keeps one of @a targets, all on @a o.sheet, unless @a o.allows it. An item is in an area when its middle is.
 * @a ops: what a change did (null: a drag that begins). It counts when it changes or removes a target; with @a o.loose,
 * when it changes or removes anything.
 */
export function keeperOf(
  peers: Iterable<{ clientId: string; name: string; userId?: string; presence: PresenceState }>,
  targets: Target[],
  ops: CapturedOp[] | null,
  o: { sheet?: string; loose?: boolean; allows(key: string): boolean; mine(peer: { userId?: string }): boolean },
): Keeper | null {
  const changed = ops && new Set(ops.filter((op) => op.kind !== "add").map((op) => op.kiid));
  const touched = targets.filter((t) => !changed || (o.loose ? changed.size > 0 : t.ids.some((id) => changed.has(id))));
  if (!touched.length) return null;
  for (const p of peers) {
    if (o.mine(p)) continue;
    const { area, drag } = p.presence;
    const by = { client: p.clientId, name: p.name };
    if (area && area.sheet === o.sheet && touched.some((t) => inside(area.box, t.box))) {
      const key = `${p.clientId} ${area.sheet ?? ""} ${area.box}`;
      if (!o.allows(key)) return { ...by, what: "area", key };
    }
    if (drag && touched.some((t) => t.ids.some((id) => drag.kiids.includes(id)))) {
      const key = `${p.clientId} ${drag.kiids}`;
      if (!o.allows(key)) return { ...by, what: "drag", key };
    }
  }
  return null;
}

export class Areas {
  private readonly places: AreaPlace[] = [];
  /** This user's own, by place. */
  private readonly own = new Map<AreaPlace, Area>();
  /** What this user goes ahead with anyway. */
  private readonly allowed = new Set<string>();
  /** The areas seen last, by place and client, for telling of new ones. */
  private readonly seen = new Map<string, string>();
  /** The area being drawn. */
  private drawing: { place: AreaPlace; box: Box | null; end(): void } | null = null;
  private readonly hints = new Map<AreaPlace, StepHint>();
  private question: { el: HTMLElement; place: AreaPlace; by: Keeper; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(private readonly d: AreaDeps) {}

  /** A canvas of this page, once its document is open. */
  add(place: AreaPlace) {
    this.places.push(place);
    this.hints.set(place, new StepHint(place.host, () => {}));
    place.overlay.painters.push((ctx) => this.paint(ctx, place));
    place.session.guard = (at) => this.guard(place, at);
    place.session.onChange(() => this.changed(place));
    // (A press on the canvas is an answer too)
    place.host.addEventListener("pointerdown", (e) => void (this.question?.el.contains(e.target as Node) || this.closeQuestion()), true);
    // An area stays over a reload
    const kept = this.kept(place);
    if (kept && !place.session.readOnly) this.reserve(place, kept);
  }

  private keyOf(place: AreaPlace) {
    return `sharedcopper.area:${place.session.doc}`;
  }

  private kept(place: AreaPlace): Area | null {
    try {
      return JSON.parse(sessionStorage.getItem(this.keyOf(place)) ?? "null") as Area | null;
    } catch {
      return null;
    }
  }

  private keep(place: AreaPlace, area: Area | null) {
    try {
      if (area) sessionStorage.setItem(this.keyOf(place), JSON.stringify(area));
      else sessionStorage.removeItem(this.keyOf(place));
    } catch {
      // (No storage: the area ends with the page)
    }
  }

  private get here(): AreaPlace | undefined {
    return this.places.find((p) => p.id === this.d.active());
  }

  /** The commands, for a menu; none on a page that may only watch. */
  menu(): MenuEntry[] {
    if (this.places.every((p) => p.session.readOnly)) return [];
    const place = this.here;
    const can = !!place && !place.session.readOnly;
    return [
      { id: "area:draw", label: "Reserve an Area", disabled: !can },
      { id: "area:selection", label: "Reserve Around Selection", disabled: !can || !place.selected() },
      ...(place && this.own.has(place) ? [{ id: "area:release", label: "Release My Area" }] : []),
    ];
  }

  /** One of menu()'s was chosen. */
  async choose(id: string) {
    const place = this.here;
    if (!place) return;
    if (id === "area:release") {
      this.release(place);
      this.d.status("Area released");
      return;
    }
    if (id === "area:draw") return this.draw(place);
    const boxes = (await place.targets()).map((t) => t.box);
    if (!boxes.length) return;
    const from = { x: Math.min(...boxes.map((b) => b[0])) - MARGIN, y: Math.min(...boxes.map((b) => b[1])) - MARGIN };
    const to = { x: Math.max(...boxes.map((b) => b[0] + b[2])) + MARGIN, y: Math.max(...boxes.map((b) => b[1] + b[3])) + MARGIN };
    this.reserveHere(place, boxOf(from, to));
  }

  /** The next drag on the canvas is the area. */
  private draw(place: AreaPlace) {
    this.drawing?.end();
    const layer = document.createElement("div");
    layer.className = "area-layer";
    const hint = this.hints.get(place)!;
    const at = (e: PointerEvent) => {
      const r = place.host.getBoundingClientRect();
      const css = { x: e.clientX - r.left, y: e.clientY - r.top };
      return { css, world: place.view.worldAt(css.x, css.y) };
    };
    let from: ReturnType<typeof at> | null = null;
    const show = (box: Box | null) => {
      drawing.box = box;
      place.overlay.draw();
    };
    const end = () => {
      if (this.drawing !== drawing) return;
      this.drawing = null;
      layer.remove();
      hint.hide();
      window.removeEventListener("keydown", key, true);
      place.overlay.draw();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      e.preventDefault();
      end();
    };
    const drawing = { place, box: null as Box | null, end };
    this.drawing = drawing;
    // (The canvas below gets none of it; a wheel still zooms it)
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "click", "dblclick", "contextmenu"])
      layer.addEventListener(type, (e) => e.stopPropagation());
    layer.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      end();
    });
    layer.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      from = at(e);
      layer.setPointerCapture(e.pointerId);
    });
    layer.addEventListener("pointermove", (e) => {
      if (!e.isPrimary || !from?.world) return;
      const to = at(e).world;
      if (to) show(boxOf(from.world, to));
    });
    layer.addEventListener("pointercancel", () => {
      from = null;
      show(null);
    });
    layer.addEventListener("pointerup", (e) => {
      if (!e.isPrimary || !from) return;
      const to = at(e);
      const across = Math.min(Math.abs(to.css.x - from.css.x), Math.abs(to.css.y - from.css.y));
      const box = across >= LEAST_DRAG_PX && from.world && to.world ? boxOf(from.world, to.world) : null;
      from = null;
      show(null);
      if (!box) return;
      end();
      this.reserveHere(place, box);
    });
    window.addEventListener("keydown", key, true);
    place.host.append(layer);
    hint.show("Drag across the area to reserve", { Cancel: { key: "Esc", run: end } });
  }

  private reserveHere(place: AreaPlace, box: Box) {
    const sheet = place.sheet?.();
    this.reserve(place, { ...(sheet ? { sheet } : {}), box });
    this.d.status("Area reserved. Others are asked before they change anything in it.");
  }

  private reserve(place: AreaPlace, area: Area) {
    this.own.set(place, area);
    this.keep(place, area);
    place.session.presence({ area });
    place.overlay.draw();
  }

  private release(place: AreaPlace) {
    this.own.delete(place);
    this.keep(place, null);
    place.session.presence({ area: null });
    place.overlay.draw();
  }

  /** Somebody came, went, or did something. */
  private changed(place: AreaPlace) {
    const { peers, readOnly } = place.session;
    if (readOnly && this.own.has(place)) this.release(place);
    for (const p of peers.values()) {
      const area = p.presence.area ? `${p.presence.area.sheet ?? ""} ${p.presence.area.box}` : "";
      const id = `${place.id} ${p.clientId}`;
      const was = this.seen.get(id);
      if (was === area) continue;
      this.seen.set(id, area);
      // (Not one that was there before this page)
      if (!area || was === undefined || this.d.mine(p)) continue;
      const where = place !== this.here ? (place.id === "board" ? " on the board" : " in the schematic") : p.presence.area?.sheet !== place.sheet?.() ? " on another sheet" : "";
      this.d.status(`${p.name} reserved an area${where}`);
    }
    // What was asked about is over
    if (this.question?.place === place) {
      const { by } = this.question;
      const now = peers.get(by.client)?.presence;
      if (!(by.what === "area" ? now?.area : now?.drag)) this.closeQuestion();
    }
  }

  private async guard(place: AreaPlace, at?: Point): Promise<Held | null> {
    const { peers } = place.session;
    // (Nearly always: nobody keeps anything)
    if (![...peers.values()].some((p) => p.presence.area || p.presence.drag)) return null;
    const sheet = place.sheet?.();
    let targets = await place.targets();
    if (!targets.length && at) targets = [{ ids: [], box: [at.x, at.y, 0, 0] }];
    if (!targets.length) return null;
    return (ops) => {
      const by = keeperOf(peers.values(), targets, ops, { sheet, loose: !!at, allows: (key) => this.allowed.has(key), mine: (p) => this.d.mine(p) });
      if (!by) return null;
      const says = by.what === "area" ? `This is in ${by.name}'s area.` : `${by.name} is moving this.`;
      this.ask(place, by, says, ops);
      return says;
    };
  }

  /** Say why a change didn't happen; Edit Anyway makes it after all (@a ops; null: a drag, for the user to begin again). */
  private ask(place: AreaPlace, by: Keeper, says: string, ops: CapturedOp[] | null) {
    this.closeQuestion();
    const el = document.createElement("div");
    el.className = "area-question";
    el.setAttribute("role", "status");
    const text = document.createElement("span");
    text.textContent = says;
    const go = document.createElement("button");
    go.type = "button";
    go.textContent = "Edit Anyway";
    // (A dialog has the page to itself, and still holds what to change)
    const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog:modal")].at(-1);
    go.addEventListener("click", () => {
      this.allowed.add(by.key);
      this.closeQuestion();
      // (A dialog's own button does it again, with what the dialog holds now)
      const again = dialog?.querySelector<HTMLButtonElement>(".dlg-actions .primary-btn:not(:disabled)");
      if (again) again.click();
      else if (dialog || !ops) this.d.status(by.what === "area" ? `Try again. ${by.name}'s area won't stop you now.` : "Try again. You can take it now.");
      else void this.anyway(place, ops);
    });
    el.append(text, go);
    for (const type of ["pointerdown", "pointerup", "click", "dblclick", "contextmenu"]) el.addEventListener(type, (e) => e.stopPropagation());
    (dialog ?? place.host).append(el);
    this.question = { el, place, by, timer: setTimeout(() => this.closeQuestion(), ASK_MS) };
    // (Once it is taken back)
    void place.session.exclusive(async () => {}).then(() => place.refresh());
  }

  private async anyway(place: AreaPlace, ops: CapturedOp[]) {
    const r = await place.session.anyway(ops);
    if (!r.ok) this.d.status(`Couldn't make the change: ${r.error}`);
    await place.refresh();
  }

  private closeQuestion() {
    if (!this.question) return;
    clearTimeout(this.question.timer);
    this.question.el.remove();
    this.question = null;
  }

  // ---- What is drawn

  private paint(ctx: CanvasRenderingContext2D, place: AreaPlace) {
    const sheet = place.sheet?.();
    const area = (a: Area | null | undefined, color: string, name: string) => a && a.sheet === sheet && this.paintArea(ctx, place, a.box, color, name);
    for (const p of place.session.peers.values()) area(p.presence.area, p.color, this.d.mine(p) ? "Your area" : `${p.name}'s area`);
    area(this.own.get(place), this.d.me.color, "Your area");
    if (this.drawing?.place === place && this.drawing.box) this.paintArea(ctx, place, this.drawing.box, this.d.me.color, "Your area");
  }

  private paintArea(ctx: CanvasRenderingContext2D, place: AreaPlace, box: Box, color: string, name: string) {
    const p = place.view.worldToCss(box[0], box[1]);
    const q = place.view.worldToCss(box[0] + box[2], box[1] + box[3]);
    if (!p || !q) return;
    const x = Math.min(p.x, q.x);
    const y = Math.min(p.y, q.y);
    const w = Math.abs(p.x - q.x);
    const h = Math.abs(p.y - q.y);
    if (x > place.host.clientWidth || y > place.host.clientHeight || x + w < 0 || y + h < 0) return;
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.16;
    ctx.fillRect(x, y, w, h);
    // (A dark edge under it: a board has every color)
    ctx.globalAlpha = 0.45;
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 4;
    ctx.strokeRect(x, y, w, h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 5]);
    ctx.strokeRect(x, y, w, h);
    // Its name on top of it, or in it while its corner is out of sight
    ctx.font = "600 12px system-ui, sans-serif";
    const tw = ctx.measureText(name).width + 10;
    const tx = Math.max(x - 1, Math.min(0, x + w - tw));
    const ty = y >= 18 ? y - 18 : Math.max(0, y);
    ctx.fillStyle = color;
    ctx.fillRect(tx, ty, tw, 18);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(name, tx + 5, ty + 13);
    ctx.restore();
  }
}
