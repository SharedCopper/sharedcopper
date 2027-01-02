// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A named version's fabrication files (plans/b6-continuous-checks.md step c): the board's Gerbers with its own plot
// settings, its drill files, component placement, and BOM, as KiCad makes them, in one zip. They are made when a version
// gets its name, so what was sent to a fab can be fetched as it was, however long ago; and for a version that was named
// before there was this, once somebody asks for them. Kept with the board's files, so they count as its storage, and go
// with it, or with the name.

import { unzipSync, zipSync } from "fflate";
import type { BlobStore } from "./blobs.ts";
import type { Jobs, PcbExportOptions } from "./jobs.ts";
import type { DocSession } from "./session.ts";

/** What is made, the folder of the zip that it goes to, and what its one file is called after the board's name (both CSVs would
 *  have the board's name alone). */
const PARTS: { command: string; folder: string; file?: string; options: PcbExportOptions }[] = [
  // (check-zones fills zones that are out of date, in the copy that is exported)
  { command: "gerbers", folder: "gerbers", options: { "board-plot-params": true, "check-zones": true } },
  { command: "drill", folder: "gerbers", options: { format: "excellon", "drill-origin": "absolute", "excellon-units": "mm", "excellon-zeros-format": "decimal" } },
  { command: "pos", folder: "assembly", file: "-positions.csv", options: { format: "csv", units: "mm", side: "both", "exclude-dnp": true } },
  { command: "bom", folder: "assembly", file: "-bom.csv", options: { "group-by": "Value,Footprint,DNP", "ref-range-delimiter": "" } },
];

/** What goes with Gerbers that are measured from the board's drill/place file origin: the holes and the parts from there too.
 *  (`board-plot-params` has the Gerbers do as the board says; the other exports have to be told.) */
const OWN_ORIGIN: Record<string, PcbExportOptions> = { drill: { "drill-origin": "plot" }, pos: { "use-drill-file-origin": true } };

/** Whether the plot settings in the board's file (@a data) measure its Gerbers from the drill/place file origin. */
function plotsFromOwnOrigin(data: Uint8Array): boolean {
  const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const at = text.indexOf("(useauxorigin ");
  return at >= 0 && /^\(useauxorigin\s+(yes|true)\)/.test(text.toString("latin1", at, at + 40));
}

const keyOf = (board: string, seq: number) => `boards/${board}/fabrication/${seq}.zip`;

export class FabricationFiles {
  private readonly blobs: BlobStore;
  /** Where they are made: nobody waits for most of them. */
  private readonly jobs: Pick<Jobs, "pcbExport">;
  private readonly making = new Map<string, Promise<Uint8Array>>();

  constructor(blobs: BlobStore, jobs: Pick<Jobs, "pcbExport">) {
    this.blobs = blobs;
    this.jobs = jobs;
  }

  /** Those of version @a seq of the open board @a doc: made now unless they are there. */
  of(doc: DocSession, seq: number): Promise<Uint8Array> {
    const key = keyOf(doc.id, seq);
    const running = this.making.get(key);
    if (running) return running;
    const made = (async () => (await this.blobs.get(key)) ?? (await this.make(doc, seq, key)))().finally(() => this.making.delete(key));
    this.making.set(key, made);
    return made;
  }

  /** Those in one folder of the zip, in a zip of their own. */
  async folder(doc: DocSession, seq: number, folder: string) {
    const files = Object.entries(unzipSync(await this.of(doc, seq), { filter: (f) => f.name.startsWith(`${folder}/`) }));
    if (!files.length) throw Object.assign(new Error(`there is no folder ${folder}`), { status: 404 });
    return zipSync(Object.fromEntries(files.map(([path, data]) => [path.slice(folder.length + 1), data])));
  }

  /** Version @a seq of @a doc has got a name. */
  named(doc: DocSession, seq: number) {
    this.of(doc, seq).catch((e) => console.error(`fabrication files of version ${seq} of ${doc.id}: ${(e as Error).message}`));
  }

  /** Version @a seq of @a doc has lost its name. */
  unnamed(doc: DocSession, seq: number) {
    return this.blobs.delete(keyOf(doc.id, seq));
  }

  private async make(doc: DocSession, seq: number, key: string) {
    const files: Record<string, Uint8Array> = {};
    const origin = plotsFromOwnOrigin(doc.save(seq).data) ? OWN_ORIGIN : {};
    const results = await doc.pcbExports(
      PARTS.map(({ command, options }) => ({ command, options: { ...options, ...origin[command] } })),
      { seq, jobs: this.jobs },
    );
    for (const [i, { command, folder, file }] of PARTS.entries()) {
      const r = results[i];
      if (!r.ok) {
        const said = r.report.filter((l) => l.severity === "error").map((l) => l.text.trim());
        throw Object.assign(new Error(said.join(" ") || r.error || `the ${command} export failed`), { status: 422 });
      }
      for (const f of r.files) files[`${folder}/${file ? doc.name + file : f.name}`] = new Uint8Array(Buffer.from(f.data, "base64"));
    }
    const zip = zipSync(files);
    // (Unless its name went while they were made)
    if (doc.names().some((n) => n.seq === seq)) await this.blobs.put(key, zip);
    return zip;
  }
}
