// SPDX-License-Identifier: AGPL-3.0-or-later
// Where the 3D view looks from: directions as two angles round the board, KiCad's standard views, and how far away
// everything fits. Millimeters, x to the right, y up, z out of the board's front.

export interface Direction {
  /** Round the board, radians: 0 looks from its bottom edge, a quarter turn from its right edge. */
  azimuth: number;
  /** Down from straight above, radians: 0 looks at the front, pi at the back. */
  polar: number;
}

export type StandardView = "top" | "bottom" | "front" | "back" | "left" | "right" | "home";

const QUARTER = Math.PI / 2;
/** Straight above, "up" on the screen comes from the angle round the board: never quite there keeps it known. */
export const POLE = 1e-4;

export const VIEWS: Record<StandardView, Direction> = {
  top: { azimuth: 0, polar: POLE },
  // (turned over about its vertical axis, as KiCad's: up stays up)
  bottom: { azimuth: Math.PI, polar: Math.PI - POLE },
  front: { azimuth: 0, polar: QUARTER },
  back: { azimuth: Math.PI, polar: QUARTER },
  right: { azimuth: QUARTER, polar: QUARTER },
  left: { azimuth: -QUARTER, polar: QUARTER },
  home: { azimuth: 0, polar: 0.72 },
};

export type Vec3 = [number, number, number];

/** From the middle of the view to the camera, one long. */
export function toCamera({ azimuth, polar }: Direction): Vec3 {
  const s = Math.sin(polar);
  return [s * Math.sin(azimuth), -s * Math.cos(azimuth), Math.cos(polar)];
}

/** The direction whose toCamera() is along @a v. */
export function directionOf([x, y, z]: Vec3): Direction {
  const d = Math.hypot(x, y, z) || 1;
  return { azimuth: Math.atan2(x, -y), polar: Math.min(Math.PI - POLE, Math.max(POLE, Math.acos(z / d))) };
}

/** The other side of the board, as if it was turned over about the screen's vertical axis. */
export const flipped = ({ azimuth, polar }: Direction): Direction => ({ azimuth: azimuth + Math.PI, polar: Math.PI - polar });

/** @a to's azimuth, plus or minus whole turns, the short way from @a from. */
export function nearestTurn(from: number, to: number) {
  const turn = 2 * Math.PI;
  return to + Math.round((from - to) / turn) * turn;
}

export interface Box3 {
  min: Vec3;
  max: Vec3;
}

/** The camera's right and up for @a d. */
export function axes(d: Direction): { right: Vec3; up: Vec3; back: Vec3 } {
  const back = toCamera(d);
  const right: Vec3 = [Math.cos(d.azimuth), Math.sin(d.azimuth), 0];
  // up = back x right
  const up: Vec3 = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]];
  return { right, up, back };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * How far from @a box's middle a camera looking from @a d has all of it in view, with @a margin (a share of the view)
 * left free on every side.
 * @param halfAngle half of the view's height, radians
 */
export function fitDistance(box: Box3, d: Direction, halfAngle: number, aspect: number, margin = 0.06): number {
  const { right, up, back } = axes(d);
  const tanV = Math.tan(halfAngle) * (1 - 2 * margin);
  const tanH = tanV * aspect;
  const mid: Vec3 = [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2) as Vec3;
  let distance = 0;
  for (let corner = 0; corner < 8; corner++) {
    const p = [0, 1, 2].map((i) => (corner & (1 << i) ? box.max[i] : box.min[i]) - mid[i]) as Vec3;
    distance = Math.max(distance, dot(p, back) + Math.max(Math.abs(dot(p, right)) / tanH, Math.abs(dot(p, up)) / tanV));
  }
  return Math.max(distance, 1);
}

/** The distance from @a p to the nearest point of @a box (0 inside). */
export function distanceTo(box: Box3, p: Vec3) {
  return Math.hypot(...p.map((v, i) => Math.max(box.min[i] - v, 0, v - box.max[i])));
}

/** Slow at both ends. */
export const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
