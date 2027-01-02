// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The symbol editor: a symbol library in the library editor's page (page.ts), with the canvas's tools, the pin table, and
// Symbol Properties around it.

import { Switch } from "../collab/controls";
import { ImportGraphicsDialog } from "../collab/import-dialog";
import { PopupMenu } from "../collab/menu";
import { commandTip, keyed } from "../keys/controls";
import { keys } from "../keys/keys";
import { h } from "../pages/ui";
import type { EditResult, LibSymbolDisplay, LibSymbolRow } from "../protocol";
import { ItemPanel } from "./item-panel";
import { kicadLibrary, type LibraryPage, type PageDeps, type PageParts, type PageTools } from "./page";
import { askPin } from "./pin-dialog";
import { pinTable } from "./pin-table";
import { SymbolBar } from "./symbol-bar";
import { checkSymbol, updateSymbolFields } from "./symbol-checks";
import { symbolProperties } from "./symbol-properties";
import { GRIDS, MIL, SymbolTools } from "./symbol-tools";
import { SymbolKind } from "./symbols";
import { askText } from "./text-dialog";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function symbolPage({ client, status }: PageDeps): LibraryPage<LibSymbolRow> {
  const kind = new SymbolKind(client, status);
  return {
    pages: "symbols",
    param: "symbol",
    editor: "Symbol editor",
    session: "symbols",
    kind,
    canvas: "schematic",
    async kicad(name) {
      const { symbols } = await kicadLibrary<{ symbols: Record<string, string> }>("symlib", "symbol", name);
      return { files: Object.fromEntries(Object.entries(symbols).map(([n, text]) => [`${n}.kicad_sym`, text])), folder: true };
    },
    async open(from) {
      const what = "save" in from ? from : (from.kicad as { files: Record<string, string>; folder: boolean });
      return { rows: (await client.request("sharedcopper.symlibdoc.v1.Open", what)).symbols, board: 0 };
    },
    tools: (page) => symbolTools(kind, page),
  };
}

function symbolTools(kind: SymbolKind, { client, editor, view, session, stage, themes, status, redraw, chooseFootprint, browsing }: PageParts<LibSymbolRow>): PageTools {
  kind.dialogs = {
    properties: (row) => symbolProperties({ client, editor, row, status, chooseFootprint }).catch((e) => status(String(e))),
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
  const pinTableBtn = h("button", { type: "button", text: "Pin Table…", onclick: () => void openPinTable() });
  const syncPins = new Switch("Sync Pins", true, (on) => void tools.syncPins(on));
  const viewMenu = h("button", { type: "button", "aria-haspopup": "menu", text: "View", onclick: () => openView() });
  $("canvas-tools").append(pinTableBtn, syncPins.el, viewMenu);
  commandTip(syncPins.el, "An edit to a pin also changes the matching pins in the other units", "sym.syncPins", stage);
  keyed(syncPins.el, "sym.syncPins");
  const openPinTable = () =>
    pinTable({ client, session, row: editor.current!, editable: ownEditable(), selection: tools.selection, status }).open().catch((e) => status(String(e)));
  // (KiCad's defaults: its symbol editor shows everything, its symbol viewer what a schematic does)
  const display: LibSymbolDisplay = { pinTypes: !browsing, hiddenPins: !browsing, hiddenFields: !browsing, dimDerived: !browsing };
  if (browsing) void client.request("sharedcopper.symlibdoc.v1.SetDisplay", display).catch((e) => status(String(e)));
  const menu = new PopupMenu(document.body);
  const openView = () => {
    const r = viewMenu.getBoundingClientRect();
    menu.open({
      at: { x: r.left, y: r.bottom + 4 },
      label: "View",
      returnFocus: viewMenu,
      items: [
        { id: "pinTypes", label: "Pin Electrical Types", checked: display.pinTypes },
        { id: "hiddenPins", label: "Hidden Pins", checked: display.hiddenPins },
        { id: "hiddenFields", label: "Hidden Fields", checked: display.hiddenFields },
        "separator",
        { id: "grid", label: "Grid", submenu: GRIDS.map((g) => ({ id: `grid:${g}`, label: `${g} mil (${(g * MIL) / 1e6} mm)`, checked: tools.grid === g * MIL })) },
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
    themes,
    host: $("canvas"),
    editable: () => editor.editable && !!editor.current,
    ownEditable,
    status,
    onSelection: (r) => {
      editor.presence({ selection: r.selection, boxes: r.boxes ?? [], drag: null });
      void panel.show(r.selection, r.points?.arcEditMode).catch((e) => status(String(e)));
    },
    onPointer: (w) => editor.presence({ cursor: { x: Math.round(w.x), y: Math.round(w.y) } }),
    onMoving: (from, to) => {
      const boxes = tools.boxes;
      if (dragBox?.kiids.join() !== tools.selection.join()) dragBox = null;
      if (!dragBox && boxes.length) {
        const x = Math.min(...boxes.map((b) => b[0]));
        const y = Math.min(...boxes.map((b) => b[1]));
        dragBox = { kiids: tools.selection, bbox: [x, y, Math.max(...boxes.map((b) => b[0] + b[2])) - x, Math.max(...boxes.map((b) => b[1] + b[3])) - y] };
      }
      const drag = to && dragBox ? { ...dragBox, dx: Math.round(to.x - from.x), dy: Math.round(to.y - from.y) } : null;
      editor.presence({ drag, ...(to ? { cursor: { x: Math.round(to.x), y: Math.round(to.y) } } : {}) });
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
      pinTableBtn.hidden = !editor.current || !!editor.current.parent;
      syncPins.el.hidden = !ownEditable() || !r.syncable;
      syncPins.set(!!r.syncPins);
    },
    onTool: () => bar.sync(),
  });
  const importDialog = new ImportGraphicsDialog({
    target: "symbol",
    status,
    place: (text, at) => tools.placeGraphics(text, at),
  });
  const importGraphics = () => {
    if (ownEditable()) void importDialog.open();
  };
  const bar = new SymbolBar(tools, $("canvas-draw"), $("draw-hint"), stage, importGraphics);
  view.tool = tools;
  kind.onView = () => {
    editor.presence({ cursor: null, selection: [], boxes: [], drag: null });
    redraw();
    void tools.refresh().catch((e) => status(String(e)));
  };
  return {
    refresh: () => tools.refresh(),
    key: (e) => {
      if (keys.is(e, "sym.importGraphics")) {
        importGraphics();
        return true;
      }
      return tools.key(e);
    },
    paste: async (text) => {
      await tools.paste(text);
      return true;
    },
    selected: () => tools.selection.length > 0,
    select: () => tools.tool && tools.setTool(""),
    unfit: (id) => id === "sym.arcEditMode" && !tools.points?.arcEditMode,
    blocked: (id) => (["sym.pin", "sym.repeat", "sym.deleteItems", "sym.importGraphics"].includes(id) && !ownEditable() ? "A derived symbol has its parent's pins and shapes" : undefined),
    test: { tools, panel },
  };
}
