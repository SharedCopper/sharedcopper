// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Picking places on the sheets for something else than an edit (a plugin's "pick"): the pointer is a crosshair, what is
// under it is named beside it, and a click gives it. A bar under the sheet says what there is to pick, and ends it, as Esc
// does. The sheets can be panned, zoomed, and changed meanwhile, and nothing on them is selected.

import type { Picked, PickName } from "../../../plugins/api/src/picks";
import { h } from "../pages/ui";
import type { Point } from "../coords";
import type { SchHit } from "../protocol";
import type { SchematicPane } from "./pane";
import type { SchematicPicker, SchematicTools } from "./tools";

export interface Picking {
  hint: string;
  /** What a click there would do; null: nothing. */
  name(place: Picked): Promise<PickName | null>;
  pick(place: Picked): void;
  /** The person has ended it (or something else took the canvas). */
  ended(): void;
}

/** The pointer's place is looked up this long after it moved, ms. */
const REST_MS = 40;
/** After a click, a click there may do another thing, ms. */
const AGAIN_MS = 120;

/** What of @a hit on @a sheet can be picked: a pin of a part, a part, or a net. */
export function pickedOf(hit: SchHit | null, sheet: string): Picked | null {
  if (!hit) return null;
  const net = hit.net || undefined;
  if (hit.symbol && !hit.symbol.power) return { sheet, reference: hit.symbol.reference, ...(hit.pin ? { pin: hit.pin.number, net } : {}) };
  return net ? { sheet, net } : null;
}

export class PlacePicker implements SchematicPicker {
  private readonly tip = h("div", { className: "pick-tip", hidden: true });
  private readonly bar: HTMLElement;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Where the pointer is (CSS px on the canvas). */
  private at: Point | null = null;
  private lit = "";
  private over = false;

  /** @a canvas: the sheet's; @a stage: around it. */
  constructor(
    private readonly pane: SchematicPane,
    private readonly tools: SchematicTools,
    private readonly canvas: HTMLElement,
    stage: HTMLElement,
    private readonly o: Picking,
  ) {
    const done = h("button", { type: "button", text: "Done", onclick: () => this.cancel() });
    this.bar = h("div", { className: "sch-draw-hint pick-bar", role: "status" }, h("span", { className: "draw-hint-text", text: o.hint }), h("div", { className: "draw-hint-actions" }, done));
    // (The keys, Esc among them, are the sheet's now)
    if (document.activeElement?.closest(".plugin-panel")) (document.activeElement as HTMLElement).blur();
    if (tools.drawing.active) void tools.drawing.setTool("");
    tools.picker = this;
    canvas.addEventListener("pointermove", this.moved);
    canvas.addEventListener("pointerleave", this.left);
    canvas.append(this.tip);
    stage.append(this.bar);
    document.body.classList.add("picking-places");
  }

  private readonly moved = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const r = this.canvas.getBoundingClientRect();
    this.at = { x: e.clientX - r.left, y: e.clientY - r.top };
    this.place();
    this.lookSoon(REST_MS);
  };

  private readonly left = () => {
    this.at = null;
    this.show(null, null);
  };

  private lookSoon(ms: number) {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      if (this.at) void this.look(this.at);
    }, ms);
  }

  private async hit(css: Point) {
    return pickedOf(await this.pane.hitTest(css), this.pane.current?.path ?? "");
  }

  private async look(css: Point) {
    const place = await this.hit(css);
    const name = place && (await this.o.name(place));
    // (The pointer has gone on, and the next look is on its way)
    if (this.over || this.at !== css) return;
    this.show(place, name);
  }

  /** @a name beside the pointer, and its net lit up on the sheet. */
  private show(place: Picked | null, name: PickName | null) {
    this.tip.hidden = !name;
    this.tip.textContent = name?.on ? `Remove ${name.text}` : (name?.text ?? "");
    this.place();
    this.light((name && !place?.reference && place?.net) || "");
  }

  private light(net: string) {
    if (net === this.lit) return;
    this.lit = net;
    void this.pane.lightNet(net);
  }

  private place() {
    if (!this.at) return;
    const { clientWidth, clientHeight } = this.canvas;
    const { offsetWidth, offsetHeight } = this.tip;
    const x = this.at.x + 14 + offsetWidth > clientWidth ? this.at.x - offsetWidth - 10 : this.at.x + 14;
    const y = this.at.y + 18 + offsetHeight > clientHeight ? this.at.y - offsetHeight - 10 : this.at.y + 18;
    this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  click(_world: Point, css: Point) {
    void this.hit(css).then((place) => {
      if (this.over || !place) return;
      this.o.pick(place);
      this.lookSoon(AGAIN_MS);
    });
  }

  cancel() {
    if (this.over) return;
    this.end();
    this.o.ended();
  }

  end() {
    if (this.over) return;
    this.over = true;
    clearTimeout(this.timer);
    this.canvas.removeEventListener("pointermove", this.moved);
    this.canvas.removeEventListener("pointerleave", this.left);
    this.tip.remove();
    this.bar.remove();
    document.body.classList.remove("picking-places");
    if (this.tools.picker === this) this.tools.picker = null;
    this.light("");
  }
}
