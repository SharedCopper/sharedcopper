// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A project's pin map for its firmware (chips/pinmap.ts), as it is now or as it was at a named version: GET
// /api/projects/<id>/pin-map.json and pin-map.h. The firmware of a board asks for the version the board was made as, so
// what it gets is worked out from that version of the schematic and of the board, each time.

import { type ModuleFile, type OwnModule, readModule } from "../../chips/check.ts";
import { chipFor, type Found } from "../../chips/modules/index.ts";
import { PINS_FIELD } from "../../chips/field.ts";
import { type ChipMap, chipMap, type MapPart, type PinMap } from "../../chips/pinmap.ts";
import type { KiCadCore } from "./core.ts";
import type { DocHost } from "./doc-host.ts";
import type { GitState } from "./git-plan.ts";
import type { ProjectGitSource } from "./git-source.ts";
import type { PinMapJob, PinMapResult } from "./jobs.ts";
import { SCH_DOC_PREFIX, type ProjectMeta } from "./projects.ts";
import type { DocSession } from "./session.ts";

/** What `?version=` takes for the newest named version. */
const LATEST = "latest";

const refuse = (status: number, text: string) => Object.assign(new Error(text), { status });

/** The chips there are modules for on a schematic, with what the board has on their pads (a job worker's core). */
export async function pinMapOn(c: KiCadCore, job: PinMapJob): Promise<PinMapResult> {
  const answer = <T>(text: string) => {
    const r = JSON.parse(text) as T & { ok?: boolean; error?: string };
    if (r.ok === false) throw new Error(r.error ?? "the core refused");
    return r;
  };
  const known: (Pick<MapPart, "ref" | "value" | "field" | "pins"> & { is: Found })[] = [];
  const own: Extract<OwnModule, { chip: unknown }>[] = [];
  for (const file of job.modules) {
    const m = readModule(file);
    if (!m) continue;
    // (Without it a chip would be missing from the map, or be another than it is in the Pin Planner)
    if ("problems" in m) return { unusable: `The chip module ${m.path} can't be used: ${m.problems[0]}` };
    own.push(m);
  }
  const sch = c.schLoad(job.schematic.files, job.schematic.root);
  try {
    for (const { ref, value, symbol } of answer<{ parts: { ref: string; value: string; symbol: string }[] }>(c.schParts(sch)).parts) {
      const is = await chipFor({ value, symbol }, own);
      if (is) known.push({ ref, value, is, ...answer<Pick<MapPart, "field" | "pins">>(c.schPartPins(sch, ref, PINS_FIELD)) });
    }
  } finally {
    c.schFree(sch);
  }
  if (!known.length) return { chips: [] };
  known.sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true }));

  const pads = new Map<string, Record<string, string>>();
  if (job.board) {
    const board = c.loadBoardNamed(job.board.pcb, job.board.pro, job.board.stem);
    try {
      const there = new Set((JSON.parse(c.listItems(board, "FOOTPRINT", 0)) as { ref?: string }[]).map((f) => f.ref));
      for (const { ref } of known) {
        if (!there.has(ref)) continue;
        const info = JSON.parse(c.footprintInfo(board, ref)) as { pads: { number: string; net: string }[] };
        pads.set(ref, Object.fromEntries(info.pads.map((p) => [p.number, p.net])));
      }
    } finally {
      c.freeBoard(board);
    }
  }
  return { chips: known.map(({ is, ...part }) => chipMap(is, { ...part, ...(job.board && { board: pads.get(part.ref) ?? null }) })) };
}

export class PinMaps {
  private readonly host: DocHost;
  private readonly source: ProjectGitSource;

  private readonly modules: (id: string) => Promise<ModuleFile[]>;

  /** @a modules: a project's own chip modules as they are now. They go for every version: a correction is as true of the older ones. */
  constructor(host: DocHost, source: ProjectGitSource, modules: (id: string) => Promise<ModuleFile[]>) {
    this.host = host;
    this.source = source;
    this.modules = modules;
  }

  /** The map of project @a meta now (@a version null), or at the version with that name ("latest": the newest named). */
  async of(meta: ProjectMeta, version: string | null): Promise<PinMap> {
    const { state, at, name } = await this.when(meta, version);
    const chips = await this.chips(meta, state);
    return {
      format: "sharedcopper-pin-map",
      version: 1,
      project: meta.title || meta.name,
      revision: { ...(name !== undefined && { name }), at: new Date(at).toISOString(), schematic: state.schematic, board: state.board },
      chips,
    };
  }

  private async when(meta: ProjectMeta, version: string | null): Promise<{ state: GitState; at: number; name?: string }> {
    const { now, names } = await this.source.whenNamed(meta.id);
    if (version === null) return { state: now, at: Date.now() };
    const named = names.filter((n) => n.name === version);
    // (Where both have the name, the board's: it is the one that was made)
    const then = named.find((n) => n.doc === "board") ?? named[0] ?? (version === LATEST ? names[0] : undefined);
    if (!then) throw refuse(404, version === LATEST ? "No version of this project has a name yet." : `No version of this project is named ${JSON.stringify(version)}.`);
    return then;
  }

  private async chips(meta: ProjectMeta, { schematic, board }: GitState): Promise<ChipMap[]> {
    const modules = await this.modules(meta.id);
    const r = await this.on(SCH_DOC_PREFIX + meta.id, async (doc) => {
      const files = doc.schematicAt(schematic);
      return meta.board && board !== null ? this.on(meta.board, (b) => b.pinMap(files, modules, board)) : doc.pinMap(files, modules);
    });
    if ("unusable" in r) throw refuse(409, r.unusable);
    return r.chips;
  }

  private async on<T>(id: string, f: (doc: DocSession) => T | Promise<T>): Promise<T> {
    const lease = await this.host.acquire(id);
    if (!lease) throw refuse(404, "no such project");
    try {
      return await f(lease.doc);
    } finally {
      lease.release();
    }
  }
}
