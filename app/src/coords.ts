// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The status bar's cursor coordinates, as pcbnew's PCB_BASE_FRAME::UpdateStatusBar() shows them: the
// absolute X/Y, and relative to the local coordinates origin (which Space puts at the cursor, pcbnew's
// "Reset Local Coordinates") dx/dy/dist, and with "Display polar coordinates" on, r and θ (θ with Y up,
// atan2(-dy, dx), as pcbnew computes it). pcbnew shows either dx/dy/dist or r/θ; here r/θ come in
// addition. Lengths in mm, each number with its unit styled apart.

export type Point = { x: number; y: number };

export interface CoordinatesState {
  polar: boolean;
  localOrigin: Point;
}

const mm = (nm: number) => (nm / 1e6).toFixed(4);

export class CursorReadout {
  /** The local coordinates origin, nm (pcbnew's PCB_SCREEN::m_LocalOrigin: (0, 0) until set). */
  localOrigin: Point = { x: 0, y: 0 };
  polar = false;
  /** The last cursor position on the canvas, nm. */
  last: Point | null = null;
  /** Called when the origin or the polar setting changes (the overlay marker, the view state). */
  onChange: (s: CoordinatesState) => void = () => undefined;

  constructor(
    private readonly el: HTMLElement,
    private readonly toggle: HTMLButtonElement,
  ) {
    toggle.addEventListener("click", () => this.setPolar(!this.polar));
    this.syncToggle();
  }

  get state(): CoordinatesState {
    return { polar: this.polar, localOrigin: { ...this.localOrigin } };
  }

  setPolar(on: boolean) {
    this.polar = on;
    this.syncToggle();
    this.show(this.last);
    this.onChange(this.state);
  }

  /** Space: the local origin goes to @a p (the cursor, on the grid when snapping). */
  setLocalOrigin(p: Point) {
    this.localOrigin = { x: Math.round(p.x), y: Math.round(p.y) };
    this.show(this.last);
    this.onChange(this.state);
  }

  show(p: Point | null) {
    this.last = p;
    if (!p) {
      this.el.replaceChildren();
      return;
    }
    const dx = p.x - this.localOrigin.x;
    const dy = p.y - this.localOrigin.y;
    const parts: (string | Node)[] = ["X ", mm(p.x), "  Y ", mm(p.y), unit("mm"), sep(), "dx ", mm(dx), "  dy ", mm(dy), "  dist ", mm(Math.hypot(dx, dy)), unit("mm")];
    if (this.polar) {
      const theta = (Math.atan2(-dy, dx) * 180) / Math.PI;
      parts.push(sep(), "r ", mm(Math.hypot(dx, dy)), unit("mm"), "  θ ", theta.toFixed(3), unit("°"));
    }
    this.el.replaceChildren(...parts);
  }

  private syncToggle() {
    this.toggle.setAttribute("aria-pressed", String(this.polar));
  }
}

function unit(text: string) {
  const u = document.createElement("span");
  u.className = "unit";
  u.textContent = text === "°" ? text : ` ${text}`;
  return u;
}

function sep() {
  const s = document.createElement("span");
  s.className = "readout-sep";
  s.textContent = " · ";
  return s;
}
