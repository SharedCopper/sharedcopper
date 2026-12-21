// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The library editor's page (repo-urls.ts: /<org>/<repo>/-/symbols/<library path>, or ?kicad=<name> for one of KiCad's
// libraries, and /settings/symbols/<name> for one of the user's own): finds the library, joins its document (or reads KiCad's), and puts the editor (editor.ts), the canvas, and
// the history around it. plans/symbol-editor.md

// (First: the feedback dialog's recent errors start here)
import "../feedback/errors";
import "./library.css";
import { CoreClient } from "../client";
import { plural } from "../collab/history-panel";
import { Switch } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import { colorFor, resolveName } from "../collab/identity";
import { Overlay } from "../collab/overlay";
import { CollabSession, DocumentDeletedError } from "../collab/session";
import { followViewOnly } from "../collab/view-only";
import { savedRenderer, startCore } from "../core-start";
import { LoadingScreen } from "../loading";
import { api, h } from "../pages/ui";
import type { EditResult, LibSymbolDisplay, LibSymbolRow } from "../protocol";
import { attachTooltip } from "../schematic/drawing-bar";
import { userLibrariesChanged } from "../libraries";
import { libraryProjects, parseLibraryPage, parseUserLibraryPage, type LibraryPageUrl, type RepoInfo } from "../repo-urls";
import { checkSymbol, updateSymbolFields } from "./symbol-checks";
import { symbolProperties } from "./symbol-properties";
import { ShortcutsOverlay, typing } from "../shortcuts-overlay";
import { ThemeController } from "../theme";
import { BoardView } from "../view";
import { LibraryEditor } from "./editor";
import { LibraryHistory } from "./history";
import { ItemPanel } from "./item-panel";
import { askPin } from "./pin-dialog";
import { PinTableDialog } from "./pin-table";
import { SymbolBar } from "./symbol-bar";
import { GRIDS, MIL, SymbolTools } from "./symbol-tools";
import { SymbolKind } from "./symbols";
import { askText } from "./text-dialog";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const status = (text: string) => ($("status").textContent = text);

const client = new CoreClient();
client.on("sharedcopper.core.v1.Log", ({ level, text }) => console[level](`[core] ${text}`));
const loading = new LoadingScreen($("stage"), $("placeholder"), "library");
client.on("sharedcopper.core.v1.LoadProgress", (p) => loading.download(p));

/** The page can't go on: why, in place of the canvas's loading screen. */
function failed(text: string) {
  loading.close();
  $("placeholder").textContent = text;
  $("placeholder").hidden = false;
  status("");
  // (Nothing around it works any more)
  document.body.classList.add("lib-failed");
}

/** Where the library is: a project's file, a user's own, or one of KiCad's. */
type Found = { project: string; path: string } | { user: string; path: string } | { kicad: string };

/** Its message is shown as it is. */
class NoSuchLibrary extends Error {}

/** One of the signed-in user's own libraries, by its path among their files. */
async function findOwn(path: string): Promise<Found> {
  const { user, files } = await api<{ user: string; files: { path: string }[] }>("/api/me/libraries").catch((e: Error & { status?: number }) => {
    throw e.status === 401 ? new Error("Sign in to open your own libraries.") : e;
  });
  if (!files.some((f) => f.path === path || f.path.startsWith(`${path}/`))) {
    throw new NoSuchLibrary(`You don't have a library named ${path.replace(/^libs\/|\.kicad_sym$/g, "")}. Only the person it belongs to can open it.`);
  }
  return { user, path };
}

async function find(page: LibraryPageUrl, repo: RepoInfo): Promise<Found> {
  if (!page.library) {
    const kicad = params.get("kicad");
    if (!kicad) throw new Error("This address names no library.");
    return { kicad };
  }
  for (const at of libraryProjects(repo.projects, page.library)) {
    const { files } = await api<{ files: { path: string }[] }>(`/api/projects/${encodeURIComponent(at.project)}`);
    if (files.some((f) => f.path === at.path || f.path.startsWith(`${at.path}/`))) return at;
  }
  throw new Error(`${page.library} isn't in this repository.`);
}

function crumbs(repo: RepoInfo | null, name: string) {
  const link = (text: string, href: string) => h("a", { className: "repo-crumb", href, text });
  const sep = () => h("span", { className: "repo-crumb-sep", "aria-hidden": "true", text: "/" });
  if (!repo) $("repo-crumbs").replaceChildren(h("span", { className: "repo-crumb", text: "Your libraries" }), sep());
  else $("repo-crumbs").replaceChildren(link(repo.org, `/${encodeURIComponent(repo.org)}`), sep(), link(repo.name, repo.url), sep());
  $("library-name").textContent = name;
  document.title = `${name} · SharedCopper`;
}

/** Everyone here: this page's user first. */
function showPeople(session: CollabSession) {
  $("presence-pill").hidden = false;
  $("conn-dot").classList.toggle("live", session.connected);
  $("conn-dot").classList.toggle("offline", !session.connected);
  const all = [{ name: `${session.name} (you)`, color: session.color }, ...session.peers.values()];
  $("peers-avatars").replaceChildren(
    ...all.slice(0, 5).map((p) => {
      const a = h("span", { className: "peer-avatar", role: "img", "aria-label": p.name, text: (p.name.trim()[0] || "?").toUpperCase() });
      a.style.background = p.color;
      return a;
    }),
  );
  const { pendingCount: n } = session;
  $("sync").textContent = session.ended ? "" : !session.connected ? `Reconnecting…${n ? ` ${plural(n, "change")} waiting` : ""}` : n ? "Saving…" : "Saved";
}

/** The user's other pages in this browser (a schematic's chooser) read their libraries again soon after an edit here. */
function announceEdits(session: CollabSession) {
  let told = session.serverSeq;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tell = () => {
    clearTimeout(timer);
    timer = undefined;
    if (session.serverSeq === told) return;
    told = session.serverSeq;
    userLibrariesChanged();
  };
  session.onChange(() => {
    if (session.serverSeq !== told) timer ??= setTimeout(tell, 3000);
  });
  window.addEventListener("pagehide", tell);
}

/** KiCad's library @a name, as the server has it (scripts/symlib/). */
async function kicadLibrary(name: string) {
  const res = await fetch(`/symlib/libs/${encodeURIComponent(name)}.json`);
  if (res.status === 404) throw new Error(`KiCad has no symbol library named ${name}.`);
  if (!res.ok) throw new Error(`KiCad's library ${name} didn't load (HTTP ${res.status}).`);
  const { symbols } = (await res.json()) as { symbols: Record<string, string> };
  return { files: Object.fromEntries(Object.entries(symbols).map(([n, text]) => [`${n}.kicad_sym`, text])), folder: true };
}

async function open() {
  const own = parseUserLibraryPage(location.pathname);
  const page = own ? null : parseLibraryPage(location.pathname);
  if (!own && !page) throw new Error("This address isn't a library's.");
  const ready = startCore(client, "kicad-web-core").then(() => loading.finish("start"));
  // (Whichever fails first is what the page says; the other mustn't be an unhandled rejection)
  ready.catch(() => {});
  const repo = page && (await api<RepoInfo>(`/api/repos/${encodePath(page.repo)}`));
  const found = own ? await findOwn(own) : await find(page!, repo!);
  const name = "kicad" in found ? found.kicad : found.path.split("/").pop()!.replace(/\.kicad_sym(dir)?$/i, "");
  crumbs(repo, name);
  loading.details({ name });

  let session: CollabSession | null = null;
  let rows: LibSymbolRow[];
  if ("kicad" in found) {
    const files = await kicadLibrary(found.kicad);
    loading.finish("receive");
    await ready;
    rows = (await client.request("sharedcopper.symlibdoc.v1.Open", files)).symbols;
    $("official").hidden = false;
  } else {
    const user = await resolveName(params);
    const s = (session = new CollabSession(client, { doc: "user" in found ? `ulib:${found.user}/${found.path}` : `lib:${found.project}/${found.path}`, name: user, color: params.get("color") || colorFor(user), kind: "library" }));
    const welcome = await s.connect(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`);
    if (!welcome.board) throw new Error("the server's first welcome has no library");
    loading.finish("receive");
    s.reloadWhenNeeded(status, failed);
    await ready;
    const save = new TextDecoder().decode(Uint8Array.from(atob(welcome.board), (c) => c.charCodeAt(0)));
    // (In the session's queue: the edits that follow the welcome apply after it)
    rows = await s.exclusive(async () => (await client.request("sharedcopper.symlibdoc.v1.Open", { save })).symbols);
  }
  loading.finish("open");

  // ---- The canvas
  const themes = new ThemeController();
  const stage = $("stage");
  const themed = () => (stage.dataset.theme = themes.resolved.schematic);
  themed();
  let overlay: Overlay | null = null;
  const kind = new SymbolKind(client, status);
  const view = await BoardView.attach(
    client,
    $("canvas"),
    0,
    {
      onViewChange: () => overlay?.draw(),
      onRenderer: (r) => ($("renderer-status").textContent = r.renderer === "webgpu" ? "WebGPU" : "Cairo"),
    },
    savedRenderer(),
    kind.surface,
    themes.resolved.schematic,
  );
  themes.subscribe(() => {
    themed();
    void client.request("sharedcopper.viewer.v1.Configure", { surface: kind.surface, theme: themes.resolved.schematic }).catch((e) => status(String(e)));
  });
  void themes.hydrate();

  const editor = new LibraryEditor<LibSymbolRow>({
    client,
    kind,
    session,
    view,
    els: {
      list: $("parts"),
      filter: $<HTMLInputElement>("part-filter"),
      count: $("part-count"),
      bar: $("canvas-bar"),
      info: $("part-info"),
      add: $<HTMLButtonElement>("part-new"),
      paste: $<HTMLButtonElement>("part-paste"),
      undo: $<HTMLButtonElement>("undo"),
      redo: $<HTMLButtonElement>("redo"),
      empty: $("parts-empty"),
    },
    status,
    onShow: (row) => {
      const url = new URL(location.href);
      if (row) url.searchParams.set("symbol", row.name);
      else url.searchParams.delete("symbol");
      history.replaceState(null, "", url);
      overlay?.draw();
    },
    onChange: () => void tools.refresh().catch((e) => status(String(e))),
    toolKey: (e) => tools.key(e),
    toolPaste: (text) => tools.paste(text),
  });

  kind.dialogs = {
    properties: (row) => symbolProperties({ client, editor, row, status }).catch((e) => status(String(e))),
    check: (row) => checkSymbol(client, row, tools.grid).catch((e) => status(String(e))),
    derive: (row) => editor.derive(row),
    updateFields: (row) => updateSymbolFields(client, editor, row).catch((e) => status(String(e))),
    flatten: async (row) => {
      const error = await editor.apply(() => client.request("sharedcopper.symlibdoc.v1.Properties", { op: "flatten", kiid: row.kiid }) as Promise<EditResult>);
      status(error || `${row.name} has its own pins and graphics now.`);
    },
  };

  // ---- The canvas's tools, and what they select
  const ownEditable = () => editor.editable && !!editor.current && !editor.current.parent;
  const panel = new ItemPanel({
    client,
    host: $("item-info"),
    menuHost: document.body,
    editable: () => editor.editable,
    act: (e) => tools.act(e),
    properties: () => tools.properties(),
    arcEdit: (mode) => tools.setArcEditMode(mode),
    status,
  });
  const pinTable = h("button", { type: "button", text: "Pin Table…", onclick: () => void openPinTable() });
  const syncPins = new Switch("Sync Pins", true, (on) => void tools.syncPins(on));
  const viewMenu = h("button", { type: "button", "aria-haspopup": "menu", text: "View", onclick: () => openView() });
  $("canvas-tools").append(pinTable, syncPins.el, viewMenu);
  attachTooltip(syncPins.el, "An edit to a pin also changes the matching pins in the other units", stage);
  const openPinTable = () =>
    new PinTableDialog({ client, session, row: editor.current!, editable: ownEditable(), selection: tools.selection, status }).open().catch((e) => status(String(e)));
  // (KiCad's defaults)
  const display: LibSymbolDisplay = { pinTypes: true, hiddenPins: true, hiddenFields: true };
  const menu = new PopupMenu(document.body);
  const openView = () => {
    const r = viewMenu.getBoundingClientRect();
    const on = (label: string, yes?: boolean) => label + (yes ? " ✓" : "");
    menu.open({
      at: { x: r.left, y: r.bottom + 4 },
      label: "View",
      returnFocus: viewMenu,
      items: [
        { id: "pinTypes", label: on("Pin Electrical Types", display.pinTypes) },
        { id: "hiddenPins", label: on("Hidden Pins", display.hiddenPins) },
        { id: "hiddenFields", label: on("Hidden Fields", display.hiddenFields) },
        "separator",
        { id: "grid", label: "Grid", submenu: GRIDS.map((g) => ({ id: `grid:${g}`, label: on(`${g} mil (${(g * MIL) / 1e6} mm)`, tools.grid === g * MIL) })) },
      ],
      onChoose: (id) => {
        if (id.startsWith("grid:")) return void tools.setGrid(Number(id.slice(5)) * MIL).catch((e) => status(String(e)));
        const key = id as "pinTypes" | "hiddenPins" | "hiddenFields";
        display[key] = !display[key];
        void client.request("sharedcopper.symlibdoc.v1.SetDisplay", display).catch((e) => status(String(e)));
      },
    });
  };
  let dragBox: { bbox: [number, number, number, number]; kiids: string[] } | null = null;
  const tools = new SymbolTools({
    client,
    view,
    session,
    host: $("canvas"),
    editable: () => editor.editable && !!editor.current,
    ownEditable,
    status,
    onSelection: (r) => {
      editor.presence({ selection: r.selection, boxes: r.boxes ?? [], drag: null });
      void panel.show(r.selection, r.points?.arcEditMode).catch((e) => status(String(e)));
    },
    onPointer: (w) => editor.presence({ cursor: { x: Math.round(w.x), y: Math.round(w.y) } }, true),
    onMoving: (from, to) => {
      const boxes = tools.boxes;
      if (!dragBox && boxes.length) {
        const x = Math.min(...boxes.map((b) => b[0]));
        const y = Math.min(...boxes.map((b) => b[1]));
        dragBox = { kiids: tools.selection, bbox: [x, y, Math.max(...boxes.map((b) => b[0] + b[2])) - x, Math.max(...boxes.map((b) => b[1] + b[3])) - y] };
      }
      const drag = to && dragBox ? { ...dragBox, dx: Math.round(to.x - from.x), dy: Math.round(to.y - from.y) } : null;
      editor.presence({ drag, ...(to ? { cursor: { x: Math.round(to.x), y: Math.round(to.y) } } : {}) }, !!to);
      if (!to) dragBox = null;
    },
    pinDialog: askPin,
    unitName: (unit) => editor.current?.unitNames[unit - 1] ?? `unit ${unit}`,
    askText,
    actions: async () => {
      await panel.show(tools.selection, tools.points?.arcEditMode);
      return panel.actions();
    },
    onProperties: () => panel.focus(),
    onSettings: (r) => {
      $("canvas-tools").hidden = !editor.current;
      $("canvas-draw").hidden = !ownEditable();
      // (A derived symbol's pins are its parent's)
      pinTable.hidden = !editor.current || !!editor.current.parent;
      syncPins.el.hidden = !ownEditable() || !r.syncable;
      syncPins.set(!!r.syncPins);
    },
    onTool: () => bar.sync(),
  });
  const bar = new SymbolBar(tools, $("canvas-draw"), $("draw-hint"), stage);
  view.tool = tools;
  kind.onView = () => {
    editor.presence({ cursor: null, selection: [], boxes: [], drag: null });
    overlay?.draw();
    void tools.refresh().catch((e) => status(String(e)));
  };
  $<HTMLButtonElement>("fit").addEventListener("click", () => view.fit());
  let shortcuts: ShortcutsOverlay | null = null;
  const openShortcuts = () => (shortcuts ??= new ShortcutsOverlay()).open("Symbol editor");
  $<HTMLButtonElement>("help-btn").addEventListener("click", openShortcuts);
  window.addEventListener("keydown", (e) => {
    if (e.key !== "?" || typing(e) || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    openShortcuts();
  });

  if (session) {
    const s = session;
    overlay = new Overlay($("canvas"), view, s, (p) => !!editor.current && p.sheet === editor.current.kiid && p.drawing === kind.drawing);
    followViewOnly(s, () => {});
    const people = () => {
      showPeople(s);
      overlay?.draw();
    };
    s.onChange(people);
    people();
    const box = $<HTMLDetailsElement>("history");
    box.hidden = false;
    if (!("kicad" in found)) {
      const history = "user" in found ? "/api/me/libraries/history" : `/api/projects/${encodeURIComponent(found.project)}/library/history`;
      new LibraryHistory(s, { history, path: found.path, own: "user" in found }, box, status);
    }
    if ("user" in found) announceEdits(s);
  }

  const wanted = params.get("symbol");
  const there = await editor.open(rows, wanted);
  await view.drawn();
  loading.finish("draw");
  // (It covers the canvas, and is for what went wrong)
  $("placeholder").hidden = true;
  document.body.classList.remove("lib-loading");
  status(there ? "Ready" : `${wanted} isn't in this library.`);
  // For the browser tests (app/test/library-editor.mjs)
  Object.assign(window, { sharedcopperLibrary: { client, session, editor, view, tools, panel } });
}

open().catch((e) => {
  console.error(e);
  failed(e instanceof DocumentDeletedError || e instanceof NoSuchLibrary ? e.message : `Couldn't open this library: ${(e as Error).message}`);
});
