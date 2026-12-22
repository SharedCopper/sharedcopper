// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Renumber Pads (PAD_TOOL::EnumeratePads()): after a dialog for the numbers, click pads, or drag over them, in the
// order they get them. Clicking a pad that has its new number gives it back: the next pad gets it. Enter, a double click,
// or another tool finishes, which is one edit; Esc leaves the pads as they were. Which pads are under the pointer is the
// core's answer (core-harness/src/fp_pads.h); the numbers show over the canvas until then.

import type { CoreClient } from "../client";
import { Entry } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import type { ToolSession } from "../collab/session";
import type { Point } from "../coords";
import { h } from "../pages/ui";
import type { PadAt } from "../protocol";
import type { BoardView, ToolHandler } from "../view";

export interface RenumberDeps {
  client: CoreClient;
  view: BoardView;
  session: Pick<ToolSession, "edit">;
  status(text: string): void;
  /** What is numbered, or the next number, changed. */
  onChange(): void;
  /** It's over. */
  onEnd(): void;
}

export class RenumberPads implements ToolHandler {
  /** The pads numbered so far, by KIID, in order. */
  readonly numbered = new Map<string, PadAt & { value: number }>();
  active = false;
  /** (As they were last, while the page is open) */
  private prefix = "";
  private first = 1;
  private step = 1;
  private counter = 1;
  /** Numbers given back, for the next pads. */
  private readonly free: number[] = [];
  private last: Point | null = null;
  private second = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: RenumberDeps) {}

  /** The number the next pad gets. */
  get next() {
    return this.text(this.free[0] ?? this.counter);
  }

  /** Ask for the numbers. False: cancelled. */
  async ask(): Promise<boolean> {
    const prefix = h("input", { type: "text", value: this.prefix, autocomplete: "off", spellcheck: "false" });
    const first = new Entry("First pad number", "count", this.first);
    const step = new Entry("Numbering step", "count", this.step);
    const start = async () => {
      const [from, by] = [first.value(), step.value()];
      const wrong = [(from === null || from < 0) && "The first pad number must be 0 or more.", (by === null || by < 1) && "The numbering step must be 1 or more."];
      if (from === null || by === null || wrong.some(Boolean)) {
        shell.error.textContent = wrong.filter(Boolean).join(" ");
        return false;
      }
      this.prefix = prefix.value.trim();
      this.first = from;
      this.step = by;
      return true;
    };
    const shell = new DialogShell("renumber-pads", "Renumber Pads", "Start", start, "footprint-pads");
    shell.body.append(
      h("label", { className: "field" }, h("span", { text: "Pad name prefix" }), prefix),
      first.el,
      step.el,
      h("p", { className: "dlg-note", text: "After you click Start, click pads or drag over them, in order." }),
    );
    shell.dialog.addEventListener("close", () => shell.dialog.remove());
    const closed = shell.closed();
    shell.open();
    return (await closed) === "ok";
  }

  start() {
    this.numbered.clear();
    this.free.length = 0;
    this.counter = this.first;
    this.last = null;
    this.active = true;
    this.d.onChange();
  }

  /** The pads get their numbers. */
  async finish() {
    await this.queue;
    if (!this.active) return;
    this.active = false;
    const numbers = [...this.numbered.values()].map((p): [string, string] => [p.kiid, this.text(p.value)]);
    if (numbers.length) {
      const r = await this.d.session.edit(() => this.d.client.request("sharedcopper.fplibdoc.v1.RenumberPads", { numbers }));
      this.d.status(r.ok ? `${numbers.length} pad${numbers.length === 1 ? "" : "s"} renumbered.` : (r.error ?? "The pads couldn't be renumbered."));
    }
    this.numbered.clear();
    this.d.onEnd();
  }

  cancel() {
    if (!this.active) return;
    this.active = false;
    this.numbered.clear();
    this.d.onEnd();
  }

  key(e: KeyboardEvent): boolean {
    if (e.key === "Escape") this.cancel();
    else if (e.key === "Enter") void this.finish();
    else return false;
    return true;
  }

  // ---- Pointer input (view.ts ToolHandler)

  press(world: Point, _css: Point, e: PointerEvent) {
    this.second = e.detail >= 2;
    this.last = world;
    return Promise.resolve(false);
  }

  dragStart(world: Point) {
    this.dragMove(world);
    return Promise.resolve("item" as const);
  }

  dragMove(world: Point) {
    const from = this.last ?? world;
    this.last = world;
    this.over(from, world, false);
  }

  dragEnd(world: Point) {
    this.dragMove(world);
    return this.queue;
  }

  click(world: Point) {
    // (The second click of a double click only finishes)
    if (!this.second) this.over(world, world, true);
    return this.queue;
  }

  doubleClick() {
    void this.finish();
  }

  /** The pointer went over pads: they get the next numbers; @a back: those that have one give it back. */
  private over(from: Point, to: Point, back: boolean) {
    this.queue = this.queue
      .then(async () => {
        const { pads = [] } = await this.d.client.request("sharedcopper.fplibdoc.v1.PadsAlong", { from: [from.x, from.y], to: [to.x, to.y] });
        if (!this.active || !pads.length) return;
        for (const p of pads) {
          const had = this.numbered.get(p.kiid);
          if (had && back) {
            this.numbered.delete(p.kiid);
            this.free.push(had.value);
          } else if (!had) this.numbered.set(p.kiid, { ...p, value: this.take() });
        }
        this.d.onChange();
      })
      .catch((e) => this.d.status(String(e)));
  }

  private take() {
    const given = this.free.shift();
    if (given !== undefined) return given;
    const value = this.counter;
    this.counter += this.step;
    return value;
  }

  private text(value: number) {
    return `${this.prefix}${value}`;
  }

  /** The new numbers over their pads. */
  paint(ctx: CanvasRenderingContext2D) {
    if (!this.active) return;
    ctx.save();
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const p of this.numbered.values()) {
      const at = this.d.view.worldToCss(p.x, p.y);
      if (!at) continue;
      const text = this.text(p.value);
      const w = Math.max(18, ctx.measureText(text).width + 10);
      ctx.beginPath();
      ctx.roundRect(at.x - w / 2, at.y - 9, w, 18, 9);
      ctx.fillStyle = "#1f6feb";
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(text, at.x, at.y + 0.5);
    }
    ctx.restore();
  }
}
