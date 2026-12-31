// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A board's origins (pcbnew's Drill/Place File Origin and Grid Origin tools): each is set with a click on the board and
// drawn there, and each goes back to the page's corner with its Reset. The board has them, so everyone sees them
// (core-harness/src/board_origins.h).

import type { CoreClient } from "../client";
import type { GridSize } from "../grids";
import type { BoardOrigins, EditResult } from "../protocol";
import type { MenuItem } from "./menu";
import type { PointPicker } from "./point-picker";

type Point = { x: number; y: number };
type Which = keyof BoardOrigins;

const NAMES: Record<Which, string> = { drill: "Drill/Place Origin", grid: "Grid Origin" };
const COLORS: Record<Which, string> = { drill: "rgba(240, 88, 88, 0.95)", grid: "rgba(110, 190, 255, 0.95)" };
const mm = (nm: number) => +(nm / 1e6).toFixed(4);

export interface OriginDeps {
  client: CoreClient;
  session: { edit(run: () => Promise<EditResult>): Promise<EditResult> };
  picker: PointPicker;
  status(text: string): void;
  /** They are at other places now. */
  onChange(): void;
}

export class OriginTool {
  now: BoardOrigins = { drill: [0, 0], grid: [0, 0] };

  constructor(private readonly d: OriginDeps) {}

  /** Read them from the board: at the start, and when somebody may have changed them. */
  async refresh() {
    const { drill, grid } = await this.d.client.request("sharedcopper.board.v1.Origins", {});
    if (String([drill, grid]) === String([this.now.drill, this.now.grid])) return;
    this.now = { drill, grid };
    this.d.onChange();
  }

  /** @a p on the grid of @a step nm, which starts at the grid origin. */
  snap(p: Point, [w, h]: GridSize): Point {
    const [x, y] = this.now.grid;
    return { x: x + Math.round((p.x - x) / w) * w, y: y + Math.round((p.y - y) / h) * h };
  }

  menu(): MenuItem {
    const reset = (w: Which): MenuItem => ({ id: `origin-reset:${w}`, label: `Reset ${NAMES[w]}`, disabled: !this.isSet(w) });
    return {
      id: "origins",
      label: "Origins",
      icon: "origin",
      submenu: [
        { id: "origin:drill", label: `Set ${NAMES.drill}` },
        { id: "origin:grid", label: `Set ${NAMES.grid}` },
        "separator",
        reset("drill"),
        reset("grid"),
      ],
    };
  }

  /** What the menu's entry @a id does; false if it isn't one of its. */
  choose(id: string): boolean {
    const [action, which] = id.split(":") as [string, Which];
    if (action === "origin") void this.pick(which);
    else if (action === "origin-reset") void this.put(which, { x: 0, y: 0 });
    else return false;
    return true;
  }

  private async pick(which: Which) {
    const p = await this.d.picker.pick("point", which === "drill" ? "Click where the drill and position files have 0, 0." : "Click where the grid starts.");
    if (p) await this.put(which, p);
  }

  async put(which: Which, { x, y }: Point) {
    const r = await this.d.session.edit(() => this.d.client.request("sharedcopper.edit.v1.Origin", { which, x, y }));
    if (!r.ok) return this.d.status(`${NAMES[which]}: ${r.error}`);
    await this.refresh();
    this.d.status(x || y ? `${NAMES[which]} set (${mm(x)}, ${mm(y)} mm)` : `${NAMES[which]} reset`);
  }

  private isSet(which: Which) {
    return this.now[which].some((v) => v !== 0);
  }

  /** The ones that are set, each a circle and a cross (pcbnew's ORIGIN_VIEWITEM). */
  paint(ctx: CanvasRenderingContext2D, toCss: (x: number, y: number) => Point | null) {
    for (const which of ["grid", "drill"] as const) {
      const p = this.isSet(which) && toCss(...this.now[which]);
      if (!p) continue;
      const arm = which === "drill" ? 12 : 8;
      ctx.save();
      ctx.strokeStyle = COLORS[which];
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, arm / 2, 0, Math.PI * 2);
      // (the drill origin's cross is a plus, the grid origin's an X, so that both show at one point)
      const d = which === "drill" ? 0 : arm;
      ctx.moveTo(p.x - arm, p.y - d);
      ctx.lineTo(p.x + arm, p.y + d);
      ctx.moveTo(p.x + d, p.y - arm);
      ctx.lineTo(p.x - d, p.y + arm);
      ctx.stroke();
      ctx.restore();
    }
  }
}
