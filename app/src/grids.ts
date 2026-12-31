// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Grid sizes of the user's own, beside KiCad's, for the board and footprint editors. Kept in this browser, as pcbnew
// keeps its list of grids for the program and not in a board.

/** Across and down, nm. */
export type GridSize = [x: number, y: number];

/** The least and the most a grid can be, nm. */
export const MIN_GRID = 1000;
export const MAX_GRID = 1_000_000_000;

const KEY = "sharedcopper.customGrids";

/** A size as a control's value: "100000", or "1270000,2540000". */
export const gridKey = ([x, y]: GridSize) => (x === y ? String(x) : `${x},${y}`);

export function gridOf(key: string): GridSize | null {
  const [x, y = x] = key.split(",").map(Number);
  return [x, y].every((v) => Number.isInteger(v) && v >= MIN_GRID && v <= MAX_GRID) ? [x, y] : null;
}

const mm = (nm: number) => String(+(nm / 1e6).toFixed(6));

/** "0.8 mm", "1.27 × 2.54 mm". */
export const gridLabel = ([x, y]: GridSize) => (x === y ? `${mm(x)} mm` : `${mm(x)} × ${mm(y)} mm`);

export function customGrids(): GridSize[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.map((k) => gridOf(String(k))).filter((g) => !!g) : [];
  } catch {
    return [];
  }
}

function keep(grids: GridSize[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(grids.map(gridKey)));
  } catch {
    // private window: not remembered
  }
}

/** Keep @a g, the largest first, unless it is one of @a presets (nm). */
export function rememberGrid(g: GridSize, presets: number[]) {
  if (g[0] === g[1] && presets.includes(g[0])) return;
  const others = customGrids().filter((c) => gridKey(c) !== gridKey(g));
  keep([...others, g].sort((a, b) => b[0] - a[0] || b[1] - a[1]));
}

export function forgetGrid(g: GridSize) {
  keep(customGrids().filter((c) => gridKey(c) !== gridKey(g)));
}
