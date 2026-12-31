// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Footprints from KiCad's official libraries (M4 increment 3). The server serves a pinned release
// of the libraries (scripts/fplib/): a search index, and one bundle per library that the core Worker
// writes into the core's virtual filesystem on first use (never the whole set). The chooser (A, or
// the toolbar; footprint-chooser.ts) searches names, descriptions and keywords, previews the footprint
// with the core's own shapes, and places it: it follows the pointer (R rotates, F flips to the back, Esc cancels)
// and a click adds it, one commit, so one op group carrying the whole footprint (collaborators need
// no library). "Update from library" replaces a board footprint with its library version, as
// pcbnew's Update Footprint from Library does.
//
// The project's own libraries (its fp-lib-table, with the project's schematic open) and the user's come
// first, as in pcbnew: libraries.ts.
//
// The libraries are CC-BY-SA 4.0 with the KiCad libraries exception; the chooser says so and links
// the release.

import type { CoreClient } from "../client";
import { keys } from "../keys/keys";
import { LibraryList } from "../libraries";
import type { EditResult, FootprintPreview, FpIndex, LibraryScope } from "../protocol";
import type { BoardView, ToolHandler } from "../view";
import type { CollabSession } from "./session";
import { modsOf } from "./route";
import { rotationAngle } from "./rotation";

type Point = { x: number; y: number };

/** A footprint the chooser lists: [library, footprint, description, keywords, pad count, kind]. */
type FpRow = FpIndex["footprints"][number];

export interface FootprintMatch {
  lib: string;
  name: string;
  descr: string;
  tags: string;
  pads: number;
  kind: string;
  scope: LibraryScope;
  pinned: boolean;
  score: number;
}

export type FootprintId = Pick<FootprintMatch, "lib" | "name" | "pads">;

/** The footprint libraries a chooser lists and a command names (libraries.ts). */
export class FootprintLibrary extends LibraryList<FpRow, FpIndex> {
  constructor(core: CoreClient, base: string) {
    super(core, base, "footprint");
  }

  protected rowsOf(index: FpIndex) {
    return index.footprints;
  }

  protected async readOwn() {
    const catalog = await this.core.request("sharedcopper.libs.v1.Footprints", {});
    const rows = (catalog.libs ?? []).flatMap((l) => l.footprints.map((f): FpRow => [l.nickname, ...f]));
    return { catalog, rows, hidden: new Set<string>() };
  }

  protected fetchOfficial(lib: string, url: string) {
    return this.core.request("sharedcopper.fplib.v1.Ensure", { url, lib });
  }

  /** @a keep: only the footprints it says yes to. */
  search(query: string, limit = 200, keep: (f: FootprintId) => boolean = () => true): FootprintMatch[] {
    return this.match(query, limit, ([lib, name, , , pads]) => keep({ lib, name, pads })).map(({ row: [lib, name, descr, tags, pads, kind], scope, pinned, score }) => ({ lib, name, descr, tags, pads, kind, scope, pinned, score }));
  }

  count(keep: (f: FootprintId) => boolean) {
    return this.total(([lib, name, , , pads]) => keep({ lib, name, pads }));
  }

  async preview(lib: string, name: string): Promise<FootprintPreview> {
    await this.ensure(lib);
    return (await this.core.request("sharedcopper.fplib.v1.Preview", { lib, name })).preview;
  }
}

const PREVIEW_COLORS_DARK: Record<string, string> = {
  courtyard: "#ff26e2",
  fab: "#afafaf",
  back: "#4d7fc4",
  inner: "#7fc87f",
  copper: "#c83434",
  edge: "#d0d2cd",
  silk: "#f2eda1",
};

const PREVIEW_COLORS_LIGHT: Record<string, string> = {
  courtyard: "#a82094",
  fab: "#606670",
  back: "#265eb2",
  inner: "#3f8a3f",
  copper: "#c22a2a",
  edge: "#5c5f58",
  silk: "#84680c",
};

const previewLight = () => document.getElementById("stage")?.dataset.theme === "light";

/** Draw the preview of a footprint or a design block's layout (polygons per layer class, nm) into a canvas, fitted. */
export function drawPreview(canvas: HTMLCanvasElement, p: Pick<FootprintPreview, "ok" | "bbox" | "layers"> | null) {
  const ctx = canvas.getContext("2d")!;
  const light = previewLight();
  const colors = light ? PREVIEW_COLORS_LIGHT : PREVIEW_COLORS_DARK;
  ctx.fillStyle = light ? "#f6f6f3" : "#001023";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!p?.ok) return;
  const [bx, by, bw, bh] = p.bbox;
  const k = Math.min((canvas.width * 0.85) / Math.max(bw, 1), (canvas.height * 0.85) / Math.max(bh, 1));
  const ox = canvas.width / 2 - (bx + bw / 2) * k, oy = canvas.height / 2 - (by + bh / 2) * k;
  for (const cls of ["back", "inner", "copper", "fab", "silk", "courtyard", "edge"]) {
    const polys = p.layers[cls] ?? [];
    ctx.fillStyle = colors[cls] + (cls === "courtyard" || cls === "fab" ? "60" : "d0");
    for (const pts of polys) {
      ctx.beginPath();
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const x = pts[i] * k + ox, y = pts[i + 1] * k + oy;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  }
}

export type PlacedPreview = Pick<FootprintPreview, "bbox" | "layers">;

/** Where a click put a footprint. */
export interface FootprintPlace {
  x: number;
  y: number;
  rotation: number;
  side: "front" | "back";
}

/** A new footprint, from a library or made from sizes (microwave-dialog.ts). */
export interface NewFootprint {
  name: string;
  preview: PlacedPreview;
  add(at: FootprintPlace): Promise<EditResult & { kiid?: string }>;
}

/** Placing a new footprint: its outline follows the pointer until a click adds it. */
export class PlaceTool implements ToolHandler {
  pending: (NewFootprint & { rotation: number; back: boolean }) | null = null;
  private at: Point | null = null;

  constructor(
    private readonly view: BoardView,
    private readonly session: CollabSession,
    private readonly snap: (p: Point) => Point,
    private readonly done: (kiid: string | null, message: string) => void,
    private readonly redraw: () => void,
    private readonly onContextMenu?: (world: Point, css: Point, e: PointerEvent) => void,
  ) {}

  start(footprint: NewFootprint) {
    this.pending = { ...footprint, rotation: 0, back: false };
  }

  press() {
    return Promise.resolve(false);
  }

  dragMove() {}

  dragEnd() {}

  /** A footprint following the pointer to its place: the view auto-pans. */
  autoPan() {
    return !!this.pending;
  }

  hover(world: Point) {
    this.at = this.snap(world);
    this.redraw();
    if (this.pending) {
      const [bx, by, bw, bh] = this.pending.preview.bbox;
      this.session.presence({ drag: { kiids: [], bbox: [this.at.x + bx, this.at.y + by, bw, bh], dx: 0, dy: 0 } });
    }
  }

  click(world: Point, _css: Point, e: PointerEvent) {
    void this.placeAt(this.snap(world), modsOf(e));
  }

  contextMenu(world: Point, css: Point, e: PointerEvent) {
    this.onContextMenu?.(world, css, e);
  }

  async placeAt(p: Point, _mods = 0) {
    const f = this.pending;
    if (!f) return null;
    this.pending = null;
    this.session.presence({ drag: null });
    const r = await this.session.edit(() => f.add({ x: p.x, y: p.y, rotation: f.rotation, side: f.back ? "back" : "front" }));
    this.redraw();
    const kiid = (r as { kiid?: string }).kiid ?? null;
    this.done(kiid, r.ok ? `Placed ${f.name}` : `Can't place ${f.name}: ${r.error}`);
    return r;
  }

  /** @a notify: tell the page (which then returns to the select tool). */
  cancel(notify = true) {
    this.pending = null;
    this.session.presence({ drag: null });
    this.redraw();
    if (notify) this.done(null, "Placement cancelled");
  }

  key(e: KeyboardEvent): boolean {
    if (!this.pending) return false;
    if (e.key === "Escape") this.cancel();
    else if (keys.is(e, "board.rotateCcw")) this.rotate(rotationAngle());
    else if (keys.is(e, "board.rotateCw")) this.rotate(-rotationAngle());
    else if (keys.is(e, "board.flip")) this.pending.back = !this.pending.back;
    else return false;
    e.preventDefault();
    this.redraw();
    return true;
  }

  /** Turn it @a degrees counterclockwise, as seen. */
  rotate(degrees: number) {
    if (this.pending) this.pending.rotation = (this.pending.rotation + this.view.asSeen(degrees) + 360) % 360;
  }

  /** The footprint's outline at the pointer (rotated / mirrored as it will be placed). */
  paint(ctx: CanvasRenderingContext2D) {
    const f = this.pending;
    if (!f || !this.at) return;
    const a = (f.rotation * Math.PI) / 180;
    const map = (x: number, y: number) => {
      const mx = f.back ? -x : x;
      const rx = mx * Math.cos(a) + y * Math.sin(a), ry = -mx * Math.sin(a) + y * Math.cos(a);
      return this.view.worldToCss(this.at!.x + rx, this.at!.y + ry);
    };
    const colors = previewLight() ? PREVIEW_COLORS_LIGHT : PREVIEW_COLORS_DARK;
    ctx.save();
    for (const cls of ["courtyard", f.back ? "back" : "copper"]) {
      ctx.strokeStyle = colors[cls];
      ctx.lineWidth = 1.5;
      for (const pts of f.preview.layers[cls] ?? []) {
        ctx.beginPath();
        for (let i = 0; i + 1 < pts.length; i += 2) {
          const q = map(pts[i], pts[i + 1]);
          if (!q) continue;
          if (i === 0) ctx.moveTo(q.x, q.y);
          else ctx.lineTo(q.x, q.y);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
