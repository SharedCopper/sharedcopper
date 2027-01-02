// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The drawing sheet editor's page (repo-urls.ts: /<org>/<repo>/-/drawing-sheets/<path of the .kicad_wks>): KiCad's
// drawing sheet editor (pl_editor) for a project's drawing sheet, edited together. The document is the core's
// (core-harness/src/wks_document.h); this draws it (view.ts), and puts the tools, the list of items, and the properties
// around it.

// (First: the feedback dialog's recent errors start here)
import "../feedback/errors";
import "../library/library.css";
import "./sheet.css";
import { CoreClient } from "../client";
import { TextClipboard } from "../clipboard";
import { Segmented } from "../collab/controls";
import { colorFor, resolveName } from "../collab/identity";
import { ImportGraphicsDialog } from "../collab/import-dialog";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { Overlay } from "../collab/overlay";
import type { PresenceState } from "../collab/protocol";
import { CollabSession, DocumentDeletedError } from "../collab/session";
import { keepEdits } from "../collab/unsent";
import { followViewOnly } from "../collab/view-only";
import { startCore } from "../core-start";
import { $, failed, join, people, showConnection, status } from "../doc-page";
import { commandTip, keyed, pressControl, tooltipsOf } from "../keys/controls";
import { CommandSearch } from "../command-search/box";
import { aboutSelection, commandSource, VIEW_ONLY } from "../command-search/entries";
import { keys } from "../keys/keys";
import { LibraryHistory } from "../library/history";
import { ToolBar } from "../collab/tool-bar";
import { LoadingScreen } from "../loading";
import { api, h } from "../pages/ui";
import { ToolPointer } from "../pointers/pointer";
import { sheetPointer } from "../pointers/when";
import type { PageState, SheetDrawing, SheetDrawnItem, SheetDrawRequest, SheetEdit, SheetItemPatch, SheetPatches } from "../protocol";
import { libraryProjects, parseDrawingSheetPage, type RepoInfo } from "../repo-urls";
import { ShortcutsOverlay, typing } from "../shortcuts-overlay";
import { ThemeController } from "../theme";
import { CANCEL, forSelection, TouchBar } from "../touch-bar";
import { boxAround, CORNERS, describe, pointAt, type Box } from "./geometry";
import { SheetList } from "./list";
import { SheetPanel } from "./panel";
import { openPageDialog, pageName } from "./preview-page";
import { pageFor, rememberPage } from "./remembered-page";
import { DELETE_HINT } from "../collab/delete-items";
import { GRIDS, SheetTools, type SheetTool } from "./tools";
import { SheetView } from "./view";
import { tapText } from "../fingers";
import { PhonePanes, showInstead } from "../phone-panes";

const NM = 1e6;
const IMAGES = ".png,.jpg,.jpeg,.bmp,.gif";
const params = new URLSearchParams(location.search);
const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

const client = new CoreClient();
client.on("sharedcopper.core.v1.Log", ({ level, text }) => console[level](`[core] ${text}`));
const loading = new LoadingScreen($("stage"), $("placeholder"), "drawing sheet");
client.on("sharedcopper.core.v1.LoadProgress", (p) => loading.download(p));
tooltipsOf(document.querySelector<HTMLElement>(".toolbar")!);

type ProjectRecord = { name: string; files: { path: string; bytes?: number }[] };

/** The project the drawing sheet is a file of, and its path there. */
async function find(sheet: string, repo: RepoInfo) {
  for (const at of libraryProjects(repo.projects, sheet)) {
    const project = await api<ProjectRecord>(`/api/projects/${encodeURIComponent(at.project)}`);
    if (project.files.some((f) => f.path === at.path)) return { ...at, name: project.name };
  }
  throw new Error(`${sheet} isn't in this repository.`);
}

/** The project's text variables, for the texts that have them (none when they can't be read). */
async function textVariables(project: string, name: string): Promise<Record<string, string>> {
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}/files/${encodeURIComponent(name)}.kicad_pro`);
  if (!res.ok) return {};
  const pro = (await res.json().catch(() => null)) as { text_variables?: Record<string, string> } | null;
  return pro?.text_variables ?? {};
}

const toBase64 = (file: Blob) =>
  new Promise<string>((done, refuse) => {
    const r = new FileReader();
    r.onload = () => done((r.result as string).replace(/^[^,]*,/, ""));
    r.onerror = () => refuse(r.error);
    r.readAsDataURL(file);
  });

function pickFile(accept: string): Promise<File | null> {
  return new Promise((done) => {
    const input = h("input", { type: "file", accept });
    input.addEventListener("change", () => done(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => done(null));
    input.click();
  });
}

async function open() {
  const at = parseDrawingSheetPage(location.pathname);
  if (!at) throw new Error("This address isn't a drawing sheet's. Open one from Page Settings in a board or schematic.");
  const ready = startCore(client, "kicad-web-core").then(() => loading.finish("start"));
  // (Whichever fails first is what the page says; the other mustn't be an unhandled rejection)
  ready.catch(() => {});
  const repo = await api<RepoInfo>(`/api/repos/${encodePath(at.repo)}`);
  const found = await find(at.sheet, repo);
  const name = found.path.split("/").pop()!;
  const link = (text: string, href: string) => h("a", { className: "repo-crumb", href, text });
  const sep = () => h("span", { className: "repo-crumb-sep", "aria-hidden": "true", text: "/" });
  $("repo-crumbs").replaceChildren(link(repo.org, `/${encodeURIComponent(repo.org)}`), sep(), link(repo.name, repo.projects.find((p) => p.id === found.project)?.url ?? repo.url), sep());
  const back = $<HTMLAnchorElement>("back");
  back.href = $("repo-crumbs").querySelector<HTMLAnchorElement>("a:last-of-type")!.href;
  back.hidden = false;
  $("library-name").textContent = name;
  document.title = `${name} · ${repo.name} · SharedCopper`;
  loading.details({ name });

  const doc = `lib:${found.project}/${found.path}`;
  const user = await resolveName(params);
  const session = new CollabSession(client, { doc, name: user, color: params.get("color") || colorFor(user), kind: "drawing-sheet" });
  const [save, vars] = await Promise.all([join(session), textVariables(found.project, found.name)]);
  loading.finish("receive");
  session.reloadWhenNeeded(status, (text) => failed(loading, text));
  await ready;
  // (In the session's queue: the edits that follow the welcome apply after it)
  await session.exclusive(() => client.request("sharedcopper.sheetdoc.v1.Open", { save }));
  const choices = await client.request("sharedcopper.sheetdoc.v1.Choices", {});
  loading.finish("open");

  // ---- The page and what is on it
  const stage = $("stage");
  const host = $("canvas");
  const themes = new ThemeController();
  const view = new SheetView(host);
  let page = pageFor(doc, repo.name);
  /** The page's own: which page, and whether texts show their variables. */
  const shows = { first: true, variables: false };
  const editable = () => !session.readOnly && !session.ended;

  const request = (more: Partial<SheetDrawRequest>): SheetDrawRequest => ({
    page,
    firstPage: shows.first,
    pageNumber: shows.first ? "1" : "2",
    pageCount: 2,
    fileName: `${found.name}.kicad_sch`,
    sheetName: shows.first ? "" : "Power",
    sheetPath: shows.first ? "/" : "/Power/",
    edit: shows.variables,
    vars,
    known: [...view.images.keys()],
    ...more,
  });
  const draw = (more: Partial<SheetDrawRequest>) => client.request("sharedcopper.sheetdoc.v1.Draw", request(more));

  let painted: SheetDrawing;
  const paint = (d: SheetDrawing) => {
    painted = d;
    view.paint(d);
    tools.painted(d);
    showSelection();
  };
  let painting: Promise<void> | null = null;
  let again = false;
  /** The page as it is now; what changes meanwhile is drawn before this is over. */
  const refresh = (): Promise<void> => {
    again = true;
    return (painting ??= (async () => {
      while (again) {
        again = false;
        const d = await draw({});
        if (d.ok) paint(d);
        else status(d.error ?? "Couldn't draw the page.");
      }
    })().finally(() => (painting = null)));
  };

  /** What is on its way (for the browser tests: idle()). */
  const working = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>) => {
    working.add(p);
    void p.finally(() => working.delete(p)).catch(() => {});
    return p;
  };
  const apply = async (e: Omit<SheetEdit, "op">): Promise<{ kiids: string[]; error: string }> => {
    const r = await session.edit(() => client.request("sharedcopper.sheetdoc.v1.Edit", { op: "edit", ...e }));
    if (!r.ok) return { kiids: [], error: r.error ?? "This change isn't possible." };
    await refresh();
    return { kiids: r.kiids ?? [], error: "" };
  };
  let refused = "";
  const edit = async (e: Omit<SheetEdit, "op">) => {
    const { kiids, error } = await track(apply(e));
    if (error || refused) status(error);
    refused = error;
    return error ? null : kiids;
  };

  // ---- What others see of this page
  const presence = (state: PresenceState) => session.presence(state);
  const nm = (b: Box) => b.map((v) => Math.round(v * NM)) as Box;

  // On a phone, one at a time under the page: the items, the properties, or the history
  const layout = document.querySelector<HTMLElement>(".lib-layout")!;
  const panes = new PhonePanes(
    layout,
    $("stage"),
    "sheet",
    [
      { id: "items", label: "Items", els: [layout.querySelector<HTMLElement>(".lib-side")!] },
      { id: "properties", label: "Properties", els: [$("item-info")] },
      { id: "history", label: "History", els: [$("history")] },
    ],
    "items",
  );
  /** Items are being picked in the list, which stays. */
  let listing = false;
  const focusPanel = () => {
    panes.show("properties");
    panel.focus();
  };

  /** Where the pointer is, measured from the corner the grid starts from. */
  const showPointer = () => {
    const p = tools.pointer;
    const box = tools.shapeSize;
    const [, corner] = CORNERS.find(([c]) => c === tools.corner)!;
    const from = p && pointAt(p, tools.corner, tools.within);
    const mm = (v: number) => v.toFixed(2);
    $("pointer-at").textContent = !from ? "" : box ? `${mm(box.w)} × ${mm(box.h)} mm` : `X ${mm(from.x)}, Y ${mm(from.y)} mm from the ${corner.toLowerCase()}`;
  };

  const tools: SheetTools = new SheetTools({
    view,
    editable,
    edit,
    draw: (e) => draw(e),
    redraw: () => overlay.draw(),
    onSelection: () => {
      pointer.refresh();
      showSelection();
      list.reveal();
      if (tools.selection.length && !listing) showInstead($("item-info"));
    },
    onTool: () => {
      bar.sync(tools.tool);
      pointer.refresh();
      hint();
    },
    onPointer: (p) => {
      showPointer();
      presence({ cursor: p && { x: Math.round(p.x * NM), y: Math.round(p.y * NM) } });
    },
    onMoving: (d) => presence({ drag: d && { kiids: d.kiids, bbox: nm(d.box), dx: Math.round(d.dx * NM), dy: Math.round(d.dy * NM) } }),
    onGrid: (step) => {
      showGrid();
      status(`Grid: ${step} mm`);
    },
    onEditText: () => {
      panes.show("properties");
      panel.editText();
    },
    onMenu: (e, under) => contextMenu(e, under),
    status,
  });
  view.input = tools;
  const pointer = new ToolPointer(host, themes, "schematic", (mods) => sheetPointer({ ...tools.pointerState, mods, panning: view.panning }));
  view.onPanning = () => pointer.refresh();
  const touchBar = new TouchBar(host, () => {
    if (!editable()) return null;
    if (tools.busy) return [CANCEL];
    if (tools.tool || !tools.selection.length) return null;
    return forSelection("ds", tools.selected.some((i) => i.state.rotation !== undefined) ? ["rotateCcw"] : [], () => {
      const r = host.getBoundingClientRect();
      contextMenu({ clientX: r.left + r.width / 2, clientY: r.bottom - 60 }, []);
    });
  });
  pointer.onRefresh = () => touchBar.refresh();
  const overlay = new Overlay(host, view, session);
  const following = people(session, {
    viewport: () => (view.drawing ? view.viewport() : null),
    turns: () => view.turns,
    setViewport: async (vp) => {
      view.showViewport(vp);
      await new Promise(requestAnimationFrame);
    },
  });
  view.onView = () => {
    overlay.draw();
    following.viewChanged();
  };
  const accent = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  overlay.painters.push((ctx) => tools.paint(ctx, accent(), themes.resolved.schematic === "light"));
  const themed = () => (stage.dataset.theme = themes.resolved.schematic);
  themed();
  themes.subscribe(() => {
    themed();
    overlay.draw();
  });
  void themes.hydrate();

  // ---- The list and the properties
  const list = new SheetList({
    list: $("parts"),
    filter: $<HTMLInputElement>("part-filter"),
    count: $("part-count"),
    empty: $("parts-empty"),
    onSelect: (kiids, last) => {
      listing = true;
      tools.setTool("");
      tools.select(kiids);
      listing = false;
      const item = painted.items.find((i) => i.kiid === last);
      const box = item?.shown && boxAround(item.copies.map((c) => c.box));
      if (box) view.reveal(box);
    },
    onHover: (kiid) => {
      if (tools.hovered === kiid) return;
      tools.hovered = kiid;
      overlay.draw();
    },
  });
  let previewing = Promise.resolve();
  let wanted: SheetPatches | null = null;
  const panel = new SheetPanel({
    host: $("item-info"),
    choices,
    editable,
    frame: () => tools.within,
    // (Typing faster than the core draws: only the last is drawn)
    preview: (set) => {
      const idle = !wanted;
      wanted = set;
      if (!idle) return;
      previewing = previewing.then(async () => {
        const now = wanted!;
        wanted = null;
        const margins = "sheet-setup" in now;
        const d = await draw({ set: now, ...(margins ? {} : { only: Object.keys(now) }) });
        if (!d.ok) return;
        if (margins) view.paint(d);
        else tools.preview(d);
      });
    },
    dropPreview: () => {
      wanted = null;
      void previewing.then(() => paint(painted));
    },
    // (It says itself why something is refused)
    commit: (set) => track(previewing.then(() => apply({ set })).then(({ error }) => error || null)),
    rotate: () => void tools.rotate(90),
    duplicate: () => void duplicate(),
    remove: () => void tools.remove(),
  });
  let boxesTold = "";
  function showSelection() {
    const { selected, selection } = tools;
    list.show(painted.items, selection);
    panel.show(selected, painted.setup);
    showPointer();
    const boxes = selected.filter((i) => i.shown).flatMap((i) => i.copies.map((c) => nm(c.box)));
    const now = JSON.stringify([selection, boxes]);
    if (now === boxesTold) return;
    boxesTold = now;
    presence({ selection, boxes });
  }

  // ---- The clipboard, and files
  const clipboard = new TextClipboard(status);
  const copyText = () => client.request("sharedcopper.sheetdoc.v1.Copy", { kiids: tools.selection }).then((r) => r.text);
  const copy = async () => {
    const n = tools.selection.length;
    if (!n) return;
    await clipboard.write(copyText());
    status(`Copied ${n === 1 ? "1 item" : `${n} items`}`);
  };
  const cut = async () => {
    if (!tools.selection.length || !editable()) return;
    await copy();
    await tools.remove();
  };
  const read = async (text: string, none: string): Promise<SheetItemPatch[] | null> => {
    const r = text ? await client.request("sharedcopper.sheetdoc.v1.Read", { text }) : null;
    if (r?.ok && r.items?.length) return r.items;
    status(none);
    return null;
  };
  const paste = async (text?: string) => {
    if (!editable()) return;
    const items = await read(await clipboard.read(text), "Nothing to paste here. Copy items from a drawing sheet, or an image, first.");
    if (items) await tools.place(items);
  };
  const duplicate = async () => {
    if (!editable() || !tools.selection.length) return;
    const items = await read(await copyText(), "Nothing to duplicate");
    if (items) await tools.place(items);
  };
  const placeImage = async (file: Blob) => {
    if (editable()) await tools.place([{ type: "bitmap", data: await toBase64(file) }], false);
  };
  /** Another drawing sheet's items, where they are there. */
  const append = async (file: File) => {
    const items = await read(await file.text(), `${file.name} isn't a KiCad drawing sheet, or has nothing in it.`);
    if (!items) return;
    const kiids = await edit({ add: items });
    if (!kiids) return;
    tools.setTool("");
    tools.select(kiids);
    status(`Added ${items.length === 1 ? "1 item" : `${items.length} items`} from ${file.name}`);
  };
  const importDialog = new ImportGraphicsDialog({
    target: "drawing-sheet",
    status,
    place: async (text, at) => {
      const items = await read(text, "The file has nothing that a drawing sheet can hold.");
      if (!items) return "The file has nothing that a drawing sheet can hold.";
      // (With Place at, they come where they go)
      if (!at) {
        await tools.place(items);
        return "";
      }
      const kiids = await edit({ add: items });
      if (kiids) tools.select(kiids);
      return kiids ? "" : refused;
    },
  });
  const importGraphics = () => {
    if (editable()) void importDialog.open();
  };

  // ---- The tools
  type BarAction = SheetTool | "image" | "importGraphics" | "append";
  const run = (tool: BarAction) => {
    if (tool === "image") void pickFile(IMAGES).then((f) => f && placeImage(f));
    else if (tool === "importGraphics") importGraphics();
    else if (tool === "append") void pickFile(".kicad_wks").then((f) => f && append(f));
    else tools.setTool(tool);
  };
  const bar = new ToolBar<BarAction>(
    $("canvas-draw"),
    "ds",
    [
      [{ tool: "", label: "Select", icon: "select" }],
      [
        { tool: "line", label: "Draw Lines", icon: "line" },
        { tool: "rect", label: "Draw Rectangles", icon: "rectangle" },
        { tool: "text", label: "Add Text", icon: "text" },
      ],
      [
        { tool: "image", label: "Add Image…", icon: "image" },
        { tool: "importGraphics", label: "Import Graphics…", icon: "importGraphics" },
        { tool: "append", label: "Append Drawing Sheet…", icon: "sheet" },
      ],
      [{ tool: "deleteItems", label: "Delete Items", icon: "eraser" }],
    ],
    stage,
    run,
  );
  const hintText = h("span", { className: "draw-hint-text" });
  const hintEnd = h("button", { type: "button", onclick: () => tools.escape() });
  $("draw-hint").setAttribute("aria-live", "polite");
  $("draw-hint").append(hintText, h("div", { className: "draw-hint-actions" }, hintEnd));
  function hint() {
    const { tool, busy, placingNow } = tools;
    const says = placingNow
      ? "Click to place"
      : tool === "line"
        ? busy ? "Draw Lines: click the end" : "Draw Lines: click the start, or drag"
        : tool === "rect"
          ? busy ? "Draw Rectangles: click the opposite corner" : "Draw Rectangles: click a corner, or drag"
          : tool === "text"
            ? "Add Text: click where it goes"
            : tool === "deleteItems"
              ? DELETE_HINT
              : "";
    $("draw-hint").hidden = !says;
    hintText.textContent = tapText(says);
    hintEnd.textContent = busy ? "Cancel" : "Done";
  }
  bar.sync("");

  // ---- What is shown of it
  const which = new Segmented<"first" | "other">("Page shown", [["first", "First page"], ["other", "Other pages"]], "first", (v) => {
    shows.first = v === "first";
    void refresh();
  });
  const texts = new Segmented<"values" | "variables">("Texts show", [["values", "Values"], ["variables", "Variables"]], "values", (v) => {
    shows.variables = v === "variables";
    void refresh();
  });
  for (const s of [which, texts]) s.el.classList.add("compact");
  commandTip(texts.el, "Show texts as they're printed, or with their variables, such as ${TITLE}", "ds.textsShow", stage);
  keyed(texts.el, "ds.textsShow");
  keyed(which.el, "ds.pageShown");
  const menu = new PopupMenu(document.body);
  const pageBtn = h("button", { type: "button", "aria-haspopup": "dialog", onclick: () => openPageDialog(choices, page, takePage) });
  pageBtn.dataset.control = "page";
  const showPage = () => {
    pageBtn.textContent = `Preview: ${pageName(page)}…`;
    pageBtn.setAttribute("aria-label", `Preview page: ${pageName(page)}`);
  };
  const takePage = (now: PageState) => {
    const resized = JSON.stringify(now.paper) !== JSON.stringify(page.paper);
    page = now;
    rememberPage(doc, page);
    showPage();
    void refresh().then(() => resized && view.fit());
  };
  showPage();
  const gridBtn = h("button", { type: "button", "aria-haspopup": "menu" });
  keyed(gridBtn, "ds.gridNext", { back: "ds.gridPrevious", run: false });
  const showGrid = () => (gridBtn.textContent = `Grid: ${tools.grid} mm`);
  showGrid();
  gridBtn.addEventListener("click", () => {
    const r = gridBtn.getBoundingClientRect();
    menu.open({
      at: { x: r.left, y: r.bottom + 4 },
      label: "Grid",
      returnFocus: gridBtn,
      items: GRIDS.map((g) => ({ id: String(g), label: `${g} mm`, icon: tools.grid === g ? ("check" as const) : undefined })),
      onChoose: (id) => tools.setGrid(Number(id)),
    });
  });
  $("canvas-tools").append(which.el, texts.el, pageBtn, gridBtn);

  function contextMenu(e: { clientX: number; clientY: number }, under: SheetDrawnItem[]) {
    const some = tools.selection.length > 0;
    const write = editable();
    const items: MenuItem[] = [];
    // (What is covered by something else)
    if (under.length > 1)
      items.push({ id: "under", label: "Select", submenu: under.map((i) => ({ id: `select:${i.kiid}`, label: [describe(i.state).what, describe(i.state).detail].filter(Boolean).join(" · ") })) }, "separator");
    if (some && write) items.push({ id: "move", label: "Move", cmd: "ds.move" }, { id: "properties", label: "Properties", cmd: "ds.properties" }, "separator", { id: "cut", label: "Cut", cmd: "ds.cut", icon: "cut" });
    if (some) items.push({ id: "copy", label: "Copy", cmd: "ds.copy", icon: "copy" });
    if (write) items.push({ id: "paste", label: "Paste", cmd: "ds.paste", icon: "paste" });
    if (some && write) items.push({ id: "duplicate", label: "Duplicate", cmd: "ds.duplicate", icon: "duplicate" }, "separator", { id: "delete", label: "Delete", cmd: "ds.delete", icon: "trash", danger: true });
    if (!some) items.push({ id: "all", label: "Select All", cmd: "ds.selectAll" }, { id: "fit", label: "Zoom to Fit", cmd: "view.fit", icon: "fit" });
    menu.open({
      at: { x: e.clientX, y: e.clientY },
      label: "Drawing sheet",
      items,
      onChoose: (id) => {
        if (id.startsWith("select:")) return tools.select([id.slice(7)]);
        const act: Record<string, () => unknown> = { move: () => tools.move(), properties: focusPanel, cut, copy, paste, duplicate, delete: () => tools.remove(), all: () => tools.selectAll(), fit: () => view.fit() };
        void act[id]?.();
      },
    });
  }

  // ---- The keys
  const undo = $<HTMLButtonElement>("undo");
  const redo = $<HTMLButtonElement>("redo");
  const unwind = async (how: "undo" | "redo") => {
    if (!editable()) return;
    if (tools.busy) return tools.escape();
    if (await session[how]()) await refresh();
  };
  undo.addEventListener("click", () => void unwind("undo"));
  redo.addEventListener("click", () => void unwind("redo"));
  $("fit").addEventListener("click", () => view.fit());
  new CommandSearch($("command-search-btn"), [
    commandSource({
      editors: () => ["Drawing sheet editor"],
      state: () => ({ session, selected: tools.selection.length > 0, viewOnly: editable() ? undefined : VIEW_ONLY }),
      ready: (c) => aboutSelection(c) && tools.tool && tools.setTool(""),
      status,
    }),
  ]);
  let shortcuts: ShortcutsOverlay | null = null;
  const openShortcuts = () => (shortcuts ??= new ShortcutsOverlay()).open("Drawing sheet editor");
  $("help-btn").addEventListener("click", openShortcuts);
  window.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]") || menu.isOpen || e.defaultPrevented) return;
    // (Undo is a field's while something typed there isn't an edit yet)
    const unwinds = keys.which(e, ["edit.undo", "edit.redo"]);
    if (typing(e) && !(unwinds && panel.idle(e.target))) return;
    const does = (act: () => unknown) => {
      e.preventDefault();
      void act();
    };
    if (unwinds) does(() => unwind(unwinds === "edit.undo" ? "undo" : "redo"));
    else if (keys.is(e, "ds.importGraphics")) does(importGraphics);
    else if (keys.is(e, "ds.selectAll")) does(() => tools.selectAll());
    else if (keys.is(e, "ds.duplicate")) does(duplicate);
    else if (keys.is(e, "ds.copy")) {
      if (tools.selection.length && !getSelection()?.toString()) does(copy);
    } else if (keys.is(e, "ds.cut")) {
      if (tools.selection.length) does(cut);
    } else if (keys.is(e, "app.shortcuts")) does(openShortcuts);
    else if (keys.is(e, "view.fit")) does(() => view.fit());
    else if (view.trail.key(e)) e.preventDefault();
    else if (keys.is(e, "ds.properties")) does(focusPanel);
    else if (tools.key(e)) e.preventDefault();
    else pressControl(e, "ds");
  });
  // (Ctrl+V: the browser's paste event carries what is on the clipboard, with no permission needed)
  document.addEventListener("paste", (e) => {
    if (typing(e) || document.querySelector("dialog[open]")) return;
    const image = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
    e.preventDefault();
    void (image ? placeImage(image) : paste(e.clipboardData?.getData("text/plain") ?? ""));
  });
  // A file dropped on the page: an image to place, or a drawing sheet's items
  stage.addEventListener("dragover", (e) => e.preventDefault());
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (!file || !editable()) return;
    tools.pointer = view.at(e);
    if (/\.kicad_wks$/i.test(file.name)) void append(file);
    else if (/\.(dxf|svg)$/i.test(file.name)) void importDialog.open().then(() => importDialog.choose(file));
    else if (file.type.startsWith("image/")) void placeImage(file);
    else status(`Can't use ${file.name} here. Drop a PNG, JPEG, BMP, GIF, DXF, SVG, or .kicad_wks file.`);
  });

  // ---- The session
  followViewOnly(session, (readOnly) => {
    if (readOnly) tools.setTool("");
    $("canvas-draw").hidden = readOnly;
    undo.hidden = redo.hidden = readOnly;
    if (painted) showSelection();
  });
  let seen = "";
  const follow = () => {
    showConnection(session);
    undo.disabled = !session.canUndo;
    redo.disabled = !session.canRedo;
    overlay.draw();
    const now = `${session.serverSeq}/${session.rejected.length}`;
    if (now === seen) return;
    seen = now;
    void refresh();
  };
  painted = await draw({});
  if (!painted.ok) throw new Error(painted.error ?? "the page could not be drawn");
  paint(painted);
  view.fit();
  session.onChange(follow);
  follow();
  const box = $<HTMLDetailsElement>("history");
  box.hidden = false;
  new LibraryHistory(session, { history: `/api/projects/${encodeURIComponent(found.project)}/library/history`, path: found.path, own: false }, box, status);
  loading.finish("draw");
  $("canvas-tools").hidden = false;
  // (It covers the canvas, and is for what went wrong)
  $("placeholder").hidden = true;
  document.body.classList.remove("lib-loading");
  status("Ready");
  session.onNotice = status;
  void keepEdits(session);
  // For the browser tests (app/test/drawing-sheet.mjs)
  Object.assign(window, { sharedcopperSheet: { client, session, view, tools, panel, pointer, importDialog, refresh, idle: async () => { while (working.size) await Promise.allSettled(working); }, painted: () => painted, showPage: (first: boolean) => which.set(first ? "first" : "other", true) } });
}

open().catch((e) => {
  console.error(e);
  failed(loading, e instanceof DocumentDeletedError ? e.message : `Couldn't open this drawing sheet: ${(e as Error).message}`);
});
