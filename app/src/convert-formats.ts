// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Converting another tool's board with the importer module (kicad-web-import.mjs): what the list
// page's worker (convert.worker.ts) and the server's (server/src/convert-worker.ts) share, and which
// files are another tool's.

/** The Embind surface of kicad-web-import.mjs (core-harness/src/import_embind.cpp). */
export interface ImporterModule {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: string | Uint8Array): void };
  setEnv(name: string, value: string): void;
  init(): number;
  importBoard(name: string, data: Uint8Array, format: string): string;
}

export interface ImportReply {
  ok: boolean;
  exitCode: number;
  messages: { severity: string; text: string }[];
  /** kicad-cli's import report: what was read and what KiCad warned about. */
  report: {
    source_format: string;
    statistics: Partial<Record<"footprints" | "tracks" | "vias" | "zones", number>>;
    warnings: string[];
    errors: string[];
  } | null;
  error?: string;
  files: { name: string; data: string }[];
}

/** The board extensions KiCad's importers read (their file dialog's lists), lower case. A `.zip` is not
 *  among them: it is a KiCad project's. */
export const OTHER_TOOL_EXTENSIONS = [
  ".pcbdoc", ".cspcbdoc", ".cmpcbdoc", ".swpcbdoc", ".brd", ".mdd", ".pcb", ".asc", ".cpa", ".dip",
  ".json", ".epro", ".epro2", ".txt", ".fab", ".lay6", ".lay", ".t3001",
] as const;

export const isOtherToolBoard = (name: string) => OTHER_TOOL_EXTENSIONS.some((x) => name.toLowerCase().endsWith(x));

/** Run one conversion in a fresh module. @a fonts: the pinned font set (texts are measured with them):
 *  its files (the server), or its index, the module fetching a file when a text uses it (a page: fonts.ts). */
export function convertWith(
  importer: ImporterModule,
  input: {
    name: string;
    data: Uint8Array;
    fonts: { name: string; data: Uint8Array }[] | { index: string };
    threads: number;
  },
): ImportReply {
  const cfg = "/home/web_user/.config/kicad";
  for (const dir of [cfg, `${cfg}/10.99`]) {
    importer.FS.mkdirTree(dir);
    importer.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${input.threads}\n`);
    importer.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
    importer.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
  }
  if ("index" in input.fonts) {
    // as fonts.ts's installFontIndex (this file is the server's too, so it imports nothing)
    importer.FS.mkdirTree("/fonts");
    importer.FS.writeFile("/fonts/index.tsv", input.fonts.index);
    importer.setEnv("KICAD_WEB_FONT_INDEX", "/fonts/index.tsv");
  } else if (input.fonts.length) {
    importer.FS.mkdirTree("/fonts");
    for (const f of input.fonts) importer.FS.writeFile(`/fonts/${f.name}`, f.data);
    importer.setEnv("KICAD_WEB_FONT_DIRS", "/fonts");
  }
  importer.init();
  return withoutModulePaths(JSON.parse(importer.importBoard(input.name, input.data, "auto")) as ImportReply);
}

/** KiCad's messages name the files by their places in the module's memory; leave their names. */
function withoutModulePaths(reply: ImportReply): ImportReply {
  const name = (t: string) => t.replace(/\/import-\d+\/(?:in|out)\//g, "");
  for (const m of reply.messages) m.text = name(m.text);
  if (reply.report) {
    reply.report.warnings = reply.report.warnings.map(name);
    reply.report.errors = reply.report.errors.map(name);
  }
  return reply;
}

/** The converted board's files as an upload takes them: the board, its project file and design rules. */
export function convertedBoard(reply: ImportReply): { pcb: File; pro: File | null; dru: File | null } {
  const file = (ext: string) => {
    const f = reply.files.find((x) => x.name.toLowerCase().endsWith(ext) && !x.name.includes("/"));
    return f ? new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name) : null;
  };
  const pcb = file(".kicad_pcb");
  if (!pcb) throw new Error("the converter made no board");
  return { pcb, pro: file(".kicad_pro"), dru: file(".kicad_dru") };
}

/** What KiCad said about a failed import, for the person converting. */
export function importFailure(reply: ImportReply): string {
  const said = [...(reply.report?.errors ?? []), ...reply.messages.filter((m) => m.severity === "error").map((m) => m.text)];
  if (!said.length) said.push(...reply.messages.map((m) => m.text));
  return said.map((t) => t.trim()).filter(Boolean).join(" ") || reply.error || `exit code ${reply.exitCode}`;
}
