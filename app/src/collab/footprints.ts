// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Footprints from KiCad's official libraries (M4 increment 3). The server serves a pinned release
// of the libraries (scripts/fplib/): a search index, and one bundle per library that the core Worker
// writes into the core's virtual filesystem on first use (never the whole set). The chooser (A, or
// the toolbar) searches names, descriptions and keywords, previews the footprint with the core's
// own shapes, and places it: it follows the pointer (R rotates, F flips to the back, Esc cancels)
// and a click adds it, one commit, so one op group carrying the whole footprint (collaborators need
// no library). "Update from library" replaces a board footprint with its library version, as
// pcbnew's Update Footprint from Library does.
//
// The libraries are CC-BY-SA 4.0 with the KiCad libraries exception; the chooser says so and links
// the release.

import type { CoreClient } from "../client";
import type { FootprintPreview, FpIndex } from "../protocol";
import type { BoardView, ToolHandler } from "../view";
import type { CollabSession } from "./session";
import { modsOf } from "./route";
import { rotationAngle } from "./rotation";

type Point = { x: number; y: number };

/** The libraries' search index, fetched once. */
export class FootprintLibrary {
  index: FpIndex | null = null;
  private loading: Promise<FpIndex> | null = null;

  constructor(
    private readonly core: CoreClient,
    readonly base: string,
  ) {}

  load(): Promise<FpIndex> {
    this.loading ??= fetch(new URL("index.json", this.base)).then(async (r) => {
      if (!r.ok) throw new Error(`footprint libraries unavailable (HTTP ${r.status})`);
      this.index = (await r.json()) as FpIndex;
      return this.index;
    });
    return this.loading;
  }

  has(lib: string) {
    return !!this.index?.libs.some((l) => l.name === lib);
  }

  /** Footprints matching every word of @a query (library:name, description, keywords), best first. */
  search(query: string, limit = 200) {
    const idx = this.index;
    if (!idx) return [];
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const out: { lib: string; name: string; descr: string; tags: string; pads: number; kind: string; score: number }[] = [];
    for (const [lib, name, descr, tags, pads, kind] of idx.footprints) {
      const id = `${lib}:${name}`.toLowerCase();
      const text = `${id} ${descr} ${tags}`.toLowerCase();
      if (!words.every((w) => text.includes(w))) continue;
      const score = words.reduce((s, w) => s + (name.toLowerCase() === w ? 8 : id.includes(w) ? 3 : 1), 0);
      out.push({ lib, name, descr, tags, pads, kind, score });
    }
    out.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name));
    return out.slice(0, limit);
  }

  /** The library's files in the core (fetched once per library). */
  ensure(lib: string) {
    return this.core.request("sharedcopper.fplib.v1.Ensure", { url: new URL(`libs/${encodeURIComponent(lib)}.json`, this.base).href, lib });
  }

  async preview(lib: string, name: string): Promise<FootprintPreview> {
    await this.ensure(lib);
    return (await this.core.request("sharedcopper.fplib.v1.Preview", { lib, name })).preview;
  }
}

const PREVIEW_COLORS: Record<string, string> = {
  courtyard: "#ff26e2",
  fab: "#afafaf",
  back: "#4d7fc4",
  copper: "#c83434",
  silk: "#f2eda1",
};

/** Draw a footprint preview (polygons per layer class, nm) into a canvas, fitted. */
export function drawPreview(canvas: HTMLCanvasElement, p: FootprintPreview | null) {
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#001023";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!p?.ok) return;
  const [bx, by, bw, bh] = p.bbox;
  const k = Math.min((canvas.width * 0.85) / Math.max(bw, 1), (canvas.height * 0.85) / Math.max(bh, 1));
  const ox = canvas.width / 2 - (bx + bw / 2) * k, oy = canvas.height / 2 - (by + bh / 2) * k;
  for (const cls of ["back", "copper", "fab", "silk", "courtyard"]) {
    const polys = p.layers[cls] ?? [];
    ctx.fillStyle = PREVIEW_COLORS[cls] + (cls === "courtyard" || cls === "fab" ? "60" : "d0");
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

/** Placing a chosen footprint: its outline follows the pointer until a click adds it. */
export class PlaceTool implements ToolHandler {
  pending: { lib: string; name: string; preview: FootprintPreview; rotation: number; back: boolean } | null = null;
  private at: Point | null = null;

  constructor(
    private readonly core: CoreClient,
    private readonly view: BoardView,
    private readonly session: CollabSession,
    private readonly snap: (p: Point) => Point,
    private readonly done: (kiid: string | null, message: string) => void,
    private readonly redraw: () => void,
    private readonly onContextMenu?: (world: Point, css: Point, e: PointerEvent) => void,
  ) {}

  start(lib: string, name: string, preview: FootprintPreview) {
    this.pending = { lib, name, preview, rotation: 0, back: false };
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
    const r = await this.session.edit(() =>
      this.core.request("sharedcopper.edit.v1.AddFootprint", {
        lib: f.lib,
        name: f.name,
        x: p.x,
        y: p.y,
        rotation: f.rotation,
        side: f.back ? "back" : "front",
      }),
    );
    this.redraw();
    const kiid = (r as { kiid?: string }).kiid ?? null;
    this.done(kiid, r.ok ? `Placed ${f.lib}:${f.name}` : `Can't place ${f.name}: ${r.error}`);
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
    else if (e.key.toLowerCase() === "r" && !e.ctrlKey) this.pending.rotation = (this.pending.rotation + (e.shiftKey ? -1 : 1) * rotationAngle() + 360) % 360;
    else if (e.key.toLowerCase() === "f" && !e.ctrlKey) this.pending.back = !this.pending.back;
    else return false;
    e.preventDefault();
    this.redraw();
    return true;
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
    ctx.save();
    for (const cls of ["courtyard", f.back ? "back" : "copper"]) {
      ctx.strokeStyle = PREVIEW_COLORS[cls];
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
