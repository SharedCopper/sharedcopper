// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The library editor's page (repo-urls.ts: /<org>/<repo>/-/symbols/<library path>, or ?kicad=<name> for one of KiCad's
// libraries): finds the library, joins its document (or reads KiCad's), and puts the editor (editor.ts), the canvas, and
// the history around it. plans/symbol-editor.md

// (First: the feedback dialog's recent errors start here)
import "../feedback/errors";
import "./library.css";
import { CoreClient } from "../client";
import { plural } from "../collab/history-panel";
import { colorFor, resolveName } from "../collab/identity";
import { Overlay } from "../collab/overlay";
import { CollabSession, DocumentDeletedError } from "../collab/session";
import { followViewOnly } from "../collab/view-only";
import { savedRenderer, startCore } from "../core-start";
import { LoadingScreen } from "../loading";
import { api, h } from "../pages/ui";
import type { LibSymbolRow } from "../protocol";
import { libraryProjects, parseLibraryPage, type LibraryPageUrl, type RepoInfo } from "../repo-urls";
import { ThemeController } from "../theme";
import { BoardView } from "../view";
import { LibraryEditor } from "./editor";
import { LibraryHistory } from "./history";
import { SymbolKind } from "./symbols";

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

/** Where the library is: a project's file, or one of KiCad's. */
type Found = { project: string; path: string } | { kicad: string };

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

function crumbs(repo: RepoInfo, name: string) {
  const link = (text: string, href: string) => h("a", { className: "repo-crumb", href, text });
  const sep = () => h("span", { className: "repo-crumb-sep", "aria-hidden": "true", text: "/" });
  $("repo-crumbs").replaceChildren(link(repo.org, `/${encodeURIComponent(repo.org)}`), sep(), link(repo.name, repo.url), sep());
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

/** KiCad's library @a name, as the server has it (scripts/symlib/). */
async function kicadLibrary(name: string) {
  const res = await fetch(`/symlib/libs/${encodeURIComponent(name)}.json`);
  if (res.status === 404) throw new Error(`KiCad has no symbol library named ${name}.`);
  if (!res.ok) throw new Error(`KiCad's library ${name} didn't load (HTTP ${res.status}).`);
  const { symbols } = (await res.json()) as { symbols: Record<string, string> };
  return { files: Object.fromEntries(Object.entries(symbols).map(([n, text]) => [`${n}.kicad_sym`, text])), folder: true };
}

async function open() {
  const page = parseLibraryPage(location.pathname);
  if (!page) throw new Error("This address isn't a library's.");
  const ready = startCore(client, "kicad-web-core").then(() => loading.finish("start"));
  // (Whichever fails first is what the page says; the other mustn't be an unhandled rejection)
  ready.catch(() => {});
  const repo = await api<RepoInfo>(`/api/repos/${encodePath(page.repo)}`);
  const found = await find(page, repo);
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
    const s = (session = new CollabSession(client, { doc: `lib:${found.project}/${found.path}`, name: user, color: params.get("color") || colorFor(user), kind: "library" }));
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
  });
  // A left drag pans; the tools come with the pins (increment 2)
  view.tool = {
    press: async () => false,
    dragMove: () => {},
    dragEnd: () => {},
    click: () => {},
    hover: (w) => editor.presence({ cursor: { x: Math.round(w.x), y: Math.round(w.y) } }, true),
  };
  $<HTMLButtonElement>("fit").addEventListener("click", () => view.fit());

  if (session) {
    const s = session;
    overlay = new Overlay($("canvas"), view, s, (p) => !!editor.current && p.sheet === editor.current.kiid);
    followViewOnly(s, () => {});
    const people = () => {
      showPeople(s);
      overlay?.draw();
    };
    s.onChange(people);
    people();
    const box = $<HTMLDetailsElement>("history");
    box.hidden = false;
    if (!("kicad" in found)) new LibraryHistory(s, found, box, status);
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
  Object.assign(window, { sharedcopperLibrary: { client, session, editor, view } });
}

open().catch((e) => {
  console.error(e);
  failed(e instanceof DocumentDeletedError ? e.message : `Couldn't open this library: ${(e as Error).message}`);
});
