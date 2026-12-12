// SPDX-License-Identifier: AGPL-3.0-or-later
// pcbnew's rotation angle (Preferences > Editing Options, PCBNEW_SETTINGS::m_RotationAngle): what
// R / Shift+R, the context menus' and the inspector's rotate commands, and a footprint being placed
// turn by. A user's preference, so this browser remembers it; 90° until it is changed.

/** The angles the setting offers, degrees. */
export const ROTATION_ANGLES = [90, 45, 15, 5, 1] as const;
export type RotationAngle = (typeof ROTATION_ANGLES)[number];

const KEY = "sharedcopper.rotationAngle";
const listeners = new Set<(angle: RotationAngle) => void>();

function load(): RotationAngle {
  try {
    const v = Number(localStorage.getItem(KEY));
    return (ROTATION_ANGLES as readonly number[]).includes(v) ? (v as RotationAngle) : 90;
  } catch {
    return 90;
  }
}

let angle: RotationAngle = load();

/** The rotation angle, degrees: R turns counter-clockwise by it, Shift+R clockwise. */
export function rotationAngle(): RotationAngle {
  return angle;
}

export function setRotationAngle(a: RotationAngle) {
  angle = a;
  try {
    localStorage.setItem(KEY, String(a));
  } catch {
    // private window: not remembered
  }
  for (const fn of listeners) fn(a);
}

/** Call @a fn now and whenever the angle changes (labels that show it). */
export function onRotationAngle(fn: (angle: RotationAngle) => void) {
  listeners.add(fn);
  fn(angle);
}

/** The setting as a segmented radio group in @a root (arrow keys move the choice). */
export function mountRotationAngle(root: HTMLElement) {
  const radios = ROTATION_ANGLES.map((a, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset.angle = String(a);
    b.textContent = `${a}°`;
    b.addEventListener("click", () => setRotationAngle(a));
    b.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const next = ROTATION_ANGLES[(i + step + ROTATION_ANGLES.length) % ROTATION_ANGLES.length];
      setRotationAngle(next);
      (root.querySelector(`[data-angle="${next}"]`) as HTMLElement | null)?.focus();
    });
    return b;
  });
  root.replaceChildren(...radios);
  onRotationAngle((a) => {
    for (const b of radios) {
      const on = b.dataset.angle === String(a);
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    }
  });
}
