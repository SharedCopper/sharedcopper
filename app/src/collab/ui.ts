// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Page wiring for a collaborative session (`/?doc=<id>&name=<you>`): connect, open the server's
// snapshot of the board, then the select/move tool, the presence overlay, the session panel
// (collaborators, properties, DRC job) and keyboard shortcuts. Test hooks on window.kicadweb.collab.

import type { CoreClient } from "../client";
import type { FootprintExchangeRequest, ItemInfo } from "../protocol";
import type { BoardView, ViewCallbacks } from "../view";
import { Overlay } from "./overlay";
import { CollabSession } from "./session";
import { SelectMoveTool, setMoveGrid } from "./tools";
import { SelectionPanel } from "./selection-panel";
import { RouteTool } from "./route";
import { ZoneDrawTool, ZoneEditor } from "./zone";
import { drawPreview, FootprintLibrary, PlaceTool } from "./footprints";
import type { RouterState, ZoneSettings } from "../protocol";

/** KiCad's PCB editor grid list (APP_SETTINGS_BASE::DefaultGridSizeList), nm. */
const GRIDS: [string, number][] = [
  ["1000 mil", 25_400_000], ["500 mil", 12_700_000], ["250 mil", 6_350_000], ["200 mil", 5_080_000],
  ["100 mil", 2_540_000], ["50 mil", 1_270_000], ["25 mil", 635_000], ["20 mil", 508_000], ["10 mil", 254_000],
  ["5 mil", 127_000], ["2 mil", 50_800], ["1 mil", 25_400], ["5.0 mm", 5_000_000], ["2.5 mm", 2_500_000],
  ["1.0 mm", 1_000_000], ["0.5 mm", 500_000], ["0.25 mm", 250_000], ["0.2 mm", 200_000], ["0.1 mm", 100_000],
  ["0.05 mm", 50_000], ["0.025 mm", 25_000], ["0.01 mm", 10_000],
];
const GRID_KEY = "sharedcopper.grid";
const mmText = (nm: number) => `${+(nm / 1e6).toFixed(4)} mm`;

const PALETTE = ["#e8590c", "#1c7ed6", "#2f9e44", "#ae3ec9", "#f08c00", "#0c8599", "#d6336c"];

function colorFor(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function sha256(data: ArrayBuffer | Uint8Array) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface CollabPage {
  client: CoreClient;
  ready: Promise<unknown>;
  stage: HTMLElement;
  /** Shared with BoardView: the page forwards the view's callbacks here too. */
  viewHooks: ViewCallbacks;
  openBoard(name: string, pcb: ArrayBuffer, pro?: ArrayBuffer): Promise<{ board: number; view: BoardView }>;
  status(text: string): void;
  /** Tint these layers (board layer names) in the layer list: where the selection is. */
  markSelectedLayers(names: Iterable<string>): void;
}

const NAME_KEY = "sharedcopper.name";

function storedName() {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

/** The name others see: ?name=, else the one this browser used before, else ask once. */
async function resolveName(params: URLSearchParams): Promise<string> {
  const fromUrl = params.get("name");
  if (fromUrl) return fromUrl;
  const stored = storedName();
  if (stored) return stored;
  const dialog = document.getElementById("name-dialog") as HTMLDialogElement | null;
  const input = document.getElementById("name-input") as HTMLInputElement | null;
  if (!dialog || !input) return `user-${Math.floor(Math.random() * 1000)}`;
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
  const name = input.value.trim() || `user-${Math.floor(Math.random() * 1000)}`;
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // private window: ask again next time
  }
  return name;
}

interface ExportReport {
  ok: boolean;
  targetName: string;
  lossy: boolean;
  blocked: boolean;
  entries: { bucket: string; feature: string; detail: string; count: number }[];
  error?: string;
}

/** Download the board as the server holds it now, in KiCad 10.0 format (after KiCad's own
 *  compatibility check, confirming anything the export would approximate or drop) or natively. */
async function download(doc: string, format: string, status: (text: string) => void) {
  const api = `/api/boards/${encodeURIComponent(doc)}`;
  let force = false;
  if (format === "kicad10") {
    const report = (await (await fetch(`${api}/compat?target=10.0`)).json()) as ExportReport;
    const lines = report.entries
      .filter((e) => e.bucket !== "keep")
      .map((e) => `- ${e.bucket === "lower" ? "approximated" : e.bucket === "drop" ? "dropped" : "blocks export"}: ${e.feature} (${e.count})${e.detail ? `: ${e.detail}` : ""}`);
    if (report.blocked) {
      status(`Cannot export for ${report.targetName}`);
      alert(`This board cannot be saved for ${report.targetName}:\n\n${lines.join("\n")}`);
      return;
    }
    if (report.lossy) {
      if (!confirm(`Saving for ${report.targetName} changes these features:\n\n${lines.join("\n")}\n\nDownload anyway?`)) return;
      force = true;
    }
  }
  status("Preparing the download…");
  const res = await fetch(`${api}/download?format=${format}${force ? "&force=1" : ""}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    status(`Download failed: ${body.error ?? res.status}`);
    return;
  }
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const fileName = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] ?? "board.kicad_pcb");
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  status(`Downloaded ${fileName} (${format === "kicad10" ? "KiCad 10.0" : "native format"}, seq ${res.headers.get("X-SharedCopper-Seq")})`);
}

export async function startCollab(page: CollabPage, params: URLSearchParams) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const doc = params.get("doc")!;
  const name = await resolveName(params);
  const session = new CollabSession(page.client, { doc, name, color: params.get("color") || colorFor(name) });
  const wsUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`;

  page.status(`Connecting to ${doc}…`);
  const welcome = await session.connect(wsUrl);
  await page.ready;
  const pro = welcome.pro ? fromB64(welcome.pro).buffer : undefined;
  const { view } = await page.openBoard(`${welcome.name}.kicad_pcb`, fromB64(welcome.board).buffer, pro);

  const overlay = new Overlay(page.stage, view, session);
  const propsBox = $("props");
  const refInput = $<HTMLInputElement>("prop-reference");
  const valInput = $<HTMLInputElement>("prop-value");
  let shown: ItemInfo | null = null;

  let zoneSelectedHook: (kiid: string | null) => Promise<void> = async () => {};
  // Track and via properties (width; diameter and drill), as KiCad's properties panel
  const trackBox = $("track-props");
  const tw = $<HTMLInputElement>("prop-width"), vd = $<HTMLInputElement>("prop-diameter"), vh = $<HTMLInputElement>("prop-drill");
  let trackShown: ItemInfo | null = null;
  const mmv = (v: number | undefined) => (v === undefined ? "" : String(+(v / 1e6).toFixed(4)));
  const showTrackProps = (info: ItemInfo | null) => {
    trackShown = info;
    trackBox.hidden = !info;
    if (!info) return;
    $("track-props-type").textContent = `${info.type} on ${info.layer}${info.net ? ` · ${info.net}` : ""}`;
    const via = info.class === "PCB_VIA";
    $("prop-width-row").hidden = via;
    $("prop-diameter-row").hidden = !via;
    $("prop-drill-row").hidden = !via;
    if (document.activeElement !== tw) tw.value = mmv(info.width);
    if (document.activeElement !== vd) vd.value = mmv(info.diameter);
    if (document.activeElement !== vh) vh.value = mmv(info.drill);
  };
  const setTrackProp = (input: HTMLInputElement, prop: string) =>
    input.addEventListener("change", () => {
      const kiid = trackShown?.kiid;
      const v = Math.round(Number(input.value) * 1e6);
      if (!kiid || !(v > 0)) return;
      void tool.setProps(kiid, { [prop]: v } as unknown as Record<string, string>).then((r) => {
        if (!r.ok) page.status(`${prop}: ${r.error}`);
      });
    });
  setTrackProp(tw, "Width");
  setTrackProp(vd, "Diameter");
  setTrackProp(vh, "Hole");
  // The selection filter and the left drag preference configure KiCad's selection tool in the core
  const selectionPanel = new SelectionPanel(page.client, $("selection-filter"), $("drag-action"), `sharedcopper.selectionFilter.${doc}`);
  await selectionPanel.init();
  const tool = new SelectMoveTool(page.client, view, session, page.stage, {
    onSelection(kiids, info, items) {
      page.markSelectedLayers(items.map((i) => i.layer));
      $<HTMLButtonElement>("delete").disabled = !kiids.length;
      shown = info && info.class === "FOOTPRINT" ? info : null;
      showTrackProps(info && (info.class === "PCB_TRACK" || info.class === "PCB_ARC" || info.class === "PCB_VIA") ? info : null);
      if (shown) void page.client.request("kicadweb.edit.v1.FootprintLibId", { kiid: shown.kiid }).then(({ id }) => {
        $("prop-libid").textContent = id ? `${id.lib}:${id.name}` : "";
      });
      void zoneSelectedHook(info && info.class === "ZONE" ? info.kiid : null);
      propsBox.hidden = !shown;
      if (shown) {
        $("props-type").textContent = `${shown.type} on ${shown.layer}`;
        if (document.activeElement !== refInput) refInput.value = shown.reference ?? "";
        if (document.activeElement !== valInput) valInput.value = shown.value ?? "";
      }
    },
    onDescribe: (text) => ($("pick").textContent = text),
    onMessage: (text) => page.status(text),
    onBox: () => overlay.draw(),
    onRejected: (categories) => selectionPanel.flash(categories),
    onProperties: () => {
      // pcbnew's double click opens the properties dialog: here, the panel's first field
      const field = !propsBox.hidden ? refInput : !trackBox.hidden ? ($("prop-width-row").hidden ? vd : tw) : selectedZone ? zf<HTMLElement>("net") : null;
      field?.focus();
    },
  });
  view.tool = tool;

  // ---- Routing: KiCad's router in the core (route.ts), tool switching, router settings
  const routeStatus = $("route-status");
  const layerSelect = $<HTMLSelectElement>("route-layer");
  const widthSelect = $<HTMLSelectElement>("route-width");
  const viaSelect = $<HTMLSelectElement>("route-via");
  const modeSelect = $<HTMLSelectElement>("route-mode");
  const gridSelect = $<HTMLSelectElement>("grid");
  const unroutedLine = $("unrouted");
  const describeRoute = (s: RouterState | null, message?: string) => {
    if (!s) return "";
    const what = s.routing
      ? `Routing ${s.net || "(no net)"} on ${s.layerName}${s.placingVia ? " · placing a via (click)" : ""}`
      : s.dragging ? `Dragging ${s.net || "a track"}` : `Idle on ${s.layerName}`;
    const size = `track ${mmText(s.width)}${s.widthSource ? ` (${s.widthSource})` : ""} · via ${mmText(s.via.diameter)}/${mmText(s.via.drill)}`;
    return `${what} · ${size} · ${s.mode}${message ? ` · ${message}` : ""}`;
  };
  const route = new RouteTool(page.client, session, {
    onState(s, message) {
      routeStatus.textContent = describeRoute(s, message);
      if (s && document.activeElement !== layerSelect) layerSelect.value = String(s.layer);
    },
  });
  const updateUnrouted = async () => {
    const { edges } = await page.client.request("kicadweb.board.v1.Ratsnest", {});
    unroutedLine.textContent = `${edges.length} unrouted connection${edges.length === 1 ? "" : "s"}`;
  };
  const fillRouterChoices = async () => {
    const info = await route.refreshInfo();
    if (!info.ok) return;
    layerSelect.replaceChildren(
      ...info.copperLayers.map((l) => Object.assign(document.createElement("option"), { value: String(l.id), textContent: l.name })),
    );
    layerSelect.value = String(info.activeLayer);
    const widths = info.trackWidths.length ? info.trackWidths : [0];
    widthSelect.replaceChildren(
      ...widths.map((w, i) =>
        Object.assign(document.createElement("option"), { value: String(i), textContent: i === 0 ? "Use net class width" : `Track: ${mmText(w)}` }),
      ),
    );
    widthSelect.value = String(Math.max(0, info.trackWidthIndex));
    const vias = info.viaSizes.length ? info.viaSizes : [{ diameter: 0, drill: 0 }];
    viaSelect.replaceChildren(
      ...vias.map((v, i) =>
        Object.assign(document.createElement("option"), {
          value: String(i),
          textContent: i === 0 ? "Use net class via" : `Via: ${mmText(v.diameter)} / ${mmText(v.drill)}`,
        }),
      ),
    );
    viaSelect.value = String(Math.max(0, info.viaSizeIndex));
    modeSelect.value = info.state?.mode ?? "walkaround";
  };
  const setGrid = async (nm: number) => {
    setMoveGrid(nm);
    await page.client.request("kicadweb.viewer.v1.SetGrid", { size: [nm, nm], origin: [0, 0], snap: true, visible: false });
    try {
      localStorage.setItem(GRID_KEY, String(nm));
    } catch {
      // private window: not remembered
    }
  };
  gridSelect.replaceChildren(
    ...GRIDS.map(([label, nm]) => Object.assign(document.createElement("option"), { value: String(nm), textContent: `Grid: ${label}` })),
  );
  let gridNm = 100_000;
  try {
    gridNm = Number(localStorage.getItem(GRID_KEY)) || gridNm;
  } catch {
    // no storage
  }
  gridSelect.value = String(gridNm);
  await setGrid(gridNm);
  gridSelect.addEventListener("change", () => void setGrid(Number(gridSelect.value)));
  layerSelect.addEventListener("change", () => void route.switchLayer(Number(layerSelect.value)));
  widthSelect.addEventListener("change", () => void route.configure({ trackWidthIndex: Number(widthSelect.value) }));
  viaSelect.addEventListener("change", () => void route.configure({ viaSizeIndex: Number(viaSelect.value) }));
  modeSelect.addEventListener("change", () => void route.configure({ mode: modeSelect.value as RouterState["mode"] }));
  await fillRouterChoices();
  await updateUnrouted();

  // ---- Zones: draw (zone tool), settings (zone panel), corners (select tool), fills
  const zoneForm = $<HTMLFormElement>("zone-form");
  const zoneTitle = $("zone-title");
  const zoneStatus = $("zone-status");
  const zf = <T extends HTMLElement>(name: string) => zoneForm.elements.namedItem(name) as T;
  const nm = (mm: string) => Math.round(Number(mm) * 1e6);
  const mmField = (nmv: number | undefined) => (nmv === undefined ? "" : String(+(nmv / 1e6).toFixed(4)));
  let selectedZone: string | null = null;
  const { nets } = await page.client.request("kicadweb.board.v1.Nets", {});
  zf<HTMLSelectElement>("net").replaceChildren(
    ...nets.map((n) => Object.assign(document.createElement("option"), { value: n.name, textContent: n.name || "<no net>" })),
  );
  zf<HTMLSelectElement>("layer").replaceChildren(
    ...(route.info?.copperLayers ?? []).map((l) => Object.assign(document.createElement("option"), { value: String(l.id), textContent: l.name })),
  );
  const showZoneSettings = (s: ZoneSettings) => {
    zf<HTMLSelectElement>("net").value = s.net ?? "";
    zf<HTMLSelectElement>("layer").value = String(s.layers?.[0] ?? route.activeLayer);
    zf<HTMLInputElement>("priority").value = String(s.priority ?? 0);
    zf<HTMLInputElement>("clearance").value = mmField(s.clearance);
    zf<HTMLInputElement>("minWidth").value = mmField(s.minWidth);
    zf<HTMLSelectElement>("padConnection").value = s.padConnection ?? "thermal";
    zf<HTMLInputElement>("thermalGap").value = mmField(s.thermalGap);
    zf<HTMLInputElement>("thermalSpokeWidth").value = mmField(s.thermalSpokeWidth);
    zf<HTMLSelectElement>("fillMode").value = s.fillMode ?? "solid";
    zf<HTMLInputElement>("name").value = s.name ?? "";
  };
  const readZoneSettings = (): ZoneSettings => ({
    net: zf<HTMLSelectElement>("net").value,
    layers: [Number(zf<HTMLSelectElement>("layer").value)],
    priority: Number(zf<HTMLInputElement>("priority").value) || 0,
    clearance: nm(zf<HTMLInputElement>("clearance").value),
    minWidth: nm(zf<HTMLInputElement>("minWidth").value),
    padConnection: zf<HTMLSelectElement>("padConnection").value as ZoneSettings["padConnection"],
    thermalGap: nm(zf<HTMLInputElement>("thermalGap").value),
    thermalSpokeWidth: nm(zf<HTMLInputElement>("thermalSpokeWidth").value),
    fillMode: zf<HTMLSelectElement>("fillMode").value as ZoneSettings["fillMode"],
    name: zf<HTMLInputElement>("name").value,
  });
  showZoneSettings((await page.client.request("kicadweb.zone.v1.Defaults", { layer: route.activeLayer })).settings);
  const snapToGrid = (p: { x: number; y: number }) => {
    const g = Number(gridSelect.value) || 100_000;
    return { x: Math.round(p.x / g) * g, y: Math.round(p.y / g) * g };
  };
  const zoneEditor = new ZoneEditor(page.client, view, session, snapToGrid);
  tool.zoneEditor = zoneEditor;
  const zoneTool = new ZoneDrawTool(page.client, view, session, {
    newZoneSettings: readZoneSettings,
    onState(s, message) {
      zoneStatus.textContent =
        (s?.drawing ? `Drawing a zone: ${s.points?.length ?? 0} corners · ${s.mode === "free" ? "free angle" : "45°"}` : `New zones: ${zoneTool.mode === "free" ? "free angle" : "45°"} (/ toggles)`) +
        (message ? ` · ${message}` : "");
      overlay.draw();
    },
    onCreated: (kiid) => page.status(`Zone ${kiid.slice(-8)} added and filled`),
  });
  overlay.painters.push((ctx) => zoneTool.paint(ctx), (ctx) => zoneEditor.paint(ctx), (ctx) => {
    // The selection box in pcbnew's colours (KIGFX::PREVIEW::SELECTION_AREA, dark background): the
    // fill says add (green), remove (red) or replace (blue), the 1 px outline inside (yellow, left to
    // right) or touching (blue, right to left)
    const b = tool.box;
    if (!b) return;
    const p = view.worldToCss(b.from.x, b.from.y), q = view.worldToCss(b.to.x, b.to.y);
    if (!p || !q) return;
    ctx.save();
    ctx.fillStyle = b.additive ? "rgba(77, 179, 77, 0.3)" : b.subtractive ? "rgba(179, 77, 77, 0.3)" : "rgba(77, 77, 179, 0.3)";
    ctx.strokeStyle = b.mode === "inside" ? "rgb(255, 255, 102)" : "rgb(102, 102, 255)";
    ctx.lineWidth = 1;
    const x = Math.round(Math.min(p.x, q.x)) + 0.5, y = Math.round(Math.min(p.y, q.y)) + 0.5;
    const w = Math.round(Math.abs(q.x - p.x)), h = Math.round(Math.abs(q.y - p.y));
    ctx.strokeRect(x, y, w, h);
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  });
  const zoneSelected = async (kiid: string | null) => {
    selectedZone = kiid;
    zoneTitle.textContent = kiid ? "Selected zone" : "New zone";
    if (kiid) {
      const { info } = await page.client.request("kicadweb.zone.v1.Info", { kiid });
      if (info) showZoneSettings(info.settings);
    }
  };
  zoneForm.addEventListener("change", () => {
    if (!selectedZone) return;
    const kiid = selectedZone;
    void session
      .edit(() => page.client.request("kicadweb.zone.v1.SetSettings", { kiid, settings: readZoneSettings(), refill: true }))
      .then((r) => page.status(r.ok ? "Zone settings changed (refilled)" : `Zone settings refused: ${r.error}`));
  });
  zoneForm.addEventListener("submit", (e) => e.preventDefault());
  const fillAll = async (unfill = false) => {
    page.status(unfill ? "Unfilling zones…" : "Filling zones…");
    const r = await session.edit(() => page.client.request("kicadweb.zone.v1.Fill", { kiids: [], unfill }));
    page.status(r.ok ? `${unfill ? "Unfilled" : "Filled"} ${(r as { zones?: number }).zones ?? ""} zones locally (${((r as { ms?: number }).ms ?? 0).toFixed(0)} ms)` : `Fill failed: ${r.error}`);
    return r;
  };
  $("zone-fill").addEventListener("click", () => void fillAll());
  $("zone-unfill").addEventListener("click", () => void fillAll(true));
  $("zone-fill-server").addEventListener("click", () => session.fillOnServer());

  // ---- Footprints from KiCad's libraries: chooser (A), placement, update from library
  const fplib = new FootprintLibrary(page.client, new URL("/fplib/", location.href).href);
  const placeTool = new PlaceTool(page.client, view, session, snapToGrid, (kiid, message) => {
    page.status(message);
    setTool("select");
    if (kiid) void tool.select([kiid]);
  }, () => overlay.draw());
  overlay.painters.push((ctx) => placeTool.paint(ctx));
  const chooser = $<HTMLDialogElement>("fp-chooser");
  const fpSearch = $<HTMLInputElement>("fp-search");
  const fpResults = $<HTMLSelectElement>("fp-results");
  const fpPreview = $<HTMLCanvasElement>("fp-preview");
  let previewed: Awaited<ReturnType<typeof fplib.preview>> | null = null;
  const fillResults = () => {
    const found = fplib.search(fpSearch.value);
    fpResults.replaceChildren(
      ...found.map((f) =>
        Object.assign(document.createElement("option"), {
          value: `${f.lib}:${f.name}`,
          textContent: `${f.lib}:${f.name}`,
          title: `${f.descr}\n${f.tags}\n${f.pads} pads ${f.kind}`,
        }),
      ),
    );
    $("fp-count").textContent = `${found.length}${found.length === 200 ? "+" : ""} of ${fplib.index?.footprints.length ?? 0}`;
  };
  const showPreview = async () => {
    const [lib, name] = fpResults.value.split(":");
    if (!lib || !name) return;
    try {
      previewed = await fplib.preview(lib, name);
      drawPreview(fpPreview, previewed);
      $("fp-info").textContent = previewed.ok ? `${previewed.descr} · ${previewed.pads} pads · ${previewed.tags}` : `${previewed.error}`;
    } catch (e) {
      $("fp-info").textContent = String(e);
    }
  };
  const openChooser = async () => {
    try {
      const idx = await fplib.load();
      $("fp-license").innerHTML = "";
      const a = Object.assign(document.createElement("a"), { href: idx.source, target: "_blank", rel: "noopener", textContent: `KiCad libraries ${idx.version}` });
      $("fp-license").append(a, document.createTextNode(", CC-BY-SA 4.0 with the KiCad libraries exception"));
    } catch (e) {
      page.status(String(e));
      return;
    }
    fillResults();
    chooser.showModal();
    fpSearch.focus();
  };
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  fpSearch.addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(fillResults, 120);
  });
  fpSearch.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && fpResults.options.length) {
      e.preventDefault();
      fpResults.focus();
      fpResults.selectedIndex = 0;
      void showPreview();
    }
  });
  fpResults.addEventListener("change", () => void showPreview());
  fpResults.addEventListener("dblclick", () => chooser.close("place"));
  chooser.addEventListener("close", () => {
    if (chooser.returnValue !== "place" || !previewed?.ok) return;
    placeTool.start(previewed.lib, previewed.name, previewed);
    setTool("place");
    page.status(`Placing ${previewed.lib}:${previewed.name}: click to place (R rotate, F back side, Esc cancel)`);
  });
  $("add-footprint").addEventListener("click", () => void openChooser());
  $("prop-update").addEventListener("click", async () => {
    if (!shown) return;
    const kiid = shown.kiid;
    const { id } = await page.client.request("kicadweb.edit.v1.FootprintLibId", { kiid });
    await fplib.load().catch(() => null);
    if (!id || !fplib.has(id.lib)) {
      page.status(`${id ? `${id.lib}:${id.name}` : "This footprint"}: not in KiCad's official libraries (the only ones the server has)`);
      return;
    }
    await fplib.ensure(id.lib);
    const r = await session.edit(() => page.client.request("kicadweb.edit.v1.UpdateFootprint", { kiid }));
    page.status(r.ok ? `Updated ${shown?.reference ?? ""} from ${id.lib}:${id.name}` : `Update failed: ${r.error}`);
  });

  type ToolName = "select" | "route" | "zone" | "place";
  const TOOLS: ToolName[] = ["select", "route", "zone"];
  let toolName: ToolName = "select";
  const setTool = (name: ToolName) => {
    if (name === toolName) return;
    if (toolName === "route") void route.cancel();
    if (toolName === "zone") void zoneTool.cancel();
    const leavingPlacement = toolName === "place" && placeTool.pending;
    toolName = name;
    if (leavingPlacement) placeTool.cancel(false);
    view.tool = name === "route" ? route : name === "zone" ? zoneTool : name === "place" ? placeTool : tool;
    page.stage.classList.toggle("routing-tool", name !== "select");
    for (const n of TOOLS) $(`tool-${n}`).setAttribute("aria-pressed", String(n === name || (n === "select" && name === "place")));
    page.status(
      name === "route" ? "Route: click a pad or track to start (V via, / posture, W width, +/- layer, Esc cancel)"
      : name === "zone" ? "Zone: click the corners (/ 45° or free, Backspace removes a corner, double click closes, Esc cancels)"
      : "Select",
    );
    if (name === "zone") void zoneSelected(null);
  };
  for (const n of TOOLS) $(`tool-${n}`).addEventListener("click", () => setTool(n));
  zoneSelectedHook = zoneSelected;

  let lastCursor = 0;
  page.viewHooks.onViewChange = () => overlay.draw();
  page.viewHooks.onFrame = () => overlay.draw();
  page.viewHooks.onCursor = (p) => {
    const now = performance.now();
    if (now - lastCursor < 30) return;
    lastCursor = now;
    session.presence({ cursor: p });
  };

  // Panel and overlay follow the session; the selection is re-read after document changes
  let seenSeq = session.serverSeq;
  const render = () => {
    if (session.serverSeq !== seenSeq) void updateUnrouted();
    const pending = session.pendingCount;
    $("collab-status").textContent =
      `${session.connected ? "connected" : "disconnected"} · ${doc} · seq ${session.serverSeq}` +
      (pending ? ` · ${pending} pending` : "");
    const peers = $("peers");
    peers.replaceChildren(
      ...[{ name: `${name} (you)`, color: session.color }, ...session.peers.values()].map((p) => {
        const li = document.createElement("li");
        const dot = document.createElement("span");
        dot.className = "swatch";
        dot.style.background = p.color;
        li.append(dot, document.createTextNode(p.name));
        return li;
      }),
    );
    const fj = session.fillJob;
    $("zone-job").textContent = !fj ? ""
      : fj.status === "running" ? `Filling on the server (seq ${fj.seq})…`
      : fj.status === "error" ? `Server fill failed: ${fj.error}`
      : `Filled on the server at seq ${fj.fill?.seq}: ${fj.fill?.zones} zones, ${fj.fill?.changed} changed, ${fj.fill?.ms.toFixed(0)} ms`;
    const drc = session.drc;
    const job = session.job;
    const line = $("drc-summary");
    if (job?.status === "running") {
      line.textContent = `Running on the server (seq ${job.seq})…`;
      line.classList.remove("stale");
    } else if (drc) {
      const stale = drc.seq < session.serverSeq;
      line.textContent =
        `${drc.violations} violations, ${drc.unconnected} unconnected · at seq ${drc.seq}` +
        ` · ${drc.ms.toFixed(0)} ms` + (stale ? ` · stale (doc at seq ${session.serverSeq})` : "");
      line.classList.toggle("stale", stale);
    }
    $<HTMLButtonElement>("undo").disabled = !session.canUndo;
    $<HTMLButtonElement>("redo").disabled = !session.canRedo;
    overlay.draw();
    if (session.serverSeq !== seenSeq) {
      seenSeq = session.serverSeq;
      void tool.refresh();
    }
  };
  session.onChange(render);

  const commitField = (prop: "Reference" | "Value", input: HTMLInputElement) => {
    input.addEventListener("change", () => {
      if (shown && input.value !== (prop === "Reference" ? shown.reference : shown.value))
        void tool.setProps(shown.kiid, { [prop]: input.value });
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") input.blur();
    });
  };
  commitField("Reference", refInput);
  commitField("Value", valInput);

  $("collab-tools").hidden = false;
  $("route-panel").hidden = false;
  $("collab-panel").hidden = false;
  $("undo").addEventListener("click", () => void session.undo());
  $("redo").addEventListener("click", () => void session.redo());
  $("delete").addEventListener("click", () => void tool.deleteSelection());
  $("drc").addEventListener("click", () => session.runDrc());
  $("download").addEventListener("click", () =>
    void download(doc, $<HTMLSelectElement>("download-format").value, page.status).catch((e) => page.status(`Download failed: ${e}`)),
  );
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    // The clarification menu has the keyboard while it is open
    if (tool.menu.isOpen) return;
    const mod = e.ctrlKey || e.metaKey;
    if (toolName === "route" && route.key(e)) return;
    if (toolName === "zone" && zoneTool.key(e)) return;
    if (toolName === "place" && placeTool.key(e)) return;
    if (e.key.toLowerCase() === "a" && !mod && !e.shiftKey && toolName === "select") {
      e.preventDefault();
      void openChooser();
      return;
    }
    if (e.key.toLowerCase() === "x" && !mod) {
      setTool("route");
    } else if (e.key.toLowerCase() === "z" && !mod && !e.shiftKey) {
      setTool("zone");
    } else if (e.key.toLowerCase() === "b" && !e.shiftKey) {
      e.preventDefault();
      void fillAll(mod);
    } else if (e.key === "Escape" && toolName !== "select") {
      setTool("select");
    } else if (toolName === "select" && (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "PageUp" || e.key === "PageDown")) {
      route.key(e); // layer switches work in any tool, as in pcbnew
    } else if (toolName === "select" && e.key.toLowerCase() === "r" && !mod) {
      e.preventDefault();
      void tool.rotateSelection(e.shiftKey ? -90 : 90);
    } else if (toolName === "select" && e.key.toLowerCase() === "f" && !mod) {
      e.preventDefault();
      void tool.flipSelection();
    } else if (mod && e.key.toLowerCase() === "c") {
      e.preventDefault();
      void tool.copySelection();
    } else if (mod && e.key.toLowerCase() === "v" && toolName === "select") {
      e.preventDefault();
      void tool.paste();
    } else if (mod && e.key.toLowerCase() === "d" && toolName === "select") {
      e.preventDefault();
      void tool.duplicateSelection();
    } else if (e.key === "`" && !mod && toolName === "select") {
      // pcbnew's Highlight Net hotkey
      e.preventDefault();
      void tool.highlightNetAtPointer();
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      void tool.deleteAtPointer();
    } else if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      void (e.shiftKey ? session.redo() : session.undo());
    } else if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      void session.redo();
    } else if (e.key === "Escape") {
      void tool.cancel();
    }
  });

  render();
  page.status(`${welcome.name}: live with ${session.peers.size} other(s) · seq ${welcome.seq}`);
  document.title = `${welcome.name} · SharedCopper`;

  // Hooks for the two-browser test (app/test/collab.mjs)
  const api = {
    session,
    tool,
    route,
    view,
    setTool,
    ratsnest: () => page.client.request("kicadweb.board.v1.Ratsnest", {}).then((r) => r.edges),
    zoneTool,
    zoneEditor,
    fplib,
    placeTool,
    openChooser,
    fillAll,
    zoneInfo: (kiid: string) => page.client.request("kicadweb.zone.v1.Info", { kiid }).then((r) => r.info),
    selectZone: (kiid: string) => tool.select([kiid]),
    select: (kiids: string[]) => tool.select(kiids),
    selectionPanel,
    /** What a click at a world point would consider, best first (KiCad's selection tool). */
    candidates: (x: number, y: number) => page.client.request("kicadweb.select.v1.Candidates", { x, y }).then((r) => r.items),
    routerInfo: () => page.client.request("kicadweb.router.v1.Info", {}),
    async boardHash() {
      const { data } = await page.client.request("kicadweb.board.v1.Save", {});
      return sha256(data);
    },
    async serverHash() {
      const { seq, data } = await session.serverSave();
      return { seq, hash: await sha256(data) };
    },
    async boardText() {
      const { data } = await page.client.request("kicadweb.board.v1.Save", {});
      return new TextDecoder().decode(data);
    },
    list: (cls: string, limit = 0) => page.client.request("kicadweb.board.v1.List", { class: cls, limit }).then((r) => r.items),
    info: (kiid: string) => page.client.request("kicadweb.edit.v1.ItemInfo", { kiid }).then((r) => r.info),
    /** Edits through the same core calls and session path as the tool, without the mouse. */
    moveBy: async (kiids: string[], dx: number, dy: number) => {
      const b = await session.beginDrag(() => page.client.request("kicadweb.edit.v1.DragBegin", { kiids }));
      if (!b.ok) return b;
      return session.endDrag(() => {
        page.client.notify("kicadweb.edit.v1.DragMove", { dx, dy });
        return page.client.request("kicadweb.edit.v1.DragEnd", {});
      });
    },
    setProps: (kiid: string, values: Record<string, string>) =>
      session.edit(() => page.client.request("kicadweb.edit.v1.SetProps", { kiid, values })),
    remove: (kiids: string[]) => session.edit(() => page.client.request("kicadweb.edit.v1.Delete", { kiids })),
    /** pcbnew's Change Footprints (one commit); the libraries it names are fetched first. */
    exchangeFootprints: async (request: FootprintExchangeRequest, libs: string[]) => {
      for (const lib of libs) await fplib.ensure(lib);
      return session.edit(() => page.client.request("kicadweb.edit.v1.ExchangeFootprints", request));
    },
    /** Update Footprint from Library, as the properties panel's button does (library fetched first). */
    updateFootprint: async (kiid: string, lib: string) => {
      await fplib.ensure(lib);
      return session.edit(() => page.client.request("kicadweb.edit.v1.UpdateFootprint", { kiid }));
    },
    footprintInfo: (ref: string) => page.client.request("kicadweb.edit.v1.FootprintInfo", { ref }).then((r) => r.info),
    /** Where a world point is on the page (client coordinates), for real mouse input. */
    toClient(x: number, y: number) {
      const p = view.worldToCss(x, y);
      const r = page.stage.getBoundingClientRect();
      return p ? { x: r.left + p.x, y: r.top + p.y } : null;
    },
  };
  Object.assign((window as unknown as { kicadweb: object }).kicadweb ?? {}, { collab: api });
  return api;
}
