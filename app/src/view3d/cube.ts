// SPDX-License-Identifier: AGPL-3.0-or-later
// The 3D view's cube: it turns with the board, a face looks straight at that side, and dragging it turns the board.

import { axes, type Direction, type StandardView } from "./camera";

/** Each face as a CSS matrix: its own right, down, and outward (columns), in the board's axes with y down. */
const FACES: { view: StandardView; label: string; x: number[]; y: number[]; z: number[] }[] = [
  { view: "top", label: "Top", x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
  { view: "bottom", label: "Bottom", x: [-1, 0, 0], y: [0, 1, 0], z: [0, 0, -1] },
  { view: "front", label: "Front", x: [1, 0, 0], y: [0, 0, -1], z: [0, 1, 0] },
  { view: "back", label: "Back", x: [-1, 0, 0], y: [0, 0, -1], z: [0, -1, 0] },
  { view: "right", label: "Right", x: [0, -1, 0], y: [0, 0, -1], z: [1, 0, 0] },
  { view: "left", label: "Left", x: [0, 1, 0], y: [0, 0, -1], z: [-1, 0, 0] },
];

const SIZE = 52;

export class ViewCube {
  readonly el = document.createElement("div");
  private readonly cube = document.createElement("div");

  constructor(opts: { onView(view: StandardView): void; onDrag(dx: number, dy: number): void }) {
    this.el.className = "view-cube";
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", "Look from a side");
    this.cube.className = "view-cube-body";
    let dragged = false;
    for (const f of FACES) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `view-cube-face ${f.view}`;
      b.dataset.view = f.view;
      b.textContent = f.label;
      b.setAttribute("aria-label", `Look from the ${f.label.toLowerCase()}`);
      const out = f.z.map((v) => (v * SIZE) / 2);
      b.style.transform = `matrix3d(${[...f.x, 0, ...f.y, 0, ...f.z, 0, ...out, 1].join()})`;
      b.addEventListener("click", () => {
        if (!dragged) opts.onView(f.view);
      });
      this.cube.append(b);
    }
    this.el.append(this.cube);

    this.el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      dragged = false;
      let { clientX: x, clientY: y } = e;
      const move = (m: PointerEvent) => {
        if (m.pointerId !== e.pointerId) return;
        if (!dragged && Math.hypot(m.clientX - x, m.clientY - y) < 4) return;
        dragged = true;
        opts.onDrag(m.clientX - x, m.clientY - y);
        x = m.clientX;
        y = m.clientY;
      };
      const end = (u: PointerEvent) => {
        if (u.pointerId !== e.pointerId) return;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    });
  }

  /** The board is looked at from @a d now. */
  turn(d: Direction) {
    const { right, up, back } = axes(d);
    // The board's axes to the camera's, both with y down as CSS has it
    const column = (i: number, sign: number) => [right[i] * sign, -up[i] * sign, back[i] * sign, 0];
    this.cube.style.transform = `matrix3d(${[...column(0, 1), ...column(1, -1), ...column(2, 1), 0, 0, 0, 1].map((v) => v.toFixed(5)).join()})`;
    // A face seen from behind can't be pressed, nor reached with the keyboard
    for (const [i, f] of FACES.entries()) {
      const facing = f.z[0] * back[0] - f.z[1] * back[1] + f.z[2] * back[2];
      const b = this.cube.children[i] as HTMLButtonElement;
      b.classList.toggle("away", facing < 0.05);
    }
  }
}
