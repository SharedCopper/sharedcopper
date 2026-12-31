// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What runs in the box of a plugin that is written in Python: the interpreter (Pyodide, python.lock), KiCad's own
// kicad-python, and the plugin's files, as KiCad's plugin manager starts one (common/api/api_plugin_manager.cpp): the
// action's script, in its own folder, as a program of its own. What it prints, what went wrong, and the files that it
// wrote are in a window. A program that makes windows with wxPython has those (wx/, windows.ts). The box is that of every
// plugin: nothing here gets out but through the app's port.

import "./worker";
import createPyodideModule from "@sharedcopper/pyodide/pyodide.asm.mjs";
import { loadPyodide, type Pyodide } from "@sharedcopper/pyodide/pyodide.mjs";
import { info } from "@sharedcopper/pyodide/pyodide-lock.json";
import { bar, button, code, group, plugin, Refused, text, type App, type Items, type Panel } from "@sharedcopper/plugin";
import { ask } from "../../api/src/port";
import { MODULES } from "./modules";
import start from "./start.py";
import { windows } from "./windows";

/** Where the plugin's files are. */
const HOME = "/plugin";
/** The plugin's files that are read at once (the app lets so many calls wait, and no more). */
const READS = 8;
/** What is kept of what it prints, characters: the last of it. (A panel's text takes as much, app/src/plugins/limits.ts) */
const PRINTED = 200_000;
/** Of its error, characters. */
const SHOWN = 20_000;
/** So many of the files that it made can be saved. */
const SAVES = 50;
/** Under this it keeps its settings (_kept.py). */
const SETTINGS = "settings";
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
/** @a wrong: something went wrong. (What goes to stderr can be anything: Python has its log and its warnings there) */
let hear: (line: string, wrong: boolean) => void = () => {};
/** Give the person a file that the program made for them; if the browser won't by itself, there's a button for it. */
let give: (path: string) => void = () => {};
/** The program has windows of its own. */
let opens = () => {};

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
    stdout: (line) => hear(line, false),
    stderr: (line) => hear(line, false),
    env: { HOME: "/home/python", MPLBACKEND: "agg", KICAD_API_SOCKET: "sharedcopper:", KICAD_API_TOKEN: "sharedcopper" },
  });
  const extractDir = py.runPython("import site; site.getsitepackages()[0]") as string;
  for (const w of packed) py.unpackArchive(w, "wheel", { extractDir });
  for (const [path, text] of Object.entries(MODULES)) {
    py.FS.mkdirTree(`${extractDir}/${path}`.replace(/\/[^/]*$/, ""));
    py.FS.writeFile(`${extractDir}/${path}`, new TextEncoder().encode(text));
  }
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
  /** What the app answers, or why it doesn't. */
  const answer = async <T extends object>(asked: Promise<T>) => {
    try {
      return await asked;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return { code: e.code, message: e.message };
    }
  };
  py.registerJsModule("_sharedcopper", {
    // KiCad's messages: kicad-python waits for each answer, and the browser holds the interpreter until it's there
    request: (data: Uint8Array) => answer(ask("design.request", undefined, data, true).then((m) => ({ data: m.data }))),
    // The project's files (_project.py), unless @a have is still their version
    project: (have: string) => answer(ask("project.files", { have }).then((m) => ({ ...(JSON.parse(m.body!) as object), data: m.data }))),
    // One command of kicad-cli's (_kicad_cli.py), as JSON; what it wrote
    kicadCli: (command: string) => answer(ask("kicad.cli", JSON.parse(command), undefined, true).then((m) => ({ body: m.body!, data: m.data }))),
    ...windows(
      (text) => hear(text, true),
      () => opens(),
    ),
    save: (path: string) => give(path),
  });
  py.runPython(start);
  py.runPython("_kept.came()");
  ({ actions } = JSON.parse(new TextDecoder().decode(await read("package.read", "plugin.json"))) as { actions: Action[] });
  return py;
}

const size = (n: number) => (n < 1024 ? `${n} ${n === 1 ? "byte" : "bytes"}` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Run the program of @a a, with its window as soon as there is something to show. */
async function run(a: Action, app: App) {
  const py = await (started ??= interpreter());
  let printed = "";
  /** It has windows of its own, so what it prints is nobody's business but where something is wrong. */
  let own = false;
  let cut = false;
  let outcome: Outcome | null = null;
  let said = "";
  let panel: Panel | null = null;
  let shown = 0;
  let closed = false;
  /** Files that it made for the person, who has yet to press for them. */
  const offered: Wrote[] = [];
  const files = () => [...offered, ...(outcome?.wrote ?? []).filter((w) => !offered.some((o) => o.path === w.path))];
  give = (path) => {
    const data = py.FS.readFile(path) as Uint8Array;
    app.save(path.split("/").at(-1)!, data).catch(() => {
      if (!offered.some((o) => o.path === path)) offered.push({ path, size: data.length });
      show();
    });
  };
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
    outcome?.error ? text(outcome.error.slice(0, SHOWN), "error") : own && printed ? text("The plugin printed this:", "note") : null,
    printed ? code(printed) : null,
    cut ? text("Only the end of the output is shown.") : null,
    files().length ? group("Created files", [bar(files().slice(0, SAVES).map((w) => button({ label: `Save ${w.path.split("/").at(-1)!} (${size(w.size)})`, onPress: () => void save(w) })))]) : null,
    outcome || own ? null : text("Running\u2026"),
    said ? text(said, "error") : null,
    outcome?.trace ? group("Error details", [code(outcome.trace.slice(-SHOWN))]) : null,
  ];
  const show = () => {
    clearTimeout(timer);
    timer = undefined;
    shown = performance.now();
    // (Closed while it runs, it comes back for what is left at the end)
    if (panel) panel.update();
    else if (!closed || outcome?.error || files().length)
      panel = app.panel(`output-${a.identifier}`, a.name, view, {
        size: { width: 520, height: 380 },
        onClose: () => {
          panel = null;
          closed = true;
        },
      });
  };
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(show, SILENT_MS);
  opens = () => {
    if (own) return;
    own = true;
    if (printed) return;
    // (Its windows say that it runs)
    clearTimeout(timer);
    timer = undefined;
    panel?.close();
    panel = null;
  };
  hear = (line, wrong) => {
    printed += (printed ? "\n" : "") + line;
    if (printed.length > PRINTED) {
      printed = printed.slice(-PRINTED);
      cut = true;
    }
    // (A program that computes keeps the timers waiting, and what it prints is there while it does)
    if (own && !panel && !wrong) return;
    if (performance.now() - shown > FOLLOW_MS) show();
    else timer ??= setTimeout(show, FOLLOW_MS);
  };
  /** Its settings as they are kept: another tab may have changed them since the last program. */
  const kept = (await app.recall<Record<string, string>>(SETTINGS)) ?? {};
  const its = py.globals.get("_kept") as { put_back(text: string): void; settings(): string };
  its.put_back(JSON.stringify(kept));
  try {
    const path = a.entrypoint.replace(/^\.\//, "");
    const main = py.globals.get("run_plugin") as (path: string, args: string) => Promise<string>;
    outcome = JSON.parse(await main(`${HOME}/${path}`, JSON.stringify(a.args ?? []))) as Outcome;
  } finally {
    hear = opens = () => {};
    const settings = JSON.parse(its.settings()) as Record<string, string>;
    if (JSON.stringify(settings) !== JSON.stringify(kept)) await app.keep(SETTINGS, settings).catch((e: Error) => (said = `Couldn't save the plugin's settings: ${e.message}`));
    clearTimeout(timer);
    if ((printed && !own) || outcome?.error || files().length) show();
    else if (own && panel) (panel as Panel).update();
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
