// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Project thumbnails (plans/project-thumbnails.md): the picture each project has in the lists, drawn by the
// server from the project's live state, for every project (not only mirrored ones, unlike the renders branch).
//
// A project shows its choice (app/src/thumbnail-kinds.ts ThumbnailKind, set in its repo's settings; "auto" by
// default), or the viewer's own for every list. Each kind asked for is drawn once, kept (BlobStore
// projects/<id>/thumbnails/<sha256>.png, a project_thumbnails row) and served until the project changes: a change to
// its board or schematic draws the kinds that show that part again once the project has been quiet a while
// (QUIET_MS; at most MAX_WAIT_MS behind), one drawing at a time. A kind that needs what the project lacks falls back
// (resolve()): "auto" is the 3D front view with a PCB, else the root sheet around its part with the most pins.
//
// The drawings are KiCad's: the 3D views are the renders' (models.ts BoardRenderer, smaller), the PCB's sides and
// the schematic are its SVG plots (jobs), framed to 4:3 and rasterized with resvg (raster.ts).

import { posix } from "node:path";
import {
  isThumbnailKind,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_IMAGE_MAX_BYTES,
  THUMBNAIL_IMAGE_TYPES,
  THUMBNAIL_WIDTH,
  type ThumbnailKind,
  type ThumbnailSettings,
} from "../../app/src/thumbnail-kinds.ts";
import { sha256, type BlobStore } from "./blobs.ts";
import type { MetaDb, ThumbnailRow } from "./db.ts";
import { ISO_VIEWS, SIDE_PLOTS, type ProjectGitSource } from "./git-source.ts";
import { RENDER_FILES } from "./git-readme.ts";
import type { JobRunner } from "./jobs.ts";
import type { ItemRow } from "./model.ts";
import type { BoardRenderer } from "./models.ts";
import { LIB_DOC_PREFIX } from "./library-docs.ts";
import { kindOf, SCH_DOC_PREFIX, type ProjectStore } from "./projects.ts";
import { BOARD_BACKGROUND, svgToPng } from "./raster.ts";

/** Bumped when the drawings change: older ones are served until drawn again. */
export const THUMBNAIL_VERSION = 1;
/** After a change, draw once the project has been this quiet... */
const QUIET_MS = 60_000;
/** ...or this long after the first change not drawn yet, whichever comes first. */
const MAX_WAIT_MS = 10 * 60_000;
/** A drawing that failed (or a 3D view the model library couldn't be reached for) is tried again this much later. */
const RETRY_MS = 5 * 60_000;
/** A request for a thumbnail not drawn yet waits at most this long for it. */
const REQUEST_WAIT_MS = 15_000;
const SCHEMATIC_BACKGROUND = "#ffffff";

/** What a kind that is drawn shows (not "auto" or "image": resolve() picks one of these). */
type Drawn = Exclude<ThumbnailKind, "auto" | "image">;
type Part = "board" | "schematic";

const BOARD_KINDS = new Set<Drawn>(["iso-front", "iso-back", "pcb-top", "pcb-bottom"]);
const partOf = (k: Drawn): Part => (BOARD_KINDS.has(k) ? "board" : "schematic");

/** A thumbnail being drawn (asked for again soon), or one that couldn't be (asked for again RETRY_MS later). */
export type ThumbnailPending = "drawing" | "failed";

/** A thumbnail as served: PNG (drawn) or the uploaded image's type. */
export interface ThumbnailImage {
  data: Uint8Array;
  type: string;
  /** Its SHA-256 (the ETag). */
  sha256: string;
}

/** A box, mm. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The symbol of @a symbols (the schematic's SCH_SYMBOL rows) on the root sheet @a rootFile with the most pins: power
 *  symbols left out; ties go to the bigger, then to the first reference. Null: none with pins. */
export function mainPart(symbols: ItemRow[], rootFile: string): ItemRow | null {
  const onRoot = symbols.filter((s) => s.parent === rootFile && !s.power && s.bbox && (s.pins ?? 0) > 0);
  const area = (s: ItemRow) => s.bbox![2] * s.bbox![3];
  onRoot.sort((a, b) => b.pins! - a.pins! || area(b) - area(a) || (a.ref ?? "").localeCompare(b.ref ?? "", "en", { numeric: true }));
  return onRoot[0] ?? null;
}

const VIEWBOX = /\bviewBox\s*=\s*"([^"]*)"/;

/** The viewBox of KiCad's SVG plot (its units are mm), or null. */
export function viewBoxOf(svg: string): Box | null {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0];
  const v = root && VIEWBOX.exec(root)?.[1].trim().split(/[\s,]+/).map(Number);
  return v && v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0 ? { x: v[0], y: v[1], w: v[2], h: v[3] } : null;
}

/** @a box grown by @a margin (mm) on each side, then to the thumbnail's aspect around its centre. */
export function frameBox(box: Box, margin: number): Box {
  const aspect = THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT;
  let w = box.w + 2 * margin;
  let h = box.h + 2 * margin;
  if (w / h > aspect) h = w / aspect;
  else w = h * aspect;
  return { x: box.x + box.w / 2 - w / 2, y: box.y + box.h / 2 - h / 2, w, h };
}

/** @a svg showing just @a frame (mm, the thumbnail's aspect) at the thumbnail's size in pixels. */
export function framedSvg(svg: string, frame: Box): string {
  const root = /<svg\b[^>]*>/.exec(svg);
  if (!root) throw new Error("not an SVG");
  const n = (v: number) => Number(v.toFixed(4));
  const tag = root[0]
    .replace(/\s(width|height|viewBox|preserveAspectRatio)\s*=\s*"[^"]*"/g, "")
    .replace(/^<svg\b/, `<svg width="${THUMBNAIL_WIDTH}" height="${THUMBNAIL_HEIGHT}" viewBox="${n(frame.x)} ${n(frame.y)} ${n(frame.w)} ${n(frame.h)}" preserveAspectRatio="xMidYMid meet"`);
  return svg.slice(0, root.index) + tag + svg.slice(root.index + root[0].length);
}

/** The project's main part's box on the sheet (nm → mm), with room around it: a quarter of its size, at least 8 mm. */
export function partFrame(part: ItemRow): Box {
  const [x, y, w, h] = part.bbox!.map((v) => v / 1e6);
  return frameBox({ x, y, w, h }, Math.max(8, Math.max(w, h) / 4));
}

/** What an uploaded image's bytes are (PNG, JPEG, WebP), or null. */
export function imageTypeOf(data: Uint8Array): (typeof THUMBNAIL_IMAGE_TYPES)[number] | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, j) => data[i + j] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

class RetryLater extends Error {}

export class Thumbnails {
  private readonly db: MetaDb;
  private readonly blobs: BlobStore;
  private readonly projects: ProjectStore;
  private readonly source: ProjectGitSource;
  private readonly jobs: JobRunner;
  private readonly renderer: BoardRenderer | null;
  private readonly repoFile: (project: string, path: string) => Promise<Uint8Array | null>;
  private readonly quietMs: number;
  private readonly maxWaitMs: number;
  private readonly requestWaitMs: number;
  private readonly log: (line: string) => void;
  /** Projects changed since they were drawn: which parts, the first and last change. */
  private readonly dirty = new Map<string, { parts: Set<Part>; first: number; last: number }>();
  /** Drawings asked for or under way, by "<project> <kind>". */
  private readonly inflight = new Map<string, Promise<ThumbnailRow | null>>();
  /** Drawings that failed, when, by "<project> <kind>": not tried again on request until RETRY_MS later. */
  private readonly failed = new Map<string, number>();
  /** The last drawing, so they go one at a time. */
  private tail: Promise<unknown> = Promise.resolve();
  /** A board's project (null: a board alone), found when it first changes. */
  private readonly boardProject = new Map<string, string | null>();
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(opts: {
    db: MetaDb;
    blobs: BlobStore;
    projects: ProjectStore;
    source: ProjectGitSource;
    jobs: JobRunner;
    /** The 3D views (none: the PCB's top instead). */
    renderer: BoardRenderer | null;
    /** A file of the project's repository outside its KiCad files (its own 3D models), as git has it; null: none. */
    repoFile?: (project: string, path: string) => Promise<Uint8Array | null>;
    quietMs?: number;
    maxWaitMs?: number;
    requestWaitMs?: number;
    log?: (line: string) => void;
  }) {
    this.db = opts.db;
    this.blobs = opts.blobs;
    this.projects = opts.projects;
    this.source = opts.source;
    this.jobs = opts.jobs;
    this.renderer = opts.renderer;
    this.repoFile = opts.repoFile ?? (async () => null);
    this.quietMs = opts.quietMs ?? QUIET_MS;
    this.maxWaitMs = opts.maxWaitMs ?? MAX_WAIT_MS;
    this.requestWaitMs = opts.requestWaitMs ?? REQUEST_WAIT_MS;
    this.log = opts.log ?? console.log;
  }

  // ---- The project's choice

  settings(project: string): ThumbnailSettings {
    const c = this.db.thumbnailChoice(project);
    return { kind: c && isThumbnailKind(c.kind) ? c.kind : "auto", image: !!c?.imageSha256, board: this.projects.meta(project).board !== null };
  }

  /** Set the project's choice (an "image" needs one uploaded). */
  choose(project: string, kind: ThumbnailKind, by: string | null) {
    const c = this.db.thumbnailChoice(project);
    if (kind === "image" && !c?.imageSha256) throw Object.assign(new Error("upload an image first"), { status: 400 });
    this.db.setThumbnailChoice({ projectId: project, kind, imageSha256: c?.imageSha256 ?? null, imageType: c?.imageType ?? null, at: Date.now(), by });
    return this.settings(project);
  }

  /** Upload the project's own image (PNG, JPEG, or WebP; THUMBNAIL_IMAGE_MAX_BYTES at most) and show it. */
  async upload(project: string, data: Uint8Array, by: string | null) {
    if (data.length > THUMBNAIL_IMAGE_MAX_BYTES) throw Object.assign(new Error(`the image must be ${THUMBNAIL_IMAGE_MAX_BYTES / 1e6} MB or smaller`), { status: 413 });
    const type = imageTypeOf(data);
    if (!type) throw Object.assign(new Error("the image must be a PNG, JPEG, or WebP file"), { status: 415 });
    const sha = sha256(data);
    const old = this.db.thumbnailChoice(project);
    await this.blobs.put(this.uploadKey(project, sha), data);
    this.db.setThumbnailChoice({ projectId: project, kind: "image", imageSha256: sha, imageType: type, at: Date.now(), by });
    if (old?.imageSha256 && old.imageSha256 !== sha) await this.blobs.delete(this.uploadKey(project, old.imageSha256));
    return this.settings(project);
  }

  /** Remove the project's own image (showing it: back to "auto"). */
  async removeImage(project: string, by: string | null) {
    const c = this.db.thumbnailChoice(project);
    if (!c?.imageSha256) return this.settings(project);
    this.db.setThumbnailChoice({ projectId: project, kind: c.kind === "image" ? "auto" : c.kind, imageSha256: null, imageType: null, at: Date.now(), by });
    await this.blobs.delete(this.uploadKey(project, c.imageSha256));
    return this.settings(project);
  }

  private uploadKey = (project: string, sha: string) => `projects/${project}/thumbnails/upload-${sha}`;
  private drawnKey = (project: string, sha: string) => `projects/${project}/thumbnails/${sha}.png`;

  // ---- Serving

  /**
   * The thumbnail of @a project: @a kind (the viewer's own), else the project's choice. The one drawn last, even if
   * the project changed since (it is drawn again soon); none yet: drawn now, waited for a while, else "drawing";
   * "failed": it couldn't be drawn (tried again on request RETRY_MS later, or when the project changes).
   */
  async image(project: string, kind?: ThumbnailKind): Promise<ThumbnailImage | ThumbnailPending> {
    const c = this.db.thumbnailChoice(project);
    const want: ThumbnailKind = kind ?? (c && isThumbnailKind(c.kind) ? c.kind : "auto");
    if (want === "image" && c?.imageSha256 && c.imageType) {
      const data = await this.blobs.get(this.uploadKey(project, c.imageSha256));
      if (data) return { data, type: c.imageType, sha256: c.imageSha256 };
    }
    const asked = want === "image" ? "auto" : want;
    let row: ThumbnailRow | null = this.db.thumbnail(project, asked) ?? null;
    if (row && row.version !== THUMBNAIL_VERSION) void this.draw(project, asked).catch(() => undefined);
    else if (!row) {
      const key = `${project} ${asked}`;
      const at = this.failed.get(key);
      if (at !== undefined && Date.now() - at < RETRY_MS) return "failed";
      const drawing = this.draw(project, asked).then(
        (r) => r ?? ("failed" as const),
        () => "failed" as const,
      );
      const got = await Promise.race([drawing, new Promise<"drawing">((r) => setTimeout(() => r("drawing"), this.requestWaitMs).unref())]);
      if (typeof got === "string") return got;
      row = got;
    }
    const data = await this.blobs.get(this.drawnKey(project, row.sha256));
    if (!data) throw new Error(`thumbnail ${project} ${asked}: its drawing ${row.sha256} is missing from the blob store`);
    return { data, type: "image/png", sha256: row.sha256 };
  }

  // ---- Changes

  /** Document @a doc changed (DocHost.onChange): its project's thumbnails of that part are drawn again later. */
  changed(doc: string) {
    let project: string | null;
    let part: Part;
    if (doc.startsWith(SCH_DOC_PREFIX)) {
      project = doc.slice(SCH_DOC_PREFIX.length);
      part = "schematic";
    } else if (doc.startsWith(LIB_DOC_PREFIX)) {
      // (A schematic draws its own copies of its symbols)
      return;
    } else {
      project = this.projectOfBoard(doc);
      part = "board";
    }
    if (!project || !this.projects.has(project)) return;
    // (A drawing that failed is tried again at the next request)
    for (const key of this.failed.keys()) if (key.startsWith(`${project} `)) this.failed.delete(key);
    // (Nothing drawn yet: nothing to draw again; the first request draws it)
    if (!this.db.thumbnails(project).length) return;
    const now = Date.now();
    const d = this.dirty.get(project) ?? { parts: new Set<Part>(), first: now, last: now };
    d.parts.add(part);
    d.last = now;
    this.dirty.set(project, d);
    this.wake();
  }

  private projectOfBoard(board: string): string | null {
    if (!this.boardProject.has(board)) {
      for (const p of this.projects.list()) if (p.board) this.boardProject.set(p.board, p.id);
      if (!this.boardProject.has(board)) this.boardProject.set(board, null);
    }
    return this.boardProject.get(board)!;
  }

  /** Set the timer for the next project due. */
  private wake() {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    let next = Infinity;
    for (const d of this.dirty.values()) next = Math.min(next, Math.min(d.last + this.quietMs, d.first + this.maxWaitMs));
    if (next === Infinity) return;
    this.timer = setTimeout(() => this.due(), Math.max(0, next - Date.now()));
    this.timer.unref();
  }

  private due() {
    const now = Date.now();
    for (const [project, d] of this.dirty) {
      if (now < Math.min(d.last + this.quietMs, d.first + this.maxWaitMs)) continue;
      this.dirty.delete(project);
      if (!this.projects.has(project)) continue;
      const board = this.projects.meta(project).board !== null;
      for (const row of this.db.thumbnails(project)) {
        // (Drawn as something else, the project may have what it lacked: a PCB, or symbols on its root sheet)
        const shows = row.shows as Drawn;
        if (d.parts.has(partOf(shows)) || this.resolve(row.kind as ThumbnailKind, board) !== shows)
          void this.draw(project, row.kind as ThumbnailKind).catch(() => undefined);
      }
    }
    this.wake();
  }

  /** What @a kind is drawn as for a project with (@a board) or without a PCB, before any fallback while drawing. */
  private resolve(kind: ThumbnailKind, board: boolean): Drawn {
    if (kind === "auto" || kind === "image") return board ? (this.renderer ? "iso-front" : "pcb-top") : "schematic-part";
    if (!board && BOARD_KINDS.has(kind)) return this.resolve("auto", false);
    if (!this.renderer && kind === "iso-front") return "pcb-top";
    if (!this.renderer && kind === "iso-back") return "pcb-bottom";
    return kind;
  }

  // ---- Drawing

  /** Draw @a kind of @a project (queued after the drawing under way; the same one asked again waits for it). */
  draw(project: string, kind: ThumbnailKind): Promise<ThumbnailRow | null> {
    const key = `${project} ${kind}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.tail.then(() => this.drawNow(project, kind));
    this.tail = p.catch(() => undefined);
    this.inflight.set(key, p);
    void p
      .then(
        (row) => (row ? this.failed.delete(key) : this.failed.set(key, Date.now())),
        () => this.failed.set(key, Date.now()),
      )
      .finally(() => this.inflight.delete(key));
    return p;
  }

  private async drawNow(project: string, kind: ThumbnailKind): Promise<ThumbnailRow | null> {
    if (this.closed || !this.projects.has(project)) return null;
    const t0 = performance.now();
    const meta = this.projects.meta(project);
    const snap = await this.source.snapshot(project);
    let shows = this.resolve(kind, snap.state.board !== null);
    let png: Uint8Array | null = null;
    const tried: string[] = [];
    while (!png) {
      try {
        png = await this.drawKind(project, shows, snap);
      } catch (e) {
        if (e instanceof RetryLater) {
          this.log(`thumbnail ${project} ${kind}: ${e.message}; trying again in ${RETRY_MS / 60_000} min`);
          setTimeout(() => this.changed(`${SCH_DOC_PREFIX}${project}`), RETRY_MS).unref();
          return null;
        }
        tried.push(`${shows}: ${(e as Error).message}`);
        // The 3D view failed: the PCB's side instead; the main part: the whole sheet
        const instead: Partial<Record<Drawn, Drawn>> = { "iso-front": "pcb-top", "iso-back": "pcb-bottom", "schematic-part": "schematic-sheet" };
        const next = instead[shows];
        if (!next) {
          this.log(`thumbnail ${project} ${kind}: couldn't draw (${tried.join("; ")})`);
          throw new Error(tried.join("; "));
        }
        shows = next;
      }
    }
    const sha = sha256(png);
    const old = this.db.thumbnail(project, kind);
    await this.blobs.put(this.drawnKey(project, sha), png);
    const row: ThumbnailRow = { projectId: project, kind, shows, version: THUMBNAIL_VERSION, sha256: sha, schematic: snap.state.schematic, board: snap.state.board, at: Date.now() };
    this.db.setThumbnail(row);
    if (old && old.sha256 !== sha && !this.db.thumbnails(project).some((r) => r.sha256 === old.sha256)) await this.blobs.delete(this.drawnKey(project, old.sha256));
    this.log(
      `thumbnail ${project} (${meta.name}) ${kind}${shows !== kind ? ` as ${shows}` : ""} at ${JSON.stringify({ schematic: snap.state.schematic, board: snap.state.board })}` +
        `${tried.length ? ` (${tried.join("; ")})` : ""}: ${png.length} bytes in ${(performance.now() - t0).toFixed(0)} ms`,
    );
    return row;
  }

  private async drawKind(project: string, shows: Drawn, snap: Awaited<ReturnType<ProjectGitSource["snapshot"]>>): Promise<Uint8Array> {
    const meta = this.projects.meta(project);
    const { tree } = snap;
    const pcb = tree.get(`${meta.name}.kicad_pcb`);
    const pro = tree.get(`${meta.name}.kicad_pro`) ?? null;
    const failed = (r: { error?: string; report: { severity: string; text: string }[] }) =>
      new Error(r.error ?? (r.report.filter((l) => l.severity === "error").map((l) => l.text.trim()).join(" ") || "no file"));

    if (shows === "iso-front" || shows === "iso-back") {
      if (!pcb || !this.renderer) throw new Error("no PCB");
      const view = ISO_VIEWS[shows === "iso-front" ? RENDER_FILES.isoFront : RENDER_FILES.isoBack];
      const prepared = await this.renderer.prepare({ pcb, pro, stem: meta.name }, async (path) => tree.get(path) ?? (await this.repoFile(project, path)), {
        [shows]: { ...view, width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT },
      });
      const r = await prepared.draw();
      if (r.retry) throw new RetryLater("the 3D model library couldn't be reached");
      const png = r.images.get(shows);
      if (!png) throw new Error(r.failed.get(shows) ?? "no image");
      return png;
    }

    if (shows === "pcb-top" || shows === "pcb-bottom") {
      if (!pcb) throw new Error("no PCB");
      const r = await this.jobs.pcbExport({ pcb, pro, stem: meta.name, command: "svg", options: shows === "pcb-top" ? SIDE_PLOTS.front : SIDE_PLOTS.back });
      if (!r.ok || !r.files.length) throw failed(r);
      const svg = Buffer.from(r.files[0].data, "base64").toString("utf8");
      const box = viewBoxOf(svg);
      if (!box) throw new Error("the PCB's SVG has no viewBox");
      return svgToPng(framedSvg(svg, frameBox(box, Math.max(box.w, box.h) * 0.06)), THUMBNAIL_WIDTH, BOARD_BACKGROUND);
    }

    // The schematic's root sheet, around its main part or whole
    let frame: Box | null = null;
    if (shows === "schematic-part") {
      const part = mainPart(snap.symbols, posix.normalize(meta.root));
      if (!part) throw new Error("no symbol with pins on the root sheet");
      frame = partFrame(part);
    }
    const files: Record<string, Uint8Array> = {};
    for (const [p, d] of tree) if (kindOf(p) === "schematic" || p === `${meta.name}.kicad_pro`) files[p] = d;
    const r = await this.jobs.schExport({ files, root: meta.root, exportKind: "plot", options: { format: "svg", pages: "1" } });
    const page = r.ok ? r.files?.[0] : undefined;
    if (!page) throw failed(r);
    const svg = Buffer.from(page.data, "base64").toString("utf8");
    const sheet = viewBoxOf(svg);
    if (!sheet) throw new Error("the schematic's SVG has no viewBox");
    return svgToPng(framedSvg(svg, frame ?? frameBox(sheet, 0)), THUMBNAIL_WIDTH, SCHEMATIC_BACKGROUND);
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
