// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Converting another tool's design, or an older KiCad's, with the importer module (kicad-web-import.mjs): what the list
// page's worker (convert.worker.ts) and the server's (server/src/convert-worker.ts) share, and which
// files are another tool's.

/** An image as Import Graphics will trace it (GraphicsPreview()): a byte a pixel, 0 where it does. */
export interface GraphicsPreview {
  width: number;
  height: number;
  level: Uint8Array;
}

/** The Embind surface of kicad-web-import.mjs (core-harness/src/import_embind.cpp). */
export interface ImporterModule {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: string | Uint8Array): void };
  setEnv(name: string, value: string): void;
  init(): number;
  /** One of the design's files, by its path in the design's folder. */
  addFile(path: string, data: Uint8Array): void;
  /** The files added, as a KiCad project (core-harness/src/import_project.h). @a options: JSON `{choice?}`. */
  importProject(options: string): string;
  /** pcbnew's Import Graphics (core-harness/src/import_graphics.h): what its dialog reads of a DXF, SVG, or image file. */
  graphicsInfo(name: string, data: Uint8Array, settings: string): string;
  /** The image graphicsInfo() read last, as it will be traced. */
  graphicsPreview(settings: string): GraphicsPreview;
  /** Import Graphics' items, as pcbnew's clipboard text. */
  importGraphics(name: string, data: Uint8Array, settings: string): string;
}

/** The schematic or the board of a conversion. */
export interface ImportHalf {
  ok: boolean;
  /** Why it could not be converted. */
  error?: string;
  /** kicad-cli's import report: what was read and what KiCad warned about. */
  report: {
    source_format: string;
    statistics: Partial<Record<"footprints" | "tracks" | "vias" | "zones" | "symbols" | "sheets", number>>;
    warnings: string[];
    errors: string[];
  } | null;
}

/** One of several designs among the files, to convert on its own. */
export interface ImportChoice {
  id: string;
  name: string;
  files: string[];
  schematic: boolean;
  board: boolean;
}

export interface ImportReply {
  /** A schematic or a board was converted (the other may have failed: its `ok`). */
  ok: boolean;
  error?: string;
  name: string;
  /** The files the design came from, and the schematics and boards among the others. */
  sources: string[];
  unused: string[];
  /** Null: the design has none. */
  schematic: ImportHalf | null;
  board: ImportHalf | null;
  /** The files hold several designs, and none was chosen: nothing was converted. */
  choices?: ImportChoice[];
  /** What didn't come along, besides what the halves' reports say (a file the project names and nobody gave). */
  notes: string[];
  messages: { severity: string; text: string }[];
  files: { name: string; data: string }[];
}

/** What the person converting is told of it: the reply without its files. */
export type ImportSummary = Pick<ImportReply, "name" | "sources" | "unused" | "schematic" | "board" | "notes">;

export interface SourceFile {
  /** Its path in the design's folder ("" folders for a file chosen alone). */
  path: string;
  data: Uint8Array;
}

/** What KiCad's importers read (their file dialogs' lists: boards, schematics, and projects), lower case. A `.zip` is
 *  not among them: what it holds says whose it is (isOtherToolDesign on its names). */
export const OTHER_TOOL_EXTENSIONS = [
  // boards, and files that hold both
  ".pcbdoc", ".cspcbdoc", ".cmpcbdoc", ".swpcbdoc", ".brd", ".mdd", ".pcb", ".asc", ".cpa", ".dip",
  ".json", ".epro", ".epro2", ".txt", ".fab", ".lay6", ".lay", ".t3001",
  // schematics
  ".schdoc", ".sch", ".csa", ".dch", ".dsn",
  // projects
  ".prjpcb", ".prj",
] as const;

/** Files that aren't a design, but that one uses: libraries, sheet templates, gEDA's symbols, pictures. */
export const COMPANION_EXTENSIONS = [".schlib", ".pcblib", ".intlib", ".schdot", ".sym", ".fp", ".bmp", ".png", ".jpg", ".jpeg", ".gif"] as const;
/** gEDA's settings. */
const COMPANION_NAMES = /(^|\/)(gafrc|gschemrc|lepton\.conf)$/i;

/** Whether @a paths hold a KiCad project from before KiCad 6 (`.pro`, `.sch`): the converter brings those up to date.
 *  Its board alone may be a `.kicad_pcb` as today's are. */
export function isOlderKicadDesign(paths: string[]) {
  const names = new Set(paths.map((p) => p.toLowerCase()));
  if (paths.some((p) => /\.kicad_sch$/i.test(p))) return false;
  return [...names].some((p) => {
    const has = (...ends: string[]) => ends.some((end) => names.has(p.replace(/\.[^./]+$/, "") + end));
    if (p.endsWith(".pro")) return has(".sch", ".kicad_pcb", ".brd");
    return p.endsWith(".sch") && has(".kicad_pcb", ".kicad_pro", "-cache.lib", ".cache.lib");
  });
}

/** Files that such a project has besides: its settings, libraries, drawing sheets, and 3D models. */
export const OLDER_KICAD_EXTENSIONS = [
  ".pro", ".lib", ".dcm", ".mod", ".kicad_pro", ".kicad_pcb", ".kicad_mod", ".kicad_sym", ".kicad_wks", ".kicad_dru",
  ".wrl", ".wrz", ".x3d", ".stp", ".step", ".stpz", ".stepz", ".stp.gz", ".step.gz", ".igs", ".iges",
] as const;
const LIBRARY_TABLE = /(^|\/)(sym|fp)-lib-table$/i;

const endsIn = (path: string, extensions: readonly string[]) => extensions.some((x) => path.toLowerCase().endsWith(x));

/** Whether @a paths (chosen files, a folder's, or a zip's) may be another tool's design: KiCad's own files go first. */
export function isOtherToolDesign(paths: string[]) {
  if (paths.some((p) => /\.kicad_(pro|sch|pcb)$/i.test(p))) return false;
  return paths.some((p) => endsIn(p, OTHER_TOOL_EXTENSIONS));
}

/** Whether the converter has a use for the file at @a path (the rest of a dropped folder stays where it is). @a older:
 *  of an older KiCad project. */
export const usedInConversion = (path: string, older = false) =>
  /\.zip$/i.test(path) ||
  (older && (endsIn(path, OLDER_KICAD_EXTENSIONS) || LIBRARY_TABLE.test(path))) ||
  endsIn(path, COMPANION_EXTENSIONS) ||
  COMPANION_NAMES.test(path) ||
  endsIn(path, OTHER_TOOL_EXTENSIONS);

/** The importer module's settings and fonts, then its start: what every use of it does first. @a fonts: the files
 *  (the server), or their index, the module fetching a file when a text uses it (a page: fonts.ts). */
export function startImporter(
  importer: ImporterModule,
  fonts: { name: string; data: Uint8Array }[] | { index: string },
  threads: number,
) {
  const cfg = "/home/web_user/.config/kicad";
  for (const dir of [cfg, `${cfg}/10.99`]) {
    importer.FS.mkdirTree(dir);
    importer.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads}\n`);
    importer.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
    importer.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
  }
  if ("index" in fonts) {
    // as fonts.ts's installFontIndex (this file is the server's too, so it imports nothing)
    importer.FS.mkdirTree("/fonts");
    importer.FS.writeFile("/fonts/index.tsv", fonts.index);
    importer.setEnv("KICAD_WEB_FONT_INDEX", "/fonts/index.tsv");
  } else if (fonts.length) {
    importer.FS.mkdirTree("/fonts");
    for (const f of fonts) importer.FS.writeFile(`/fonts/${f.name}`, f.data);
    importer.setEnv("KICAD_WEB_FONT_DIRS", "/fonts");
  }
  importer.init();
}

/** Run one conversion in a fresh module. @a fonts: the pinned font set (texts are measured with them):
 *  its files (the server), or its index, the module fetching a file when a text uses it (a page: fonts.ts).
 *  @a choice: which of several designs (ImportReply.choices). */
export function convertWith(
  importer: ImporterModule,
  input: {
    files: SourceFile[];
    choice?: string;
    fonts: { name: string; data: Uint8Array }[] | { index: string };
    threads: number;
  },
): ImportReply {
  startImporter(importer, input.fonts, input.threads);
  for (const f of input.files) importer.addFile(f.path, f.data);
  return withoutModulePaths(JSON.parse(importer.importProject(JSON.stringify({ choice: input.choice }))) as ImportReply);
}

/** KiCad's messages name the files by their places in the module's memory; leave their names. */
function withoutModulePaths(reply: ImportReply): ImportReply {
  const name = (t: string) => t.replace(/\/import\/(?:in|out)\//g, "").trim();
  for (const m of reply.messages) m.text = name(m.text);
  reply.notes = reply.notes.map(name);
  if (reply.error) reply.error = name(reply.error);
  for (const half of [reply.schematic, reply.board]) {
    if (half?.error) half.error = name(half.error);
    if (!half?.report) continue;
    half.report.warnings = half.report.warnings.map(name);
    half.report.errors = half.report.errors.map(name);
  }
  return reply;
}

export const summaryOf = ({ name, sources, unused, schematic, board, notes }: ImportReply): ImportSummary => ({
  name,
  sources,
  unused,
  schematic,
  board,
  notes,
});

/** The converted design as an upload takes it: a whole project when its schematic came along, else the board with its
 *  project file and design rules. */
export function convertedDesign(
  reply: ImportReply,
): { kind: "project"; files: { path: string; file: File }[] } | { kind: "board"; pcb: File; pro: File | null; dru: File | null } {
  const files = reply.files.map((f) => ({
    path: f.name,
    file: new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name.slice(f.name.lastIndexOf("/") + 1)),
  }));
  if (reply.schematic?.ok) return { kind: "project", files };
  const own = (ext: string) => files.find((f) => f.path.toLowerCase().endsWith(ext) && !f.path.includes("/"))?.file ?? null;
  const pcb = own(".kicad_pcb");
  if (!pcb) throw new Error("The converter made no board file.");
  return { kind: "board", pcb, pro: own(".kicad_pro"), dru: own(".kicad_dru") };
}

/** What KiCad said about a failed import, for the person converting. */
export function importFailure(reply: ImportReply): string {
  const said = [reply.schematic, reply.board].flatMap((half) => (half && !half.ok ? [half.error || half.report?.errors.join(" ")] : []));
  if (reply.error) said.unshift(reply.error);
  return [...new Set(said.filter(Boolean))].join(" ") || "KiCad gave no reason. Check the original file, or export it again.";
}
