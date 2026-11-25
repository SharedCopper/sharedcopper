// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A KiCad project on the page (/p/<id>, or /b/<id> for a board that came with a project): its
// schematic in the core Worker next to the board, the schematic canvas (pane.ts), the Board /
// Schematic / Split switch, cross-probing as eeschema and pcbnew do it (with KiCad's defaults: on
// selection, centre and zoom on the items, highlight nets), and this user's view of the schematic
// (viewstate.ts: the view shown, the sheet, each sheet's viewport).
//
// The schematic is a collaborative document of the project (M9, "sch:<project id>" on the server):
// the page loads the sheets as the server holds them and applies everyone's edits as they come.

import type { CoreClient } from "../client";
import { CollabSession } from "../collab/session";
import { colorFor } from "../collab/ui";
import type { ItemInfo, Renderer, SheetInfo } from "../protocol";
import type { BoardView, RendererInfo } from "../view";
import { BrowserViewStateStore, ViewStateController, type SchematicView } from "../viewstate";
import { describeHit, SchematicPane, type Viewport } from "./pane";

/** A project as the server lists it (server/src/projects.ts ProjectMeta). */
export interface ProjectInfo {
  id: string;
  name: string;
  title?: string;
  root: string;
  files: { path: string; bytes: number; kind: string }[];
  sheets: SheetInfo[];
  board: string | null;
}

/** What the board side of the page offers the schematic for cross-probing (collab/ui.ts). */
export interface BoardSide {
  view: BoardView;
  select(kiids: string[]): Promise<void>;
  info(kiid: string): Promise<ItemInfo | null>;
  footprintKiid(ref: string): Promise<string | null>;
  /** Nets by name, for highlighting a schematic net on the board. */
  nets(): Promise<Map<string, number>>;
  /** Called with the board's selection (its items) and net highlight (a net code) as they change. */
  listen(onSelection: (items: ItemInfo[]) => void, onHighlight: (net: number) => void): void;
}

export type ViewMode = "board" | "sch" | "split";

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** The board's references in a selection: footprints, and the footprints of pads and fields. */
function refsOf(items: ItemInfo[]) {
  const refs = new Set<string>();
  for (const i of items) {
    if (i.class === "FOOTPRINT" && i.reference) refs.add(i.reference);
    else if (i.parentRef) refs.add(i.parentRef);
  }
  return [...refs];
}

export async function openProject(opts: {
  client: CoreClient;
  project: ProjectInfo;
  /** The view state's user (the name the page goes by). */
  user: string;
  /** The user's colour for presence (default: from the name, as the board's). */
  color?: string;
  board: BoardSide | null;
  renderer: Renderer;
  status(text: string): void;
  describe(text: string): void;
  onRenderer(info: RendererInfo): void;
}) {
  const { client, project, board } = opts;
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

  // ---- The schematic into the core: every file KiCad reads for it (not the board), the sheets as
  // the schematic document holds them now (the welcome), the rest as uploaded
  opts.status(`Loading schematic for ${project.name}…`);
  const wanted = project.files.filter((f) => f.kind !== "board" && f.kind !== "schematic");
  const files: Record<string, ArrayBuffer> = {};
  await Promise.all(
    wanted.map(async (f) => {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/files/${encodePath(f.path)}`);
      if (!res.ok) throw new Error(`${f.path}: HTTP ${res.status}`);
      files[f.path] = await res.arrayBuffer();
    }),
  );
  const session = new CollabSession(client, {
    doc: `sch:${project.id}`,
    name: opts.user,
    color: opts.color ?? colorFor(opts.user),
    kind: "schematic",
  });
  const welcome = await session.connect(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`);
  if (!welcome.board) throw new Error("the server's first welcome has no schematic");
  const sheetsB64 = welcome.board;
  session.reloadWhenNeeded(opts.status);
  // Loaded inside the session's queue: the edits that follow the welcome apply after it
  const opened = await session.exclusive(async () => {
    const enc = new TextEncoder();
    const sheets = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(sheetsB64), (c) => c.charCodeAt(0)))) as Record<string, string>;
    for (const [path, text] of Object.entries(sheets)) files[path] = enc.encode(text).buffer as ArrayBuffer;
    return client.request("kicadweb.sch.v1.Open", { files, root: project.root }, Object.values(files));
  });

  // ---- The page around it
  document.body.classList.add("project");
  if (!board) document.body.classList.add("sch-only");
  const stages = $("stages");
  const schStage = $("sch-stage");
  const modeSwitch = $("view-switch");
  schStage.hidden = false;
  $("sheets-panel").hidden = false;
  modeSwitch.hidden = !board;
  $("project-name").textContent = project.title || project.name;

  const viewState = new ViewStateController(new BrowserViewStateStore(), { user: opts.user, board: `project:${project.id}` });
  const saved: SchematicView = structuredClone(viewState.state.schematic ?? {});
  const patch = (change: Partial<SchematicView>) =>
    viewState.patch({ schematic: { ...(viewState.state.schematic ?? {}), ...change } });

  /**
   * Changes this page is making to the board for the schematic: the board's selection and highlight
   * events they cause are not cross-probed back. (The schematic side needs no such guard: a probe from
   * the board selects and highlights quietly.)
   */
  let toBoardDepth = 0;
  const pane = new SchematicPane(
    client,
    $("sch-canvas"),
    { crumbs: $("sch-crumbs"), tree: $("sheet-tree"), info: $("sch-info"), up: $<HTMLButtonElement>("sch-up") },
    {
      onSymbols: (refs) => void toBoard(refs),
      onNet: (net) => void netToBoard(net),
      onSheet: (sheet) => {
        patch({ sheet: sheet.path });
        opts.status(`Sheet ${pane.sheetLabel(sheet)} (page ${sheet.page})`);
      },
      onViewChange: () => saveViewport(),
      onRenderer: opts.onRenderer,
      status: opts.status,
      describe: opts.describe,
    },
    !!board,
  );
  await pane.attach(opened.sheets, opts.renderer);

  // ---- Board / Schematic / Split (a segmented control: arrows move, as a radio group)
  const modes = [...modeSwitch.querySelectorAll<HTMLButtonElement>("[role=radio]")];
  let mode: ViewMode = "board";
  /** Which canvas keys go to in Split: the one last pressed in. */
  let active: "board" | "sch" = "sch";
  const narrow = () => matchMedia("(max-width: 900px)").matches;
  const setMode = (m: ViewMode, save = true) => {
    if (!board) m = "sch";
    if (m === "split" && narrow()) m = "sch";
    mode = m;
    stages.dataset.mode = m;
    active = m === "board" ? "board" : "sch";
    for (const b of modes) {
      const on = b.dataset.mode === m;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    }
    document.body.classList.toggle("showing-sch", m !== "board");
    document.body.classList.toggle("showing-board", m !== "sch");
    if (save) patch({ mode: m });
  };
  for (const b of modes) {
    b.addEventListener("click", () => setMode(b.dataset.mode as ViewMode));
    b.addEventListener("keydown", (e) => {
      const visible = modes.filter((x) => x.offsetParent !== null);
      const i = visible.indexOf(b);
      const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? visible[i + 1] ?? visible[0]
        : e.key === "ArrowLeft" || e.key === "ArrowUp" ? visible[i - 1] ?? visible[visible.length - 1] : null;
      if (!next) return;
      e.preventDefault();
      setMode(next.dataset.mode as ViewMode);
      next.focus();
    });
  }
  schStage.addEventListener("pointerdown", () => (active = "sch"));
  $("stage").addEventListener("pointerdown", () => (active = "board"));
  matchMedia("(max-width: 900px)").addEventListener("change", () => setMode(saved.mode ?? mode, false));

  // Keys for the schematic when it is the active canvas, before the board's own handlers
  window.addEventListener(
    "keydown",
    (e) => {
      if (mode === "board" || (mode === "split" && active !== "sch")) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable], dialog, [role=tree], [role=radiogroup], .popup-menu"))) return;
      if (pane.key(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  // ---- This user's view of the schematic: the sheet shown and its viewport, each sheet's viewport
  const viewports: Record<string, Viewport> = { ...(saved.viewports ?? {}) };
  const saveViewport = () => {
    const vp = pane.viewport();
    const sheet = pane.current?.path;
    if (!vp || !sheet) return;
    const old = viewports[sheet];
    if (old && old.cx === vp.cx && old.cy === vp.cy && Math.abs(old.nmPerCssPixel - vp.nmPerCssPixel) < 1e-9) return;
    viewports[sheet] = vp;
    patch({ viewports: { ...viewports } });
  };
  setMode(saved.mode ?? (board ? (narrow() ? "board" : "split") : "sch"), false);
  if (saved.sheet && pane.sheet(saved.sheet)) await pane.showSheet(saved.sheet, { remember: false });
  const vp = pane.current ? viewports[pane.current.path] : undefined;
  if (vp) await pane.setViewport(vp);

  // Each sheet comes back at the viewport this user left it at
  const show = pane.showSheet.bind(pane);
  pane.showSheet = async (path, o = {}) => show(path, { ...o, viewport: o.viewport ?? viewports[path] });

  // ---- Cross-probing (eeschema <-> pcbnew, KiCad's defaults: on selection, centre and zoom, nets)
  let boardNets: Map<string, number> | null = null;
  let boardNetNames: Map<number, string> | null = null;
  const nets = async () => {
    if (!boardNets && board) {
      boardNets = await board.nets();
      boardNetNames = new Map([...boardNets].map(([n, c]) => [c, n]));
    }
    return boardNets ?? new Map<string, number>();
  };

  const focusBoard = async (boxes: [number, number, number, number][]) => {
    if (!board || mode === "sch" || !boxes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y, w, h] of boxes) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + w);
      y1 = Math.max(y1, y + h);
    }
    const r = $("stage").getBoundingClientRect();
    if (!r.width || !r.height) return;
    const k = Math.max(Math.max((x1 - x0) / r.width, (y1 - y0) / r.height) * 3, 2000);
    await board.view.setViewport((x0 + x1) / 2 - (r.width / 2) * k, (y0 + y1) / 2 - (r.height / 2) * k, k);
  };

  /** Schematic symbols picked: their footprints selected on the board (pcbnew's cross-probe). */
  const toBoard = async (refs: string[]) => {
    if (!board) return;
    toBoardDepth++;
    try {
      const kiids = (await Promise.all(refs.map((r) => board.footprintKiid(r)))).filter((k): k is string => !!k);
      if (!refs.length) {
        await board.select([]);
        return;
      }
      if (!kiids.length) {
        opts.status(`${refs.join(", ")}: no footprint on the board`);
        return;
      }
      await board.select(kiids);
      const infos = (await Promise.all(kiids.map((k) => board.info(k)))).filter((i): i is ItemInfo => !!i);
      await focusBoard(infos.map((i) => i.bbox));
    } finally {
      toBoardDepth--;
    }
  };

  const netToBoard = async (net: string) => {
    if (!board) return;
    toBoardDepth++;
    try {
      const code = net ? (await nets()).get(net) ?? 0 : 0;
      if (board.view.highlightedNet !== code) await board.view.highlightNet(code);
    } finally {
      toBoardDepth--;
    }
  };

  board?.listen(
    (items) => {
      if (toBoardDepth) return;
      const refs = refsOf(items);
      if (!refs.length) return;
      void pane.probe(refs, mode !== "board").then((found) => {
        if (!found.length) opts.status(`${refs.join(", ")}: not on the schematic`);
      });
    },
    (code) => {
      if (toBoardDepth) return;
      void nets().then(() => pane.highlightNet(code ? (boardNetNames?.get(code) ?? "") : "", true));
    },
  );

  opts.status(`${project.title || project.name}: ${opened.sheets.length} sheet${opened.sheets.length === 1 ? "" : "s"} loaded in ${opened.loadMs.toFixed(0)} ms`);

  // Hooks for the headless tests (app/test/project.mjs)
  const api = {
    pane,
    project,
    /** The schematic's collaboration session (sch:<project id>). */
    session,
    /** Every sheet file as this page's core saves it now. */
    save: () => client.request("kicadweb.schcollab.v1.Save", {}).then((r) => r.files),
    /** An item's state and sheet file in this page's core ({state: null} when absent). */
    stateOf: (kiid: string) => client.request("kicadweb.schcollab.v1.StateOf", { kiid }),
    /** The schematic's items, sorted by sheet file and KIID. */
    items: (file?: string) => client.request("kicadweb.schcollab.v1.List", { file }).then((r) => r.items),
    /** Edits through the session (test hooks until the schematic's tools land). */
    move: async (kiids: string[], dx: number, dy: number) => {
      await session.beginDrag(() => client.request("kicadweb.schedit.v1.DragBegin", { kiids }));
      client.notify("kicadweb.edit.v1.DragMove", { dx, dy, surface: "sch" });
      return session.endDrag(() => client.request("kicadweb.schedit.v1.DragEnd", {}));
    },
    remove: (kiids: string[]) => session.edit(() => client.request("kicadweb.schedit.v1.Delete", { kiids })),
    setProps: (kiid: string, values: Record<string, string | number | boolean>) =>
      session.edit(() => client.request("kicadweb.schedit.v1.SetProps", { kiid, values })),
    undo: () => session.undo(),
    redo: () => session.redo(),
    viewState,
    setMode,
    mode: () => mode,
    sheets: () => pane.sheets,
    current: () => pane.current,
    showSheet: (path: string) => pane.showSheet(path),
    hitTest: (x: number, y: number) => pane.hitTest({ x, y }),
    describe: describeHit,
    probe: (refs: string[]) => pane.probe(refs, true),
    findSymbols: (refs: string[]) => client.request("kicadweb.sch.v1.FindSymbols", { refs }).then((r) => r.symbols),
    netSheets: (net: string) => client.request("kicadweb.sch.v1.NetSheets", { net }).then((r) => r.sheets),
    /** CSS point (page coordinates) where a schematic point (nm) is drawn now. */
    toClient(x: number, y: number) {
      const p = pane.view.worldToCss(x, y);
      const r = $("sch-canvas").getBoundingClientRect();
      return p ? { x: r.left + p.x, y: r.top + p.y } : null;
    },
    snapshot: () => client.request("kicadweb.viewer.v1.Snapshot", { surface: "sch" }),
  };
  Object.assign((window as unknown as { kicadweb: object }).kicadweb ?? {}, { project: api });
  return api;
}
