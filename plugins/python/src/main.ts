// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What runs in the box of a plugin that is written in Python: the interpreter (Pyodide, python.lock), KiCad's own
// kicad-python, and the plugin's files, as KiCad's plugin manager starts one (common/api/api_plugin_manager.cpp): the
// action's script, in its own folder, as a program of its own. What it prints, what went wrong, and the files that it
// wrote are in a window. The box is that of every plugin: nothing here gets out but through the app's port.

import "./worker";
import createPyodideModule from "@sharedcopper/pyodide/pyodide.asm.mjs";
import { loadPyodide, type Pyodide } from "@sharedcopper/pyodide/pyodide.mjs";
import { info } from "@sharedcopper/pyodide/pyodide-lock.json";
import { bar, button, code, group, plugin, Refused, text, type App, type Items, type Panel } from "@sharedcopper/plugin";
import { ask } from "../../api/src/port";
import start from "./start.py";

/** Where the plugin's files are. */
const HOME = "/plugin";
/** The plugin's files that are read at once (the app lets so many calls wait, and no more). */
const READS = 8;
/** What is kept of what it prints, characters: the last of it. */
const PRINTED = 200_000;
/** So many of the files that it made can be saved. */
const SAVES = 50;
/** How often its window follows what it prints, ms. */
const FOLLOW_MS = 100;
/** It has a window after this long, also when it says nothing, ms. */
const SILENT_MS = 1000;

interface Action {
  identifier: string;
  name: string;
  entrypoint: string;
  args?: string[];
}
interface Wrote {
  path: string;
  size: number;
}
/** What start.py's run() says of a run. */
interface Outcome {
  error: string | null;
  trace: string | null;
  wrote: Wrote[];
}

const read = async (method: "package.read" | "python.read", path: string) => (await ask(method, { path })).data!;
const given = async <T>(method: string) => JSON.parse((await ask(method)).body!) as T;

let started: Promise<Pyodide> | null = null;
let actions: Action[] = [];
/** One program after the other: there is one interpreter. */
let last: Promise<unknown> = Promise.resolve();
let hear: (line: string) => void = () => {};

/** The interpreter, with the plugin's files in it. */
async function interpreter(): Promise<Pyodide> {
  if (!("Suspending" in WebAssembly)) throw new Error("Python plugins need a newer browser: Chrome 137, Edge 137, Firefox 153, Safari 27, or later");
  const { wheels, files } = await given<{ wheels: string[]; files: string[] }>("python.list");
  const [wasm, library, ...packed] = await Promise.all([read("python.read", "pyodide.asm.wasm"), read("python.read", "python_stdlib.zip"), ...wheels.map((w) => read("python.read", w))]);
  // (Pyodide gets its own files with fetch(), and there is none in the box)
  const own: Record<string, [Uint8Array<ArrayBuffer>, string]> = { "pyodide.asm.wasm": [wasm, "application/wasm"], "python_stdlib.zip": [library, "application/zip"] };
  globalThis.fetch = async (url) => {
    const [data, type] = own[String(url instanceof Request ? url.url : url).split("/").at(-1)!] ?? [];
    if (!data) throw new TypeError("Python plugins can't access the network");
    return new Response(data, { headers: { "Content-Type": type! } });
  };
  const py = await loadPyodide({
    indexURL: "https://python.invalid/",
    createPyodideModule,
    lockFileContents: { info, packages: {} },
    stdout: (line) => hear(line),
    stderr: (line) => hear(line),
    env: { HOME: "/home/python", KICAD_API_SOCKET: "sharedcopper:", KICAD_API_TOKEN: "" },
  });
  const extractDir = py.runPython("import site; site.getsitepackages()[0]") as string;
  for (const w of packed) py.unpackArchive(w, "wheel", { extractDir });
  py.FS.mkdirTree(HOME);
  const left = [...files];
  await Promise.all(
    Array.from({ length: READS }, async () => {
      for (let path; (path = left.pop()) !== undefined; ) {
        const data = await read("package.read", path);
        py.FS.mkdirTree(`${HOME}/${path}`.replace(/\/[^/]*$/, ""));
        py.FS.writeFile(`${HOME}/${path}`, data);
      }
    }),
  );
  // KiCad's messages: kicad-python waits for each answer, and the browser holds the interpreter until it's there
  py.registerJsModule("_sharedcopper", {
    async request(data: Uint8Array) {
      try {
        return { data: (await ask("design.request", undefined, data, true)).data };
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        return { code: e.code, message: e.message };
      }
    },
  });
  py.runPython(start);
  ({ actions } = JSON.parse(new TextDecoder().decode(await read("package.read", "plugin.json"))) as { actions: Action[] });
  return py;
}

const size = (n: number) => (n < 1024 ? `${n} ${n === 1 ? "byte" : "bytes"}` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Run the program of @a a, with its window as soon as there is something to show. */
async function run(a: Action, app: App) {
  const py = await (started ??= interpreter());
  let printed = "";
  let cut = false;
  let outcome: Outcome | null = null;
  let said = "";
  let panel: Panel | null = null;
  let shown = 0;
  let closed = false;
  const save = async ({ path }: Wrote) => {
    try {
      await app.save(path.split("/").at(-1)!, py.FS.readFile(path) as Uint8Array);
      said = "";
    } catch (e) {
      said = (e as Error).message;
    }
    panel?.update();
  };
  const view = (): Items => [
    outcome?.error ? text(outcome.error, "error") : null,
    printed ? code(printed) : null,
    cut ? text("Only the end of the output is shown.") : null,
    outcome?.wrote.length ? group("Created files", [bar(outcome.wrote.slice(0, SAVES).map((w) => button({ label: `Save ${w.path.split("/").at(-1)!} (${size(w.size)})`, onPress: () => void save(w) })))]) : null,
    outcome ? null : text("Running\u2026"),
    said ? text(said, "error") : null,
    outcome?.trace ? group("Error details", [code(outcome.trace)]) : null,
  ];
  const show = () => {
    clearTimeout(timer);
    timer = undefined;
    shown = performance.now();
    // (Closed while it runs, it comes back for what is left at the end)
    if (panel) panel.update();
    else if (!closed || outcome?.error || outcome?.wrote.length)
      panel = app.panel(`output-${a.identifier}`, a.name, view, {
        size: { width: 520, height: 380 },
        onClose: () => {
          panel = null;
          closed = true;
        },
      });
  };
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(show, SILENT_MS);
  hear = (line) => {
    printed += (printed ? "\n" : "") + line;
    if (printed.length > PRINTED) {
      printed = printed.slice(-PRINTED);
      cut = true;
    }
    // (A program that computes keeps the timers waiting, and what it prints is there while it does)
    if (performance.now() - shown > FOLLOW_MS) show();
    else timer ??= setTimeout(show, FOLLOW_MS);
  };
  try {
    const path = a.entrypoint.replace(/^\.\//, "");
    const main = py.globals.get("run_plugin") as (path: string, args: string) => Promise<string>;
    outcome = JSON.parse(await main(`${HOME}/${path}`, JSON.stringify(a.args ?? []))) as Outcome;
  } finally {
    hear = () => {};
    clearTimeout(timer);
    if (printed || outcome?.error || outcome?.wrote.length) show();
    else (panel as Panel | null)?.close();
  }
}

plugin(async (action, app) => {
  started ??= interpreter();
  await started;
  const a = actions.find((x) => x.identifier === action);
  if (!a) throw new Error(`There is no ${action}`);
  const mine = last.then(() => run(a, app));
  last = mine.catch(() => undefined);
  await mine;
});
