// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compare with Library…: a placed symbol or footprint beside the one its library has now, with KiCad's list of what
// differs (eeschema's and pcbnew's Compare Symbol / Footprint with Library). Both are drawn at one scale in one place, so
// that switching between them (/, as in KiCad's) shows what moved. Update from Library takes the library's.

import { h } from "../pages/ui";
import type { FootprintComparison, FootprintPreview, LibraryNeed, SymbolComparison } from "../protocol";
import { Segmented } from "./controls";
import { DialogShell } from "./dialog-shell";
import { drawPreview } from "./footprints";

type Answer = SymbolComparison | FootprintComparison;
type Comparison = Extract<Answer, { ok: true }>;
type View = "both" | "placed" | "saved";

export interface CompareLibraryDeps<C extends Answer> {
  kind: "symbol" | "footprint";
  compare(kiid: string): Promise<C>;
  /** Fetch an official library's files into the core. */
  fetch(official: string): Promise<unknown>;
  /** Update the placed one from its library, with KiCad's own choices: false (with a word about it) if it can't be. */
  update(kiid: string): Promise<{ ok: boolean; error?: string }>;
  readOnly(): boolean;
  status(text: string): void;
}

/** One of the two: what it is, and its picture. */
export class Picture {
  readonly el: HTMLElement;
  private readonly canvas = h("canvas", { width: "560", height: "420" });
  private readonly image = h("img", { alt: "" });
  private readonly none = h("p", { className: "compare-none", hidden: true });
  private readonly caption: HTMLElement;

  constructor(private title: string) {
    this.caption = h("figcaption", { text: title });
    this.el = h("figure", { className: "compare-picture" }, h("div", { className: "compare-drawing" }, this.canvas, this.image, this.none), this.caption);
  }

  rename(title: string) {
    this.caption.textContent = this.title = title;
  }

  /** @a box: what both pictures show. */
  draw(part: string | FootprintPreview | undefined, box: FootprintPreview["bbox"] | null, name: string) {
    const drawn = typeof part === "object";
    this.canvas.hidden = !drawn;
    this.image.hidden = !part || drawn;
    this.none.hidden = !!part;
    this.none.textContent = `Not ${this.title.toLowerCase()}`;
    const label = `${name}, ${this.title.toLowerCase()}`;
    if (drawn) {
      drawPreview(this.canvas, { ...part, bbox: box ?? part.bbox });
      this.canvas.setAttribute("role", "img");
      this.canvas.setAttribute("aria-label", label);
    } else if (part) {
      this.image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(part)}`;
      this.image.alt = label;
    }
  }
}

export function around(a: FootprintPreview["bbox"], b: FootprintPreview["bbox"]): FootprintPreview["bbox"] {
  const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
  return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y];
}

/** KiCad's line about a difference, with both sides named where it gives them as "placed; library". */
export function readable(text: string) {
  const m = /^(.+?) differs: ([\s\S]*); ([\s\S]*?)\.?$/.exec(text);
  if (!m) return text;
  const [, what, placed, saved] = m;
  const field = /^Field '(.*)'$/.exec(what);
  if (!field) return placed === saved ? `${what} differs: ${placed}` : `${what} differs: ${placed || "nothing"} (library: ${saved || "nothing"})`;
  return `${field[1]}: ${placed || "empty"} (library: ${saved || "empty"})`;
}

export class CompareLibraryDialog<C extends Answer> {
  private readonly shell: DialogShell;
  private readonly name = h("div", { className: "compare-name" });
  private readonly note = h("div", { className: "dlg-note", role: "status" });
  private readonly list = h("ul", { className: "panel-messages compare-differences", "aria-label": "Differences" });
  private readonly view: Segmented<View>;
  private readonly pictures: HTMLElement;
  private readonly placed: Picture;
  private readonly saved = new Picture("In the library");
  private kiid = "";
  private seq = 0;
  /** What is shown (tests read it). */
  last: Comparison | null = null;

  constructor(private readonly deps: CompareLibraryDeps<C>) {
    const symbol = deps.kind === "symbol";
    this.shell = new DialogShell(`compare-${deps.kind}`, symbol ? "Compare Symbol with Library" : "Compare Footprint with Library", "Update from Library", () => this.update(), symbol ? "compare-symbol" : "compare-footprint");
    this.shell.dialog.classList.add("compare-library-dialog");
    this.shell.cancel.textContent = "Close";
    this.placed = new Picture(symbol ? "In the schematic" : "On the board");
    this.view = new Segmented<View>("Show", [["both", "Side by side"], ["placed", symbol ? "In the schematic" : "On the board"], ["saved", "In the library"]], "both", () => this.show());
    this.view.el.classList.add("wrap");
    this.pictures = h("div", { className: "compare-pictures" }, this.placed.el, this.saved.el);
    this.shell.body.append(this.name, this.note, this.view.el, this.pictures, this.list);
    this.shell.dialog.addEventListener("keydown", (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || this.view.el.hidden) return;
      e.preventDefault();
      this.view.set(this.view.get() === "placed" ? "saved" : "placed");
      this.show();
    });
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** Compare the one with @a kiid. */
  async open(kiid: string) {
    this.kiid = kiid;
    this.view.set("both");
    const failed = `Couldn't compare this ${this.deps.kind} with its library`;
    try {
      const c = await this.read();
      if (!c.ok) return this.deps.status(`${failed}: ${c.error}`);
      this.fill(c);
      this.shell.open();
    } catch (e) {
      this.deps.status(`${failed}: ${(e as Error).message}`);
    }
  }

  private async read(): Promise<C> {
    const mine = ++this.seq;
    let c = await this.deps.compare(this.kiid);
    const need: LibraryNeed | undefined = c.ok ? c.library : undefined;
    if (need?.official && !need.available) {
      await this.deps.fetch(need.official);
      if (mine === this.seq) c = await this.deps.compare(this.kiid);
    }
    return c;
  }

  private fill(c: Comparison) {
    this.last = c;
    const id = c.lib ? `${c.lib}:${c.name}` : c.name;
    this.name.textContent = [c.reference, id].filter(Boolean).join(" · ");
    const why = c.missing ?? (c.saved ? "" : (c.library?.error ?? `Its library isn't available here. Add it in Manage ${this.deps.kind === "symbol" ? "Symbol" : "Footprint"} Libraries.`));
    const n = c.differences.length;
    this.note.textContent =
      why || (c.same || !n ? "No differences." : c.fieldsOnly ? "The drawing and the pins match the library. Only fields differ:" : `${n === 1 ? "1 difference" : `${n} differences`} from the library:`);
    this.list.replaceChildren(...c.differences.map((d) => h("li", { text: readable(d.text) })));
    this.list.hidden = !n;
    const { placed, saved } = c;
    const box = typeof placed === "object" && typeof saved === "object" ? around(placed.bbox, saved.bbox) : null;
    this.placed.draw(placed, box, c.reference || c.name);
    this.saved.draw(saved, box, id);
    this.view.el.hidden = !saved;
    if (!saved) this.view.set("placed");
    this.show();
    this.shell.ok.hidden = this.deps.readOnly();
    this.shell.ok.disabled = !!why || !!c.same;
    this.shell.error.textContent = "";
  }

  private show() {
    const view = this.view.get();
    this.placed.el.hidden = view === "saved";
    this.saved.el.hidden = view === "placed";
    this.pictures.classList.toggle("one", view !== "both");
  }

  /** Take the library's; what still differs then (KiCad keeps some of a placed one's own choices) stays to be read, but for
   *  a symbol's own value and the like. */
  private async update() {
    const r = await this.deps.update(this.kiid);
    if (!r.ok) {
      this.shell.error.textContent = `Couldn't update this ${this.deps.kind} from its library${r.error ? `: ${r.error}` : ". Try again."}`;
      return false;
    }
    const c = await this.read();
    const { last } = this;
    this.deps.status(`Updated ${last?.reference || last?.name} from the library.`);
    if (!c.ok || c.same || c.fieldsOnly || !c.differences.length) return true;
    this.fill(c);
    this.note.textContent = `Updated from the library. ${c.differences.length === 1 ? "1 difference remains" : `${c.differences.length} differences remain`} (kept from the placed ${this.deps.kind}):`;
    this.shell.ok.disabled = true;
    return false;
  }
}
