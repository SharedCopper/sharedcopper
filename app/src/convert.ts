// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The page's side of a conversion (boards.ts): what a zip holds, the worker that converts, and what
// the person converting is told of the result.

import type { ImportHalf, ImportReply, ImportSummary, SourceFile } from "./convert-formats";
import type { ConvertMessage, ConvertRequest } from "./convert.worker";
import { h } from "./pages/ui";

/** The names of the files in a zip, from its directory at the end (nothing is unpacked). Empty if it can't be read. */
export async function zipNames(zip: Blob): Promise<string[]> {
  // The end record: 22 bytes, and a comment of up to 64 KB after it
  const tail = new DataView(await zip.slice(Math.max(0, zip.size - 65_557)).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return [];
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  const buffer = await zip.slice(start, start + size).arrayBuffer();
  const dir = new DataView(buffer);
  const names: string[] = [];
  for (let i = 0, at = 0; i < count && at + 46 <= dir.byteLength && dir.getUint32(at, true) === 0x02014b50; i++) {
    const length = dir.getUint16(at + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, Math.min(length, dir.byteLength - at - 46)));
    if (!name.endsWith("/")) names.push(name.replaceAll("\\", "/"));
    at += 46 + length + dir.getUint16(at + 30, true) + dir.getUint16(at + 32, true);
  }
  return names;
}

export interface DesignFile {
  path: string;
  file: File;
}

/** Convert @a files in a worker of this page (the importer module), which ends with them. */
export async function convertHere(files: DesignFile[], choice: string | undefined, progress: (text: string) => void): Promise<ImportReply> {
  const sources: SourceFile[] = await Promise.all(files.map(async (f) => ({ path: f.path, data: new Uint8Array(await f.file.arrayBuffer()) })));
  const worker = new Worker(new URL("./convert.worker.ts", import.meta.url), { type: "module" });
  return new Promise<ImportReply>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<ConvertMessage>) => {
      const m = e.data;
      if ("progress" in m) progress(m.progress === "loading" ? "Downloading KiCad's importers…" : "Converting in this browser…");
      else if ("reply" in m) resolve(m.reply);
      else reject(new Error(m.error));
    };
    worker.onerror = (e) => reject(new Error(e.message || "the converter stopped"));
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    worker.postMessage({ files: sources, choice, base } satisfies ConvertRequest, sources.map((s) => s.data.buffer as ArrayBuffer));
  }).finally(() => worker.terminate());
}

/** Whether the person converting has something to read before the design opens. */
export function hasNotes(s: ImportSummary) {
  const halves = [s.schematic, s.board].filter((half) => half !== null);
  return s.notes.length > 0 || s.unused.length > 0 || halves.some((half) => !half.ok || !!half.report?.warnings.length || !!half.report?.errors.length);
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const notesList = (notes: string[]) => h("ul", {}, ...notes.map((n) => h("li", { text: n })));

function halfNotes(title: string, half: ImportHalf | null, counts: (s: NonNullable<ImportHalf["report"]>["statistics"]) => string) {
  if (!half) return [];
  const notes = [...(half.report?.errors ?? []), ...(half.report?.warnings ?? [])];
  if (!half.ok) {
    const why = half.error ? [half.error] : notes;
    return [h("h3", { text: `${title}: not converted` }), notesList(why.length ? why : ["KiCad's importer gave no reason."])];
  }
  const from = half.report ? ` from ${half.report.source_format}` : "";
  return [h("h3", { text: `${title}${from}: ${counts(half.report?.statistics ?? {})}` }), ...(notes.length ? [notesList(notes)] : [])];
}

/** What was converted, and what KiCad said about it. */
export function conversionNotes(s: ImportSummary): HTMLElement[] {
  return [
    ...halfNotes("Schematic", s.schematic, (n) => `${count(n.symbols ?? 0, "symbol")} on ${count(n.sheets ?? 0, "sheet")}`),
    ...halfNotes("Board", s.board, (n) => `${count(n.footprints ?? 0, "footprint")}, ${count(n.tracks ?? 0, "track")}`),
    ...(s.notes.length ? [h("h3", { text: "Libraries and files" }), notesList(s.notes)] : []),
    ...(s.unused.length ? [h("h3", { text: "Not part of this design" }), notesList(s.unused)] : []),
  ];
}
