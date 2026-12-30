// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's auto-pan (WX_VIEW_CONTROLS::handleAutoPanning): with something in hand near the canvas's edge, the view moves
// toward that edge, faster the nearer the pointer is to it.

/** How near, in CSS pixels, or as a fraction of the canvas's size, whichever is more. */
const MARGIN = 24;
const FRACTION = 0.03;
/** At most this many CSS pixels a frame. */
const MOST = 14;

/** How far to move the view this frame, for a pointer at @a at over @a host; null when it isn't near an edge. */
export function edgePan(host: HTMLElement, at: { clientX: number; clientY: number }): { dx: number; dy: number } | null {
  const r = host.getBoundingClientRect();
  const m = Math.max(MARGIN, FRACTION * Math.min(r.width, r.height));
  const axis = (v: number, size: number) => (v < m ? Math.min(m, m - v) : v > size - m ? -Math.min(m, v - (size - m)) : 0);
  const dx = (MOST * axis(at.clientX - r.left, r.width)) / m;
  const dy = (MOST * axis(at.clientY - r.top, r.height)) / m;
  return dx || dy ? { dx, dy } : null;
}
