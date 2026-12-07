// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files SharedCopper itself writes into a project's git repository (B3d, plans/repo-model.md
// "Renders and README"): pictures of the PCB and the schematic in .sharedcopper/renders/, with an
// index of what they show, and a section of the root README.md that embeds them.
//
// README.md convention:
//  - no README.md: SharedCopper writes one (a title and its section);
//  - a README.md with both markers (MARK_START ... MARK_END, in that order): only what is between them
//    is SharedCopper's, replaced when it changes; everything else is the user's and kept as it is;
//  - a README.md without them: the user's alone, never touched (the renders are still kept up to date,
//    to embed by hand). Adding the two markers (an empty pair is enough) brings the section back.
//
// Everything here is a pure function of its inputs, so the same state makes the same bytes (the same
// commits).

import { createHash } from "node:crypto";

/** Where the renders live, and the index that says what they show. */
export const RENDER_DIR = ".sharedcopper/renders";
export const RENDER_INDEX = `${RENDER_DIR}/index.json`;
export const README = "README.md";
/** Bump to redraw every project's renders on its next sync (new views or options). */
export const RENDER_VERSION = 2;
export const MARK_START = "<!-- sharedcopper:start -->";
export const MARK_END = "<!-- sharedcopper:end -->";

/** The renders' file names in RENDER_DIR. */
export const RENDER_FILES = {
  front: "pcb-front.svg",
  back: "pcb-back.svg",
  /** 3D views from above the front and the back (KiCad's raytracer, with the footprints' 3D models). */
  isoFront: "pcb-iso-front.png",
  isoBack: "pcb-iso-back.png",
  schematic: "schematic.svg",
} as const;

/**
 * The board's 3D model files (plans/pcb-3d-export-b3d3.md) are outside master: on this ref, a commit with no parent
 * (the files and MODEL_INDEX), replaced when the board changes. Clones and fetches of branches and tags don't take
 * it; hosts show its files by commit (GitHub draws an STL in 3D), and README.md links them there.
 */
export const MODEL_REF = "refs/sharedcopper/model";
export const MODEL_INDEX = "index.json";
/** The model's file names on MODEL_REF. */
export const MODEL_FILES = {
  /** For mechanical CAD (enclosures): the board and its parts' bodies. */
  step: "pcb.step",
  /** For viewing (hosts draw it in 3D): with the copper, silkscreen and solder mask. */
  stl: "pcb.stl",
} as const;
/** The largest model file the ref takes: GitHub refuses a push with a file over 100 MB. */
export const MODEL_MAX_BYTES = 100 * 1000 * 1000;

/** The model snapshot the renders' README links (RenderIndex.model). */
export interface ModelSnapshot {
  /** Its commit, on MODEL_REF. */
  commit: string;
  /** What it was made from (models.ts PreparedModel.inputs): a later state with the same inputs keeps it. */
  inputs?: string;
  /** File name -> size in bytes. */
  files: Record<string, number>;
}

/** A path SharedCopper generates (the renders and their index); README.md is shared with the user. */
export const isGenerated = (path: string) => path === ".sharedcopper" || path.startsWith(".sharedcopper/");

export interface BoardSummary {
  copperLayers: number | null;
  /** Of the board outline's bounding box, mm (null: no outline). */
  widthMm: number | null;
  heightMm: number | null;
  thicknessMm: number | null;
  footprints: { front: number; back: number; total: number } | null;
}

/** The 3D views' models: how many the board shows, and the ones the views go without (and why). */
export interface ModelsSummary {
  total: number;
  missing: { reference: string; model: string; reason: string }[];
}

export interface RenderSummary {
  board: BoardSummary | null;
  /** Absent when the board has no 3D views. */
  models?: ModelsSummary;
  /** Schematic sheet files. */
  sheets: number;
}

/** .sharedcopper/renders/index.json: which state the renders show, and each one's git blob id (so a
 *  render changed or removed by hand is drawn again). */
export interface RenderIndex {
  version: number;
  schematic: number;
  board: number | null;
  summary: RenderSummary;
  /** File name in RENDER_DIR -> git blob id. */
  files: Record<string, string>;
  /** Why a render is missing (the README says so). */
  errors?: string[];
  /** A render is missing for a reason that may pass (a library that couldn't be reached): draw them again on the
   *  next sync, though the state is the same. */
  retry?: boolean;
  /** What a group of renders was drawn from, as a hash (git-source.ts: "3d", the 3D views): a later state whose
   *  group hashes the same keeps those files instead of drawing them again. */
  inputs?: Record<string, string>;
  /** The board's 3D model on MODEL_REF; null: none (no board, none made on this server, or every export failed).
   *  An index without it is from before the model: drawn again. */
  model?: ModelSnapshot | null;
  /** Why a 3D model file is missing, as the README says it ("Couldn't export the STEP file: ..."). */
  modelErrors?: string[];
}

/** "the STEP file", "the STL file" */
export const modelFileName = (name: string) => `the ${name.slice(name.lastIndexOf(".") + 1).toUpperCase()} file`;

/** git's id of a blob with these bytes. */
export function gitBlobSha(bytes: Uint8Array) {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** The index's JSON, or null when it is missing or not one of ours. */
export function parseIndex(text: string | null): RenderIndex | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as RenderIndex;
    if (typeof v !== "object" || v === null || typeof v.version !== "number" || typeof v.schematic !== "number" || typeof v.files !== "object" || !v.summary) return null;
    return v;
  } catch {
    return null;
  }
}

export const formatIndex = (index: RenderIndex) => `${JSON.stringify(index, null, 2)}\n`;

/** What the README section shows besides the renders. */
export interface ReadmeInfo {
  /** The project's title, for a new README's heading. */
  title: string;
  /** The project's page on SharedCopper (null: the server has no PUBLIC_URL). */
  url: string | null;
  index: RenderIndex;
}

/** "50", "50.5", "1.6": at most two decimals, no trailing zeros. */
const mm = (v: number) => String(Math.round(v * 100) / 100);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "1.7 MB", "0.2 MB" */
const megabytes = (bytes: number) => `${Math.max(0.1, Math.round(bytes / 1e5) / 10)} MB`;

/** The section between the markers (markers included). */
export function managedBlock(info: ReadmeInfo): string {
  const { index } = info;
  const img = (name: string, alt: string) => `<img src="${RENDER_DIR}/${name}" alt="${alt}">`;
  const lines = [MARK_START, "<!-- Managed by SharedCopper. Edits between these markers are overwritten; remove both markers to stop updates. -->", ""];
  if (info.url) lines.push(`[Open in SharedCopper](${info.url})`, "");
  const b = index.summary.board;
  // Front and back side by side, labelled, the 3D views above the flat ones: a table renders the same on GitHub,
  // GitLab and Forgejo
  const cell = (name: string, alt: string) => (index.files[name] ? img(name, alt) : "");
  const rows = [
    [cell(RENDER_FILES.isoFront, "Front 3D view of the PCB"), cell(RENDER_FILES.isoBack, "Back 3D view of the PCB")],
    [cell(RENDER_FILES.front, "Front view of the PCB"), cell(RENDER_FILES.back, "Back view of the PCB")],
  ].filter((r) => r.some(Boolean));
  const columns = [0, 1].filter((c) => rows.some((r) => r[c]));
  if (columns.length) {
    const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
    const head = ["Front", "Back"];
    lines.push("## PCB", "", row(columns.map((c) => head[c])), row(columns.map(() => "---")), ...rows.map((r) => row(columns.map((c) => r[c]))), "");
  }
  // The 3D model's files on MODEL_REF, relative to blob/<branch>/README.md as GitHub and GitLab show it: blob/<commit>/
  // (GitHub and GitLab draw an STL in 3D) and raw/<commit>/ (a download)
  const model = index.model;
  if (model) {
    const links: string[] = [];
    if (model.files[MODEL_FILES.stl] !== undefined) links.push(`[View STL](../${model.commit}/${MODEL_FILES.stl})`);
    if (model.files[MODEL_FILES.step] !== undefined) links.push(`[Download STEP](../../raw/${model.commit}/${MODEL_FILES.step}) (${megabytes(model.files[MODEL_FILES.step])})`);
    if (links.length) lines.push(`3D model: ${links.join(" · ")}`, "");
  }
  const models = index.summary.models;
  const in3d = index.files[RENDER_FILES.isoFront] || index.files[RENDER_FILES.isoBack];
  if (in3d && models?.missing.length)
    lines.push(`The 3D views are missing ${models.missing.length} of ${plural(models.total, "model")} (listed with reasons in [\`${RENDER_INDEX}\`](${RENDER_INDEX})).`, "");
  if (b) {
    const facts: string[] = [];
    if (b.copperLayers !== null) facts.push(plural(b.copperLayers, "copper layer"));
    if (b.widthMm !== null && b.heightMm !== null) facts.push(`${mm(b.widthMm)} × ${mm(b.heightMm)} mm`);
    if (b.thicknessMm !== null) facts.push(`${mm(b.thicknessMm)} mm thick`);
    if (b.footprints) facts.push(`${plural(b.footprints.total, "footprint")} (${b.footprints.front} front, ${b.footprints.back} back)`);
    if (facts.length) lines.push(facts.join(" · "), "");
  }
  const multi = index.summary.sheets > 1;
  if (index.files[RENDER_FILES.schematic]) lines.push("## Schematic", "", img(RENDER_FILES.schematic, multi ? "Root schematic sheet" : "Schematic"), "");
  if (multi) lines.push(`Root sheet shown (${index.summary.sheets} sheets total).`, "");
  for (const e of index.errors ?? []) lines.push(`> Couldn't render ${e}`, "");
  for (const e of index.modelErrors ?? []) lines.push(`> ${e}`, "");
  lines.push(MARK_END);
  return lines.join("\n");
}

/** Where the section is: [start, end) offsets, or null (no section, or the markers are out of order). */
function sectionOf(text: string) {
  const start = text.indexOf(MARK_START);
  if (start < 0) return null;
  const end = text.indexOf(MARK_END, start + MARK_START.length);
  return end < 0 ? null : { start, end: end + MARK_END.length };
}

/** README.md as it should be: a new one when there is none, the section replaced when it has both
 *  markers; null when it has no section (the user's alone). */
export function readmeWith(current: string | null, info: ReadmeInfo): string | null {
  const block = managedBlock(info);
  if (current === null) return `# ${info.title.replace(/\s+/g, " ").trim()}\n\n${block}\n`;
  const at = sectionOf(current);
  if (!at) return null;
  // Keep the file's line endings
  const eol = /\r\n/.test(current) ? "\r\n" : "\n";
  return current.slice(0, at.start) + block.split("\n").join(eol) + current.slice(at.end);
}

/** README.md without SharedCopper's section's contents (the user's part), to compare two versions. */
export function userPart(text: string) {
  const at = sectionOf(text);
  return (at ? text.slice(0, at.start) + MARK_START + MARK_END + text.slice(at.end) : text).replace(/\r\n/g, "\n");
}

/** A KiCad SVG plot without what makes two plots of the same thing differ (the date in its title). */
export function stableSvg(svg: string) {
  return svg.replace(/<title>SVG Image created as [^<]*<\/title>/, "<title>SharedCopper render</title>");
}

/** The PCB's copper layer count from its file's layer table. */
export function copperLayersOf(pcb: string) {
  const layers = /\n\s*\(layers\b([\s\S]*?)\n\s*\)/.exec(pcb)?.[1];
  if (!layers) return null;
  return (layers.match(/\(\s*\d+\s+"[^"]*\.Cu"\s+(signal|power|mixed|jumper)\b/g) ?? []).length || null;
}

/** A length of kicad-cli's board statistics ("50.0000 mm") in mm, or null. */
export function statMm(v: unknown) {
  if (typeof v !== "string") return null;
  const m = /^(-?[\d.]+)\s*(mm|in)?/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "in" ? 25.4 : 1);
  return Number.isFinite(n) ? n : null;
}
