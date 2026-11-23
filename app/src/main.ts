// SPDX-License-Identifier: AGPL-3.0-or-later
// SharedCopper board page: page wiring (file input, layer list, status), the core runs in a Worker.
// /b/<id> (or ?doc=<id>) is a live session with the document server; /view and ?board=<url> view a
// board locally.

import { CoreClient } from "./client";
import type { FrameEvent, FrameGpuEvent, HitItem, LayerInfo, Renderer } from "./protocol";
import { BoardView, type RendererInfo, type ViewCallbacks } from "./view";
import { installTestHooks } from "./testing";
import { startCollab } from "./collab/ui";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");
const stage = $("stage");
const layersEl = $("layers");
const fitButton = $<HTMLButtonElement>("fit");

const client = new CoreClient();
// The core Worker's own messages (WebGPU errors, renderer fallbacks) go to the browser console
client.on("kicadweb.core.v1.Log", ({ level, text }) => console[level](`[core] ${text}`));
let view: BoardView | null = null;
let board = 0;
/** Extra view callbacks (the collaboration layer adds its own). */
const viewHooks: ViewCallbacks = {};

const base = new URL(import.meta.env.BASE_URL, location.href);
const ready = client
  .request("kicadweb.core.v1.Init", {
    coreUrl: new URL("core/kicad-web-core.mjs", base).href,
    fontsUrl: new URL("fonts/", base).href,
    threads: Math.min(8, navigator.hardwareConcurrency || 4),
    // Test hook (?loseGpuAt=<n>): simulate losing the GPU device at the n-th present
    loseGpuAt: Number(new URLSearchParams(location.search).get("loseGpuAt")) || undefined,
  })
  .then((info) => {
    status(`Core ready (module ${info.moduleMs.toFixed(0)} ms, ${info.fonts} fonts)`);
    return info;
  })
  .catch((e) => {
    status(`Core failed to start: ${e}`);
    throw e;
  });

function status(text: string) {
  statusEl.textContent = text;
}

// Renderer: KiCad's software canvas (Cairo, the default) or its GPU canvas on WebGPU. ?renderer=
// overrides the choice saved in this browser; WebGPU falls back to Cairo where it cannot draw.
const RENDERER_KEY = "sharedcopper.renderer";
const rendererSelect = $<HTMLSelectElement>("renderer");
const rendererEl = $("renderer-status");

function savedRenderer(): Renderer {
  const asked = new URLSearchParams(location.search).get("renderer");
  if (asked === "webgpu" || asked === "cairo") return asked;
  try {
    const saved = localStorage.getItem(RENDERER_KEY);
    if (saved === "webgpu" || saved === "cairo") return saved;
  } catch {
    // storage blocked: the default
  }
  return "cairo";
}

let wantedRenderer = savedRenderer();
rendererSelect.value = wantedRenderer;

function showRenderer(info: RendererInfo) {
  if (info.renderer === "webgpu") {
    rendererEl.textContent = "WebGPU";
    rendererEl.title = `KiCad's GPU canvas on WebGPU (${info.gpu ?? "GPU"})`;
  } else if (info.fallback) {
    rendererEl.textContent = "Cairo (WebGPU unavailable)";
    rendererEl.title = `WebGPU was asked for but cannot draw here: ${info.fallback}. KiCad's software canvas draws instead.`;
  } else {
    rendererEl.textContent = "Cairo";
    rendererEl.title = "KiCad's software canvas (Cairo)";
  }
}

rendererSelect.addEventListener("change", () => {
  wantedRenderer = rendererSelect.value === "webgpu" ? "webgpu" : "cairo";
  try {
    localStorage.setItem(RENDERER_KEY, wantedRenderer);
  } catch {
    // storage blocked: this page only
  }
  if (view) void view.setRenderer(wantedRenderer).catch((err) => status(`Renderer switch failed: ${err}`));
});

const mm = (nm: number) => (nm / 1e6).toFixed(3);

/** The layer list's rows by the board's layer name (what ItemInfo's `layer` carries). */
const layerRows = new Map<string, HTMLElement>();
/** The layers the selected items are on: their rows are tinted. */
let selectedLayers = new Set<string>();

function markSelectedLayers(names: Iterable<string>) {
  selectedLayers = new Set(names);
  for (const [name, row] of layerRows) row.classList.toggle("selected", selectedLayers.has(name));
}

/** The hidden layer the pointer is over, drawn faintly (-1: none). */
let previewedLayer = -1;

function renderLayers(layers: LayerInfo[]) {
  previewedLayer = -1;
  const groups: [string, LayerInfo["kind"][]][] = [
    ["Copper", ["copper"]],
    ["Technical", ["tech"]],
    ["User", ["user"]],
    ["Objects", ["object"]],
  ];
  layersEl.replaceChildren();
  layerRows.clear();
  for (const [title, kinds] of groups) {
    const items = layers.filter((l) => kinds.includes(l.kind));
    if (!items.length) continue;
    const h = document.createElement("h2");
    h.textContent = title;
    layersEl.append(h);
    for (const l of items) {
      const row = document.createElement("label");
      row.className = "layer";
      if (l.kind !== "object") {
        layerRows.set(l.name, row);
        row.classList.toggle("selected", selectedLayers.has(l.name));
      }
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = l.visible;
      box.dataset.layer = String(l.id);
      box.addEventListener("change", () => {
        // Showing or hiding the layer ends its preview (the core's too)
        if (previewedLayer === l.id) previewedLayer = -1;
        void view?.setLayerVisible(l.id, box.checked);
      });
      if (l.preview) {
        // Hovering a hidden layer draws it faintly until the pointer leaves the row
        row.addEventListener("pointerenter", (e) => {
          if (e.pointerType === "touch" || box.checked) return;
          previewedLayer = l.id;
          void view?.previewLayer(l.id);
        });
        row.addEventListener("pointerleave", () => {
          if (previewedLayer !== l.id) return;
          previewedLayer = -1;
          void view?.previewLayer(-1);
        });
      }
      const swatch = document.createElement("span");
      swatch.className = "swatch";
      // Object toggles without a theme colour of their own come back black: no swatch fill
      if (!(l.kind === "object" && l.color.startsWith("#000000"))) swatch.style.background = l.color.slice(0, 7);
      const name = document.createElement("span");
      name.textContent = l.name;
      row.append(box, swatch, name);
      layersEl.append(row);
    }
  }
}

function describe(item: HitItem | null, net: number) {
  if (!item) return "";
  const where = item.ref ? `${item.ref} ` : "";
  const netText = item.net > 0 ? ` · net ${item.netName || item.net}${net ? " (highlighted)" : ""}` : "";
  return `${where}${item.type} on ${item.layerName}${netText}`;
}

// Frame times in the status bar; WebGPU's GPU time arrives after the frame (FrameGpu)
let lastFrame: FrameEvent | null = null;
let lastGpu: FrameGpuEvent | null = null;
client.on("kicadweb.viewer.v1.FrameGpu", (g) => {
  lastGpu = g;
  showFrame();
});

function showFrame() {
  const f = lastFrame;
  if (!f) return;
  const gpu = lastGpu && view?.rendererInfo.renderer === "webgpu" ?`, gpu ${lastGpu.gpuMs.toFixed(1)}` : "";
  $("frame").textContent =
    `frame ${f.stats.total.toFixed(1)} ms (draw ${f.stats.draw.toFixed(1)}, blit ${f.blitMs.toFixed(1)}${gpu}) · ` +
    `${(1e6 / f.camera.nmPerPixel / (window.devicePixelRatio || 1)).toFixed(1)} px/mm`;
}

async function openBoard(name: string, pcb: ArrayBuffer, pro?: ArrayBuffer) {
  await ready;
  status(`Loading ${name}…`);
  fitButton.disabled = true;
  view?.dispose();
  view = null;
  markSelectedLayers([]);
  if (board) await client.request("kicadweb.board.v1.Close", { board });
  const opened = await client.request("kicadweb.board.v1.Open", { name, pcb, pro }, pro ? [pcb, pro] : [pcb]);
  board = opened.board;
  $("board-name").textContent = name;
  view = await BoardView.attach(
    client,
    stage,
    board,
    {
      onFrame: (f) => {
        viewHooks.onFrame?.(f);
        lastFrame = f;
        showFrame();
      },
      onRenderer: (info) => {
        showRenderer(info);
        if (info.fallback) status(`WebGPU unavailable, drawing with Cairo: ${info.fallback}`);
      },
      onPick: (item, net) => {
        $("pick").textContent = describe(item, net);
      },
      onCursor: (p) => {
        viewHooks.onCursor?.(p);
        $("cursor").textContent = p ? `X ${mm(p.x)}  Y ${mm(p.y)} mm` : "";
      },
      onViewChange: () => viewHooks.onViewChange?.(),
    },
    wantedRenderer,
  );
  renderLayers(view.layers);
  fitButton.disabled = false;
  status(`${name}: loaded in ${opened.loadMs.toFixed(0)} ms`);
  return { board, view };
}

async function openUrl(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const pcb = await res.arrayBuffer();
  const proRes = await fetch(url.replace(/\.kicad_pcb$/, ".kicad_pro"));
  const pro = proRes.ok ? await proRes.arrayBuffer() : undefined;
  return openBoard(decodeURIComponent(url.split("/").pop() ?? url), pcb, pro);
}

async function openFiles(files: FileList | File[]) {
  const list = [...files];
  const pcb = list.find((f) => f.name.endsWith(".kicad_pcb"));
  if (!pcb) {
    status("Pick a .kicad_pcb file (and optionally its .kicad_pro).");
    return;
  }
  const pro = list.find((f) => f.name.endsWith(".kicad_pro"));
  await openBoard(pcb.name, await pcb.arrayBuffer(), pro ? await pro.arrayBuffer() : undefined);
}

$<HTMLInputElement>("file").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  if (input.files?.length) void openFiles(input.files).catch((err) => status(String(err)));
  input.value = "";
});
fitButton.addEventListener("click", () => view?.fit());
/** A live session: its select tool owns Esc (the selection first, then the highlight, as pcbnew). */
let collabMode = false;
window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.key === "Home") view?.fit(); // KiCad's Zoom to Fit; F flips in the editor
  if (e.key === "Escape" && view && !collabMode) {
    void view.highlightNet(0);
    $("pick").textContent = "";
  }
});
stage.addEventListener("dragover", (e) => {
  e.preventDefault();
  stage.classList.add("dragover");
});
stage.addEventListener("dragleave", () => stage.classList.remove("dragover"));
stage.addEventListener("drop", (e) => {
  e.preventDefault();
  stage.classList.remove("dragover");
  if (e.dataTransfer?.files.length) void openFiles(e.dataTransfer.files).catch((err) => status(String(err)));
});

const params = new URLSearchParams(location.search);
const boardParam = params.get("board");
const docPath = /^\/b\/([^/]+)\/?$/.exec(location.pathname);
if (docPath && !params.get("doc")) params.set("doc", decodeURIComponent(docPath[1]));
if (params.get("doc")) {
  // Live session with the document server (server/): the board comes from the server
  collabMode = true;
  void startCollab({ client, ready, stage, viewHooks, openBoard, status, markSelectedLayers }, params).catch((err) =>
    status(`Collaboration failed: ${err}`),
  );
} else if (boardParam) {
  void openUrl(boardParam).catch((err) => status(String(err)));
}

installTestHooks({ client, ready, openUrl, getView: () => view });
