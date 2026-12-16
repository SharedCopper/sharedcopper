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
// A project's own libraries (its fp-lib-table, with the project's schematic open) come first, as in
// pcbnew: the core reads the table again each time the chooser or Change Footprint opens, a project
// library hides the official one of the same nickname, and its footprints are in the project's
// files already (nothing to fetch).
//
// The libraries are CC-BY-SA 4.0 with the KiCad libraries exception; the chooser says so and links
// the release.

import type { CoreClient } from "../client";
import type { FootprintPreview, FpIndex, ProjectFootprintCatalog } from "../protocol";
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
  /** From the project's own libraries. */
  project: boolean;
  score: number;
}

/** The libraries' search index, fetched once, and the project's own libraries, read on each open. */
export class FootprintLibrary {
  index: FpIndex | null = null;
  private loading: Promise<FpIndex> | null = null;
  /** The project's libraries by nickname (empty without the project's schematic). */
  private projectLibs = new Map<string, ProjectFootprintCatalog["libs"][number]>();
  private projectRows: FpRow[] = [];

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

  /**
   * The project's own libraries, read again from its files (they change under the page). The ones
   * missing or unreadable come back as KiCad's messages.
   */
  async loadProject(): Promise<string[]> {
    const r = await this.core.request("sharedcopper.fplib.v1.Project", {});
    if (!r.ok) throw new Error(`project footprint libraries: ${r.error}`);
    this.projectLibs = new Map(r.libs.map((l) => [l.nickname, l]));
    this.projectRows = r.libs.flatMap((l) => l.footprints.map(([name, descr, tags, pads, kind]): FpRow => [l.nickname, name, descr, tags, pads, kind]));
    return r.libs.filter((l) => l.error).map((l) => l.error!);
  }

  isProject(lib: string) {
    return this.projectLibs.has(lib);
  }

  has(lib: string) {
    return this.isProject(lib) || !!this.index?.libs.some((l) => l.name === lib);
  }

  /** Every footprint the chooser can list: the project's, then the official ones its table doesn't hide. */
  get total() {
    return this.projectRows.length + (this.index?.footprints.filter(([lib]) => !this.projectLibs.has(lib)).length ?? 0);
  }

  /** Footprints matching every word of @a query (library:name, description, keywords), best first (the project's first among equals). */
  search(query: string, limit = 200): FootprintMatch[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const out: FootprintMatch[] = [];
    const scan = (rows: FpRow[], project: boolean) => {
      for (const [lib, name, descr, tags, pads, kind] of rows) {
        if (!project && this.projectLibs.has(lib)) continue;
        const id = `${lib}:${name}`.toLowerCase();
        const text = `${id} ${descr} ${tags}`.toLowerCase();
        if (!words.every((w) => text.includes(w))) continue;
        const score = words.reduce((s, w) => s + (name.toLowerCase() === w ? 8 : id.includes(w) ? 3 : 1), 0);
        out.push({ lib, name, descr, tags, pads, kind, project, score });
      }
    };
    scan(this.projectRows, true);
    scan(this.index?.footprints ?? [], false);
    out.sort((a, b) => b.score - a.score || +b.project - +a.project || a.name.length - b.name.length || a.name.localeCompare(b.name));
    return out.slice(0, limit);
  }

  /** The library's files in the core (an official library is fetched once; a project's are there already). */
  async ensure(lib: string) {
    if (this.isProject(lib)) return;
    await this.core.request("sharedcopper.fplib.v1.Ensure", { url: new URL(`libs/${encodeURIComponent(lib)}.json`, this.base).href, lib });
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
  copper: "#c83434",
  silk: "#f2eda1",
};

const PREVIEW_COLORS_LIGHT: Record<string, string> = {
  courtyard: "#a82094",
  fab: "#606670",
  back: "#265eb2",
  copper: "#c22a2a",
  silk: "#84680c",
};

const previewLight = () => document.getElementById("stage")?.dataset.theme === "light";

/** The chooser's and Change Footprint's list: one option per match (a project footprint says so). */
export function matchOptions(found: FootprintMatch[]) {
  return found.map((f) =>
    Object.assign(document.createElement("option"), {
      value: `${f.lib}:${f.name}`,
      textContent: f.project ? `${f.lib}:${f.name} · project` : `${f.lib}:${f.name}`,
    }),
  );
}

/** "12 of 14,000" (200+ when the list is cut). */
export function matchCount(lib: FootprintLibrary, found: FootprintMatch[]) {
  return `${found.length}${found.length === 200 ? "+" : ""} of ${lib.total}`;
}

/** Draw a footprint preview (polygons per layer class, nm) into a canvas, fitted. */
export function drawPreview(canvas: HTMLCanvasElement, p: FootprintPreview | null) {
  const ctx = canvas.getContext("2d")!;
  const light = previewLight();
  const colors = light ? PREVIEW_COLORS_LIGHT : PREVIEW_COLORS_DARK;
  ctx.fillStyle = light ? "#f6f6f3" : "#001023";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!p?.ok) return;
  const [bx, by, bw, bh] = p.bbox;
  const k = Math.min((canvas.width * 0.85) / Math.max(bw, 1), (canvas.height * 0.85) / Math.max(bh, 1));
  const ox = canvas.width / 2 - (bx + bw / 2) * k, oy = canvas.height / 2 - (by + bh / 2) * k;
  for (const cls of ["back", "copper", "fab", "silk", "courtyard"]) {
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
