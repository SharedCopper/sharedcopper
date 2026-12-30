// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's picker (PCB_PICKER_TOOL): the next click on the board picks an item, or a point on the grid or on what is
// there (KiCad's grid helper in the core, edit.v1.PickPoint; Shift: no snapping to items, Ctrl: off the grid). For
// commands and dialogs that ask for one; Esc or a right click cancels. The note over the canvas says what to click.

import type { CoreClient } from "../client";
import { h } from "../pages/ui";
import type { BoardView, ToolHandler } from "../view";
import { MoveQueue } from "./route";
import { modsOf } from "./tools";
import { tapText } from "../fingers";

type Point = { x: number; y: number };

/** What a pick on the canvas gave: an item (KiCad's first candidate there) or a point; null: cancelled. */
export type Picked = { kind: "item"; kiid: string; text: string; x: number; y: number } | { kind: "point"; x: number; y: number } | null;

/** A line shown from a point picked before; @a angle45: with Ctrl it keeps to multiples of 45°. */
export interface PickLine {
  from: Point;
  angle45?: boolean;
}

/** A hint's button: what it does, and the key that does the same. */
export type HintAction = (() => unknown) | { key?: string; run: () => unknown };

/** The note over the canvas while a command waits for a click: what to click, and the keys as buttons. */
export class StepHint {
  private readonly text = h("span", { className: "draw-hint-text" });
  private readonly actions = h("div", { className: "draw-hint-actions" });
  private readonly el = h("div", { className: "sch-draw-hint step-hint", "aria-live": "polite", hidden: true }, this.text, this.actions);

  private runs: Record<string, HintAction> = {};

  /** @a onChange: it shows or is gone (it takes the place of the tool's own note); @a control: before its buttons. */
  constructor(
    host: HTMLElement,
    private readonly onChange: () => void,
    control?: HTMLElement,
  ) {
    if (control) this.actions.before(control);
    host.append(this.el);
  }

  get shown() {
    return !this.el.hidden;
  }

  show(says: string, actions: Record<string, HintAction>) {
    const text = tapText(says);
    if (this.text.textContent !== text) this.text.textContent = text;
    // (The same buttons stay: one of them may have the keyboard)
    const same = Object.keys(actions).join() === Object.keys(this.runs).join();
    this.runs = actions;
    if (!same) {
      this.actions.replaceChildren(
        ...Object.entries(actions).map(([label, action]) => {
          const key = typeof action === "function" ? "" : action.key;
          const run = () => {
            const now = this.runs[label];
            return void (typeof now === "function" ? now() : now.run());
          };
          return h("button", { type: "button", onclick: run }, label, ...(key ? [h("span", { className: "hint-key", text: ` (${key})` })] : []));
        }),
      );
    }
    this.set(true);
  }

  hide() {
    this.set(false);
  }

  private set(shown: boolean) {
    if (this.shown === shown) return;
    this.el.hidden = !shown;
    this.onChange();
  }
}

export class PointPicker {
  private done: ((p: Picked) => void) | null = null;

  constructor(
    private readonly client: CoreClient,
    private readonly view: BoardView,
    private readonly hint: StepHint,
  ) {}

  get picking() {
    return !!this.done;
  }

  cancel() {
    this.done?.(null);
  }

  /** @a tool has the pointer until cancel() (Esc, another tool), as a pick does; @a ended runs then. */
  hold(tool: ToolHandler, ended: () => void) {
    this.cancel();
    const { view } = this;
    const before = view.tool;
    const done = () => {
      if (this.done !== done) return;
      this.done = null;
      if (view.tool === tool) view.tool = before;
      ended();
    };
    this.done = done;
    view.tool = tool;
  }

  /** The next click picks an item, or a point. @a prompt: what to click. */
  pick(kind: "item" | "point", prompt: string, line?: PickLine): Promise<Picked> {
    this.cancel();
    const { client, view, hint } = this;
    return new Promise<Picked>((resolve) => {
      const before = view.tool;
      const at = (p: Point, mods: number) =>
        client.request("sharedcopper.edit.v1.PickPoint", { x: p.x, y: p.y, mods, ...(line ? { from: [line.from.x, line.from.y], angle45: line.angle45 } : {}) });
      const moves = new MoveQueue(async (p) => {
        await at(p, p.mods ?? 0);
      });
      const say = (text: string) => hint.show(text, { Cancel: () => done(null) });
      const done = (p: Picked) => {
        if (this.done !== done) return;
        this.done = null;
        moves.clear();
        // (another tool may have been chosen meanwhile)
        if (view.tool === picker) view.tool = before;
        hint.hide();
        // (after a move on its way, which would show the point again)
        void moves.flush().then(() => {
          if (!this.done) void client.request("sharedcopper.edit.v1.PickEnd", {});
        });
        resolve(p);
      };
      const item = async (world: Point) => {
        const { items } = await client.request("sharedcopper.select.v1.Candidates", { x: world.x, y: world.y });
        const c = items[0];
        if (!c) return say(`Nothing there. ${prompt}`);
        const { info } = await client.request("sharedcopper.edit.v1.ItemInfo", { kiid: c.uuid });
        const p = info ? { x: info.x, y: info.y } : { x: c.bbox[0] + c.bbox[2] / 2, y: c.bbox[1] + c.bbox[3] / 2 };
        done({ kind: "item", kiid: c.uuid, text: c.text, ...p });
      };
      const picker: ToolHandler = {
        press: async () => false,
        dragMove() {},
        dragEnd() {},
        hover: (world, e) => {
          if (kind === "point") moves.push({ x: world.x, y: world.y, mods: modsOf(e) });
        },
        contextMenu: () => done(null),
        click: async (world, _css, e) => {
          if (kind === "item") return item(world);
          const r = await at(world, modsOf(e));
          if (r.ok) done({ kind: "point", x: r.x, y: r.y });
          else say(r.error ?? "This point could not be picked.");
        },
      };
      this.done = done;
      view.tool = picker;
      // (the point picked before is marked before the pointer moves on)
      if (line) moves.push({ ...line.from, mods: 0 });
      say(prompt);
    });
  }
}
