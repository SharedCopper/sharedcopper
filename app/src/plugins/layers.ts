// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The layers that plugins have over the open design: on its canvas, under what is selected or being drawn there, and on
// the board in the 3D view. Each has a card in the canvas's corner that says what it is and whose, with the colors of its
// values; the person hides or removes it there.

import type { Document, LayerShow } from "../../../plugins/api/src/layers";
import type { Overlay, OverlaidView } from "../collab/overlay";
import { icon } from "../icons";
import { h } from "../pages/ui";
import { attachTooltip } from "../tooltip";
import type { SceneHead } from "../view3d/scene";
import { LIMITS } from "./limits";
import { pointsOf } from "./marks";
import { LayerArt, placing, RAMP } from "./paint";
import { show } from "./quantity";

/** Where a document's layers are drawn. */
export interface LayerPlace {
  kind: Document;
  overlay: Pick<Overlay, "under" | "draw">;
  view: OverlaidView;
  /** Where its cards go: the canvas on screen that shows it. */
  stage(): HTMLElement;
  /** The sheet on screen (a schematic's). */
  sheet?(): string | undefined;
}

/** What lies on the board in the 3D view, by its side. */
export interface Sheets3D {
  front: HTMLCanvasElement | null;
  back: HTMLCanvasElement | null;
}
export type PaintSheets = (board: Pick<SceneHead, "origin" | "size">) => Sheets3D;

/** Whose a layer is. */
export interface LayerOwner {
  name: string;
  /** The person removed it, or it made room for others. */
  gone(layer: string): void;
}

interface Layer {
  owner: LayerOwner;
  is: LayerShow;
  points: number;
  art: LayerArt;
  hidden: boolean;
  card: Card;
}

/** The sheet on a board in 3D: pixels for its longer side, at most, and for a mm. */
const SHEET_PX = 2048;
const SHEET_PX_PER_MM = 40;
const TEXT_MM = 1.4;

export class Layers {
  /** The oldest first. */
  private readonly all: Layer[] = [];
  private readonly places = new Map<Document, { place: LayerPlace; cards: HTMLElement; sheet: string | undefined }>();

  /** @a on3d: what lies on the board changed (null: nothing does any more). */
  constructor(private readonly on3d: (paint: PaintSheets | null) => void) {}

  /** Has @a owner any? */
  has(owner: LayerOwner) {
    return this.all.some((l) => l.owner === owner);
  }

  show(owner: LayerOwner, is: LayerShow, place: LayerPlace) {
    const { cards } = this.at(place);
    const old = this.all.findIndex((l) => l.owner === owner && l.is.layer === is.layer);
    const was = this.all[old] as Layer | undefined;
    if (place.kind === "schematic") is.sheet ??= was?.is.sheet ?? place.sheet?.();
    // (It keeps its age, and its card)
    const card = was?.card ?? new Card(owner.name);
    const layer: Layer = { owner, is, points: pointsOf(is.shapes), art: new LayerArt(is), hidden: was?.hidden ?? false, card };
    if (was) this.all[old] = layer;
    else this.all.push(layer);
    const now = () => this.all.find((l) => l.card === card)!;
    card.onHide = () => {
      const l = now();
      card.hidden = l.hidden = !l.hidden;
      this.changed(l.is.document);
    };
    card.onRemove = () => this.drop(now());
    card.update(is);
    if (!was) cards.append(card.el);
    let points = this.all.reduce((n, l) => n + l.points, 0);
    for (const l of [...this.all]) {
      if (points <= LIMITS.layerPoints) break;
      if (l === layer) continue;
      points -= l.points;
      this.drop(l);
    }
    this.arrange();
    this.changed(place.kind);
  }

  /** The plugin takes it back (without an id: all of its layers). */
  close(owner: LayerOwner, id?: string) {
    for (const l of this.all.filter((l) => l.owner === owner && (id === undefined || l.is.layer === id))) this.remove(l);
  }

  private drop(l: Layer) {
    this.remove(l);
    l.owner.gone(l.is.layer);
  }

  private remove(l: Layer) {
    this.all.splice(this.all.indexOf(l), 1);
    l.card.el.remove();
    this.changed(l.is.document);
  }

  private at(place: LayerPlace) {
    let at = this.places.get(place.kind);
    if (at) return at;
    at = { place, sheet: place.sheet?.(), cards: h("section", { className: "plugin-layers", "aria-label": "Layers from plugins" }) };
    // (What is done on a card isn't done on the canvas behind it)
    for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "click", "dblclick", "contextmenu"]) at.cards.addEventListener(type, (e) => e.stopPropagation());
    this.places.set(place.kind, at);
    place.overlay.under.push((ctx) => this.paint(ctx, place));
    return at;
  }

  private paint(ctx: CanvasRenderingContext2D, place: LayerPlace) {
    const at = this.places.get(place.kind)!;
    if (at.sheet !== place.sheet?.()) {
      at.sheet = place.sheet?.();
      this.arrange();
    }
    for (const l of this.all) {
      if (l.hidden || l.is.document !== place.kind || !this.seen(l)) continue;
      const where = placing((x, y) => place.view.worldToCss(x, y), l.art.origin);
      if (where) l.art.paint(ctx, where);
    }
  }

  /** Is it on the sheet on screen? */
  private seen(l: Layer) {
    return l.is.document === "board" || l.is.sheet === this.places.get("schematic")!.place.sheet?.();
  }

  /** The canvases on screen, or the sheet, are others now: each card is where its layer can be seen. */
  arrange() {
    for (const { place, cards } of this.places.values()) {
      const stage = place.stage();
      if (cards.parentElement !== stage) stage.append(cards);
    }
    for (const l of this.all) l.card.el.hidden = !this.seen(l);
  }

  private changed(kind: Document) {
    this.places.get(kind)?.place.overlay.draw();
    if (kind === "board") this.on3d(this.all.some((l) => l.is.document === "board" && !l.hidden) ? (board) => this.sheets(board) : null);
  }

  private sheets({ origin, size }: Pick<SceneHead, "origin" | "size">): Sheets3D {
    const side = (which: "front" | "back") => {
      const layers = this.all.filter((l) => l.is.document === "board" && !l.hidden && (l.is.side ?? which) === which);
      if (!layers.length || !size[0] || !size[1]) return null;
      const scale = Math.min(SHEET_PX_PER_MM, SHEET_PX / Math.max(...size));
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(size[0] * scale);
      canvas.height = Math.ceil(size[1] * scale);
      const ctx = canvas.getContext("2d")!;
      for (const { art } of layers) {
        const [x, y] = art.origin.map((v, i) => v / 1e6 - origin[i] + size[i] / 2);
        art.paint(ctx, [scale, 0, 0, scale, x * scale, y * scale], { size: TEXT_MM * scale, behind: which === "back" });
      }
      return canvas;
    };
    return { front: side("front"), back: side("back") };
  }
}

/** A layer's card. */
class Card {
  onHide: () => void = () => {};
  onRemove: () => void = () => {};
  readonly el = h("div", { className: "plugin-layer", role: "group" });
  private readonly name = h("b");
  private readonly from = h("span");
  private readonly eye = h("button", { type: "button", className: "icon-btn" });
  private readonly close = h("button", { type: "button", className: "icon-btn" }, icon("close"));
  private readonly scale = h("div", { className: "plugin-layer-scale" });

  constructor(private readonly plugin: string) {
    this.eye.addEventListener("click", () => this.onHide());
    this.close.addEventListener("click", () => this.onRemove());
    this.el.append(this.eye, h("div", { className: "plugin-layer-names" }, this.name, this.from), this.close, this.scale);
    attachTooltip(this.eye, "Show or hide", this.el);
    attachTooltip(this.close, "Remove", this.el);
    this.hidden = false;
  }

  set hidden(yes: boolean) {
    this.eye.setAttribute("aria-pressed", String(!yes));
    this.eye.replaceChildren(icon(yes ? "eyeOff" : "eye"));
    this.el.classList.toggle("is-hidden", yes);
  }

  update({ name, scale }: LayerShow) {
    if (this.name.textContent !== name) {
      this.el.setAttribute("aria-label", `${name}, from ${this.plugin}`);
      this.name.textContent = name;
      // (One that is named as its plugin is named once)
      this.from.textContent = name === this.plugin ? "Plugin" : this.plugin;
      this.eye.setAttribute("aria-label", `Show ${name}`);
      this.close.setAttribute("aria-label", `Remove ${name}`);
    }
    this.scale.hidden = !scale;
    if (!scale) return;
    const read = (v: number) => {
      const r = show(v, scale.unit, !!scale.unit && !/[%°²³/]/.test(scale.unit), 3);
      return r.unit ? `${r.number}\u00a0${r.unit}` : r.number;
    };
    const bar = h("i");
    bar.style.background = `linear-gradient(to right, ${RAMP.join(", ")})`;
    this.scale.replaceChildren(h("span", { text: read(scale.from) }), bar, h("span", { text: read(scale.to) }));
  }
}
