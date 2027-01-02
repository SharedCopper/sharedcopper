// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The chip modules that a project has of its own (plans/pin-planner.md step 6): JSON files in "chips/" of its repository,
// so everyone in the project plans with them, and so does the server's pin map. Somebody else may have written one, so
// its code never runs on the page or on the server: it runs once, in the box that plugins run in (plugins/box.ts), when
// it is added, and what the project keeps is the data it gave, which is checked wherever it is read (chips/check.ts).

import { MODULE_BYTES, type ModuleFile, type OwnModule, readModule, wrongWith, writeModule } from "../../chips/check.ts";
import type { Chip } from "../../chips/format.ts";

/** A module's code has this long to give its data, ms. */
const RUN_MS = 10_000;

/** What the box runs: @a code as a module of its own. What it exports goes out as text, which says nothing by itself. */
const runner = (code: string) => `onmessage = (e) => {
  const [port] = e.ports;
  if (!port) return;
  onmessage = null;
  import("data:text/javascript;charset=utf-8," + ${JSON.stringify(encodeURIComponent(code))})
    .then(async (m) => {
      if (!("default" in m)) throw new Error("It has no default export.");
      return JSON.stringify(await (typeof m.default === "function" ? m.default() : m.default));
    })
    .then((data) => port.postMessage({ data }), (x) => port.postMessage({ problem: x instanceof Error && x.name === "Error" ? x.message : String(x) }));
};`;

/** Run a module's code in a box, and what it exported. Throws what went wrong, for its author. */
export async function runModule(code: string): Promise<unknown> {
  const { startBox } = await import("./plugins/box");
  let end = () => {};
  try {
    const data = await new Promise<string>((resolve, reject) => {
      const fail = (why: string) => reject(new Error(why));
      const box = startBox(runner(code), fail);
      const late = setTimeout(() => fail(`It didn't finish within ${RUN_MS / 1000} seconds.`), RUN_MS);
      end = () => (clearTimeout(late), box.end());
      box.port.onmessage = ({ data: m }: MessageEvent<unknown>) => {
        const { data, problem } = (typeof m === "object" && m !== null ? m : {}) as { data?: unknown; problem?: unknown };
        if (typeof data !== "string") fail(typeof problem === "string" ? problem.slice(0, 500) : "Its default export gives no chip.");
        else if (data.length > MODULE_BYTES) fail(`What it exports is larger than ${MODULE_BYTES / 1024 / 1024} MB.`);
        else resolve(data);
      };
    });
    return JSON.parse(data);
  } finally {
    // (Whatever it still does)
    end();
  }
}

/** The module in a file that somebody chose: its code (.js), or its data (.json) as a project keeps it or bare. */
export async function moduleIn(file: File): Promise<Chip> {
  if (file.size > MODULE_BYTES) throw new Error(`The file is larger than ${MODULE_BYTES / 1024 / 1024} MB.`);
  const text = await file.text();
  let chip: unknown;
  if (/\.json$/i.test(file.name)) {
    const kept = readModule({ path: file.name, text });
    if (kept) {
      if ("problems" in kept) throw new Error(kept.problems.join("\n"));
      return kept.chip;
    }
    try {
      chip = JSON.parse(text);
    } catch {
      throw new Error("It is not valid JSON.");
    }
  } else chip = await runModule(text);
  const wrong = wrongWith(chip);
  if (wrong.length) throw new Error(wrong.join("\n"));
  return chip as Chip;
}

export class ChipModules {
  /** Every file in "chips/" that is a module, or was meant to be. */
  all: OwnModule[] = [];
  /** By path, as last read: a module that is the same stays the same object. */
  private read = new Map<string, { version: string; module: OwnModule | null }>();
  private readonly api: string;

  constructor(project: string) {
    this.api = `/api/projects/${encodeURIComponent(project)}`;
  }

  /** Those that can be used. */
  get chips() {
    return this.all.filter((m) => "chip" in m);
  }

  /** What the project has now, and those that can be used. */
  async load() {
    const r = await fetch(`${this.api}/chips`);
    if (!r.ok) throw new Error(`Couldn't load the project's chip modules (HTTP ${r.status})`);
    const { files } = (await r.json()) as { files: ModuleFile[] };
    this.read = new Map(
      files.map((f) => {
        const old = this.read.get(f.path);
        return [f.path, old?.version === f.version ? old : { version: f.version, module: readModule(f) }];
      }),
    );
    this.all = [...this.read.values()].flatMap(({ module }) => module ?? []);
    return this.chips;
  }

  /** What adding @a chip replaces: the modules with its name, whatever their files are called, and the one in its file. */
  replacedBy(chip: Chip): OwnModule[] {
    const { path } = writeModule(chip);
    return this.all.filter((m) => m.path === path || ("chip" in m && m.chip.name === chip.name));
  }

  /** Keep @a chip in the project, in place of replacedBy(). */
  async add(chip: Chip) {
    await this.load(); // (Somebody may have pushed one meanwhile)
    const { path, text } = writeModule(chip);
    if (this.read.get(path)?.module === null) throw new Error(`The project has another file named ${path}.`);
    await this.change([[path, text]], this.replacedBy(chip).flatMap((m) => (m.path === path ? [] : m.path)));
  }

  async remove(path: string) {
    await this.change([], [path]);
  }

  private async change(write: [path: string, text: string][], remove: string[]) {
    const form = new FormData();
    for (const [path, text] of write) form.append("files", new Blob([text]), path.split("/").at(-1));
    form.append("paths", JSON.stringify(write.map(([path]) => path)));
    form.append("exact", "1");
    form.append("remove", JSON.stringify(remove));
    const r = await fetch(`${this.api}/files`, { method: "POST", body: form });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    await this.load();
  }
}
