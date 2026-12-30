// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Moving around the board beside an open dialog: a dialog that shows its result there keeps the page from being edited,
// but what is behind it can be panned and zoomed as always (the wheel, a drag, or two fingers).

export interface LookAroundView {
  pan(cssDx: number, cssDy: number): unknown;
  zoomAt(factor: number, cssX: number, cssY: number): unknown;
}

/** Pan and zoom @a view, which fills @a stage, with what is done outside the open @a dialog. */
export function lookAround(dialog: HTMLDialogElement, stage: HTMLElement, view: () => LookAroundView) {
  const outside = (e: MouseEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  const local = (x: number, y: number) => {
    const r = stage.getBoundingClientRect();
    return { x: x - r.left, y: y - r.top };
  };
  dialog.addEventListener(
    "wheel",
    (e) => {
      if (!outside(e)) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const p = local(e.clientX, e.clientY);
      if (e.shiftKey && !e.ctrlKey) view().pan(-(e.deltaY || e.deltaX) * unit, 0);
      else view().zoomAt(Math.exp(-e.deltaY * unit * 0.0015), p.x, p.y);
    },
    { passive: false },
  );

  const down = new Map<number, { x: number; y: number }>();
  /** The middle of the fingers (or the pointer), and how far apart they are. */
  const grip = () => {
    const at = [...down.values()].slice(0, 2);
    const x = at.reduce((s, p) => s + p.x, 0) / at.length;
    const y = at.reduce((s, p) => s + p.y, 0) / at.length;
    return { x, y, apart: at.length > 1 ? Math.hypot(at[0].x - at[1].x, at[0].y - at[1].y) : 0 };
  };
  dialog.addEventListener("pointerdown", (e) => {
    if (!outside(e)) return;
    e.preventDefault();
    dialog.setPointerCapture(e.pointerId);
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dialog.classList.add("looking");
  });
  dialog.addEventListener("pointermove", (e) => {
    if (!down.has(e.pointerId)) return;
    const was = grip();
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = grip();
    view().pan(now.x - was.x, now.y - was.y);
    const p = local(now.x, now.y);
    if (was.apart > 10 && now.apart > 10) view().zoomAt(now.apart / was.apart, p.x, p.y);
  });
  const up = (e: PointerEvent) => {
    down.delete(e.pointerId);
    if (!down.size) dialog.classList.remove("looking");
  };
  dialog.addEventListener("pointerup", up);
  dialog.addEventListener("pointercancel", up);
  dialog.addEventListener("contextmenu", (e) => outside(e) && e.preventDefault());
}
