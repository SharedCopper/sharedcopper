// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The jobs of a KiCad jobset that only handle files (jobsets.ts): Copy Files and Archive Project, as KiCad's
// JOBS_RUNNER does them (kicad/jobs_runner.cpp, common/gestfich.cpp CopyFilesOrDirectory(), common/project/
// project_archiver.cpp), on the paths of a project's files.

import { posix } from "node:path";
import { expandPath, type PathVariables } from "../../app/src/jobsets/paths.ts";

/** A path in the project's folder, "" for the folder itself, or null when it is outside. */
function inProject(path: string): string | null {
  if (posix.isAbsolute(path) || /^[a-z]:/i.test(path)) return null;
  const p = posix.normalize(path).replace(/^\.\/?$/, "").replace(/\/$/, "");
  return p === ".." || p.startsWith("../") ? null : p;
}

const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`);
/** KiCad's own locks aren't copied. */
const isLock = (path: string) => path.endsWith(".lck");

export interface CopyPlan {
  /** Each copy's path among the job's outputs, and the project's file it is of. */
  copies: { name: string; from: string }[];
  error?: string;
}

/** Copy Files: which of the project's files (@a paths) @a settings copy, and where to. */
export function planCopy(paths: readonly string[], settings: Record<string, unknown>, vars: PathVariables): CopyPlan {
  const given = expandPath(String(settings.source ?? ""), vars);
  const none = (error: string): CopyPlan => ({ copies: [], error });
  if (!given) return none("No source path is set.");
  const source = inProject(given);
  if (source === null) return none(`${given} is outside the project's folder.`);
  const wanted = expandPath(String(settings.dest ?? ""), vars);
  const dest = inProject(wanted);
  if (dest === null) return none(`The destination ${wanted} must stay inside the download.`);

  const copies: CopyPlan["copies"] = [];
  const copy = (from: string, name: string) => {
    if (!isLock(from)) copies.push({ from, name: posix.join(dest, name) });
  };
  const base = posix.basename(source);
  const folder = (path: string) => (path ? `${path}/` : "");
  const under = paths.filter((p) => p.startsWith(folder(source)));
  if (under.length) {
    // A folder comes with its name, unless it ends in a slash
    const as = given.endsWith("/") ? "" : folder(source ? base : vars.project);
    for (const p of under) copy(p, as + p.slice(folder(source).length));
  } else if (/[*?]/.test(base)) {
    // Files and folders of one folder
    const dir = folder(posix.dirname(source) === "." ? "" : posix.dirname(source));
    if (dir && !paths.some((p) => p.startsWith(dir))) return none(`There is no folder ${dir} in the project.`);
    const matches = glob(base);
    for (const p of paths) if (p.startsWith(dir) && matches.test(p.slice(dir.length).split("/")[0])) copy(p, p.slice(dir.length));
  } else if (paths.includes(source)) copy(source, base);
  else return none(`There is no ${source} in the project.`);
  if (settings.zero_copies_error && !copies.length) return none(`No files of the project match ${source}.`);
  return { copies };
}

const KICAD = "kicad_pro kicad_prl kicad_sch kicad_sym kicad_pcb kicad_mod kicad_dru kicad_wks kicad_jobset json wbk";
const EXTRA =
  "pro sch lib dcm cmp brd mod stp step wrl gbrjob pos drl nc xnc d356 rpt net py pdf txt cir sub model ibs pkg cad hyp";
const TABLES = new Set(["fp-lib-table", "sym-lib-table", "design-block-lib-table"]);
const kicadFiles = new Set(KICAD.split(" "));
const extraFiles = new Set([...kicadFiles, ...EXTRA.split(" ")]);
/** As KiCad's GerberFileExtensionsRegex. */
const GERBER = /^(gbr|gko|pho|g[tb][alops]|gm?\d+|gp[tb])$/;

/** Archive Project: which files of the project (@a paths) go into the zip. */
export function filesToArchive(paths: readonly string[], extra: boolean): string[] {
  return paths.filter((path) => {
    if (path.split("/").some((part) => part.startsWith("."))) return false;
    const name = posix.basename(path).toLowerCase();
    if (TABLES.has(name)) return true;
    const ext = posix.extname(name).slice(1);
    return extra ? extraFiles.has(ext) || GERBER.test(ext) : kicadFiles.has(ext);
  });
}
