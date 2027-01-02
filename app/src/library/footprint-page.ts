// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The footprint editor: a footprint library in the library editor's page (page.ts), with the canvas's tools, the pad
// table, and the selection's properties around it. plans/footprint-editor.md

import { ItemProperties } from "../collab/item-properties";
import { PopupMenu } from "../collab/menu";
import { keyed } from "../keys/controls";
import { h } from "../pages/ui";
import type { LibFootprintRow } from "../protocol";
import { FindSymbols } from "./find-symbols";
import { cleanupGraphics, FootprintChecker } from "./footprint-checks";
import { footprintProperties } from "./footprint-properties";
import { CustomGridDialog } from "../collab/custom-grid-dialog";
import { gridKey, gridOf, rememberGrid } from "../grids";
import { FootprintTools, GRIDS, SILKSCREEN } from "./footprint-tools";
import { FootprintKind } from "./footprints";
import { LayersPanel } from "./layers";
import { kicadLibrary, type LibraryPage, type PageDeps, type PageParts, type PageTools } from "./page";
import { padTable } from "./pad-table";
import { reveal, showInstead } from "../phone-panes";
import { openFootprintWizard } from "./wizard/dialog";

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
    canvas: "pcb",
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

async function footprintTools(kind: FootprintKind, { client, editor, view, session, stage, themes, status, redraw, painters, browsing, project, at, symbolPages }: PageParts<LibFootprintRow>): Promise<PageTools> {
  const editable = () => editor.editable && !!editor.current;
  const failed = (e: unknown) => status(String(e));

  // ---- What is said of the whole footprint
  const checker = new FootprintChecker($("fp-check"), client, async (v) => {
    redraw();
    if (!v) return;
    const { width, height } = stage.getBoundingClientRect();
    const nm = 1 / view.cssPerNm();
    await view.setViewport(v.x - (width / 2) * nm, v.y - (height / 2) * nm, nm);
    // (Its own KIID is the footprint's, which can't be selected here)
    await tools.select.select(v.items.map((i) => i.kiid).filter((id) => id !== editor.current?.kiid));
  });
  painters.push((ctx) => {
    const at = checker.at && view.worldToCss(checker.at.x, checker.at.y);
    if (!at) return;
    ctx.save();
    ctx.strokeStyle = checker.at!.severity === "error" ? "#e5484d" : "#f5a524";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(at.x, at.y, 14, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.restore();
  });
  let symbols: FindSymbols | null = null;
  kind.dialogs = {
    properties: (row) => footprintProperties({ client, editor, row, activeLayer: tools.drawing.state.layer ?? SILKSCREEN, place: { project, board: null }, status }).catch(failed),
    check: (row) => checker.open(row).catch(failed),
    cleanup: (row) => cleanupGraphics(client, editor, row, status).catch(failed),
    symbols: (row) => (symbols ??= new FindSymbols({ client, at, pages: symbolPages })).open(row).catch(failed),
  };

  const wizardBtn = $<HTMLButtonElement>("part-wizard");
  wizardBtn.addEventListener("click", () => openFootprintWizard({ client, add: (text) => editor.apply(() => client.request("sharedcopper.fplibdoc.v1.Edit", { op: "add", text })), names: () => editor.rows.map((r) => r.name) }));

  // ---- What is selected
  const itemInfo = $("item-info");
  const panel = new ItemProperties(
    {
      client,
      session,
      status,
      editable,
      redraw,
      actions: () => {
        const actions = tools.actions();
        return actions.length ? h("div", { className: "props-actions" }, ...actions.map(([text, run]) => h("button", { type: "button", text, onclick: () => void run() }))) : null;
      },
    },
    itemInfo,
    document.body,
  );

  painters.push((ctx) => panel.corners.paint(ctx, view));

  // ---- Beside the toolbar
  const openPadTable = () => padTable({ client, session, row: editor.current!, editable: editable(), status }).open().catch(failed);
  const padTableBtn = h("button", { type: "button", text: "Pad Table…", onclick: () => void openPadTable() });
  const renumberBtn = h("button", { type: "button", text: "Renumber Pads…", onclick: () => void tools.setTool("renumber").catch(failed) });
  const gridBtn = h("button", { type: "button", "aria-haspopup": "menu", onclick: () => openGrids() });
  keyed(gridBtn, "fp.gridNext", { back: "fp.gridPrevious", run: false });
  $("canvas-tools").append(padTableBtn, renumberBtn, gridBtn);
  const menu = new PopupMenu(document.body);
  const openGrids = () => {
    const r = gridBtn.getBoundingClientRect();
    menu.open({
      at: { x: r.left, y: r.bottom + 4 },
      label: "Grid",
      returnFocus: gridBtn,
      items: [...tools.grids().map((g) => ({ id: g.key, label: g.label, checked: g.key === gridKey(tools.grid) })), "separator", { id: "custom", label: "Custom…" }],
      onChoose: (id) => {
        const g = gridOf(id);
        if (g) void tools.setGrid(g).catch(failed);
        else customGrid.open(tools.grid);
      },
    });
  };
  const customGrid = new CustomGridDialog(
    (g) => {
      rememberGrid(g, GRIDS.map((k) => k.nm));
      void tools.setGrid(g).catch(failed);
    },
    () => {},
  );

  const layersBox = $<HTMLDetailsElement>("layers");
  const layers = new LayersPanel(layersBox, client, view, browsing ? null : (layer) => void tools.setLayer(layer).catch(failed), failed, $("status"));
  // (On a phone the panel is short)
  layersBox.open = !matchMedia("(max-width: 760px)").matches;

  const tools = new FootprintTools({
    client,
    view,
    session,
    themes,
    stage,
    canvas: $("canvas"),
    bar: $("canvas-draw"),
    hint: $("draw-hint"),
    painters,
    editable,
    presence: (state) => editor.presence(state),
    redraw,
    status,
    onSelection: (items) => {
      // (The panel may be scrolled to the history, below)
      if (items.length && itemInfo.hidden) {
        itemInfo.closest(".lib-panel")?.scrollTo(0, 0);
        showInstead(itemInfo);
      }
      panel.select(items.map((i) => i.kiid));
    },
    onTool: (tool) => renumberBtn.setAttribute("aria-pressed", String(tool === "renumber")),
    onLayer: (layer) => layers.setActive(layer),
    onGrid: (label) => (gridBtn.textContent = `Grid: ${label}`),
    focusProperties: () => {
      reveal(itemInfo);
      itemInfo.querySelector<HTMLElement>("input, button")?.focus();
    },
    editCorners: () => void panel.editCorners().catch(failed),
    padTable: () => void openPadTable(),
  });
  itemInfo.hidden = true;
  await tools.init(GRID);

  const refresh = async () => {
    $("canvas-draw").hidden = $("canvas-tools").hidden = !editor.current;
    renumberBtn.hidden = !editable();
    wizardBtn.hidden = !editor.editable;
    layersBox.hidden = !editor.current;
    await layers.refresh();
    await tools.refresh();
    await checker.refresh(editor.current);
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
    selected: () => tools.select.selection.length > 0,
    select: () => tools.tool && tools.setTool(""),
    test: { tools, panel, checker },
  };
}
