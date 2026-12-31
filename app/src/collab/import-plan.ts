// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What bringing files into a project would change, for the project page's Update Files… (update-files.ts) and Project
// Files (pages/files.ts): the server's answer to POST /api/projects/<id>/files (a dry run, or the change itself) as lines
// to read, and the files of a drop.

import type { PlanConflict } from "./protocol";
import { inDesignBlock, isJobset, isLibraryFile, isModelFile, isWorkbook } from "../project-files";

/** One document's part of an answer (server/src/import.ts ImportResult), the parts shown. */
interface DocImport {
  doc: string;
  seq: number;
  version: number | null;
  summary: string;
  ops: number;
  projectSettings: boolean;
  named: { added: string[]; removed: string[]; modified: string[] };
  exact: boolean;
  /** The versions made since the one the files are compared with: their changes stay. */
  newer: { seq: number; author: string | null; at: number; summary: string }[];
}

/** A file that both the import and the project changed since the version they're compared with. */
interface FileConflict {
  path: string;
  by: { import: number; author: string; at: number };
  taken: boolean;
}

type FileAction = "added" | "replaced" | "removed" | "unchanged";

/** A dry run's or an import's answer. */
export interface ImportAnswer {
  dryRun: boolean;
  import: number | null;
  documents: { schematic?: DocImport; board?: DocImport };
  files: { path: string; kind: string; action: FileAction }[];
  versions: { schematic?: number; board?: number };
  warnings: string[];
  /** What both the files and the project changed since the version they're compared with. */
  conflicts?: { schematic?: PlanConflict[]; board?: PlanConflict[]; files?: FileConflict[] } | null;
  error?: string;
}

export interface Chosen {
  file: File;
  /** Its path in a dropped or chosen folder ("" for a file chosen alone). */
  path: string;
}

/** Every file under a dropped folder, with its path. */
async function readEntry(entry: FileSystemEntry, out: Chosen[]) {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ file, path: entry.fullPath.replace(/^\//, "") });
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const e of batch) await readEntry(e, out);
    }
  }
}

/** The files of a drop: every one under its folders with its path, one dropped alone without. (To be called in the drop
 *  event itself: its data is gone after.) */
export async function readDrop(data: DataTransfer): Promise<Chosen[]> {
  const files = [...data.files];
  const entries = [...data.items].map((i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
  if (!entries.some((x) => x.isDirectory)) return files.map((file) => ({ file, path: "" }));
  const out: Chosen[] = [];
  for (const x of entries) await readEntry(x, out);
  return out;
}

/** "U8, C33, C34, and 3 more". */
function listRefs(refs: string[], max = 8) {
  if (refs.length <= max) return refs.length < 3 ? refs.join(" and ") : `${refs.slice(0, -1).join(", ")}, and ${refs[refs.length - 1]}`;
  return `${refs.slice(0, max).join(", ")}, and ${refs.length - max} more`;
}

/** The history's summary of an edit ("Edited 105 symbols, drew 96 wires, and 265 other edits") as
 *  what an import would do ("Edits 105 symbols, draws 96 wires, and makes 265 other edits"). */
function willDo(summary: string) {
  const verbs: Record<string, string> = {
    edited: "edits", drew: "draws", placed: "places", routed: "routes", deleted: "deletes", moved: "moves",
    rotated: "rotates", added: "adds", filled: "fills", changed: "changes",
  };
  const s = summary
    .replace(/\bchanged the project settings\b/i, "changed project settings")
    .replace(/\b(\d+) other edits?\b/, (_, n: string) => `makes ${n} other edit${n === "1" ? "" : "s"}`)
    .replace(/\b(edited|drew|placed|routed|deleted|moved|rotated|added|filled|changed)\b/gi, (w) => verbs[w.toLowerCase()] ?? w);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "Keeps edits made here: versions 13–15 by Bob and Alice". */
function keepsText(newer: DocImport["newer"]) {
  const seqs = newer.map((v) => v.seq);
  const [from, to] = [Math.min(...seqs), Math.max(...seqs)];
  const who = [...new Set(newer.map((v) => v.author ?? "someone"))];
  return `Keeps edits made here: ${from === to ? `version ${from}` : `versions ${from}–${to}`} by ${listRefs(who, 4)}`;
}

const FILE_VERB: Record<FileAction, string> = { added: "Add", replaced: "Replace", removed: "Remove", unchanged: "Keep" };

/** How many changes the plan makes in all. */
export const planChanges = (p: ImportAnswer) =>
  (p.documents.schematic?.ops ?? 0) + (p.documents.board?.ops ?? 0) + p.files.filter((f) => f.action !== "unchanged").length;

/** Whether the files give the project its first board. */
export const addsBoard = (files: { kind: string; action: string }[]) => files.some((f) => f.kind === "board" && f.action === "added");

/** Whether it changes a file open pages' cores read as they opened: not libraries, models or jobsets, nor what isn't KiCad's. */
const planSettings = (p: ImportAnswer) =>
  p.files.some((f) => f.action !== "unchanged" && f.kind !== "other" && f.kind !== "simulation" && f.kind !== "board" && !isLibraryFile(f.path) && !isModelFile(f.path) && !isWorkbook(f.path) && !isJobset(f.path));

/** Whether open pages reload for it. */
export const planReloads = (p: ImportAnswer) => addsBoard(p.files) || planSettings(p);

export function planNote(text: string, warning = false) {
  const el = document.createElement("p");
  el.className = warning ? "dlg-note update-warning" : "dlg-note";
  el.textContent = text;
  return el;
}

/** @a p in words: what each document the files at @a paths are of would get, the other files (under @a filesTitle), and
 *  its warnings. @a boardWas: the name the project's first board had, if the project gives it another. */
export function planRows(p: ImportAnswer, paths: string[], filesTitle: string, boardWas?: string) {
  const rows: HTMLElement[] = [];
  const box = (title: string) => {
    const el = document.createElement("div");
    el.className = "update-doc";
    const h = document.createElement("strong");
    h.textContent = title;
    el.append(h);
    rows.push(el);
    return el;
  };
  // The documents the files are of: the sheets, the PCB (the project file, in both, is a file line)
  const doc = (label: string, d: DocImport | undefined, ext: RegExp) => {
    if (!d || !paths.some((x) => ext.test(x) && !inDesignBlock(x))) return;
    const el = box(label);
    const what = document.createElement("span");
    what.textContent = d.ops ? willDo(d.summary) : "No changes";
    el.append(what);
    if (d.named.added.length) el.append(planNote(`Adds ${listRefs(d.named.added)}`));
    if (d.named.removed.length) el.append(planNote(`Removes ${listRefs(d.named.removed)}`));
    if (d.named.modified.length) el.append(planNote(`Edits ${listRefs(d.named.modified)}`));
    if (d.newer.length) el.append(planNote(keepsText(d.newer)));
  };
  doc("Schematic", p.documents.schematic, /\.kicad_sch$/i);
  doc("PCB", p.documents.board, /\.kicad_pcb$/i);
  const board = p.files.find((f) => f.kind === "board" && f.action === "added");
  if (board) box("PCB").append(Object.assign(document.createElement("span"), { textContent: `Add ${board.path}${boardWas ? ` (renamed from ${boardWas} to match the project)` : ""}` }));
  const lines = p.files.filter((f) => f.action !== "unchanged" && f !== board).map((f) => `${FILE_VERB[f.action]} ${f.path}`);
  const pro = paths.find((x) => /\.kicad_pro$/i.test(x));
  if (pro && (p.documents.schematic?.projectSettings || p.documents.board?.projectSettings))
    lines.unshift(`Replace ${pro.split("/").at(-1)}${p.documents.board?.projectSettings ? " (the PCB's design rules and net classes with it)" : ""}`);
  if (lines.length) {
    const ul = document.createElement("ul");
    ul.className = "update-files";
    for (const l of lines) {
      const li = document.createElement("li");
      li.textContent = l;
      ul.append(li);
    }
    box(filesTitle).append(ul);
  }
  const reload = [board ? "adding a board" : "", planSettings(p) ? "changing settings" : ""].filter(Boolean).join(" and ");
  if (reload) rows.push(planNote(`${reload[0].toUpperCase()}${reload.slice(1)} will reload this project for everyone who has it open.`, true));
  for (const w of p.warnings) rows.push(planNote(w, true));
  return rows;
}
