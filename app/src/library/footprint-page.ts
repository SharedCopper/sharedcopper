// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The footprint editor: a footprint library in the library editor's page (page.ts), with the canvas's tools, the pad
// table, and the selection's properties around it. plans/footprint-editor.md

import { ItemProperties } from "../collab/item-properties";
import { PopupMenu } from "../collab/menu";
import { h } from "../pages/ui";
import type { LibFootprintRow } from "../protocol";
import { FootprintTools, GRIDS } from "./footprint-tools";
import { FootprintKind } from "./footprints";
import { LayersPanel } from "./layers";
import { kicadLibrary, type LibraryPage, type PageDeps, type PageParts, type PageTools } from "./page";
import { padTable } from "./pad-table";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** KiCad's default grid for the footprint editor, in nm. */
const GRID = 500_000;

export function footprintPage({ client }: PageDeps): LibraryPage<LibFootprintRow> {
  const kind = new FootprintKind(client);
  return {
    pages: "footprints",
    param: "footprint",
    editor: "Footprint editor",
    session: "footprints",
    kind,
    theme: (t) => t.pcb,
    async kicad(name) {
      const { footprints } = await kicadLibrary<{ footprints: Record<string, string> }>("fplib", "footprint", name);
      return { files: Object.fromEntries(Object.entries(footprints).map(([n, text]) => [`${n}.kicad_mod`, text])) };
    },
    async open(from) {
      const r = await client.request("sharedcopper.fplibdoc.v1.Open", "save" in from ? from : (from.kicad as { files: Record<string, string> }));
      return { rows: r.footprints, board: r.board };
    },
    tools: (page) => footprintTools(kind, page),
  };
}

async function footprintTools(kind: FootprintKind, { client, editor, view, session, stage, status, redraw, painters }: PageParts<LibFootprintRow>): Promise<PageTools> {
  const editable = () => editor.editable && !!editor.current;
  const failed = (e: unknown) => status(String(e));

  // ---- What is selected
  const itemInfo = $("item-info");
  const panel = new ItemProperties(
    {
      client,
      session,
      status,
      editable,
      actions: () => {
        const actions = tools.actions();
        return actions.length ? h("div", { className: "props-actions" }, ...actions.map(([text, run]) => h("button", { type: "button", text, onclick: () => void run() }))) : null;
      },
    },
    itemInfo,
    document.body,
  );

  // ---- Beside the toolbar
  const openPadTable = () => padTable({ client, session, row: editor.current!, editable: editable(), status }).open().catch(failed);
  const padTableBtn = h("button", { type: "button", text: "Pad Table…", onclick: () => void openPadTable() });
  const renumberBtn = h("button", { type: "button", text: "Renumber Pads…", onclick: () => void tools.setTool("renumber").catch(failed) });
  const gridBtn = h("button", { type: "button", "aria-haspopup": "menu", onclick: () => openGrids() });
  $("canvas-tools").append(padTableBtn, renumberBtn, gridBtn);
  const menu = new PopupMenu(document.body);
  const openGrids = () => {
    const r = gridBtn.getBoundingClientRect();
    menu.open({
      at: { x: r.left, y: r.bottom + 4 },
      label: "Grid",
      returnFocus: gridBtn,
      items: GRIDS.map((g) => ({ id: String(g.nm), label: g.label + (g.nm === tools.grid ? " ✓" : ""), accel: "" })),
      onChoose: (id) => void tools.setGrid(Number(id)).catch(failed),
    });
  };

  const layersBox = $<HTMLDetailsElement>("layers");
  const layers = new LayersPanel(layersBox, view, (layer) => void tools.setLayer(layer).catch(failed), failed);
  // (On a phone the panel is short)
  layersBox.open = !matchMedia("(max-width: 760px)").matches;

  const tools = new FootprintTools({
    client,
    view,
    session,
    stage,
    canvas: $("canvas"),
    bar: $("canvas-draw"),
    hint: $("draw-hint"),
    painters,
    editable,
    presence: (state, often) => editor.presence(state, often),
    redraw,
    status,
    onSelection: (items) => {
      // (The panel may be scrolled to the history, below)
      if (items.length && itemInfo.hidden) itemInfo.closest(".lib-panel")?.scrollTo(0, 0);
      panel.select(items.map((i) => i.kiid));
    },
    onTool: (tool) => renumberBtn.setAttribute("aria-pressed", String(tool === "renumber")),
    onLayer: (layer) => layers.setActive(layer),
    onGrid: (label) => (gridBtn.textContent = `Grid: ${label}`),
    focusProperties: () => itemInfo.querySelector<HTMLElement>("input, button")?.focus(),
    padTable: () => void openPadTable(),
  });
  itemInfo.hidden = true;
  await tools.init(GRID);

  const refresh = async () => {
    $("canvas-draw").hidden = $("canvas-tools").hidden = !editor.current;
    renumberBtn.hidden = !editable();
    layersBox.hidden = !editor.current;
    await layers.refresh();
    await tools.refresh();
  };
  kind.onLeave = () => tools.leave();
  kind.onView = () => {
    editor.presence({ cursor: null, selection: [], boxes: [], drag: null });
    redraw();
    tools.shown();
    void refresh().catch(failed);
  };
  return {
    refresh,
    key: (e) => tools.key(e),
    paste: (text) => tools.paste(text),
    test: { tools, panel },
  };
}
