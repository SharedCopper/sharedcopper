// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Gerber viewer's page, /gerbers: files from this computer, opened in the browser and never sent anywhere, or a
// board's own fabrication files (/gerbers?board=<its document>, from Fabrication Outputs), made by the server as they are
// for a download. KiCad's gerbview reads and draws them in a Worker of its own (gerber.worker.ts). plans/roadmap-push.md

// (First: the feedback dialog's recent errors start here)
import "../feedback/errors";
import "./gerbers.css";
import { CoreClient } from "../client";
import { boardFabFiles } from "../collab/fab-outputs";
import { PopupMenu } from "../collab/menu";
import { savedRenderer, startCore } from "../core-start";
import { iconSvg } from "../icons";
import { pressControl, tooltipsOf } from "../keys/controls";
import { CommandSearch } from "../command-search/box";
import { commandSource } from "../command-search/entries";
import { keys } from "../keys/keys";
import { LoadingScreen } from "../loading";
import { h } from "../pages/ui";
import { ToolPointer } from "../pointers/pointer";
import { ShortcutsOverlay, typing } from "../shortcuts-overlay";
import { ThemeController } from "../theme";
import { BoardView } from "../view";
import { GerberDialogs } from "./dialogs";
import { DisplayPanel } from "./display-panel";
import { GerberDoc } from "./doc";
import { chosen, dropped, pickFiles } from "./files";
import { GerberInspector } from "./inspector";
import { LayersPanel } from "./layers-panel";
import { apertureCode, fileName, filesTitle, functionTitle, layerTitle, lengthText, openedNotes, unitName, withUnit } from "./names";
import { MeasureTool, SelectTool } from "./tools";
import type { NamedFile } from "./doc";
import type { GerberMessage } from "./types";
import { PhonePanes, showInstead } from "../phone-panes";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (text: string) => ($("status").textContent = text);
/** Something went wrong that the page doesn't expect. */
const failed = (e: unknown) => {
  console.error(e);
  status(String((e as Error)?.message ?? e));
};

const client = new CoreClient(new Worker(new URL("./gerber.worker.ts", import.meta.url), { type: "module", name: "gerber-viewer" }));
client.on("sharedcopper.core.v1.Log", ({ level, text }) => console[level](`[gerbers] ${text}`));

const themes = new ThemeController();
const doc = new GerberDoc(client);
const host = $("canvas");
const stage = $("stage");
let view: BoardView;

tooltipsOf(document.querySelector<HTMLElement>(".toolbar")!);
const themed = () => themes.dress(stage, "pcb");
themed();

// ---- Its panels
const title = () => filesTitle(doc.layers, doc.job);
const select = new SelectTool(doc, () => view);
const measure = new MeasureTool(doc, () => view, () => measured());
const inspector = new GerberInspector($("inspector"), doc, measure, failed);
const dialogs = new GerberDialogs(doc, title, status, (c) => {
  const banner = $("banner");
  banner.hidden = !c;
  if (!c) return;
  const { result } = c;
  const mm2 = (v: number) => h("span", {}, v < 0.01 ? "<0.01" : v.toFixed(2), h("span", { className: "unit", text: "\u00a0mm²" }));
  const part = (kind: "added" | "removed", area: number) => h("span", { className: `gv-diff ${kind}` }, h("span", { className: "gv-diff-key", "aria-hidden": "true" }), kind === "added" ? "Added " : "Removed ", mm2(area));
  const [dx, dy] = result.shift;
  // (Two versions of a layer: which is which, by their files)
  const [a, b] = [c.from, c.to].map(layerTitle);
  const versions = a === b && fileName(c.from.name) !== fileName(c.to.name);
  const names = versions ? [c.from, c.to].map((l) => fileName(l.name)) : [a, b];
  banner.replaceChildren(
    h("span", { className: "gv-diff-names" }, versions ? `${a}: ` : "", h("strong", { text: names[0] }), " → ", h("strong", { text: names[1] })),
    ...(result.added || result.removed ? [part("added", result.added), part("removed", result.removed)] : [h("span", { text: "No differences" })]),
    dx || dy ? h("span", { className: "gv-diff-shift", text: `Lined up by ${lengthText(dx, doc.units)}, ${withUnit(-dy, doc.units)}` }) : "",
    h("button", { type: "button", text: "Done", onclick: () => void dialogs.stopComparing().catch(failed) }),
  );
});
new LayersPanel($("layers"), doc, { color: (l) => dialogs.color(l), position: (l) => dialogs.position(l), drillFormat: (l) => dialogs.drillFormat(l), picture: (l) => dialogs.picture(l), compare: (l) => dialogs.compare(l) }, failed);
new DisplayPanel($("display"), doc, themes, failed);

/** What is highlighted, over the canvas, and the way out of it. */
function highlighted() {
  const now = doc.options.highlight;
  const pill = $("highlight");
  pill.hidden = !now;
  if (!now) return;
  const [kind, name] =
    "net" in now
      ? ["net", now.net || "No net"]
      : "component" in now
        ? ["part", now.component]
        : "function" in now
          ? ["use", functionTitle(now.function)]
          : ["aperture", apertureCode(now.dcode, doc.layer(now.layer)?.drill)];
  const clear = h("button", { type: "button", text: "Clear", onclick: () => void doc.highlight(null).catch(failed) });
  pill.replaceChildren(h("span", {}, `Highlighting ${kind} `, h("strong", { text: name })), clear);
}

// On a phone there's room for one panel under the canvas
const panes = new PhonePanes(
  document.querySelector<HTMLElement>(".gv-layout")!,
  $("stage"),
  "gerbers",
  [
    { id: "layers", label: "Layers", els: [$("layers")] },
    { id: "inspect", label: "Inspect", els: [$("inspector")] },
    { id: "display", label: "Display", els: [$("display")] },
  ],
  "layers",
);

// ---- Tools
const pointer = new ToolPointer(host, themes, "pcb", () => (view?.panning ? "grabbing" : measuring() ? "measure" : "select"));
const measuring = () => view?.tool === measure;
const snapMark = h("div", { className: "gv-snap", "aria-hidden": "true", hidden: true });

/** The mark where a click with the ruler goes, and the panel with its figures. */
function measured() {
  inspector.renderRuler(measuring());
  placeSnap();
}

function placeSnap() {
  const { snap } = measure;
  const p = measuring() && snap && !(measure.done && snap.kind === "free") ? view.worldToCss(...snap.at) : null;
  snapMark.hidden = !p;
  if (!p) return;
  snapMark.dataset.kind = snap!.kind;
  snapMark.style.transform = `translate(${p.x}px, ${p.y}px)`;
}

function useTool(tool: "select" | "measure") {
  const was = measuring();
  view.tool = tool === "measure" ? measure : select;
  $("tool-select").setAttribute("aria-pressed", String(tool === "select"));
  $("tool-measure").setAttribute("aria-pressed", String(tool === "measure"));
  if (!was && tool === "measure") showInstead($("inspector"));
  if (was && tool === "select") void measure.clear().catch(failed);
  measured();
  pointer.refresh();
}

// ---- Opening
const notes = $("notes");

/** What to tell about the files, until it's closed. */
function tell(texts: string[]) {
  notes.hidden = !texts.length;
  const close = h("button", { type: "button", className: "icon-btn", "aria-label": "Close", onclick: () => (notes.hidden = true) });
  close.innerHTML = iconSvg("close");
  notes.replaceChildren(h("ul", {}, ...texts.map((text) => h("li", { text }))), close);
}

/** The Worker's module, and the canvas on it. Its download starts with the page: it's here by the time files are. */
let loading = null as LoadingScreen | null;
let progress: { received: number; total: number | null } | null = null;
client.on("sharedcopper.core.v1.LoadProgress", (p) => {
  progress = p;
  loading?.download(p);
});
let started = false;
const ready = (async () => {
  await startCore(client, "kicad-web-gerber");
  loading?.finish("start");
  await client.request("sharedcopper.gerber.v1.Configure", { ...doc.options, theme: themes.look("pcb").theme });
  view = await BoardView.attach(
    client,
    host,
    0,
    {
      onCursor: cursor,
      onViewChange: () => {
        select.forget();
        placeSnap();
      },
      onRenderer: (r) => ($("renderer-status").textContent = r.renderer === "webgpu" ? "WebGPU" : "Cairo"),
    },
    savedRenderer(),
    "board",
    themes.look("pcb").theme,
  );
  host.append(snapMark);
  view.onPanning = () => pointer.refresh();
  started = true;
  useTool("select");
})();
ready.catch((e) => {
  console.error(e);
  loading?.close();
  stop(`Couldn't start the viewer: ${(e as Error).message}`);
});

/** The page can't go on: why, in place of the canvas. */
function stop(text: string) {
  $("welcome").hidden = true;
  $("placeholder").textContent = text;
  $("placeholder").hidden = false;
}

function cursor(p: { x: number; y: number } | null) {
  const { units } = doc;
  // (Y up, as in the files)
  $("cursor").replaceChildren(...(p ? [`X ${lengthText(p.x, units, true)}  Y ${lengthText(-p.y, units, true)}`, h("span", { className: "unit", text: `\u00a0${unitName(units)}` })] : []));
}

/** One set of files after another. */
let queue: Promise<unknown> = Promise.resolve();
const queued = <T>(fn: () => Promise<T>) => {
  const run = queue.then(fn);
  queue = run.catch(() => undefined);
  return run;
};

type Outcome = { opened: number; replaced: number; messages: GerberMessage[] };

/** Read files with @a read, told of each: the loading screen the first time, the status line after. */
async function opening(read: (onFile: (n: number, name: string) => void) => Promise<Outcome>, count: number) {
  const first = !doc.layers.length;
  if (first && !loading) {
    $("welcome").hidden = true;
    loading = new LoadingScreen(stage, $("placeholder"), "files");
    loading.details({ name: count > 1 ? `${count} files` : undefined });
    if (progress) loading.download(progress);
    if (started) loading.finish("start");
    loading.finish("receive");
  }
  try {
    await ready;
    const r = await read((n, name) => status(count > 1 ? `Reading ${name} (${n + 1} of ${count})` : `Reading ${name}`));
    if (!r.replaced || r.opened) tell(openedNotes(r.messages));
    else tell([...openedNotes(r.messages)]);
    if (first && doc.layers.length) view.fit();
    await view.drawn();
    status(doc.layers.length ? (r.replaced && !r.opened ? "Files reloaded" : "Ready") : "");
  } finally {
    loading?.close();
    loading = null;
    showing();
  }
}

/** What the page shows with files open, or with none. */
function showing() {
  const empty = !doc.layers.length;
  document.body.classList.toggle("gv-empty", empty);
  $("welcome").hidden = !empty;
  $("placeholder").hidden = true;
  $("files-title").textContent = title();
  document.title = empty ? "Gerber Viewer · SharedCopper" : `${title()} · Gerber Viewer · SharedCopper`;
}

const openFiles = (files: NamedFile[]) => {
  if (!files.length) return;
  void queued(() => opening((onFile) => doc.open(files, onFile), files.length)).catch(failed);
};
const choose = () => void pickFiles($<HTMLInputElement>("files")).then(openFiles).catch(failed);

/** The board that ?board= names: its fabrication files, as Fabrication Outputs would make them now, or those of the named
 *  version ?version= (from the History panel). */
const query = new URLSearchParams(location.search);
const board = query.get("board");
const version = query.has("version") ? Number(query.get("version")) : null;
const openBoard = () =>
  opening(async (onFile) => {
    onFile(0, "the board's files");
    return doc.open(await boardFabFiles(board!, version, new URLSearchParams(location.search).get("variant") ?? ""), onFile);
  }, 1);

doc.onChange((what) => {
  if (what === "layers") showing();
  if (what === "highlight") highlighted();
  if (what === "picked" && doc.item) showInstead($("inspector"));
  // A picked item, and what's compared, are gone with a layer
  if (what === "options") {
    $("flip").setAttribute("aria-pressed", String(!!doc.options.flip));
    if (measuring()) void measure.redraw().then(measured).catch(failed);
  }
});

themes.subscribe(() => {
  themed();
  void ready.then(() => doc.configure({ theme: themes.look("pcb").theme })).catch(failed);
});
void themes.hydrate();

// Files dropped anywhere on the page, a folder too
window.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  stage.classList.add("dragover");
});
window.addEventListener("dragleave", (e) => !e.relatedTarget && stage.classList.remove("dragover"));
window.addEventListener("drop", (e) => {
  e.preventDefault();
  stage.classList.remove("dragover");
  if (e.dataTransfer) void dropped(e.dataTransfer).then(openFiles).catch(failed);
});
$<HTMLInputElement>("files").addEventListener("change", (e) => openFiles(chosen(e.target as HTMLInputElement)));

// ---- The toolbar
$("open").addEventListener("click", choose);
$("open-first").addEventListener("click", choose);
$("tool-select").addEventListener("click", () => useTool("select"));
$("tool-measure").addEventListener("click", () => useTool("measure"));
$("fit").addEventListener("click", () => view.fit());
const flip = () => void doc.configure({ flip: !doc.options.flip }).catch(failed);
$("flip").addEventListener("click", flip);

const reload = () => void queued(() => (board ? openBoard() : opening((onFile) => doc.reload(onFile), 1))).catch(failed);
const menu = new PopupMenu(document.body);
$("more").addEventListener("click", () => {
  const b = $("more");
  const r = b.getBoundingClientRect();
  b.setAttribute("aria-expanded", "true");
  const closed = () => b.setAttribute("aria-expanded", "false");
  menu.open({
    at: { x: r.right, y: r.bottom + 4 },
    label: "More actions",
    returnFocus: b,
    items: [
      { id: "reload", label: board ? "Reload From Board" : "Reload Files", cmd: "gbr.reload", icon: "refresh", disabled: !board && !doc.reloadable },
      { id: "sort", label: "Sort Layers by Board Order", icon: "layers" },
      { id: "compare", label: "Compare Two Layers…", disabled: doc.layers.length < 2 },
      "separator",
      { id: "board", label: "Make a Board…" },
      "separator",
      { id: "close", label: "Close All Files", icon: "close" },
    ],
    onChoose: (id) => {
      closed();
      if (id === "reload") reload();
      else if (id === "sort") void doc.sort().catch(failed);
      else if (id === "compare") dialogs.compare();
      else if (id === "board") dialogs.toBoard();
      else if (id === "close") void doc.close("all").then(() => (tell([]), status(""))).catch(failed);
    },
    onCancel: closed,
  });
});

new CommandSearch($("command-search-btn"), [
  commandSource({
    editors: () => ["Gerber viewer"],
    state: () => ({ stopped: doc.layers.length && started ? undefined : "Open files first" }),
    // (It has its own of the keys that are everywhere else, and nothing to undo)
    offers: (c) => c.editor === "Gerber viewer" || c.id.startsWith("app."),
    blocked: (id) => (id === "gbr.reload" && !board && !doc.reloadable ? "Open the files again instead" : undefined),
    status,
  }),
]);
let shortcuts: ShortcutsOverlay | null = null;
const openShortcuts = () => (shortcuts ??= new ShortcutsOverlay()).open("Gerber viewer");
$("help-btn").addEventListener("click", openShortcuts);

// ---- Keys
/** Esc: what was started last goes first. */
async function escape() {
  if (!$("banner").hidden) return dialogs.stopComparing();
  if (measuring()) {
    if (!(await measure.clear())) useTool("select");
    return;
  }
  if (doc.item) return doc.pick([]);
  if (doc.options.highlight) return doc.highlight(null);
  if (doc.active) return doc.activate(null);
}

/** The layer above or below the active one, or an end of the list with none active. */
function step(by: 1 | -1) {
  const { layers, active } = doc;
  if (!layers.length) return;
  const at = active ? layers.indexOf(active) + by : by > 0 ? 0 : layers.length - 1;
  const next = layers[(at + layers.length) % layers.length];
  if (next !== active) void doc.activate(next).catch(failed);
}

window.addEventListener("keydown", (e) => {
  if (typing(e) || document.querySelector("dialog[open]") || menu.isOpen) return;
  const does = (fn: () => void) => {
    e.preventDefault();
    fn();
  };
  if (keys.is(e, "app.shortcuts")) return does(openShortcuts);
  if (keys.is(e, "gbr.open")) return does(choose);
  if (!doc.layers.length || !started) return;
  if (keys.is(e, "gbr.measure")) return does(() => useTool("measure"));
  if (keys.is(e, "gbr.reload")) return board || doc.reloadable ? does(reload) : undefined;
  if (measuring() && measure.measured && keys.is(e, "gbr.measureCopy"))
    return does(() => void navigator.clipboard.writeText(inspector.rulerText).then(() => status("Measurement copied"), failed));
  if (keys.is(e, "gbr.find")) return does(() => (panes.show("inspect"), inspector.find("nets")));
  if (e.key === "Escape") return does(() => void escape().catch(failed));
  if (keys.is(e, "gbr.fit")) return does(() => view.fit());
  if (view.trail.key(e, "gbr")) return e.preventDefault();
  if (keys.is(e, "gbr.flip")) return does(flip);
  if (keys.is(e, "gbr.layerNext")) return does(() => step(1));
  if (keys.is(e, "gbr.layerPrevious")) return does(() => step(-1));
  pressControl(e, "gbr");
});

if (board) void queued(openBoard).catch((e) => (console.error(e), stop(`Couldn't open the board's fabrication files: ${(e as Error).message}`)));

// For the browser test (app/test/gerbers.mjs)
Object.assign(window, {
  sharedcopperGerbers: {
    client,
    doc,
    measure,
    openFiles,
    get view() {
      return view;
    },
    ready,
    settled: () => queue,
  },
});
