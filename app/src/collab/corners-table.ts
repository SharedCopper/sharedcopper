// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Edit Corners (PCB_VERTEX_EDITOR_PANE): a polygon's or a zone's corners as a table, under the item's other
// properties in the board and footprint editors. Each entry is a change of its own; the corner of the row in use is
// marked on the canvas.

import type { CoreClient } from "../client";
import { h } from "../pages/ui";
import type { ItemCorners } from "../protocol";
import type { BoardView } from "../view";
import { mmValue, parseLength } from "./controls";
import type { ToolSession } from "./session";

/** The rows shown at most: an imported outline can have many thousands. */
const MOST = 500;

export interface CornersTableDeps {
  client: CoreClient;
  /** null: a library to look at. */
  session: Pick<ToolSession, "edit"> | null;
  status(text: string): void;
  editable(): boolean;
  /** The marked corner changed. */
  redraw(): void;
}

export class CornersTable {
  readonly el = h("details", { className: "corners", hidden: true });
  private readonly count = h("summary", {});
  private readonly body = h("div", { className: "corners-table" });
  private kiid: string | null = null;
  private corners: ItemCorners | null = null;
  private rows: HTMLInputElement[] = [];
  private marked = -1;
  private seq = 0;
  /** Edit Corners, waiting for the corners. */
  private wanted = false;

  constructor(private readonly d: CornersTableDeps) {
    this.el.append(this.count, this.body);
    this.el.addEventListener("toggle", () => {
      if (this.el.open) this.render();
      else this.mark(-1);
    });
    this.el.addEventListener("focusout", (e) => {
      if (!this.el.contains(e.relatedTarget as Node | null)) this.mark(-1);
    });
  }

  /** The item @a kiid's corners, or none. */
  async show(kiid: string | null) {
    if (kiid !== this.kiid) this.mark(-1);
    this.kiid = kiid;
    const seq = ++this.seq;
    const c = kiid ? await this.d.client.request("sharedcopper.edit.v1.Corners", { kiid }) : null;
    if (seq !== this.seq) return;
    const were = this.corners;
    this.corners = c?.ok ? c : null;
    this.el.hidden = !this.corners;
    this.count.textContent = this.corners ? `Corners (${this.corners.corners.length})` : "";
    if (!this.corners) return this.clear();
    if (this.el.open) this.render(were?.corners.length !== this.corners.corners.length);
    if (this.wanted) this.focus();
    this.d.redraw();
  }

  /** Edit Corners: the item's table, open, its first entry in use. */
  edit(kiid: string | null) {
    this.wanted = !!kiid;
    return this.show(kiid);
  }

  private focus() {
    this.wanted = false;
    this.el.open = true;
    this.render();
    this.rows[0]?.focus();
    this.rows[0]?.select();
  }

  /** The marked corner, over the canvas. */
  paint(ctx: CanvasRenderingContext2D, view: BoardView) {
    const at = this.corners?.corners[this.marked];
    if (!at) return;
    const p = view.worldToCss(at[0], at[1]);
    if (!p) return;
    ctx.save();
    ctx.lineWidth = 2;
    for (const [r, color] of [[9, "#000"], [8, "#ffb224"]] as const) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
  }

  private mark(corner: number) {
    if (this.marked === corner) return;
    this.marked = corner;
    this.d.redraw();
  }

  private clear() {
    this.rows = [];
    this.body.replaceChildren();
  }

  /** The rows: made again when @a again, or there are more or fewer; else their numbers only. */
  private render(again = false) {
    const c = this.corners;
    if (!c) return;
    const shown = c.corners.slice(0, MOST);
    if (again || this.rows.length !== shown.length * 2) {
      const at = this.rows.indexOf(document.activeElement as HTMLInputElement);
      this.rows = [];
      const starts = new Map(c.contours.map((s, i) => [s.at, s.hole ? `Hole ${c.contours.slice(0, i + 1).filter((x) => x.hole).length}` : "Outline"]));
      this.body.replaceChildren(
        h("span", { className: "corners-head", "aria-hidden": "true", text: "" }),
        h("span", { className: "corners-head", "aria-hidden": "true", text: "X (mm)" }),
        h("span", { className: "corners-head", "aria-hidden": "true", text: "Y (mm)" }),
        ...shown.flatMap((_, i) => [
          ...(c.contours.length > 1 && starts.has(i) ? [h("span", { className: "corners-part", text: starts.get(i)! })] : []),
          h("span", { className: "corners-number", "aria-hidden": "true", text: String(i + 1) }),
          this.entry(i, 0),
          this.entry(i, 1),
        ]),
        ...(c.corners.length > MOST ? [h("p", { className: "corners-part", text: `Showing the first ${MOST} of ${c.corners.length} corners` })] : []),
      );
      if (at >= 0) this.rows[Math.min(at, this.rows.length - 1)]?.focus();
    }
    const readOnly = !this.d.session || !this.d.editable() || c.locked;
    this.rows.forEach((input, i) => {
      input.readOnly = readOnly;
      const value = mmValue(shown[i >> 1][i & 1]);
      // (what is being typed stays)
      if (input === document.activeElement && input.value !== input.dataset.was) return;
      input.value = input.dataset.was = value;
      input.removeAttribute("aria-invalid");
    });
  }

  private entry(corner: number, axis: 0 | 1) {
    const input = h("input", { type: "text", inputMode: "decimal", autocomplete: "off", spellcheck: false, "aria-label": `Corner ${corner + 1} ${axis ? "Y" : "X"}, mm` });
    this.rows.push(input);
    input.addEventListener("focus", () => this.mark(corner));
    input.addEventListener("change", () => void this.set(input, corner, axis));
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        input.value = input.dataset.was ?? "";
        input.blur();
      } else if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
        // (as in a spreadsheet: the same column of the next row; leaving the entry applies it)
        e.preventDefault();
        const next = this.rows[(corner + (e.key === "ArrowUp" || e.shiftKey ? -1 : 1)) * 2 + axis];
        if (next) {
          next.focus();
          next.select();
        } else input.blur();
      }
    });
    return input;
  }

  private async set(input: HTMLInputElement, corner: number, axis: 0 | 1) {
    const { d, kiid, corners } = this;
    const at = corners?.corners[corner];
    if (!kiid || !at || !d.session) return;
    const value = parseLength(input.value);
    if (value === null) {
      input.setAttribute("aria-invalid", "true");
      return d.status("Enter a length in mm, or with a unit: mil, in.");
    }
    const [x, y] = axis ? [at[0], value] : [value, at[1]];
    input.dataset.was = input.value;
    const r = await d.session.edit(() => d.client.request("sharedcopper.edit.v1.Command", { command: "setCorner", items: [kiid], corner, x, y }));
    if (!r.ok) d.status(r.error ?? "The corner could not be moved.");
    if (this.kiid === kiid) await this.show(kiid);
  }
}
