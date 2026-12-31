// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin's slider (SliderView): a number that is found by moving it, on a track that may be logarithmic or have steps,
// beside a field to type it in. While it moves the plugin gets the next value when it has taken in the last one, so a
// plugin that needs a while for each isn't flooded.

import type { SliderView } from "../../../plugins/api/src/views";
import { h } from "../pages/ui";
import type { Drawn, Room } from "./draw";
import { Tip } from "./tip";
import { parseQuantity, show } from "./quantity";
import { keyed, placeOf, valueAt } from "./slide-scale";

/** The mark takes the thumb to it from this near, px. */
const NEAR = 6;

let ids = 0;

export class Slide implements Drawn<SliderView> {
  private readonly label = h("label");
  private readonly thumb = h("div", { className: "slider-thumb", role: "slider", tabindex: "0" });
  private readonly fill = h("div", { className: "slider-fill" });
  private readonly mark = h("div", { className: "pv-slider-mark" });
  private readonly track = h("div", { className: "slider-track" }, this.mark, this.fill, this.thumb);
  private readonly input = h("input", { type: "text", autocomplete: "off", spellcheck: "false", id: `plugin-slider-${++ids}` });
  readonly el = h("div", { className: "pv-field pv-slider" }, this.label, this.track, this.input);
  private readonly tip = new Tip(this.el);
  private v: SliderView = { type: "slider", id: "", label: "", value: 0, from: 0, to: 1 };
  private typing = false;
  private dragging = false;
  /** The last input from here, and a value that waits until the plugin has taken it in. */
  private n = 0;
  private next: number | null = null;

  constructor(private readonly room: Room) {
    this.label.htmlFor = this.input.id;
    this.track.addEventListener("pointerdown", (e) => this.drag(e));
    this.thumb.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || this.v.disabled) return;
      const value = keyed(this.v, e.key);
      if (value === null) return;
      e.preventDefault();
      this.done(value);
    });
    this.input.addEventListener("focus", () => this.input.select());
    this.input.addEventListener("input", () => {
      this.typing = true;
      this.input.removeAttribute("aria-invalid");
    });
    this.input.addEventListener("blur", () => this.typed());
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.typed();
        if (!this.typing) this.input.select();
      } else if (e.key === "Escape" && this.typing) {
        // (The first one takes back what was typed; the next one is the window's)
        e.stopPropagation();
        this.typing = false;
        this.input.removeAttribute("aria-invalid");
        this.write();
      }
    });
  }

  gone() {
    this.tip.gone();
  }

  private typed() {
    if (!this.typing) return;
    const { unit } = this.v;
    const value = parseQuantity(this.input.value, unit ? [{ label: unit, scale: 1 }] : []);
    if (value === undefined) return void this.input.setAttribute("aria-invalid", "true");
    this.typing = false;
    this.done(value);
  }

  private drag(e: PointerEvent) {
    if (e.button || this.v.disabled) return;
    e.preventDefault();
    this.thumb.focus();
    this.dragging = true;
    this.track.setPointerCapture(e.pointerId);
    let { value } = this.v;
    const before = value;
    const to = (p: PointerEvent) => {
      const r = this.track.getBoundingClientRect();
      const width = Math.max(1, r.width);
      const at = Math.min(1, Math.max(0, (p.clientX - r.left) / width));
      const { mark } = this.v;
      value = mark !== undefined && Math.abs(placeOf(this.v, mark) - at) * width < NEAR ? mark : valueAt(this.v, at);
      if (value !== this.v.value) this.tell(value);
    };
    // (A press on the thumb itself moves nothing yet)
    if (e.target !== this.thumb) to(e);
    const end = () => {
      this.track.removeEventListener("pointermove", to);
      this.track.removeEventListener("lostpointercapture", end);
      this.dragging = false;
      if (value !== before) this.done(value);
    };
    this.track.addEventListener("pointermove", to);
    this.track.addEventListener("lostpointercapture", end);
  }

  /** It moves. */
  private tell(value: number) {
    this.v = { ...this.v, value };
    this.write();
    if (this.room.seen < this.n) this.next = value;
    else this.n = this.room.input(this.v.id, "change", value);
  }

  /** It is where the person wants it. */
  private done(value: number) {
    this.next = null;
    this.v = { ...this.v, value };
    this.write();
    this.n = this.room.input(this.v.id, "done", value);
  }

  private write() {
    const { value, unit, mark } = this.v;
    const { number, unit: shown } = show(value, unit, true, 4);
    const text = shown ? `${number} ${shown}` : number;
    if (!this.typing && this.input.value !== text) this.input.value = text;
    const at = placeOf(this.v, value);
    const from = mark === undefined ? 0 : placeOf(this.v, mark);
    this.thumb.style.left = `${at * 100}%`;
    this.fill.style.left = `${Math.min(at, from) * 100}%`;
    this.fill.style.width = `${Math.abs(at - from) * 100}%`;
    this.mark.hidden = mark === undefined;
    this.mark.style.left = `${from * 100}%`;
    this.thumb.setAttribute("aria-valuenow", String(value));
    this.thumb.setAttribute("aria-valuetext", text);
  }

  update(v: SliderView) {
    const late = this.dragging || this.room.seen < this.n;
    this.v = late ? { ...v, value: this.v.value } : v;
    if (this.label.textContent !== v.label) this.label.textContent = v.label;
    this.label.classList.toggle("visually-hidden", !!v.quiet);
    this.el.classList.toggle("is-quiet", !!v.quiet);
    this.thumb.setAttribute("aria-label", v.label);
    this.thumb.setAttribute("aria-valuemin", String(v.from));
    this.thumb.setAttribute("aria-valuemax", String(v.to));
    this.thumb.setAttribute("aria-disabled", String(!!v.disabled));
    this.input.disabled = !!v.disabled;
    this.tip.set(v.tip);
    this.write();
    if (this.next === null || this.room.seen < this.n) return;
    const { next } = this;
    this.next = null;
    this.n = this.room.input(v.id, "change", next);
  }
}
