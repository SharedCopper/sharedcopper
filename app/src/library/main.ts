// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The library editor's page (repo-urls.ts: /<org>/<repo>/-/symbols/<library path>, or ?kicad=<name> for one of KiCad's
// libraries, /<org>/-/symbols/<name> for an organization's, and /settings/symbols/<name> for one of the user's own; the
// same with "footprints"): finds the library,
// joins its document (or reads KiCad's), and puts the editor (editor.ts), the canvas, and the history around it. What
// depends on the kind of library is its page's (page.ts). plans/symbol-editor.md, plans/footprint-editor.md

// (First: the feedback dialog's recent errors start here)
import "../feedback/errors";
import "./library.css";
import { CoreClient } from "../client";
import { footprintFieldChooser } from "../collab/footprint-chooser";
import { FootprintLibrary } from "../collab/footprints";
import { colorFor, resolveName } from "../collab/identity";
import { Overlay } from "../collab/overlay";
import { CollabSession, DocumentDeletedError } from "../collab/session";
import { keepEdits } from "../collab/unsent";
import { followViewOnly } from "../collab/view-only";
import { savedRenderer, startCore } from "../core-start";
import { $, failed, join, people, showConnection, status } from "../doc-page";
import type { Follow } from "../collab/follow";
import type { FieldsPanel } from "../fields/panel";
import { tooltipsOf } from "../keys/controls";
import { CommandSearch } from "../command-search/box";
import { aboutSelection, commandSource, VIEW_ONLY } from "../command-search/entries";
import { keys } from "../keys/keys";
import { LoadingScreen } from "../loading";
import { api, h } from "../pages/ui";
import { libraryOrg, libraryPagesOf, PageLibraries, userLibrariesChanged, type LibraryAt } from "../libraries";
import { openedFrom } from "../placed";
import { browserUrl, isBrowserPath, libraryProjects, parseLibraryPage, parseOwnedLibraryPage, type LibraryPageUrl, type RepoInfo } from "../repo-urls";
import { ShortcutsOverlay, typing } from "../shortcuts-overlay";
import { ThemeController } from "../theme";
import { BoardView } from "../view";
import { LibraryBrowser } from "./browse";
import { LibraryCompareFile } from "./compare-file";
import { DesignsPanel } from "./designs";
import { LibraryEditor, type PartRow } from "./editor";
import { libraryFieldsPanel } from "./fields-source";
import { footprintPage } from "./footprint-page";
import { LibraryHistory } from "./history";
import type { LibraryPage, PageTools } from "./page";
import { saveCopy } from "./save-copy";
import { symbolPage } from "./symbol-page";
import { PhonePanes } from "../phone-panes";

const params = new URLSearchParams(location.search);
const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

const client = new CoreClient();
client.on("sharedcopper.core.v1.Log", ({ level, text }) => console[level](`[core] ${text}`));
const loading = new LoadingScreen($("stage"), $("placeholder"), "library");
client.on("sharedcopper.core.v1.LoadProgress", (p) => loading.download(p));

tooltipsOf(document.querySelector<HTMLElement>(".toolbar")!);
const layout = document.querySelector<HTMLElement>(".lib-layout")!;
new PhonePanes(
  layout,
  $("stage"),
  "library",
  [
    { id: "parts", label: "Library", els: [layout.querySelector<HTMLElement>(".lib-side")!] },
    { id: "details", label: "Details", els: ["lib-fields", "fp-check", "item-info", "part-info", "part-designs"].map((id) => $(id)) },
    { id: "layers", label: "Layers", els: [$("layers")] },
    { id: "history", label: "History", els: [$("history")] },
  ],
  "parts",
);

/** The kinds of library this page opens. */
const PAGES = [symbolPage({ client, status }), footprintPage({ client, status })];

/** Where the library is: a project's file, an organization's, a user's own, or one of KiCad's; or the page has all that a project uses (null: the
 *  repo has no project there). */
type Found = LibraryAt | { browse: string | null };

/** Its message is shown as it is. */
class NoSuchLibrary extends Error {}

/** An organization's library (@a org: its slug), or one of the signed-in user's own, by its path among their files. */
async function findOwned({ org, library: path }: { org: string | null; library: string }) {
  const server = org ? `/api/orgs/${encodeURIComponent(org)}/libraries` : "/api/me/libraries";
  const { id, name, files } = await api<{ id: string; name: string; files: { path: string }[] }>(server).catch((e: Error & { status?: number }) => {
    if (e.status === 401) throw new NoSuchLibrary(org ? "Sign in to open an organization's libraries." : "Sign in to open your own libraries.");
    if (e.status === 404) throw new NoSuchLibrary("This library doesn't exist, or you aren't a member of the organization it belongs to. Check the link, or ask one of the organization's owners to add you.");
    throw e;
  });
  if (!files.some((f) => f.path === path || f.path.startsWith(`${path}/`))) {
    const library = path.replace(/^libs\/|\.(kicad_sym|pretty)$/g, "");
    throw new NoSuchLibrary(org ? `${name} doesn't have a library named ${library}.` : `You don't have a library named ${library}. Only the person it belongs to can open it.`);
  }
  const at: LibraryAt = org ? { org, path } : { user: id, path };
  return { at, name, doc: `${org ? "olib" : "ulib"}:${id}/${path}`, history: `${server}/history` };
}

async function find(page: LibraryPageUrl, repo: RepoInfo): Promise<Found> {
  if (!page.library) {
    const kicad = params.get("kicad");
    if (kicad) return { kicad };
  }
  if (isBrowserPath(page.library)) {
    const at = repo.projects.find((p) => p.dirPath === page.library);
    if (!at && page.library) throw new Error(`There is no project in ${page.library}.`);
    return { browse: at?.id ?? null };
  }
  for (const at of libraryProjects(repo.projects, page.library)) {
    const { files } = await api<{ files: { path: string }[] }>(`/api/projects/${encodeURIComponent(at.project)}`);
    if (files.some((f) => f.path === at.path || f.path.startsWith(`${at.path}/`))) return at;
  }
  throw new Error(`${page.library} isn't in this repository.`);
}

/** @a owner: whose library it is, on a page that is in no repo. @a all: the page with every library, for a page with one. */
function crumbs(repo: RepoInfo | null, owner: HTMLElement, name: string, kind: string, all: string | null) {
  const link = (text: string, href: string) => h("a", { className: "repo-crumb", href, text });
  const sep = () => h("span", { className: "repo-crumb-sep", "aria-hidden": "true", text: "/" });
  if (!repo) $("repo-crumbs").replaceChildren(owner, sep(), h("span", { className: "repo-crumb", text: kind }), sep());
  else $("repo-crumbs").replaceChildren(link(repo.org, `/${encodeURIComponent(repo.org)}`), sep(), link(repo.name, repo.url), sep(), ...(all ? [link(kind, all), sep()] : []));
  $("library-name").textContent = name;
  document.title = `${name} · ${all || !repo ? kind : repo.name} · SharedCopper`;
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

/** Once the server has every edit made in @a session. */
function allSaved(session: CollabSession): Promise<void> {
  return new Promise((done, refuse) => {
    const timer = setTimeout(() => check(true), 15_000);
    const check = (last = false) => {
      if (session.pendingCount && !last) return;
      clearTimeout(timer);
      off();
      if (session.pendingCount) refuse(new Error("the last edits here aren't saved yet"));
      else done();
    };
    const off = session.onChange(() => check());
    check();
  });
}

async function open() {
  const own = parseOwnedLibraryPage(location.pathname);
  const page = own ? null : parseLibraryPage(location.pathname);
  const lib = PAGES.find((p) => p.pages === (own ?? page)?.kind);
  if (!lib) throw new Error("This address isn't a library's.");
  // (A page of one kind takes only its own parts: which one it is matters no more here)
  await openLibrary(lib as LibraryPage<PartRow>, own, page);
}

async function openLibrary<Row extends PartRow>(lib: LibraryPage<Row>, own: ReturnType<typeof parseOwnedLibraryPage>, page: LibraryPageUrl | null) {
  const ready = startCore(client, "kicad-web-core").then(() => loading.finish("start"));
  // (Whichever fails first is what the page says; the other mustn't be an unhandled rejection)
  ready.catch(() => {});
  const repo = page && (await api<RepoInfo>(`/api/repos/${encodePath(page.repo)}`));
  const owned = own && (await findOwned(own));
  const found = owned ? owned.at : await find(page!, repo!);
  const org = own ? own.org : libraryOrg(repo);
  PageLibraries.of(client).useOrg(org);
  const noun = lib.kind.noun[0].toUpperCase() + lib.kind.noun.slice(1);
  const name = "browse" in found ? `${noun} Library Browser` : "kicad" in found ? found.kicad : found.path.split("/").pop()!.replace(/\.(kicad_sym(dir)?|pretty)$/i, "");
  const project = "project" in found ? found.project : "browse" in found ? found.browse : null;
  const dirPath = repo?.projects.find((p) => p.id === project)?.dirPath;
  const owner = own?.org ? h("a", { className: "repo-crumb", href: `/${encodeURIComponent(own.org)}`, text: owned!.name }) : h("span", { className: "repo-crumb", text: "Your libraries" });
  crumbs(repo, owner, name, "kicad" in found ? `KiCad ${noun.toLowerCase()}s` : `${noun}s`, repo && !("browse" in found) ? browserUrl(repo.url, lib.pages, dirPath ?? "") : null);
  loading.details({ name });

  let session: CollabSession | null = null;
  let browser: LibraryBrowser<Row> | null = null;
  let opened: { rows: Row[]; board: number };
  /** The part the address asks for, and whether it's there. */
  const wanted = params.get(lib.param);
  let there = true;
  if ("browse" in found) {
    loading.finish("receive");
    await ready;
    browser = new LibraryBrowser({ client, page: lib, project, els: { list: $("parts"), search: $("part-filter"), count: $("part-count"), empty: $("parts-empty") }, status });
    const first = await browser.start(params.get("library"), wanted);
    there = first.found;
    opened = first;
  } else if ("kicad" in found) {
    const kicad = await lib.kicad(found.kicad);
    loading.finish("receive");
    await ready;
    opened = await lib.open({ kicad });
    $("official").hidden = false;
  } else {
    const user = await resolveName(params);
    const s = (session = new CollabSession(client, { doc: owned?.doc ?? `lib:${project}/${found.path}`, name: user, color: params.get("color") || colorFor(user), kind: lib.session }));
    const save = await join(s);
    loading.finish("receive");
    s.reloadWhenNeeded(status, (text) => failed(loading, text));
    await ready;
    // (In the session's queue: the edits that follow the welcome apply after it)
    opened = await s.exclusive(() => lib.open({ save }));
  }
  loading.finish("open");

  // ---- The canvas
  const themes = new ThemeController();
  const stage = $("stage");
  const themed = () => themes.dress(stage, lib.canvas);
  themed();
  let overlay: Overlay | null = null;
  let follow: Follow | null = null;
  const { kind } = lib;
  const view = await BoardView.attach(
    client,
    $("canvas"),
    opened.board,
    {
      onViewChange: () => {
        overlay?.draw();
        follow?.viewChanged();
      },
      onRenderer: (r) => ($("renderer-status").textContent = r.renderer === "webgpu" ? "WebGPU" : "Cairo"),
    },
    savedRenderer(),
    kind.surface,
    themes.look(lib.canvas).theme,
  );
  themes.subscribe(() => {
    themed();
    void client.request("sharedcopper.viewer.v1.Configure", { surface: kind.surface, theme: themes.look(lib.canvas).theme }).catch((e) => status(String(e)));
  });
  void themes.hydrate();

  /** Where the part shown is. */
  const partAt = (): LibraryAt | null => browser?.at ?? ("browse" in found ? null : found);
  const pages = libraryPagesOf(lib.pages, repo, dirPath, org);
  const placedItem = params.get("for");
  const designs = new DesignsPanel({ host: $("part-designs"), item: placedItem, saved: () => (session ? allSaved(session) : Promise.resolve()), status });
  let tools: PageTools | null = null;
  let fields: FieldsPanel | null = null;
  const editor = new LibraryEditor<Row>({
    client,
    kind,
    session,
    view,
    els: {
      // (The browser's list is its own: library-tree.ts)
      list: browser ? h("div") : $("parts"),
      filter: browser ? h("input") : $<HTMLInputElement>("part-filter"),
      count: browser ? h("span") : $("part-count"),
      bar: $("canvas-bar"),
      info: $("part-info"),
      add: $<HTMLButtonElement>("part-new"),
      paste: $<HTMLButtonElement>("part-paste"),
      undo: $<HTMLButtonElement>("undo"),
      redo: $<HTMLButtonElement>("redo"),
      empty: browser ? h("p") : $("parts-empty"),
    },
    status,
    library: browser
      ? () => {
          const at = browser.at;
          const part = browser.part!;
          const page = !at || "kicad" in at ? null : "project" in at ? pages.project(at.path, part.name) : "org" in at ? pages.org(at.path, part.name) : pages.user(at.path, part.name);
          return { name: part.library.nickname + (at && "kicad" in at ? " (KiCad's)" : ""), edit: page && placedItem ? openedFrom(page, placedItem) : page };
        }
      : undefined,
    onShow: (row) => {
      const url = new URL(location.href);
      if (browser?.part) url.searchParams.set("library", browser.part.library.nickname);
      if (row) url.searchParams.set(lib.param, row.name);
      else url.searchParams.delete(lib.param);
      history.replaceState(null, "", url);
      overlay?.draw();
      follow?.viewChanged();
      void fields?.followSelection().catch((e) => status(String(e)));
      const at = partAt();
      designs.show(row && at && { kind: lib.pages === "symbols" ? "symbol" : "footprint", at, name: row.name });
    },
    onChange: () => void Promise.all([tools?.refresh(), fields?.refresh()]).catch((e) => status(String(e))),
    toolKey: (e) => tools?.key(e) ?? false,
    toolPaste: async (text) => (await tools?.paste(text)) ?? false,
    saveCopy: (part) => {
      const onSaved = () => void (browser && PageLibraries.of(client).reload().then(() => browser.refresh()).catch((e) => status(String(e))));
      return saveCopy({ kind: lib.pages, noun: lib.kind.noun, repo, project, org, here: partAt(), placedItem, user: () => resolveName(params), status, onSaved }, part);
    },
  });
  if (project && !browser) PageLibraries.of(client).useProject(project, "footprint");
  const footprintPages = libraryPagesOf("footprints", repo, dirPath, org);
  const chooseFootprint = footprintFieldChooser(new FootprintLibrary(client, new URL("/fplib/", location.href).href), () => footprintPages);
  const over = (overlay = new Overlay($("canvas"), view, session ?? { peers: new Map() }, (p) => !!editor.current && p.sheet === editor.current.kiid && p.drawing === kind.drawing));
  tools = await lib.tools({ client, status, editor, view, session, browsing: !!browser, project, at: partAt, symbolPages: libraryPagesOf("symbols", repo, dirPath, org), stage, themes, chooseFootprint, redraw: () => over.draw(), painters: over.painters });

  if (!browser) {
    const kind = lib.pages === "symbols" ? "symbol" : "footprint";
    fields = libraryFieldsPanel({ client, kind, editor: editor as unknown as LibraryEditor<PartRow>, session, name, host: $("lib-fields"), button: $<HTMLButtonElement>("part-fields"), fit: () => void view.fit(), status });
    new LibraryCompareFile({ client, noun: kind, name, button: $<HTMLButtonElement>("part-compare"), session, status });
  }

  $<HTMLButtonElement>("fit").addEventListener("click", () => view.fit());
  new CommandSearch($("command-search-btn"), [
    commandSource({
      editors: () => [lib.editor],
      state: () => ({
        session,
        selected: tools!.selected(),
        viewOnly: editor.editable ? undefined : VIEW_ONLY,
        stopped: editor.current ? undefined : `No ${kind.noun} is shown`,
      }),
      ready: async (c) => {
        // (With the focus in the list, the keys are about the part, not what is on the canvas)
        if ($("parts").contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
        if (aboutSelection(c)) await tools!.select();
      },
      unfit: (id) => !!tools!.unfit?.(id),
      blocked: (id) => tools!.blocked?.(id),
      status,
    }),
  ]);
  let shortcuts: ShortcutsOverlay | null = null;
  const openShortcuts = () => (shortcuts ??= new ShortcutsOverlay()).open(lib.editor);
  $<HTMLButtonElement>("help-btn").addEventListener("click", openShortcuts);
  window.addEventListener("keydown", (e) => {
    if (!keys.is(e, "app.shortcuts") || typing(e) || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    openShortcuts();
  });

  if (session) {
    const s = session;
    followViewOnly(s, () => {});
    const changed = () => {
      showConnection(s);
      over.draw();
    };
    s.onChange(changed);
    changed();
    follow = people(s, {
      viewport: () => view.viewport(),
      setViewport: (vp) => view.showViewport(vp),
      turns: () => view.turns,
      sheet: () => ({ sheet: editor.current?.kiid ?? "", drawing: kind.drawing }),
      showSheet: (part, drawing) => editor.showPart(part, drawing),
    });
    const box = $<HTMLDetailsElement>("history");
    box.hidden = false;
    if ("path" in found) {
      const history = owned?.history ?? `/api/projects/${encodeURIComponent(project!)}/library/history`;
      new LibraryHistory(s, { history, path: found.path, own: "user" in found }, box, status);
    }
    if ("user" in found) announceEdits(s);
  }

  if (browser) {
    browser.onShow = async ({ part, opened }) => {
      if (opened) await view.showBoard(opened.board);
      await editor.replace(opened?.rows ?? editor.rows, part.name);
      await tools?.refresh();
    };
    await editor.open(opened.rows, browser.part!.name);
  } else there = await editor.open(opened.rows, wanted);
  await view.drawn();
  loading.finish("draw");
  // (It covers the canvas, and is for what went wrong)
  $("placeholder").hidden = true;
  document.body.classList.remove("lib-loading");
  status(there ? "Ready" : wanted ? `${wanted} isn't in this library.` : `No library named ${params.get("library")} was found.`);
  if (session) {
    session.onNotice = status;
    void keepEdits(session);
  }
  // For the browser tests (app/test/library-editor.mjs)
  Object.assign(window, { sharedcopperLibrary: { client, session, editor, view, browser, fields, ...tools.test } });
}

open().catch((e) => {
  console.error(e);
  failed(loading, e instanceof DocumentDeletedError || e instanceof NoSuchLibrary ? e.message : `Couldn't open this library: ${(e as Error).message}`);
});
