// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files SharedCopper itself writes into a project's git repository (B3d, plans/repo-model.md
// "Renders and README"): pictures of the PCB and the schematic and the board's 3D model, on a branch of their own
// (RENDERS_BRANCH: one commit with no parent, replaced when they change, so no clone carries their history), with
// an index of what they show and a README.md of details; and a section of master's README.md that embeds and links
// them by the branch's name, so it shows the newest without changing (plans/pcb-3d-export-b3d3.md).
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

/** The branch with the renders, the 3D model, their index and README.md. Hidden on SharedCopper's own server (its
 *  clones skip it), pushed to mirrors, where the hosts show its files by its name. */
export const RENDERS_BRANCH = "sharedcopper/renders";
export const RENDERS_REF = `refs/heads/${RENDERS_BRANCH}`;
/** A release tag's renders: `<RELEASES_PREFIX><tag>`, a commit like RENDERS_BRANCH's, kept on SharedCopper's own
 *  server (hidden with the rest of refs/sharedcopper) and never pushed (plans/pcb-3d-export-b3d3.md, Q4). */
export const RELEASES_PREFIX = "refs/sharedcopper/releases/";
/** On RENDERS_BRANCH: what the files show, and the details for people. */
export const RENDER_INDEX = "index.json";
export const README = "README.md";
/** Where B3d-2 kept the renders on master: SharedCopper's next commit removes them. */
export const OLD_RENDER_DIR = ".sharedcopper/renders";
/** Bump to redraw every project's renders on its next sync (new views or options). 4: the board's own 3D models
 *  outside the KiCad project's files (B3d: lib/3d/*.step) are read from the commit (RenderIndex.otherFiles). 5: the pin
 *  map (PIN_MAP_FILES). 6: with the project's own chip modules (chips/). */
export const RENDER_VERSION = 6;
/** The first version whose 3D views and 3D model files are made as now: a redraw keeps them where their inputs are the
 *  same. Bump it with RENDER_VERSION when they change. */
export const RENDER_3D_VERSION = 4;
export const MARK_START = "<!-- sharedcopper:start -->";
export const MARK_END = "<!-- sharedcopper:end -->";

/** The renders' file names on RENDERS_BRANCH. */
export const RENDER_FILES = {
  front: "pcb-front.svg",
  back: "pcb-back.svg",
  /** 3D views from above the front and the back (KiCad's raytracer, with the footprints' 3D models). */
  isoFront: "pcb-iso-front.png",
  isoBack: "pcb-iso-back.png",
  schematic: "schematic.svg",
} as const;

/** The board's 3D model files on RENDERS_BRANCH (plans/pcb-3d-export-b3d3.md). */
export const MODEL_FILES = {
  /** For mechanical CAD (enclosures): the board and its parts' bodies. */
  step: "pcb.step",
  /** For viewing (hosts draw it in 3D): with the copper, silkscreen and solder mask. */
  stl: "pcb.stl",
} as const;
/** The pin map for the firmware on RENDERS_BRANCH (chips/pinmap.ts), if the schematic has a chip it knows. */
export const PIN_MAP_FILES = { header: "pin-map.h", json: "pin-map.json" } as const;
/** The largest file the branch takes: GitHub refuses a push with a file over 100 MB. A larger one goes to
 *  SharedCopper's store (RenderIndex.large). */
export const MAX_FILE_BYTES = 100 * 1000 * 1000;
/** Where a render file too large for git is kept in the server's BlobStore (blobs.ts), by its SHA-256. */
export const largeKey = (project: string, sha256: string) => `projects/${project}/renders/${sha256}`;

/** A path SharedCopper generates on master (B3d-2's renders); README.md is shared with the user. */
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

/** RENDERS_BRANCH's index.json: which state its files show. */
export interface RenderIndex {
  version: number;
  schematic: number;
  board: number | null;
  summary: RenderSummary;
  /** File name -> size in bytes. */
  files: Record<string, number>;
  /** Why a render is missing ("Couldn't render <this>"). */
  errors?: string[];
  /** Why a 3D model file is missing, as README.md says it ("Couldn't export the STEP file: ..."). */
  modelErrors?: string[];
  /** A render is missing for a reason that may pass (a library that couldn't be reached): draw them again on the
   *  next sync, though the state is the same. */
  retry?: boolean;
  /** What a group of files was made from, as a hash (git-source.ts: "3d", the 3D views; "model", the 3D model): a
   *  later state whose group hashes the same keeps those files instead of making them again. */
  inputs?: Record<string, string>;
  /** Files too large for git (over MAX_FILE_BYTES), kept in SharedCopper's store instead: name -> their SHA-256 and
   *  size. */
  large?: Record<string, { sha256: string; size: number }>;
  /** The release tags whose renders SharedCopper keeps (RELEASES_PREFIX) -> their files' names. */
  releases?: Record<string, string[]>;
  /** Model files exported coarser than usual to fit the file limit (git-source.ts STL_SMALLER): name -> how. */
  coarser?: Record<string, CoarserModel>;
  /** The files outside the KiCad project the renders read (B3d: the board's own 3D models) -> their blob in the commit
   *  drawn (null: it had none there), and the folders they list ("chips/": the project's own chip modules) -> their tree. The renders are drawn again when one changes, though the state is the same. */
  otherFiles?: Record<string, string | null>;
}

/** How a model file was made smaller to fit @a limitBytes: its mesh's tolerance (kicad-cli's --mesh-deflection and
 *  --mesh-angle), and whether it still has the copper, silkscreen, and solder mask. */
export interface CoarserModel {
  limitBytes: number;
  deflectionMm: number;
  angleDeg: number;
  detail: boolean;
}

/** "the STEP file", "the STL file" */
export const modelFileName = (name: string) => `the ${name.slice(name.lastIndexOf(".") + 1).toUpperCase()} file`;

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

/** What master's README section depends on (nothing that changes with an edit, so it stays the same). */
export interface ReadmeInfo {
  /** The project's title, for a new README's heading. */
  title: string;
  /** The project's page on SharedCopper (null: the server has no PUBLIC_URL). */
  url: string | null;
  /** The project has a PCB: its pictures and 3D model are shown. */
  board: boolean;
  /** Where SharedCopper serves the project's renders: `<api>/renders/<file>`, `<api>/releases/<tag>/<file>` (null:
   *  the server has no PUBLIC_URL). */
  api?: string | null;
}

/** "50", "50.5", "1.6": at most two decimals, no trailing zeros. */
const mm = (v: number) => String(Math.round(v * 100) / 100);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "1.7 MB", "114 KB", "21 bytes" */
const size = (bytes: number) => (bytes >= 1e6 ? `${Math.round(bytes / 1e5) / 10} MB` : bytes >= 1e3 ? `${Math.round(bytes / 1e3)} KB` : plural(bytes, "byte"));

// Links from master's README.md to RENDERS_BRANCH, relative to blob/<branch>/README.md as GitHub and GitLab show
// it: blob/<RENDERS_BRANCH>/<file> (they draw an STL in 3D; an image embeds from raw/), raw/ (a download), and
// tree/ (the branch's files and README.md). A web URL takes a branch's name, not another ref's.
const onBranch = (name: string) => `../${RENDERS_BRANCH}/${name}`;
const rawOnBranch = (name: string) => `../../raw/${RENDERS_BRANCH}/${name}`;
const BRANCH_PAGE = `../../tree/${RENDERS_BRANCH}`;

/** The section between the markers (markers included): the same text until the project gets or loses its PCB. */
export function managedBlock(info: ReadmeInfo): string {
  const img = (name: string, alt: string) => `<img src="${onBranch(name)}" alt="${alt}">`;
  const lines = [MARK_START, "<!-- Managed by SharedCopper. Edits between these markers are overwritten; remove both markers to stop updates. -->", ""];
  if (info.url) lines.push(`[Open in SharedCopper](${info.url})`, "");
  if (info.board)
    // Front and back side by side, labelled, the 3D views above the flat ones: a table renders the same on GitHub,
    // GitLab and Forgejo
    lines.push(
      "## PCB",
      "",
      "| Front | Back |",
      "| --- | --- |",
      `| ${img(RENDER_FILES.isoFront, "Front 3D view of the PCB")} | ${img(RENDER_FILES.isoBack, "Back 3D view of the PCB")} |`,
      `| ${img(RENDER_FILES.front, "Front 2D plot of the PCB")} | ${img(RENDER_FILES.back, "Back 2D plot of the PCB")} |`,
      "",
      `3D model: [View STL](${onBranch(MODEL_FILES.stl)}) · [Download STEP](${rawOnBranch(MODEL_FILES.step)})`,
      "",
    );
  lines.push("## Schematic", "", img(RENDER_FILES.schematic, "Schematic"), "");
  const branch = `[${RENDERS_BRANCH}](${BRANCH_PAGE}), a branch SharedCopper replaces on each update`;
  lines.push(
    info.board
      ? `These images and 3D models are on ${branch}. Its README lists the PCB's details, any missing 3D models, and any errors.`
      : `This image is on ${branch}. Its README lists any errors.`,
    "",
  );
  lines.push(MARK_END);
  return lines.join("\n");
}

/** What each file on RENDERS_BRANCH is, in the order its README.md lists them. */
const FILE_TEXT: Record<string, (index: RenderIndex) => string> = {
  [RENDER_FILES.isoFront]: () => "3D view of the PCB front",
  [RENDER_FILES.isoBack]: () => "3D view of the PCB back",
  [RENDER_FILES.front]: () => "2D plot of the PCB front",
  [RENDER_FILES.back]: () => "2D plot of the PCB back, viewed from the back",
  [MODEL_FILES.step]: () => "STEP 3D model of the board and parts, for mechanical CAD",
  [MODEL_FILES.stl]: (index) => {
    const c = index.coarser?.[MODEL_FILES.stl];
    const mesh = `${c ? "Coarser STL" : "STL"} 3D mesh of the board and parts`;
    return c?.detail === false ? `${mesh}, without the copper, silkscreen, or solder mask` : `${mesh}, with the copper, silkscreen, and solder mask`;
  },
  [RENDER_FILES.schematic]: ({ summary: { sheets } }) => (sheets > 1 ? `the root schematic sheet, 1 of ${sheets}` : "the schematic"),
  [PIN_MAP_FILES.header]: () => "microcontroller pin map for the firmware, as a C header",
  [PIN_MAP_FILES.json]: () => "the same pin map as JSON",
};

/** A file's line in README.md's list, after its link: what it is and its size (and why, when it was made smaller). */
function fileText(index: RenderIndex, name: string, bytes: number) {
  const c = index.coarser?.[name];
  return `${FILE_TEXT[name]?.(index) ?? "a render"} (${size(bytes)}${c ? `, reduced to fit the ${c.limitBytes / 1e6} MB file limit` : ""})`;
}

/** RENDERS_BRANCH's README.md: what its files show, the board's facts, and what's missing and why. */
export function detailsReadme(info: ReadmeInfo, index: RenderIndex): string {
  const of = `schematic version ${index.schematic}${index.board !== null ? ` and PCB version ${index.board}` : ""}`;
  const lines = [
    `# ${info.title.replace(/\s+/g, " ").trim()}: renders`,
    "",
    `SharedCopper made these files, shown in the project's README, from ${of}. It replaces this branch's only commit whenever the schematic or PCB changes, so commits made here are lost.`,
    "",
  ];
  if (info.url) lines.push(`[Open in SharedCopper](${info.url})`, "");
  const b = index.summary.board;
  if (b) {
    const facts: string[] = [];
    if (b.copperLayers !== null) facts.push(plural(b.copperLayers, "copper layer"));
    if (b.widthMm !== null && b.heightMm !== null) facts.push(`${mm(b.widthMm)} × ${mm(b.heightMm)} mm`);
    if (b.thicknessMm !== null) facts.push(`${mm(b.thicknessMm)} mm thick`);
    if (b.footprints) facts.push(`${plural(b.footprints.total, "footprint")} (${b.footprints.front} front, ${b.footprints.back} back)`);
    if (facts.length) lines.push("## PCB", "", facts.join(" · "), "");
  }
  const order = Object.keys(FILE_TEXT);
  const names = Object.keys(index.files).sort((x, y) => (order.indexOf(x) + 1 || order.length + 1) - (order.indexOf(y) + 1 || order.length + 1) || x.localeCompare(y));
  lines.push("## Files", "");
  for (const name of names) lines.push(`- [${name}](${name}): ${fileText(index, name, index.files[name])}`);
  for (const [name, l] of Object.entries(index.large ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const what = `${fileText(index, name, l.size)}, too large for git`;
    lines.push(info.api ? `- [${name}](${info.api}/renders/${encodeURIComponent(name)}): ${what}, on SharedCopper` : `- ${name}: ${what}; SharedCopper keeps it`);
  }
  lines.push(`- [${RENDER_INDEX}](${RENDER_INDEX}): the versions, files, and errors, as JSON`, "");
  const releases = Object.entries(index.releases ?? {}).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  if (releases.length) {
    lines.push("## Releases", "", "SharedCopper keeps each release's renders and 3D model:", "");
    for (const [tag, files] of releases) {
      const at = (name: string) => `${info.api}/releases/${tag.split("/").map(encodeURIComponent).join("/")}/${encodeURIComponent(name)}`;
      const shown = files.filter((f) => f !== RENDER_INDEX && f !== README);
      lines.push(info.api && shown.length ? `- ${tag}: ${shown.map((f) => `[${f}](${at(f)})`).join(" · ")}` : `- ${tag}`);
    }
    lines.push("");
  }
  const models = index.summary.models;
  if (models?.missing.length) {
    lines.push("## Missing 3D models", "", `${models.missing.length} of ${plural(models.total, "3D model")} ${models.missing.length === 1 ? "is" : "are"} missing from the 3D views and the STEP and STL files:`, "");
    for (const m of models.missing) lines.push(`- ${m.reference}: \`${m.model.replace(/`/g, "'")}\` (${m.reason})`);
    lines.push("");
  }
  const problems = [...(index.errors ?? []).map((e) => `Couldn't render ${e}`), ...(index.modelErrors ?? [])];
  if (problems.length) lines.push("## Errors", "", ...problems.map((p) => `- ${p}`), "");
  return `${lines.join("\n").trimEnd()}\n`;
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
