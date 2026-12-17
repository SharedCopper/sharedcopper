// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's geometric constraints on the board page (CONSTRAINT_EDIT_TOOL in the page's core, one UI event per call:
// core-harness/src/pcb_constraints.h). A type from the Constraints menu is made from the selection when that fits it;
// else its items are picked on the board, with a hint card saying what the next click takes. Types with a value ask
// for it (pcbnew's value dialog) before the constraint is added. An add and the geometry it moves are one change.
// Which constraints show on the board, and whether drawing adds them, is each person's own (the view state).

import type { CoreClient } from "../client";
import type { Point } from "../coords";
import type { ConstraintCall, ConstraintResult, ConstraintRow, ConstraintTypeName, ConstraintValue } from "../protocol";
import type { ToolHandler } from "../view";
import { Entry, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { MenuItem } from "./menu";
import { MoveQueue } from "./route";
import type { CollabSession } from "./session";
import { modsOf } from "./tools";

/** What each click of a type takes, in order. */
type Picks = readonly [string, ...string[]];

const LINES: Picks = ["Click a line", "Click the second line"];
const LEVEL: Picks = ["Click a line or a point", "Click the second point"];

/** pcbnew's types in its menu's order (PCB_ACTIONS::ConstraintAddActions()); `points`: always picked. */
export const CONSTRAINT_TYPES: readonly { type: ConstraintTypeName; label: string; picks: Picks; points?: true }[] = [
  { type: "parallel", label: "Parallel", picks: LINES },
  { type: "perpendicular", label: "Perpendicular", picks: LINES },
  { type: "equal_length", label: "Equal Length", picks: LINES },
  { type: "collinear", label: "Collinear", picks: LINES },
  { type: "angular_dimension", label: "Angular Dimension", picks: LINES },
  { type: "tangent", label: "Tangent", picks: ["Click a line, circle, arc, or ellipse", "Click the shape it touches"] },
  { type: "horizontal", label: "Horizontal", picks: LEVEL },
  { type: "vertical", label: "Vertical", picks: LEVEL },
  { type: "fixed_length", label: "Fixed Length", picks: ["Click a line"] },
  { type: "concentric", label: "Concentric", picks: ["Click a circle, arc, or ellipse", "Click the second circle, arc, or ellipse"] },
  { type: "equal_radius", label: "Equal Radius", picks: ["Click a circle or arc", "Click the second circle or arc"] },
  { type: "fixed_radius", label: "Fixed Radius", picks: ["Click a circle or arc"] },
  { type: "arc_angle", label: "Arc Angle", picks: ["Click an arc"] },
  { type: "coincident", label: "Coincident…", picks: ["Click a point", "Click the point to join it to"], points: true },
  { type: "point_on_line", label: "Point on Line…", picks: ["Click a point", "Click the line, circle, or arc to put it on"], points: true },
  { type: "midpoint", label: "Midpoint…", picks: ["Click a point", "Click the line to center it on"], points: true },
  {
    type: "symmetric",
    label: "Symmetric…",
    picks: ["Click a point", "Click the point that mirrors it", "Click the line to mirror across"],
    points: true,
  },
  { type: "fixed_position", label: "Fix in Place…", picks: ["Click the point to hold still"], points: true },
];

const ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M2.5 13.5h11M2.5 13.5 11 5"/><path d="M7.5 13.5a5 5 0 0 0-1.5-3.5"/><circle cx="12" cy="4" r="1.5"/></svg>`;

/** The label of @a type without its menu ellipsis. */
export const constraintLabel = (type: ConstraintTypeName) => CONSTRAINT_TYPES.find((t) => t.type === type)?.label.replace("…", "") ?? type;

/**
 * pcbnew's Constraints submenu. With @a context (the right-click menu), only the types the selection can make besides
 * the picked ones; without (the Draw menu: pcbnew's Place menu), all of them.
 */
export function constraintMenu(s: ConstraintResult, context: boolean): MenuItem {
  const entry = (t: (typeof CONSTRAINT_TYPES)[number]): MenuItem => ({ id: `constraint:${t.type}`, label: t.label, accel: "" });
  const shapes = CONSTRAINT_TYPES.filter((t) => !t.points && (!context || s.fits?.includes(t.type))).map(entry);
  const items: MenuItem[] = [...shapes, ...(shapes.length ? ["separator" as const] : []), ...CONSTRAINT_TYPES.filter((t) => t.points).map(entry), "separator"];
  if (s.constrained || !context) items.push({ id: "constraint-remove", label: "Remove Geometric Constraints" });
  items.push(
    { id: "constraint-show", label: s.always ? "Show Geometric Constraints on Hover Only" : "Always Show Geometric Constraints" },
    { id: "constraint-auto", label: `Automatic Constraints${s.auto ? " ✓" : ""}` },
    { id: "constraint-panel", label: "Geometric Constraints…" },
  );
  return { id: "constraint-menu", label: context ? "Constraints" : "Geometric Constraints", icon: ICON, submenu: items };
}

export interface ConstraintEvents {
  /** Picking started or ended. */
  onPicking?(picking: boolean): void;
  onMessage?(text: string): void;
  /** The board's selection changed with the call (a constraint's items). */
  onSelection?(r: ConstraintResult): void;
  /** Always show, or Automatic Constraints, was switched. */
  onSettings?(always: boolean, auto: boolean): void;
  openPanel?(): void;
}

const NONE: ConstraintResult = { ok: true, picking: null, pending: null, selected: null, always: false, auto: true, any: false };

export class ConstraintTool implements ToolHandler {
  state: ConstraintResult = NONE;
  readonly dialog = new ConstraintValueDialog();
  private readonly hint: ConstraintHint;
  private readonly motions: MoveQueue;
  private readonly hovers: MoveQueue;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    stage: HTMLElement,
    private readonly events: ConstraintEvents = {},
  ) {
    this.hint = new ConstraintHint(stage, () => void this.cancel());
    this.motions = new MoveQueue(async (p) => {
      if (this.picking) await this.core.request("sharedcopper.constraints.v1.Do", { do: "event", type: "motion", x: p.x, y: p.y, mods: p.mods ?? 0 });
    });
    this.hovers = new MoveQueue(async (p) => {
      await this.core.request("sharedcopper.constraints.v1.Do", { do: "hover", x: p.x, y: p.y });
    });
  }

  get picking() {
    return this.state.picking;
  }

  /** The constraint whose badge is selected on the board. */
  get selected() {
    return this.state.selected;
  }

  /** @a l runs after any change of the tool's state. */
  onChange(l: () => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** Bring the tool up for this board, with this person's settings. */
  async init(always: boolean, auto: boolean) {
    await this.call({ do: "show", always });
    return this.call({ do: "auto", on: auto });
  }

  /** The tool's state, with what the selection can make (the menus). */
  refresh() {
    return this.call({ do: "state" });
  }

  /** A type from the menu: made from the selection, or picked on the board. */
  start(type: ConstraintTypeName) {
    return this.edit({ do: "start", type });
  }

  /** The tool ends (another tool, or the page only watches). */
  stop() {
    this.motions.clear();
    return this.call({ do: "stop" });
  }

  /** Esc while picking. */
  cancel() {
    return this.edit({ do: "event", type: "cancel", x: 0, y: 0, mods: 0 });
  }

  // The Constraints panel's and a badge's edits: one change each

  remove(id: string) {
    return this.edit({ do: "remove", id });
  }

  removeSelected() {
    return this.edit({ do: "removeSelected" });
  }

  removeFromSelection() {
    return this.edit({ do: "removeFromSelection" });
  }

  /** The value of a constraint of the board, in pcbnew's dialog. */
  async editValue(row: ConstraintRow) {
    if (row.value === undefined || this.session.readOnly || this.dialog.shown) return false;
    const value: ConstraintValue = { type: row.type, label: row.label, value: row.value, driving: !!row.driving, length: !!row.length };
    return this.dialog.ask(value, async (v, driving) => {
      const r = await this.edit({ do: "setValue", id: row.id, value: v, driving });
      return r.ok ? "" : (r.error ?? "Could not set the value.");
    });
  }

  /** Select a constraint's items (one of them, or all: -1) and show only its badge. */
  highlight(id: string, member = -1) {
    return this.call({ do: "highlight", id, member });
  }

  list() {
    return this.call({ do: "list" });
  }

  async setAlways(always: boolean) {
    const r = await this.call({ do: "show", always });
    this.events.onSettings?.(r.always, r.auto);
    return r;
  }

  async setAuto(on: boolean) {
    const r = await this.call({ do: "auto", on });
    this.events.onSettings?.(r.always, r.auto);
    return r;
  }

  /** An entry of the Constraints menus; false: not one of them. */
  choose(id: string) {
    if (id.startsWith("constraint:")) void this.start(id.slice(11) as ConstraintTypeName);
    else if (id === "constraint-remove") void this.removeFromSelection();
    else if (id === "constraint-show") void this.setAlways(!this.state.always);
    else if (id === "constraint-auto") void this.setAuto(!this.state.auto);
    else if (id === "constraint-panel") this.events.openPanel?.();
    else return false;
    return true;
  }

  /** The select tool's badge selection (its replies carry it). */
  badgeSelected(row: ConstraintRow | null) {
    if (JSON.stringify(row) === JSON.stringify(this.state.selected)) return;
    this.state = { ...this.state, selected: row };
    for (const l of this.listeners) l();
  }

  /** The pointer over the board while selecting: the badges of the item under it, unless all show. */
  pointerAt(world: Point) {
    if (this.state.any && !this.state.always) this.hovers.push({ x: world.x, y: world.y, mods: 0 });
  }

  // ---- Picking (view.ts ToolHandler)

  press() {
    return Promise.resolve(false);
  }

  dragMove() {}

  dragEnd() {}

  hover(world: Point, e: PointerEvent) {
    if (this.picking) this.motions.push({ x: world.x, y: world.y, mods: modsOf(e) });
  }

  click(world: Point, _css: Point, e: PointerEvent) {
    if (this.picking) void this.edit({ do: "event", type: "click", x: world.x, y: world.y, mods: modsOf(e) });
  }

  contextMenu() {
    void this.cancel();
  }

  key(e: KeyboardEvent) {
    if (e.key !== "Escape") return false;
    e.preventDefault();
    void this.cancel();
    return true;
  }

  /** Resolves once every call made so far is done (tests). */
  idle() {
    return this.serial(async () => {
      await this.motions.flush();
      await this.hovers.flush();
      return this.state;
    });
  }

  // ---- Calls

  private call(req: ConstraintCall) {
    return this.serial(async () => this.publish(await this.core.request("sharedcopper.constraints.v1.Do", req)));
  }

  /** A call that may commit: what it commits goes out as one change. */
  private edit(req: ConstraintCall): Promise<ConstraintResult> {
    return this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      const r = await this.session.edit(async () => {
        const reply = await this.core.request("sharedcopper.constraints.v1.Do", req);
        return { ...reply, ops: reply.ops ?? [] };
      });
      return this.publish(r);
    });
  }

  private publish(r: ConstraintResult) {
    if (!r.ok) {
      // (an open value dialog shows the error itself)
      if (!this.dialog.shown) this.events.onMessage?.(r.error ?? "Could not change the constraint.");
      return r;
    }
    const wasPicking = !!this.state.picking;
    this.state = r;
    this.hint.sync(r.picking);
    if (wasPicking !== !!r.picking) this.events.onPicking?.(!!r.picking);
    // The constraint waits in the core for its value; the dialog's answer is a call of its own
    if (r.pending && !this.dialog.shown) void this.askPending(r.pending);
    if (r.selection) this.events.onSelection?.(r);
    for (const l of this.listeners) l();
    return r;
  }

  /** pcbnew's value dialog of a constraint being added: OK adds it, Cancel drops it. */
  private async askPending(value: ConstraintValue) {
    const done = await this.dialog.ask(value, async (v, driving) => {
      const r = await this.edit({ do: "answer", value: v, driving });
      return r.ok ? "" : (r.error ?? "Could not add the constraint.");
    });
    if (!done && this.state.pending) await this.edit({ do: "answer" });
  }

  /** One call at a time, in order. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** pcbnew's DIALOG_CONSTRAINT_VALUE: a length (or radius) or an angle, and whether it drives the geometry. */
export class ConstraintValueDialog {
  readonly shell: DialogShell;
  readonly entry = new Entry("Length", "length", 0);
  readonly driving = new Switch("Driving (locks the geometry)", true, () => this.sync());
  private submit: ((value: number, driving: boolean) => Promise<string>) | null = null;
  private measured = 0;

  constructor() {
    this.shell = new DialogShell("constraint-value", "Constraint Value", "OK", () => this.apply(), "constraints");
    this.shell.body.append(this.entry.el, this.driving.el);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** Resolves true when @a submit took the value (it returns "", or the error to show), false when cancelled. */
  async ask(v: ConstraintValue, submit: (value: number, driving: boolean) => Promise<string>) {
    this.submit = submit;
    this.measured = v.value;
    this.shell.dialog.querySelector("h3")!.textContent = constraintLabel(v.type);
    this.entry.setKind(v.length ? "length" : "angle");
    this.entry.setLabel(v.type === "fixed_radius" ? "Radius" : v.length ? "Length" : "Angle");
    this.entry.setValue(v.value);
    this.driving.set(v.driving);
    this.sync();
    this.shell.open();
    if (v.driving) this.entry.input.select();
    return (await this.shell.closed()) === "ok";
  }

  /** A reference dimension reports the geometry: its value can't be typed. */
  private sync() {
    this.entry.disabled = !this.driving.get();
  }

  private async apply() {
    const driving = this.driving.get();
    const value = driving ? this.entry.value() : this.measured;
    if (value === null) {
      this.shell.error.textContent = this.entry.kind === "length" ? "Enter a number in mm." : "Enter a number in degrees.";
      return false;
    }
    const error = await this.submit!(value, driving);
    this.shell.error.textContent = error;
    return !error;
  }
}

/** The card over the board while a constraint's items are picked: what the next click takes, and Done (a phone's Esc). */
class ConstraintHint {
  private readonly el: HTMLDivElement;
  private readonly text: HTMLSpanElement;
  private readonly done: HTMLButtonElement;
  /** What was picked last, and whether this run of picking has made a constraint. */
  private last = 0;
  private made = false;

  constructor(host: HTMLElement, cancel: () => void) {
    this.el = document.createElement("div");
    this.el.className = "sch-draw-hint constraint-hint";
    this.el.setAttribute("aria-live", "polite");
    this.el.hidden = true;
    this.text = Object.assign(document.createElement("span"), { className: "draw-hint-text" });
    const actions = Object.assign(document.createElement("div"), { className: "draw-hint-actions" });
    this.done = Object.assign(document.createElement("button"), { type: "button" });
    this.done.addEventListener("click", cancel);
    actions.append(this.done);
    this.el.append(this.text, actions);
    host.append(this.el);
  }

  sync(p: ConstraintResult["picking"]) {
    if (!p || this.el.hidden) this.made = false;
    else if (this.last && !p.picked) this.made = true;
    this.last = p?.picked ?? 0;
    this.el.hidden = !p;
    if (!p) return;
    const t = CONSTRAINT_TYPES.find((x) => x.type === p.type);
    this.text.textContent = `${constraintLabel(p.type)}: ${t?.picks[Math.min(p.picked, t.picks.length - 1)] ?? ""}`;
    // (a type stays active for the next constraint, as pcbnew's do)
    this.done.textContent = this.made && !p.picked ? "Done" : "Cancel";
  }
}
