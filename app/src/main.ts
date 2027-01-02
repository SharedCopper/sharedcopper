// SPDX-License-Identifier: AGPL-3.0-or-later
// SharedCopper board page: page wiring (file input, layer list, settings popover, status),
// the core runs in a Worker. A repo's page (/<org>/<repo>[/<path>], repo-urls.ts) is a project: its
// schematic (schematic/project.ts) next to its board's live session; or a board alone, a live session
// with the document server (a project's at /<org>/<repo>/-/board[/<path>], which shows its schematic too;
// ?doc=<id> opens any board by id, as the M2 servers' documents from files); /view and ?board=<url> view
// a board locally.

// (First: the feedback dialog's recent errors start here)
import "./feedback/errors";
import { CoreClient } from "./client";
import type { CommandId } from "./keys/commands";
import { controlReady, commandTip, keyed, keyHints, pressControl, tooltipsOf } from "./keys/controls";
import type { Editor } from "./keys/commands";
import { keys } from "./keys/keys";
import type { BoardSetupPage, FrameEvent, FrameGpuEvent, HitItem, ItemInfo, LayerInfo, Renderer, SchDrawToolName, SchSetupPage, TableKind } from "./protocol";
import { crosshairOffered, type CrosshairStyle } from "./pointers/crosshair";
import { toolPointersOffered } from "./pointers/pointer";
import { ThemeController, type CanvasThemeMode } from "./theme";
import { Segmented, Switch } from "./collab/controls";
import { BoardView, type RendererInfo, type ViewCallbacks } from "./view";
import { CursorReadout } from "./coords";
import { RENDERER_KEY, savedRenderer, startCore } from "./core-start";
import { installTestHooks } from "./testing";
import { PopupMenu, type MenuEntry, type MenuItem } from "./collab/menu";
import { showConnection } from "./collab/connection";
import { DocumentDeletedError } from "./collab/session";
import { DeleteDialog, type DeleteTarget } from "./collab/delete-doc";
import type { BoardSetupPanel } from "./collab/board-setup";
import type { PageSettingsDialog, ProjectSheets } from "./page-settings";
import type { McadPanel } from "./collab/mcad-panel";
import type { FabOutputsDialog } from "./collab/fab-outputs";
import type { OrderDialog } from "./collab/order-dialog";
import { offerJobsets } from "./jobsets/add";
import type { JobsetsDialog } from "./jobsets/dialog";
import type { ImportNetlistDialog, ImportSession } from "./collab/board-imports";
import type { TextGraphicsDialog } from "./collab/text-graphics-dialog";
import type { TrackViaDialog } from "./collab/track-via-dialog";
import type { GlobalDeletionsDialog, SwapLayersDialog, UnusedPadsDialog } from "./collab/bulk-edit-dialogs";
import type { EmbedModelsDialog } from "./models3d/embed-models";
import type { CleanupDialog } from "./collab/cleanup-dialog";
import type { ReannotateDialog } from "./collab/reannotate-dialog";
import type { BoardFindPanel } from "./collab/find-panel";
import type { ConstraintsPanel } from "./collab/constraints-panel";
import type { NetInspectorPanel } from "./collab/net-inspector";
import type { TrackSkew } from "./collab/track-skew";
import type { PlacementAreasDialog } from "./collab/placement-areas-dialog";
import type { RepeatLayoutCommands } from "./collab/repeat-layout";
import type { ZoneManagerPanel } from "./collab/zone-manager";
import type { BoardStatsPanel } from "./collab/board-stats";
import type { FieldsPanel } from "./fields/panel";
import type { VariantsPanel } from "./schematic/variants-panel";
import type { InspectReportPanel } from "./collab/inspect-report";
import type { TeardropsDialog } from "./collab/teardrops-dialog";
import { UpdateFilesDialog } from "./collab/update-files";
import { AddSchematicDialog, boardAdded, newBoardPane } from "./new-board";
import { ShareDialog } from "./collab/share-dialog";
import { icon } from "./icons";
import type { Me } from "./account-types";
import { resolveName } from "./collab/identity";
import { HistoryDock } from "./collab/history-dock";
import { CommandSearch } from "./command-search/box";
import { commandSource, EARLIER, VIEW_ONLY, type CommandPage } from "./command-search/entries";
import { placeSource } from "./command-search/places";
import { CompareFile } from "./collab/compare-file";
import { MergeCopy } from "./collab/merge-copy";
import { startCollab, type CollabPage } from "./collab/ui";
import { libraryOrg, libraryPagesOf, PageLibraries } from "./libraries";
import { openProject, type BoardSide, type ProjectInfo } from "./schematic/project";
import { rememberPage } from "./sheet/remembered-page";
import { browserUrl, drawingSheetUrl, pageTargetOf, parseRepoPage, type LibraryPageKind, type PageTarget, type RepoInfo } from "./repo-urls";
import { ShortcutsOverlay, typing } from "./shortcuts-overlay";
import { setFeedbackPage, type Box, type FeedbackSurface } from "./feedback/hooks";
import { editorFeedbackButton } from "./feedback/button";
import type { FeedbackPick } from "./feedback-types";
import type { CollabSession } from "./collab/session";
import { Areas } from "./collab/areas";
import { Follow } from "./collab/follow";
import { loadMe } from "./pages/menu";
import { fitToolbar } from "./toolbar-fit";
import { attachTooltip } from "./tooltip";
import { isShowing, QUICK_PRESETS, shownWith, type LayerPreset } from "./layer-presets";
import { LoadingScreen, projectParts } from "./loading";
import { Views, type View, type ViewMode } from "./views";
import { rememberProject } from "./places/last";
import { modeOf, openPlace, sayNotOpened, type PlacePage } from "./places/open";
import { menuLabel, placeOf, type MenuEntryId, type MenuPlaceId, type Place } from "./places/places";
import type { ViewState } from "./viewstate";
import type { Export3DDialog } from "./export3d/dialog";
import type { Pane3D } from "./view3d/pane";
import type { Designs, OpenDesign } from "./plugins/design";
import type { PaintSheets } from "./plugins/layers";
import { Plugins } from "./plugins/plugins";
import type { SceneFootprint } from "./view3d/scene";
import { tapText } from "./fingers";
import { PHONE, PhonePanes } from "./phone-panes";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");
const stage = $("stage");
const layersEl = $("layers");
const fitButton = $<HTMLButtonElement>("fit");
const toolbar = document.querySelector<HTMLElement>(".toolbar")!;
fitToolbar(toolbar);
tooltipsOf(toolbar);
for (const el of document.querySelectorAll<HTMLElement>("[data-hint]")) keyHints(el, el.dataset.hint!);
for (const p of $("inspector-empty").querySelectorAll(".empty-note")) p.textContent = tapText(p.textContent!);
const panes = new PhonePanes(
  document.querySelector<HTMLElement>(".layout")!,
  $("stages"),
  "design",
  [
    { id: "inspector", label: "Inspector", els: [$("inspector")] },
    { id: "sheets", label: "Sheets", els: [$("sheets-panel").querySelector<HTMLElement>(".dock-head")!, $("sheet-tree")] },
    { id: "properties", label: "Properties", els: [$("sch-details")] },
    { id: "sheet-filter", label: "Selection Filter", els: [$("sch-filters")] },
    { id: "sheet-grid", label: "Grid", els: [$("sch-grid")] },
    // (A panel of the dock is its id's, "layers-panel")
    ...Object.entries({
      view3d: "3D View",
      layers: "Layers",
      display: "Display",
      selection: "Selection Filter",
      history: "History",
      mcad: "MCAD",
      proposals: "Proposals",
      assistant: "Assistant",
    }).map(([id, label]) => ({ id, label, els: [$(`${id}-panel`)] })),
  ],
  null,
);
{
  // On a phone the schematic's tools share the row of the page's own (style.css, "The canvas and one panel")
  const tools = $("sch-draw");
  const strip = toolbar.querySelector(".toolbar-strip")!;
  const phone = matchMedia(PHONE);
  const place = () => (phone.matches ? strip.prepend(tools) : $("sch-canvas").before(tools));
  phone.addEventListener("change", place);
  place();
}
/** The status bar's coordinates: X/Y, dx/dy/dist from the local origin, r/θ when polar is on. */
const coords = new CursorReadout($("cursor"), $<HTMLButtonElement>("polar-toggle"));

const client = new CoreClient();
client.on("sharedcopper.core.v1.Log", ({ level, text }) => console[level](`[core] ${text}`));
let view: BoardView | null = null;
let board = 0;
/** What the page shows: the board, the schematic, the board in 3D, or two of them. */
const views = new Views();
const historyDock = new HistoryDock(views, (of, seq) =>
  repoInfo && signedInMe?.user ? `/new?copy=${encodeURIComponent(repoInfo.path)}&at=${of === "sch" ? "schematic" : "board"}:${seq}` : null,
);
const compareFile = new CompareFile({ history: historyDock, views, status });
/** Changes between a copy and what it was made from (the document menu's entries, and ?merge=). */
const mergeCopy = new MergeCopy({
  history: historyDock,
  views,
  status,
  writable: () => !(boardSession ?? project?.session)?.readOnly,
});
/** Extra view callbacks (the collaboration layer adds its own). */
const viewHooks: ViewCallbacks = {};
/** Active copper layer callback (wired by collaboration routing). */
let onActivateLayer: ((layerId: number) => void) | null = null;
let activeLayerId = 0;

const params = new URLSearchParams(location.search);
const boardParam = params.get("board");
/** A repo's page (repo-urls.ts): what it opens, as the repo's record says. */
const repoPage = parseRepoPage(location.pathname);
const docParam = params.get("doc");
/** The repo's whole path (<org>[/<folder path>]/<repo>), once its record has said (for feedback reports). */
let repoPath: string | null = null;
let repoInfo: RepoInfo | null = null;
let shareDialog: ShareDialog | null = null;
let signedInMe: Me | null = null;
const shareBtn = $<HTMLButtonElement>("share-btn");

function renderPopoverLinks() {
  const host = $("popover-links-section");
  const links: HTMLElement[] = [];
  if (repoInfo) {
    const a = document.createElement("a");
    a.className = "popover-link";
    a.href = `${repoInfo.url}/-/settings`;
    a.append(icon("settings"), Object.assign(document.createElement("span"), { textContent: "Repository settings" }));
    links.push(a);
    const members = document.createElement("a");
    members.className = "popover-link";
    members.href = `/${encodeURIComponent(repoInfo.org)}#members`;
    members.append(icon("users"), Object.assign(document.createElement("span"), { textContent: `${repoInfo.org} members` }));
    links.push(members);
  }
  if (signedInMe?.user) {
    const u = signedInMe.user;
    const settingsLink = document.createElement("a");
    settingsLink.className = "popover-link";
    settingsLink.href = "/settings";
    settingsLink.append(icon("user"), Object.assign(document.createElement("span"), { textContent: "Account settings" }));
    links.push(settingsLink);
    if (u.handle) {
      const pageLink = document.createElement("a");
      pageLink.className = "popover-link";
      pageLink.href = `/${encodeURIComponent(u.handle)}`;
      pageLink.append(icon("org"), Object.assign(document.createElement("span"), { textContent: `Your page (@${u.handle})` }));
      links.push(pageLink);
    }
  }
  if (!links.length) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  host.replaceChildren(
    Object.assign(document.createElement("div"), { className: "popover-title", textContent: "Workspace & settings" }),
    ...links,
  );
}

function wireRepoChrome(info: RepoInfo) {
  repoInfo = info;
  PageLibraries.of(client).useOrg(libraryOrg(info));
  // Clickable org / folder breadcrumbs beside the brand
  const crumbsEl = $("repo-crumbs");
  const encodeSeg = (s: string) => s.split("/").map(encodeURIComponent).join("/");
  const parts: { text: string; href: string }[] = [{ text: info.org, href: `/${encodeURIComponent(info.org)}` }];
  if (info.folder) {
    const segs = info.folder.split("/");
    segs.forEach((seg, i) => parts.push({ text: seg, href: `/${encodeSeg([info.org, ...segs.slice(0, i + 1)].join("/"))}` }));
  }
  crumbsEl.replaceChildren();
  for (const p of parts) {
    const sep = document.createElement("span");
    sep.className = "repo-crumb-sep";
    sep.setAttribute("aria-hidden", "true");
    sep.textContent = "/";
    const a = document.createElement("a");
    a.className = "repo-crumb";
    a.href = p.href;
    a.textContent = p.text;
    crumbsEl.append(sep, a);
  }
  const tailSep = document.createElement("span");
  tailSep.className = "repo-crumb-sep";
  tailSep.setAttribute("aria-hidden", "true");
  tailSep.textContent = "/";
  crumbsEl.append(tailSep);
  crumbsEl.hidden = false;

  const setShareVis = (isPublic: boolean) => {
    shareBtn.classList.toggle("is-public", isPublic);
    shareBtn.setAttribute("aria-label", isPublic ? "Share and access (Public)" : "Share and access (Private)");
  };
  setShareVis(info.visibility === "public");
  shareDialog = new ShareDialog(info, setShareVis);
  shareBtn.hidden = false;
  shareBtn.addEventListener("click", () => void shareDialog?.open());
  renderPopoverLinks();
}

const repoApi = (path: string) => `/api/repos/${path.split("/").map(encodeURIComponent).join("/")}`;
const pageTarget: Promise<PageTarget | null> = repoPage
  ? fetchJson<RepoInfo>(repoApi(repoPage.path)).then((info) => {
      repoPath = info.path;
      wireRepoChrome(info);
      const target = pageTargetOf(repoPage, info);
      if (!target) throw new Error("this repo has nothing to open at this address");
      loading?.details({ name: info.name, description: info.description });
      return target;
    })
  : Promise.resolve(docParam ? { kind: "board", id: docParam, project: null } : null);
/** The board stage's text under the canvas: the open-or-drop hint only on the bare viewer, which opens nothing itself. */
const placeholder = $("placeholder");
/** What a page that opens something shows until its first frame. */
let loading: LoadingScreen | null = null;
if (repoPage || docParam || boardParam) {
  placeholder.textContent = "";
  loading = new LoadingScreen(placeholder.parentElement!, placeholder, repoPage && !repoPage.board ? "project" : "board");
  client.on("sharedcopper.core.v1.LoadProgress", (p) => loading?.download(p));
}

type BoardMeta = {
  project?: string;
  name?: string;
  title?: string;
  projectFile?: boolean;
  createdAt?: number;
  uploadedBy?: string;
  generatorVersion?: string | null;
  lastChange: number | null;
  clients: { name: string; color: string }[];
};
/** A board's page: the board's record, which says whether it belongs to a project. */
const boardMeta = pageTarget.then((t) => (t?.kind === "board" ? fetchJson<BoardMeta>(`/api/boards/${encodeURIComponent(t.id)}`) : null));

const thumbnailUrl = (project: string) => `/api/projects/${encodeURIComponent(project)}/thumbnail`;
// (What the loading screen can say, as each record arrives; a page that fails to open says so itself)
void pageTarget.then(
  (t) => {
    if (!t) return;
    loading?.opens(t.kind);
    const project = t.kind === "project" ? t.id : t.project;
    if (project) void loading?.thumbnail(thumbnailUrl(project));
  },
  () => {},
);
void boardMeta.then(
  (meta) => {
    if (!meta) return;
    loading?.details({ ...meta, name: meta.title || meta.name });
    // (?doc=<id> names no project: the board's record does)
    if (docParam && meta.project) void loading?.thumbnail(thumbnailUrl(meta.project));
  },
  () => {},
);

/**
 * The core this page loads (core-harness/CMakeLists.txt): a board alone needs no schematic, so it
 * gets kicad-web-board, about a quarter smaller; a project, or a board that belongs to one, gets
 * kicad-web-core. ?core=full loads the full core anyway (the schematic tests' pages, app/test/).
 */
async function coreModule() {
  if (params.get("core") === "full") return "kicad-web-core";
  // (A page or a board record that won't load fails the page on its own: the page's start reports it)
  const target = await pageTarget.catch(() => null);
  if (target?.kind === "project") return "kicad-web-core";
  const meta = await boardMeta.catch(() => null);
  return meta?.project ? "kicad-web-core" : "kicad-web-board";
}

const ready = coreModule()
  .then((module) => startCore(client, module))
  .then((info) => {
    status("Ready");
    loading?.finish("start");
    return info;
  })
  .catch((e) => {
    loadFailed(`Core failed to start: ${e}`);
    throw e;
  });

function status(text: string) {
  statusEl.textContent = tapText(text);
}

/** The page's document didn't open: why, in the status bar and on the stage, in place of the loading screen. */
function loadFailed(text: string) {
  status(text);
  loading?.close();
  placeholder.textContent = text;
}

/** The page's document is gone ("This board was deleted"): say so, with a link back to the list, for good. */
function deletedNotice(text: string) {
  loadFailed(text);
  shareDialog?.close();
  $("status-back").hidden = false;
  $<HTMLButtonElement>("doc-menu-btn").hidden = true;
}

// ---- Settings popover
const settingsBtn = $<HTMLButtonElement>("settings-btn");
const settingsPopover = $("settings-popover");
const setSettingsOpen = (open: boolean) => {
  settingsPopover.hidden = !open;
  settingsBtn.setAttribute("aria-expanded", String(open));
};
settingsBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setSettingsOpen(Boolean(settingsPopover.hidden));
});
document.addEventListener("pointerdown", (e) => {
  if (!settingsPopover.hidden && !settingsPopover.contains(e.target as Node) && !settingsBtn.contains(e.target as Node)) {
    setSettingsOpen(false);
  }
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !settingsPopover.hidden) setSettingsOpen(false);
});

// ---- Canvas light/dark themes (PCB default dark, schematic default light; optional system sync)
const themes = new ThemeController();
const schStage = $("sch-stage");
const stage3d = $("stage-3d");
let appliedPcbTheme: string | null = null;
let appliedSchTheme: string | null = null;

function applyStageThemeAttrs() {
  themes.dress(stage, "pcb");
  themes.dress(schStage, "schematic");
  stage3d.dataset.theme = themes.resolved.pcb;
}
applyStageThemeAttrs();

const pcbThemeControl = new Segmented<CanvasThemeMode>(
  "PCB canvas theme",
  [
    ["dark", "Dark"],
    ["light", "Light"],
    ["system", "System"],
  ],
  themes.current.pcb,
  (v) => void themes.set({ pcb: v }),
);
const schThemeControl = new Segmented<CanvasThemeMode>(
  "Schematic canvas theme",
  [
    ["light", "Light"],
    ["dark", "Dark"],
    ["system", "System"],
  ],
  themes.current.schematic,
  (v) => void themes.set({ schematic: v }),
);
const syncThemeSwitch = new Switch("Sync both to system", themes.syncedToSystem, (on) => void themes.setSyncToSystem(on));
$("theme-pcb").replaceWith(pcbThemeControl.el);
$("theme-sch").replaceWith(schThemeControl.el);
$("theme-sync").replaceWith(syncThemeSwitch.el);
const colorThemesInUse = async () => {
  const none = !themes.colorTheme("pcb") && !themes.colorTheme("schematic");
  $("color-themes-in-use").textContent = none ? "" : (await import("./theme-dialog")).themesInUse(themes);
};
$("color-themes").addEventListener("click", async () => {
  setSettingsOpen(false);
  (await import("./theme-dialog")).openThemesDialog(themes);
});
const toolPointersSwitch = new Switch("Tool pointers", themes.current.toolPointers, (on) => void themes.set({ toolPointers: on }));
$("tool-pointers").replaceWith(...(toolPointersOffered() ? [toolPointersSwitch.el] : []));
const crosshairControl = new Segmented<CrosshairStyle>(
  "Crosshair",
  [
    ["off", "Off"],
    ["full", "Full"],
    ["diagonal", "45°"],
  ],
  themes.current.crosshair,
  (v) => void themes.set({ crosshair: v }),
);
$("crosshair").replaceWith(crosshairControl.el);
$("crosshair-field").hidden = !crosshairOffered();

async function syncViewerThemes() {
  const [pcb, sch] = [themes.look("pcb"), themes.look("schematic")];
  applyStageThemeAttrs();
  if (view && appliedPcbTheme !== pcb.key) {
    appliedPcbTheme = pcb.key;
    try {
      await client.request("sharedcopper.viewer.v1.Configure", { surface: "board", theme: pcb.theme });
      await refreshLayers();
    } catch (err) {
      status(`Theme update failed: ${err}`);
    }
  }
  if (project && appliedSchTheme !== sch.key) {
    appliedSchTheme = sch.key;
    try {
      await client.request("sharedcopper.viewer.v1.Configure", { surface: "sch", theme: sch.theme });
    } catch (err) {
      status(`Schematic theme update failed: ${err}`);
    }
  }
}

themes.subscribe((_resolved, prefs) => {
  pcbThemeControl.set(prefs.pcb);
  schThemeControl.set(prefs.schematic);
  syncThemeSwitch.set(themes.syncedToSystem);
  void colorThemesInUse();
  toolPointersSwitch.set(prefs.toolPointers);
  crosshairControl.set(prefs.crosshair);
  void syncViewerThemes();
});
void colorThemesInUse();
void themes.hydrate();

// ---- Renderer preference
const rendererSelect = $<HTMLSelectElement>("renderer");
const rendererEl = $("renderer-status");

let wantedRenderer = savedRenderer();
rendererSelect.value = wantedRenderer;

function showRenderer(info: RendererInfo) {
  if (info.renderer === "webgpu") {
    rendererEl.textContent = `Active: WebGPU (${info.gpu ?? "GPU"})`;
  } else if (info.fallback) {
    rendererEl.textContent = `Active: Cairo (WebGPU unavailable: ${info.fallback})`;
  } else {
    rendererEl.textContent = "Active: Cairo (software canvas)";
  }
}

/** The live session remembers the renderer per board too (its view state). */
let onRendererChosen: ((r: Renderer) => void) | null = null;

/** Draw with @a r (the settings' choice, or a board's remembered one). */
function useRenderer(r: Renderer) {
  wantedRenderer = r;
  rendererSelect.value = r;
  if (view && view.rendererInfo.renderer !== r) void view.setRenderer(r).catch((err) => status(`Renderer switch failed: ${err}`));
  const sch = project?.pane.view;
  if (sch && sch.rendererInfo.renderer !== r) void sch.setRenderer(r).catch((err) => status(`Renderer switch failed: ${err}`));
}

rendererSelect.addEventListener("change", () => {
  const r = rendererSelect.value === "webgpu" ? "webgpu" : "cairo";
  try {
    localStorage.setItem(RENDERER_KEY, r);
  } catch {
    // storage blocked
  }
  useRenderer(r);
  onRendererChosen?.(r);
});

// ---- Layers list (right dock)
/** The layer list's <label class="layer"> rows by board layer name (matches ItemInfo.layer). */
const layerRows = new Map<string, HTMLElement>();
/** Layer colors by board layer name (used by Inspector layer chips). */
const layerColors = new Map<string, string>();
/** Copper layer wrapper rows by layer id (for active-layer bar). */
const copperWrappers = new Map<number, HTMLElement>();
/** The layers the selected items are on: their rows are tinted. */
let selectedLayers = new Set<string>();

function markSelectedLayers(names: Iterable<string>) {
  selectedLayers = new Set(names);
  for (const [name, row] of layerRows) row.classList.toggle("selected", selectedLayers.has(name));
}

function markActiveLayer(id: number) {
  activeLayerId = id;
  for (const [lid, wrap] of copperWrappers) wrap.classList.toggle("active-copper", lid === id);
}

function getLayerColor(name: string): string | null {
  return layerColors.get(name) ?? null;
}

/** The hidden layer the pointer is over, drawn faintly (-1: none). */
let previewedLayer = -1;
/** The layer list's tooltips, which go when it is made again. */
const layerTips = document.body.appendChild(document.createElement("div"));

function renderLayers(layers: LayerInfo[]) {
  previewedLayer = -1;
  const groups: [string, LayerInfo["kind"][]][] = [
    ["Copper", ["copper"]],
    ["Technical", ["tech"]],
    ["User", ["user"]],
    ["Objects", ["object"]],
  ];
  layersEl.replaceChildren();
  layerTips.replaceChildren();
  layerRows.clear();
  layerColors.clear();
  copperWrappers.clear();
  for (const [title, kinds] of groups) {
    const items = layers.filter((l) => kinds.includes(l.kind));
    if (!items.length) continue;
    const h = document.createElement("h2");
    h.textContent = title;
    layersEl.append(h);
    for (const l of items) {
      const wrap = document.createElement("div");
      wrap.className = "layer-row";
      const row = document.createElement("label");
      row.className = "layer";
      if (l.kind !== "object") {
        layerRows.set(l.name, row);
        layerColors.set(l.name, l.color.slice(0, 7));
        row.classList.toggle("selected", selectedLayers.has(l.name));
      }
      if (l.kind === "copper") {
        copperWrappers.set(l.id, wrap);
        wrap.classList.toggle("active-copper", l.id === activeLayerId);
        const actBtn = document.createElement("button");
        actBtn.type = "button";
        actBtn.className = "layer-activate";
        actBtn.textContent = "▸";
        attachTooltip(actBtn, `Set ${l.name} as active routing layer`, layerTips);
        actBtn.setAttribute("aria-label", `Set ${l.name} as active layer`);
        actBtn.addEventListener("click", () => onActivateLayer?.(l.id));
        wrap.append(actBtn);
      }
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = l.visible;
      box.dataset.layer = String(l.id);
      box.addEventListener("change", () => {
        if (previewedLayer === l.id) previewedLayer = -1;
        void view?.setLayerVisible(l.id, box.checked);
        layersChanged();
      });
      if (l.preview) {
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
      if (!(l.kind === "object" && l.color.startsWith("#000000"))) swatch.style.background = l.color.slice(0, 7);
      const name = document.createElement("span");
      name.textContent = l.name;
      row.append(box, swatch, name);
      wrap.append(row);
      layersEl.append(wrap);
    }
  }
}

/** Board Setup may have enabled, disabled or renamed layers: the list again. */
async function refreshLayers() {
  if (!view) return;
  renderLayers(await view.refreshLayers());
  void syncPresets();
}

/** Set a layer's box and show or hide it. */
async function showLayer(l: LayerInfo, visible: boolean) {
  if (l.visible === visible) return;
  const box = layersEl.querySelector<HTMLInputElement>(`input[data-layer="${l.id}"]`);
  if (box) box.checked = visible;
  await view?.setLayerVisible(l.id, visible);
}

// ---- The design variant that is shown, unless it's the default one
const variantBadge = $<HTMLButtonElement>("view-variant");
attachTooltip(variantBadge, "The design variant you see and edit. Click to choose another", document.body, "above");
variantBadge.addEventListener("click", () => void (views.shows("sch") ? project?.variants : boardVariants)?.show());
let hadVariant = false;

function variantShown() {
  const sch = (views.shows("sch") && project?.variants.state.current) || "";
  const board = ((views.shows("board") || views.shows("3d")) && boardVariants?.state.current) || "";
  // (The board gets a new variant with the next update from the schematic)
  const missing = views.shows("sch") && (views.shows("board") || views.shows("3d")) && !!sch && !boardVariants?.state.variants.some((v) => v.name === sch);
  const only = missing ? " (schematic only)" : "";
  const name = sch || board;
  variantBadge.hidden = !name;
  variantBadge.textContent = `Variant: ${name}${only}`;
  if (hadVariant && !name) status("Showing the default variant");
  hadVariant = !!name;
}
views.onChange(variantShown);

// ---- KiCad's Flip Board View, and its layer presets (All, Front, and Back are three of them)
let flipped = false;
let builtinPresets: Promise<LayerPreset[]> | null = null;
const layerPresets = () => (builtinPresets ??= client.request("sharedcopper.viewer.v1.LayerPresets", {}).then((r) => r.presets));
/** How the live session applies a preset (it changes the active layer too). */
let applyPreset: ((p: LayerPreset) => Promise<void>) | null = null;

/** See the board from the other side. */
async function setFlipped(on: boolean) {
  flipped = on;
  $("flip-view").setAttribute("aria-pressed", String(on));
  $("view-flipped").hidden = !on;
  await client.request("sharedcopper.viewer.v1.Configure", { surface: "board", flip: on });
}

/** The layers, the objects, and the side of the board @a preset has. */
async function showPreset(preset: LayerPreset) {
  if (!view) return;
  await Promise.all([...view.layers.map((l) => showLayer(l, shownWith(l, preset))), ...(preset.flip === flipped ? [] : [setFlipped(preset.flip)])]);
  layersChanged();
}

const QUICK = Object.entries(QUICK_PRESETS).map(([id, name]) => ({ button: $<HTMLButtonElement>(`layers-${id}`), name }));

/** Which of All, Front, and Back is what shows now. */
async function syncPresets() {
  const presets = await layerPresets();
  for (const { button, name } of QUICK) {
    const preset = presets.find((p) => p.name === name)!;
    button.setAttribute("aria-pressed", String(!!view && isShowing(view.layers, flipped, preset)));
  }
}

function layersChanged() {
  void syncPresets();
  onLayersChanged?.();
}

/** A layer's key in a view state: KiCad's canonical name for board layers, the name for objects. */
const layerKey = (l: LayerInfo) => (l.kind === "object" ? `object:${l.name}` : (l.canonical ?? l.name));

/** Layer and object visibility by key (what pcbnew's .kicad_prl keeps as visible layers and items). */
function layerVisibility(): Record<string, boolean> {
  return Object.fromEntries((view?.layers ?? []).map((l) => [layerKey(l), l.visible]));
}

/** Show and hide layers and objects as a view state says (layers it does not name stay as they are). */
async function applyLayerVisibility(saved: Record<string, boolean>) {
  if (!view) return;
  for (const l of view.layers) {
    const want = saved[layerKey(l)];
    if (want !== undefined) await showLayer(l, want);
  }
  void syncPresets();
}

/** Called after the user shows or hides layers or flips the view (the live session saves its view state). */
let onLayersChanged: (() => void) | null = null;
for (const { button, name } of QUICK) {
  button.addEventListener("click", async () => {
    const preset = (await layerPresets()).find((p) => p.name === name)!;
    await (applyPreset ?? showPreset)(preset);
  });
}
for (const [id, cmd, tip] of [
  ["layers-all", "board.layersAll", "Show all layers"],
  ["layers-front", "board.layersFront", "Show the front layers"],
  ["layers-back", "board.layersBack", "Show the back layers, seen from the back"],
  ["flip-view", "board.flipView", "See the board from the back, or turn it to the front again"],
] as const) {
  commandTip($(id), tip, cmd, document.body);
  keyed($(id), cmd);
}
keyed($("layer-presets"), "board.layerPresets");
keyed($("viewports"), "board.viewports");
attachTooltip($("view-flipped"), "You're seeing the board from the back. Click to turn it to the front", document.body, "above");
for (const id of ["flip-view", "view-flipped"]) $(id).addEventListener("click", () => void setFlipped(!flipped).then(layersChanged));

function describe(item: HitItem | null, net: number) {
  if (!item) return "";
  const where = item.ref ? `${item.ref} ` : "";
  const netText = item.net > 0 ? ` · net ${item.netName || item.net}${net ? " (highlighted)" : ""}` : "";
  return `${where}${item.type} on ${item.layerName}${netText}`;
}

// Frame timings in Settings popover
let lastFrame: FrameEvent | null = null;
let lastGpu: FrameGpuEvent | null = null;
client.on("sharedcopper.viewer.v1.FrameGpu", (g) => {
  lastGpu = g;
  showFrame();
});

function showFrame() {
  const f = lastFrame;
  if (!f) return;
  const gpu = lastGpu && view?.rendererInfo.renderer === "webgpu" ? `, gpu ${lastGpu.gpuMs.toFixed(1)}` : "";
  $("frame").textContent =
    `Frame ${f.stats.total.toFixed(1)} ms (draw ${f.stats.draw.toFixed(1)}, blit ${f.blitMs.toFixed(1)}${gpu}) · ` +
    `${(1e6 / f.camera.nmPerPixel / (window.devicePixelRatio || 1)).toFixed(1)} px/mm`;
}

// Standalone viewer right-click context menu
const viewerMenu = new PopupMenu(stage);

async function openBoard(name: string, pcb: ArrayBuffer, pro?: ArrayBuffer) {
  loading?.finish("receive");
  await ready;
  status(`Loading ${name}…`);
  fitButton.disabled = true;
  view?.dispose();
  view = null;
  markSelectedLayers([]);
  if (board) await client.request("sharedcopper.board.v1.Close", { board });
  const opened = await client.request("sharedcopper.board.v1.Open", { name, pcb, pro }, pro ? [pcb, pro] : [pcb]);
  board = opened.board;
  boardsOpened++;
  loading?.finish("open");
  $("board-name").textContent = name.replace(/\.kicad_pcb$/, "");
  const { key: pcbTheme, theme } = themes.look("pcb");
  appliedPcbTheme = pcbTheme;
  view = await BoardView.attach(
    client,
    stage,
    board,
    {
      onFrame: (f) => {
        loading?.finish("draw");
        viewHooks.onFrame?.(f);
        lastFrame = f;
        showFrame();
      },
      onRenderer: (info) => {
        showRenderer(info);
        if (info.fallback) status(`WebGPU unavailable, using software canvas`);
      },
      onPick: (item, net) => {
        $("pick").textContent = describe(item, net);
      },
      onCursor: (p) => {
        viewHooks.onCursor?.(p);
        coords.show(p);
      },
      onViewChange: () => viewHooks.onViewChange?.(),
      onHighlight: (net, chain) => viewHooks.onHighlight?.(net, chain),
      onContextMenu: (_world, css) => {
        if (!view || collabMode) return;
        const v = view;
        void v.hitTest(css.x, css.y).then((item) => {
          const items: MenuItem[] = [];
          if (item && item.net > 0) {
            items.push({ id: "net", label: `Highlight Net “${item.netName || item.net}”` });
          }
          if (v.highlightedNet) {
            items.push({ id: "clear", label: "Clear Net Highlight", cmd: "fixed.esc" });
          }
          if (items.length) items.push("separator");
          items.push({ id: "fit", label: "Zoom to Fit", cmd: "view.fit" });
          viewerMenu.open({
            at: css,
            label: "Board view",
            header: item ? `${item.ref ? `${item.ref} ` : ""}${item.type}` : "Board View",
            items,
            onChoose: (id) => {
              if (id === "net" && item) {
                void v.highlightNet(item.net);
                $("pick").textContent = describe(item, item.net);
              } else if (id === "clear") {
                void v.highlightNet(0);
                $("pick").textContent = "";
              } else if (id === "fit") {
                v.fit();
              }
            },
          });
        });
      },
    },
    wantedRenderer,
    "board",
    theme,
  );
  // If account theme hydrated while attach was in flight, bring the new viewer in sync
  if (themes.look("pcb").key !== appliedPcbTheme) void syncViewerThemes();
  renderLayers(view.layers);
  void syncPresets();
  fitButton.disabled = false;
  views.offer("board");
  views.offer("3d");
  pane3d?.changed();
  status(`Loaded ${name.replace(/\.kicad_pcb$/, "")}`);
  return { board, view };
}

async function openUrl(url: string) {
  loading?.details({ name: decodeURIComponent(url.split("/").pop() ?? url).replace(/\.kicad_pcb$/, "") });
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
fitButton.addEventListener("click", () => {
  const active = views.active;
  if (active === "3d") pane3d?.fit();
  else if (active === "sch") project?.pane.fit();
  else view?.fit();
});

// ---- The board in 3D (view3d/), loaded when it is first shown
let pane3d: Pane3D | null = null;
let opening3d: Promise<void> | null = null;
type Saved3D = NonNullable<ViewState["view3d"]>;
/** The live board's view state of it, once the session has it. */
let saved3d: { readonly state: Saved3D; save(state: Saved3D): void } | null = null;
/** Called with the board's selection as it changes. */
const boardSelectionListeners: ((items: ItemInfo[]) => void)[] = [];
let selectOnBoard: ((kiids: string[]) => Promise<unknown>) | null = null;
let selected3d: string[] = [];
/** The boards opened here, counted: the bare viewer's board has no session to say what version it is. */
let boardsOpened = 0;

function hover3d(footprint: SceneFootprint | null) {
  $("pick").textContent = footprint ? `${footprint.reference}${footprint.value ? ` · ${footprint.value}` : ""}` : "";
  stage3d.classList.toggle("over-part", !!footprint);
}

/** The others see this page's pointer in 3D too: on the board, and in their own 3D view. */
let lastPoint = 0;
function point3d(at: { x: number; y: number; z: number } | null) {
  const now = performance.now();
  if (at && now - lastPoint < 30) return;
  lastPoint = now;
  boardSession?.presence({ cursor: at });
}

/** A part clicked in 3D: selected on the board (which selects it in 3D), or alone there in the bare viewer. */
function pick3d(footprint: SceneFootprint | null, add: boolean) {
  const had = selected3d;
  const id = footprint?.id;
  const next = !id ? (add ? had : []) : !add ? [id] : had.includes(id) ? had.filter((x) => x !== id) : [...had, id];
  if (selectOnBoard) void selectOnBoard(next);
  else {
    selected3d = next;
    pane3d!.select(next);
  }
}

const place3d = () => ({ project: feedbackProject?.id ?? null, board: boardSession?.doc ?? null });
/** What a picture or a 3D file of the board is named after. */
const boardFileName = () =>
  document.title
    .replace(/ · SharedCopper$/, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\.kicad_pcb$/, "") || "board";

let export3d: Export3DDialog | null = null;
/** Save Symbols to Library, or Save Footprints to Library. */
async function saveToLibrary(kind: "symbols" | "footprints") {
  const session = kind === "symbols" ? project?.session : boardSession;
  if (!session) return;
  try {
    const { saveToLibrary: open } = await import("./library/save-to-library");
    const selected = kind === "symbols" ? project!.tools.selection : selectionKiids();
    await open({ kind, core: client, session, repo: repoInfo, project: feedbackProject?.id ?? null, org: libraryOrg(repoInfo), selected, user: () => resolveName(params), status });
  } catch (e) {
    status(`Save to Library didn't work: ${(e as Error).message}`);
  }
}

/** The Jobsets dialog, loaded the first time. */
function jobsetsDialog(): Promise<JobsetsDialog> {
  jobsets ??= import("./jobsets/dialog").then(
    ({ JobsetsDialog }) => {
      const { id, name } = feedbackProject!;
      const { session, plotPanel, netlistPanel, fieldsTable } = project!;
      const onSheet = (open: () => void) => () => {
        if (!views.shows("sch")) views.set("sch");
        open();
      };
      return new JobsetsDialog({
        project: { id, name },
        write: !session.readOnly,
        settled: () => Promise.all([session.settled(), boardSession?.settled()]),
        exports: [
          ...(fabOutputs ? [{ label: "Fabrication Outputs…", open: () => fabOutputs!.open() }, { label: "Export 3D…", open: () => void openExport3d() }] : []),
          { label: "Plot Schematic…", open: onSheet(() => plotPanel.show()) },
          { label: "Bill of Materials…", open: onSheet(() => void fieldsTable.show().then(() => fieldsTable.showTab("export"))) },
          { label: "Netlist…", open: onSheet(() => netlistPanel.show()) },
        ],
        hasBoard: !!boardSession,
        say: status,
      });
    },
    (e: unknown) => {
      jobsets = null;
      throw e;
    },
  );
  return jobsets;
}

async function openJobsets() {
  try {
    await (await jobsetsDialog()).open();
  } catch (e) {
    status(`Jobsets didn't load: ${(e as Error).message}`);
  }
}

async function openExport3d() {
  try {
    if (!export3d) {
      const { Export3DDialog } = await import("./export3d/dialog");
      export3d ??= new Export3DDialog({ client, place: place3d, name: boardFileName, selected: () => selected3d, variants: () => boardVariants, say: status });
    }
    export3d.open();
  } catch (e) {
    status(`Export 3D didn't load: ${(e as Error).message}`);
  }
}

const open3d = () => (opening3d ??= load3d().finally(() => (opening3d = null)));
async function load3d() {
  if (pane3d) return;
  try {
    const { Pane3D } = await import("./view3d/pane");
    pane3d = new Pane3D({
      client,
      stage: stage3d,
      panel: $("view3d-options"),
      place: place3d,
      name: boardFileName,
      exportFile: () => void openExport3d(),
      say: status,
      // (An edit's own number, once the server has given it one, is the one it was waiting for: the sum stays)
      version: () => `${boardsOpened}/${boardSession ? boardSession.serverSeq + boardSession.pendingCount : 0}/${boardVariants?.state.current ?? ""}`,
      saved: saved3d?.state ?? {},
      save: (state) => saved3d?.save(state),
      peers: () => boardSession?.peers.values() ?? [],
      sheets: () => sheets3d,
      onPoint: point3d,
      onHover: hover3d,
      onPick: pick3d,
    });
    pane3d.select(selected3d);
    pane3d.setVisible(views.shows("3d"));
  } catch (e) {
    status(`The 3D view didn't load: ${(e as Error).message}`);
  }
}

views.onChange((byUser) => {
  const on = views.shows("3d");
  if (on && !pane3d) void open3d();
  pane3d?.setVisible(on);
  // (A project remembers it with its schematic's view: schematic/project.ts)
  if (byUser && !project) saved3d?.save({ mode: views.mode });
});
/** Where Alt+3 goes back to. */
let before3d: ViewMode = "board";

// ---- Ctrl+K: any command by its name (command-search/). (Its key comes before the 3D view's, below.)
const VIEW_OF: Partial<Record<Editor, View>> = { "Board editor": "board", "Schematic editor": "sch", "3D view": "3d" };
/** The live board, for the command search. */
let liveBoard: Awaited<ReturnType<typeof startCollab>> | null = null;
const commandPage: CommandPage = {
  editors() {
    const has = (v: View) => (v === "board" ? !!view && !views.boardless : views.has(v));
    const active = (Object.keys(VIEW_OF) as Editor[]).filter((e) => VIEW_OF[e] === views.active && has(views.active));
    return [...new Set([...active, ...(Object.keys(VIEW_OF) as Editor[]).filter((e) => has(VIEW_OF[e]!))])];
  },
  state(editor) {
    const session = editor === "Schematic editor" ? project?.session : boardSession;
    const selected = editor === "Schematic editor" ? !!project?.tools.selection.length : !!liveBoard?.tool.selection.length;
    return { session, selected, viewOnly: session?.readOnly ? VIEW_ONLY : undefined, stopped: session?.viewing ? EARLIER : undefined };
  },
  offers(c) {
    // (To and from the 3D view: only the way from where they are)
    if (c.id === "3d.back" || c.id.endsWith(".show3d")) return views.has("3d") && VIEW_OF[c.editor] === views.active;
    // (The 3D view has its own Home, and no zoom to go back to)
    if (c.id.startsWith("view.")) return views.active !== "3d" && (!!view || !!project);
    if (c.id.startsWith("edit.")) return !!boardSession || !!project;
    // (A board file that is only looked at here: what its side bar has)
    return c.editor !== "Board editor" || collabMode || controlReady(c.id) !== undefined;
  },
  unfit: (id) => (id === "sch.arcEditMode" ? !project?.tools.points?.arcEditMode : !!liveBoard?.unfit(id)),
  async ready(c) {
    const to = VIEW_OF[c.editor];
    if (!to) return;
    if (to === "3d" && !views.shows("3d")) before3d = views.mode;
    views.use(to);
    if (to === "3d") await open3d();
    if (to === "board") await liveBoard?.readyFor(c);
  },
  status,
};
new CommandSearch($("command-search-btn"), [commandSource(commandPage), placeSource(() => placePage, commandPage.state, () => !!signedInMe?.user, showPlace)]);

/** What a key does to the selection or the page also in the 3D view. */
const BESIDE_3D = ["board.properties", "board.delete", "edit.undo", "edit.redo"] as const satisfies CommandId[];
window.addEventListener(
  "keydown",
  (e) => {
    if (typing(e) || document.querySelector("dialog[open]")) return;
    if (views.has("3d") && keys.is(e, views.active === "3d" ? "3d.back" : views.active === "sch" ? "sch.show3d" : "board.show3d")) {
      // KiCad's key for its 3D viewer; pressed again, back to what was shown before
      e.preventDefault();
      e.stopImmediatePropagation();
      if (views.mode === "3d") views.set(before3d);
      else {
        before3d = views.mode;
        views.set("3d");
      }
      return;
    }
    if (views.active !== "3d" || keys.is(e, "app.shortcuts")) return;
    const at = e.target as HTMLElement | null;
    // (A menu's keys, a plugin's panel's, and those that move within a control the page's switch still has the focus of)
    if (at?.closest?.(".popup-menu, .plugin-panel") || (e.key.startsWith("Arrow") && at?.closest?.("[role=radiogroup]"))) return;
    if (pane3d?.key(e)) e.preventDefault();
    // The canvas's own tools stay out of it; what is about the selection or the page goes through
    else if (e.ctrlKey || e.metaKey || e.altKey || ["Escape", "Tab", "Enter", " "].includes(e.key) || keys.which(e, BESIDE_3D)) return;
    e.stopImmediatePropagation();
  },
  true,
);

/** A live session: its select tool owns Esc (the selection first, then the highlight, as pcbnew). */
let collabMode = false;
window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
  if (views.active === "board" && keys.is(e, "view.fit")) view?.fit();
  if (views.active === "board" && view && view.trail.key(e)) return e.preventDefault();
  // The local coordinates origin goes to the cursor (the live session handles its own, on the grid)
  if (keys.is(e, "board.localOrigin") && !collabMode && view && coords.last) {
    e.preventDefault();
    coords.setLocalOrigin(coords.last);
  }
  if (!collabMode && view && views.active === "board" && !document.querySelector("dialog[open]")) pressControl(e, "board");
  if (e.key === "Escape" && view && !collabMode) {
    viewerMenu.cancel();
    void view.highlightNet(0);
    $("pick").textContent = "";
  }
});
// ---- Keyboard shortcuts and help: ? or the toolbar's help button (the guide's shortcuts page)
let shortcuts: ShortcutsOverlay | null = null;
const openShortcuts = () => (shortcuts ??= new ShortcutsOverlay()).open(views.active === "sch" ? "Schematic editor" : views.active === "3d" ? "3D view" : "Board editor");
$("help-btn").addEventListener("click", openShortcuts);
window.addEventListener(
  "keydown",
  (e) => {
    if (!keys.is(e, "app.shortcuts") || typing(e) || document.querySelector("dialog[open]")) return;
    // Before the editors' tools see it (capture): ? isn't one of KiCad's hotkeys
    e.preventDefault();
    e.stopPropagation();
    openShortcuts();
  },
  true,
);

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

// ---- A project: its schematic next to the board (or alone, for a project without a board)
let project: Awaited<ReturnType<typeof openProject>> | null = null;
/** The name this page goes by (the history's author of what it does over HTTP). */
let pageUser = "";
/** What the page's plugins may ask about (plugins/design.ts). */
const designs: Designs = {
  core: client,
  open: () => {
    const open: OpenDesign[] = [];
    if (boardSession && boardDesign) open.push({ kind: "board", session: boardSession, stage: () => (views.shows("3d") && !views.shows("board") ? stage3d : stage), ...boardDesign });
    if (project) {
      const { session, tools, pane, overlay, ercPanel } = project;
      open.push({
        kind: "schematic",
        session,
        overlay,
        view: pane.view,
        stage: () => $("sch-canvas"),
        sheet: () => pane.current?.path,
        selection: () => tools.selection,
        select: (kiids) => tools.select(kiids),
        // (KiCad has no command of its own for a schematic's)
        found: async (findings, show) => void (findings && (await ercPanel.found(findings, show))),
        pick: async (o) => {
          const { PlacePicker } = await import("./schematic/place-picker");
          if (!views.shows("sch")) views.set("sch");
          const picker = new PlacePicker(pane, tools, $("sch-canvas"), $("sch-stage"), o);
          return () => picker.end();
        },
      });
    }
    return views.active === "sch" ? open.reverse() : open;
  },
  reviewed: async () => {
    if (!repoPath) return false;
    // (As it is set now, or else as it was when the page opened)
    const info = await fetchJson<RepoInfo>(repoApi(repoPath)).catch(() => repoInfo!);
    return info.settings.agentReview === "review" || info.agentReviewInherited.length > 0;
  },
  modelFile: async (file) => (feedbackProject ? (await import("./plugins/model-files")).modelFile(feedbackProject.id, file) : null),
  modelFiles: async () => (feedbackProject ? (await import("./plugins/model-files")).modelFiles(feedbackProject.id) : []),
  addModelFile: async (name, data) => {
    if (!feedbackProject) throw new Error("This page has no project to add a file to");
    await (await import("./plugins/model-files")).addModelFile(feedbackProject.id, name, data);
  },
  saveWorkbook: async (name, text, was) => {
    if (!feedbackProject) throw new Error("This page has no project to save it in");
    const to = name || `${feedbackProject.name}.wbk`;
    await (await import("./plugins/model-files")).saveWorkbook(feedbackProject.id, to, text, was);
    return to;
  },
  filesOnDisk: async () => {
    const { boardOnDisk, projectOnDisk } = await import("./plugins/disk");
    return feedbackProject ? projectOnDisk(feedbackProject) : boardOnDisk(boardSession!.doc);
  },
  kicadCli: async (command) => (await import("./plugins/kicad-cli")).kicadCli(feedbackProject?.id ?? null, boardSession?.doc ?? null, command),
  on3d: (paint) => {
    sheets3d = paint;
    pane3d?.sheetsChanged();
  },
  onView: (heard) => views.onChange(heard),
  say: status,
  opened: () => opening,
};
/** Done once the page's documents are open, or can't be. */
let opening: Promise<unknown> = Promise.resolve();
/** What plugins have on the board, for the 3D view. */
let sheets3d: PaintSheets | null = null;
const plugins = new Plugins(
  () => signedInMe?.user?.id ?? "",
  () => (feedbackProject ? { id: feedbackProject.id, write: !(project?.session ?? boardSession)?.readOnly } : null),
  designs,
);
/** The dialog with all plugins, and what each may do. */
async function openPlugins() {
  try {
    const { openPluginsDialog } = await import("./plugins/manage");
    openPluginsDialog(plugins.list);
  } catch (e) {
    status(`Plugins didn't open: ${(e as Error).message}`);
  }
}
const loadPlugins = () => void plugins.load().catch((e) => console.error("plugins:", e));
/** The live board's session, and the page's project (for feedback's details). */
let boardSession: CollabSession | null = null;
let boardDesign: Omit<OpenDesign, "kind" | "session" | "stage"> | null = null;
let feedbackProject: ProjectInfo | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${url}: HTTP ${res.status}`);
  return body;
}

/** Where the libraries of @a kind that project @a id uses open (undefined: a board that is in no project). */
const libraryPages = (kind: LibraryPageKind, id: string | undefined) => libraryPagesOf(kind, repoInfo, repoInfo?.projects.find((p) => p.id === id)?.dirPath);

/** The project's drawing sheets, for Page Settings (null: a board that is in no project). */
const projectSheets = (): ProjectSheets | null => {
  const at = repoInfo?.projects.find((p) => p.id === feedbackProject?.id);
  if (!at) return null;
  return {
    edit: (path, page) => {
      rememberPage(`lib:${at.id}/${path}`, page);
      return drawingSheetUrl(repoInfo!.url, at.dirPath, path);
    },
    create: (path, text) => PageLibraries.of(client).saveProject(at.id, pageUser, new Map([[path, new TextEncoder().encode(text)]]), [], { [path]: null }),
  };
};

/** The page with every library this page's project uses (null: a board of its own, outside a repo). */
const browserAt = (kind: LibraryPageKind) => {
  const at = repoInfo?.projects.find((p) => p.id === feedbackProject?.id);
  return at ? browserUrl(repoInfo!.url, kind, at.dirPath) : null;
};

async function showProject(info: ProjectInfo, user: string, board: BoardSide | null) {
  pageUser = user;
  await ready;
  if (!board) {
    // No board: the schematic is the page
    fitButton.disabled = false;
    $("board-name").textContent = info.title || info.name;
    document.title = `${info.name} · SharedCopper`;
  }
  const { key: schTheme, theme } = themes.look("schematic");
  appliedSchTheme = schTheme;
  project = await openProject({
    client,
    project: info,
    user,
    board,
    renderer: wantedRenderer,
    theme,
    themes,
    views,
    history: historyDock,
    status,
    checks: () => plugins.check("schematic"),
    symbolActions: () => plugins.forSymbol(),
    deleted: deletedNotice,
    describe: (text) => ($("pick").textContent = text),
    onModelFiles: () => pane3d?.filesChanged(),
    variantShown,
    onSimulationFiles: () => plugins.simulationsChanged(),
    onJobsetFiles: () => void jobsets?.then((dialog) => dialog.filesChanged()),
    onViewChange: () => follow?.viewChanged(),
    projectSheets,
    openSheet: params.get("sheet"),
    openMode: modeOf(params.get("go")),
    libraryEditor: { symbol: libraryPages("symbols", info.id), footprint: libraryPages("footprints", info.id) },
    onRenderer: (r) => {
      if (r.fallback) status("WebGPU unavailable, using software canvas");
    },
    onStep: (step) => {
      if (!board) loading?.finish(step);
    },
  });
  // (Opened: a reload goes back to the sheet it left)
  const at = new URL(location.href);
  if (at.searchParams.has("sheet")) {
    at.searchParams.delete("sheet");
    history.replaceState(history.state, "", at);
  }
  if (!board) loading?.finish("draw");
  if (themes.look("schematic").key !== appliedSchTheme) void syncViewerThemes();
  const { pane, session } = project;
  people(session).add({
    id: "sch",
    session,
    host: $("sch-canvas"),
    viewport: () => pane.viewport(),
    setViewport: (vp) => pane.setViewport(vp),
    turns: () => pane.view.turns,
    sheet: () => ({ sheet: pane.liveSheet?.path }),
    // (A version from the history may not have it)
    showSheet: async (path) => void (pane.sheet(path) && (await pane.showSheet(path, { remember: false }))),
  });
  const { tools } = project;
  areas.add({
    id: "sch",
    session,
    host: $("sch-canvas"),
    overlay: project.overlay,
    view: pane.view,
    selected: () => tools.selection.length > 0,
    targets: () => tools.boxes.map((box, i) => ({ ids: [tools.selection[i]], box })),
    refresh: () => tools.refresh(),
    sheet: () => pane.current?.path,
  });
  showConnection(session);
  if (!board) {
    $("presence-pill").hidden = false;
    panes.onOpen((pane) => pane === "history" && historyDock.reveal("sch", false));
  }
  if (!project.session.readOnly) offerJobsets(jobsetsDialog);
  // (Board Setup's net classes and text variables are the schematic's too: its Apply updates both)
  if (board) boardSetup?.setSchematic(project.session);
  // (one design variant is shown in both)
  if (board) await boardVariants?.link(project.variants);
  variantShown();
  // (and the schematic follows the pins an autoroute swaps)
  if (board) board.session.schematic = project.session;
  // (and what belongs next to what is read from it)
  if (board) board.placementLinks.schematic = () => schematicFiles(info.id, session);
}

/** A project's sheets as KiCad writes them. */
async function schematicFiles(id: string, session: CollabSession) {
  await session.settled();
  const r = await fetch(`/api/projects/${id}/schematic/history/${session.serverSeq}/document`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const files = (await r.json()) as Record<string, string>;
  return Object.entries(files).flatMap(([name, text]) => (name.endsWith(".kicad_sch") ? [{ name, text }] : []));
}

const collabPage: CollabPage = {
  variantShown: () => {
    pane3d?.changed();
    variantShown();
  },
  panes,
  history: historyDock,
  client,
  ready,
  stage,
  themes,
  viewHooks,
  openBoard,
  status,
  checks: () => plugins.check("pcb"),
  deleted: deletedNotice,
  markSelectedLayers,
  markActiveLayer,
  setLayerActivator: (fn) => (onActivateLayer = fn),
  layerColor: getLayerColor,
  refreshLayers,
  coords,
  footprintLibraryPages: () => libraryPages("footprints", feedbackProject?.id),
  projectId: () => feedbackProject?.id,
  designName: () => feedbackProject?.name ?? boardFileName().replace(/\.kicad_pcb$/, ""),
  sheet: () => project?.pane.current?.path,
  projectSheets,
  hasSchematic: () => !!feedbackProject?.sheets.length,
  manageLibraries: (kind) => manageLibraries?.(kind),
  updatePcb: () => void project?.updatePcb.show(),
  layerVisibility,
  applyLayerVisibility,
  showLayer: async (id) => {
    const l = view?.layers.find((l) => l.id === id);
    if (!l || l.visible) return;
    await showLayer(l, true);
    layersChanged();
  },
  setLayersListener: (fn) => (onLayersChanged = fn),
  flipped: () => flipped,
  setFlipped,
  layerPresets,
  showPreset,
  setPresetApplier: (fn) => (applyPreset = fn),
  useRenderer,
  setRendererListener: (fn) => (onRendererChosen = fn),
  onBoardSelection: (items) => {
    for (const fn of boardSelectionListeners) fn(items);
  },
};
// The parts of a selection in 3D: its footprints, and those its pads and texts are of
boardSelectionListeners.push((items) => {
  selected3d = [...new Set(items.map((i) => (i.class === "FOOTPRINT" ? i.kiid : i.parent)).filter((id): id is string => !!id))];
  pane3d?.select(selected3d);
});

/** What somebody keeps to themselves on the board and the sheets. */
const areas = new Areas({
  me: {
    get color() {
      return (boardSession ?? project?.session)?.color ?? "";
    },
  },
  mine: (peer) => !!peer.userId && peer.userId === signedInMe?.user?.id,
  active: () => views.active,
  status,
});

/** Who is here, and whose view this page follows: once a document is open. */
let follow: Follow | null = null;
const people = (session: CollabSession) =>
  (follow ??= new Follow({
    me: session,
    avatars: $("peers-avatars"),
    list: $("peers"),
    stages: $("stages"),
    shows: (id) => id !== "doc" && views.shows(id),
    active: () => views.active,
    reveal: (id) => id !== "doc" && views.set(id, false),
    say: status,
    mine: areas,
  }));
views.onChange(() => follow?.viewChanged());

/** The live board session, and the schematic too when the board belongs to a project. */
async function startBoard(projectInfo: ProjectInfo | null) {
  collabMode = true;
  document.body.classList.add("collab");
  const api = await startCollab(collabPage, params, !!projectInfo);
  boardSession = api.session;
  liveBoard = api;
  const ownLayers = () => api.view.layers.filter((l) => l.kind !== "object");
  boardDesign = {
    overlay: api.overlay,
    view: api.view,
    selection: () => api.tool.selection,
    select: (kiids) => api.select(kiids),
    move: (kiids) => {
      views.use("board");
      void api.tool.follow(kiids, false, { origin: "item" });
    },
    visible: () => ownLayers().flatMap((l) => (l.visible ? [l.id] : [])),
    showLayers: async ({ active, visible }) => {
      if (active !== undefined) await api.activateLayer(active);
      if (!visible) return;
      await Promise.all(ownLayers().map((l) => showLayer(l, visible.includes(l.id))));
      layersChanged();
    },
    found: (findings, show) => api.drcPanel.found(findings, show),
  };
  selectOnBoard = (kiids) => api.select(kiids);
  saved3d = {
    get state() {
      return api.viewState.state.view3d ?? {};
    },
    save: (state) => api.viewState.patch({ view3d: { ...api.viewState.state.view3d, ...state } }),
  };
  const moved = viewHooks.onViewChange;
  viewHooks.onViewChange = () => {
    moved?.();
    follow?.viewChanged();
  };
  people(api.session).add({
    id: "board",
    session: api.session,
    host: stage,
    viewport: () => api.view.viewport(),
    setViewport: (vp) => api.view.showViewport(vp),
    turns: () => api.view.turns,
  });
  areas.add({
    id: "board",
    session: api.session,
    host: stage,
    overlay: api.overlay,
    view: api.view,
    selected: () => api.tool.selection.length > 0,
    targets: async () => (await api.tool.targets()).map((i) => ({ ids: i.parent ? [i.kiid, i.parent] : [i.kiid], box: i.bbox })),
    refresh: () => api.tool.refresh(),
  });
  $("presence-pill").hidden = false;
  api.session.onChange(() => {
    pane3d?.changed();
    pane3d?.peersChanged();
  });
  // A link to an item (the admins' feedback page: ?focus=<x,y,w,h in mm>[&item=<uuid>]): zoomed to it, selected
  const focus = params.get("focus")?.split(",").map(Number);
  if (focus?.length === 4 && focus.every(Number.isFinite)) {
    const [x, y, w, h] = focus.map((v) => v * 1e6);
    const r = stage.getBoundingClientRect();
    const nm = Math.max((w * 4) / r.width, (h * 4) / r.height, 2000);
    await api.view.setViewport(x + w / 2 - (r.width / 2) * nm, y + h / 2 - (r.height / 2) * nm, nm);
    const item = params.get("item");
    if (item) await api.select([item]);
  }
  fabOutputs = api.fabOutputs;
  order = api.order;
  boardImports = { netlist: api.importNetlist, session: api.importSession };
  textGraphics = api.textGraphics;
  trackVia = api.trackVia;
  cleanup = api.cleanup;
  bulkEdits = api.bulkEdits;
  reannotate = api.reannotate;
  teardrops = api.teardrops;
  boardSetup = api.boardSetup;
  pageSettings = api.pageSettings;
  boardFind = api.find;
  netInspector = api.netInspector;
  zoneManager = api.zoneManager;
  placementAreas = api.placementAreas;
  repeatLayout = api.repeatLayout;
  constraintsPanel = api.constraintsPanel;
  boardStats = api.boardStats;
  boardVariants = api.boardVariants;
  footprintFields = api.fieldsTable;
  variantShown();
  inspectReport = api.inspectReport;
  startMeasure = api.startMeasure;
  trackSkew = api.trackSkew;
  selectionKiids = api.selectionKiids;
  mcad = api.mcad;
  boardPlaces = { chooseDraw: api.chooseDraw, chooseArrange: api.chooseArrange };
  let info = projectInfo;
  if (!info) {
    // A board's page: a board alone deletes on its own; a project's board only with its project
    const doc = params.get("doc")!;
    const meta = (await boardMeta)!;
    info = meta.project ? await fetchJson<ProjectInfo>(`/api/projects/${encodeURIComponent(meta.project)}`) : null;
    if (!meta.project && meta.projectFile) projectFileDownload = () => void api.downloadProjectFile(docMenuBtn);
    if (!meta.project && !api.session.readOnly) addSchematicDialog = new AddSchematicDialog(doc, status);
    offerDelete(info ? projectTarget(info) : { kind: "board", id: doc, name: meta.title || meta.name || doc });
  }
  if (!info) {
    // (A board alone: what it showed last)
    const { mode } = saved3d.state;
    if (mode) views.set(mode, false);
    return;
  }
  feedbackProject = info;
  loadPlugins();
  const fitted = api.firstView && !focus ? api.view.viewport() : null;
  const board: BoardSide = {
    view: api.view,
    stillFitted: () => {
      const now = api.view.viewport();
      if (!fitted || !now) return false;
      const near = (a: number, b: number) => Math.abs(a - b) <= fitted.nmPerCssPixel;
      return near(now.cx, fitted.cx) && near(now.cy, fitted.cy) && Math.abs(now.nmPerCssPixel / fitted.nmPerCssPixel - 1) < 1e-6;
    },
    select: (kiids) => api.select(kiids),
    info: (kiid) => api.info(kiid),
    footprintKiid: async (ref) => (await api.footprintInfo(ref))?.kiid ?? null,
    nets: async () => new Map((await client.request("sharedcopper.board.v1.Nets", {})).nets.map((n) => [n.name, n.code])),
    session: api.session,
    placementLinks: api.placementLinks,
    listen(onSelection, onHighlight) {
      boardSelectionListeners.push(onSelection);
      viewHooks.onHighlight = onHighlight;
    },
  };
  await showProject(info, await resolveName(params), board);
}

/**
 * The page could not open its document: say why, once the core has started (its "Ready" would
 * otherwise replace the message when the failure comes first, e.g. a deleted board).
 */
function failed(err: unknown, what: string) {
  // (A core that failed to start keeps its own message: that is the cause)
  void ready.then(
    () => (err instanceof DocumentDeletedError ? deletedNotice(err.message) : loadFailed(`${what}: ${err}`)),
    () => {},
  );
}

// ---- The page's document menu (⋯ in the toolbar): Board Setup…, Page Settings…, Find…, Net Inspector, Edit Track & Via Properties…, Edit Text and Graphics Properties…,
// Fabrication Outputs…, Export 3D…, and Link MCAD tool… (a live board), Manage Symbol and Footprint Libraries… and Update Files… (a project), Add a Schematic… (a board alone), Make a Copy (signed in), Delete board… or Delete project…
const docMenuBtn = $<HTMLButtonElement>("doc-menu-btn");
const docMenu = new PopupMenu(document.body);
let deleteDialog: DeleteDialog | null = null;
let updateFilesDialog: UpdateFilesDialog | null = null;
/** Add a Schematic (a board alone, for whoever can edit it). */
let addSchematicDialog: AddSchematicDialog | null = null;
/** Manage Symbol Libraries, Manage Footprint Libraries, and Manage Design Block Libraries (a project's page). */
let manageLibraries: ((kind: TableKind) => void) | null = null;
let fabOutputs: FabOutputsDialog | null = null;
let order: OrderDialog | null = null;
/** The project's jobsets (a project's page). */
let jobsets: Promise<JobsetsDialog> | null = null;
let textGraphics: TextGraphicsDialog | null = null;
let boardImports: { netlist: ImportNetlistDialog; session: ImportSession } | null = null;
let trackVia: TrackViaDialog | null = null;
let cleanup: CleanupDialog | null = null;
let bulkEdits: { unusedPads: UnusedPadsDialog; swapLayers: SwapLayersDialog; globalDeletions: GlobalDeletionsDialog; embedModels: EmbedModelsDialog; rebuild(): void } | null = null;
let reannotate: ReannotateDialog | null = null;
let teardrops: TeardropsDialog | null = null;
let boardSetup: BoardSetupPanel | null = null;
let pageSettings: PageSettingsDialog | null = null;
let boardFind: BoardFindPanel | null = null;
let netInspector: NetInspectorPanel | null = null;
let zoneManager: ZoneManagerPanel | null = null;
let placementAreas: PlacementAreasDialog | null = null;
let repeatLayout: RepeatLayoutCommands | null = null;
let constraintsPanel: ConstraintsPanel | null = null;
let boardStats: BoardStatsPanel | null = null;
let boardVariants: VariantsPanel | null = null;
let footprintFields: (() => FieldsPanel) | null = null;
let inspectReport: InspectReportPanel | null = null;
let startMeasure: (() => void) | null = null;
let trackSkew: TrackSkew | null = null;
let selectionKiids: () => string[] = () => [];
let mcad: McadPanel | null = null;
/** The board's Draw and Arrange menus. */
let boardPlaces: Pick<NonNullable<ReturnType<PlacePage["board"]>>, "chooseDraw" | "chooseArrange"> | null = null;
/** A board alone that has a project file: download it (its project's download has it otherwise). */
let projectFileDownload: (() => void) | null = null;

const projectTarget = (info: ProjectInfo): DeleteTarget => ({ kind: "project", id: info.id, name: info.title || info.name, hasBoard: !!info.board });

/** The page's document can be deleted from its menu: @a target (a project's board goes with its project). */
function offerDelete(target: DeleteTarget) {
  if (deleteDialog) return;
  deleteDialog = new DeleteDialog(target, deletedNotice);
  docMenuBtn.hidden = false;
}

/** What the ⋯ menu's entries that are places too open (places/places.ts), by a link or from the menu; null: not on this page. */
const menuPlaces: Record<MenuPlaceId, (() => void) | null> = {
  get "board-setup"() { return boardSetup && (() => void boardSetup!.show()); },
  get "page-settings"() { return pageSettings && (() => void pageSettings!.open()); },
  get find() { return boardFind && (() => boardFind!.show()); },
  get "net-inspector"() { return netInspector && (() => void netInspector!.show()); },
  get "zone-manager"() { return zoneManager && (() => void zoneManager!.show()); },
  get constraints() { return constraintsPanel && (() => void constraintsPanel!.show()); },
  get "board-variants"() { return boardVariants && (() => void boardVariants!.show()); },
  get "board-fields"() { return footprintFields && (() => void footprintFields!().show()); },
  get "board-stats"() { return boardStats && (() => void boardStats!.show()); },
  get "inspect-clearance"() { return inspectReport && (() => void inspectReport!.clearance(selectionKiids())); },
  get "inspect-constraints"() { return inspectReport && (() => void inspectReport!.constraints(selectionKiids())); },
  get "track-skew"() { return trackSkew && (() => void trackSkew!.pick()); },
  get measure() { return startMeasure; },
  get "track-via"() { return trackVia && (() => void trackVia!.open()); },
  get teardrops() { return teardrops && (() => void teardrops!.open()); },
  get cleanup() { return cleanup && (() => void cleanup!.open()); },
  get "unused-pads"() { return bulkEdits && (() => bulkEdits!.unusedPads.open()); },
  get "swap-layers"() { return bulkEdits && (() => bulkEdits!.swapLayers.open()); },
  get "global-deletions"() { return bulkEdits && (() => bulkEdits!.globalDeletions.open()); },
  get "embed-models"() { return bulkEdits && (() => bulkEdits!.embedModels.open()); },
  get "text-graphics"() { return textGraphics && (() => void textGraphics!.open()); },
  get reannotate() { return reannotate && (() => void reannotate!.open()); },
  get "placement-areas"() { return placementAreas && (() => void placementAreas!.open()); },
  get order() { return order && (() => void order!.open()); },
  get "fab-outputs"() { return fabOutputs && (() => fabOutputs!.open()); },
  get "export-3d"() { return fabOutputs && (() => void openExport3d()); },
  get jobsets() { return project && (() => void openJobsets()); },
  get mcad() { return mcad && (() => mcad!.openLink()); },
  get "symbol-libraries"() { return manageLibraries && (() => manageLibraries!("symbol")); },
  get "footprint-libraries"() { return manageLibraries && (() => manageLibraries!("footprint")); },
  get "block-libraries"() { return manageLibraries && (() => manageLibraries!("block")); },
  get "save-symbols"() { return project && (() => void saveToLibrary("symbols")); },
  get "save-footprints"() { return boardSession && (() => void saveToLibrary("footprints")); },
  plugins: () => void openPlugins(),
  get share() { return shareDialog && (() => void shareDialog!.open()); },
  get "update-files"() { return updateFilesDialog && (() => updateFilesDialog!.open()); },
};

/** An entry of the menu: none for a place that isn't on this page. */
const menuEntry = (id: MenuEntryId, cmd?: CommandId): MenuEntry[] => (id in menuPlaces && !menuPlaces[id as MenuPlaceId] ? [] : [{ id, label: menuLabel(id), ...(cmd ? { cmd } : {}) }]);

function openDocMenu() {
  const dialog = deleteDialog;
  if (!dialog && !fabOutputs) return;
  const r = docMenuBtn.getBoundingClientRect();
  docMenuBtn.setAttribute("aria-expanded", "true");
  const done = () => docMenuBtn.setAttribute("aria-expanded", "false");
  docMenu.open({
    at: { x: r.right, y: r.bottom + 2 },
    label: "More actions",
    returnFocus: docMenuBtn,
    // (grouped: setup, inspection, bulk edits, outputs, the file)
    items: [
      [
        ...menuEntry("board-setup"),
        ...menuEntry("page-settings"),
      ],
      [
        ...menuEntry("find", "board.find"),
        ...menuEntry("net-inspector"),
        ...menuEntry("zone-manager"),
        ...menuEntry("constraints"),
        ...menuEntry("board-variants"),
        ...menuEntry("board-fields"),
        ...menuEntry("board-stats"),
        ...menuEntry("inspect-clearance"),
        ...menuEntry("inspect-constraints"),
        ...menuEntry("track-skew", "board.trackSkew"),
        ...menuEntry("measure", "board.measure"),
      ],
      [
        ...menuEntry("track-via"),
        ...menuEntry("teardrops"),
        ...menuEntry("cleanup"),
        ...(bulkEdits
          ? [
              ...menuEntry("unused-pads"),
              ...menuEntry("swap-layers"),
              ...menuEntry("global-deletions"),
              ...menuEntry("embed-models"),
              ...menuEntry("rebuild"),
            ]
          : []),
        ...menuEntry("text-graphics"),
        ...menuEntry("reannotate"),
        ...menuEntry("placement-areas"),
        ...(repeatLayout ? menuEntry("repeat:layout") : []),
      ],
      [
        ...(fabOutputs
          ? [
              ...menuEntry("order"),
              ...menuEntry("fab-outputs"),
              ...menuEntry("export-3d"),
              ...menuEntry("import-netlist"),
              ...menuEntry("import-session"),
            ]
          : []),
        ...menuEntry("jobsets"),
        ...menuEntry("mcad"),
      ],
      [
        ...menuEntry("symbol-libraries"),
        ...menuEntry("footprint-libraries"),
        ...menuEntry("block-libraries"),
        ...menuEntry("save-symbols"),
        ...menuEntry("save-footprints"),
        ...(browserAt("symbols")
          ? [
              ...menuEntry("browse-symbols"),
              ...menuEntry("browse-footprints"),
            ]
          : []),
      ],
      [
        ...areas.menu(),
      ],
      [...plugins.menu([...(views.shows("board") || views.shows("3d") ? ["pcb"] : []), ...(views.shows("sch") ? ["schematic"] : [])]), ...menuEntry("plugins")],
      [
        ...menuEntry("share"),
        ...(repoInfo?.projects.length ? menuEntry("project-files") : []),
        ...(repoInfo ? menuEntry("repo-settings") : []),
      ],
      [
        ...(projectFileDownload ? menuEntry("project-file") : []),
        ...menuEntry("update-files"),
        ...(addSchematicDialog ? menuEntry("add-schematic") : []),
        ...(repoInfo && signedInMe?.user ? menuEntry("copy") : []),
        ...(historyDock.panels.size ? menuEntry("compare-file") : []),
        ...mergeCopy.menu(),
        ...(dialog ? [{ id: "delete", label: `Delete ${dialog.kind}…`, danger: true, icon: "trash" as const }] : []),
      ],
    ]
      .filter((g) => g.length)
      .flatMap<MenuItem>((g, i) => (i ? ["separator", ...g] : g)),
    onChoose: (id) => {
      done();
      if (id in menuPlaces) menuPlaces[id as MenuPlaceId]?.();
      else if (id.startsWith("area:")) void areas.choose(id);
      else if (id.startsWith("plugin:")) plugins.choose(id);
      else if (id === "repeat:layout") void repeatLayout?.run(id);
      else if (id === "rebuild") bulkEdits?.rebuild();
      else if (id === "import-netlist") boardImports?.netlist.choose();
      else if (id === "import-session") boardImports?.session.choose();
      else if (id === "project-files" && repoInfo) location.href = `${repoInfo.url}/-/files`;
      else if (id === "repo-settings" && repoInfo) location.href = `${repoInfo.url}/-/settings`;
      else if (id === "copy" && repoInfo) location.href = `/new?copy=${encodeURIComponent(repoInfo.path)}`;
      else if (id === "compare-file") compareFile.choose();
      else if (id.startsWith("merge:") && repoInfo) void mergeCopy.choose(id, repoInfo.path);
      else if (id === "project-file") projectFileDownload?.();
      else if (id === "browse-symbols") window.open(browserAt("symbols")!, "_blank", "noopener");
      else if (id === "browse-footprints") window.open(browserAt("footprints")!, "_blank", "noopener");
      else if (id === "add-schematic") addSchematicDialog?.open();
      else dialog?.open();
    },
    onCancel: done,
  });
}

docMenuBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  if (docMenu.isOpen) docMenu.cancel();
  else openDocMenu();
});
docMenuBtn.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") {
    e.preventDefault();
    openDocMenu();
  }
});

/** A project's page: its schematic, and its board when it has one. */
async function startProject(id: string) {
  const info = await fetchJson<ProjectInfo>(`/api/projects/${encodeURIComponent(id)}`);
  feedbackProject = info;
  loadPlugins();
  loading?.details({ ...info, name: info.title || info.name, parts: projectParts(info) });
  offerDelete(projectTarget(info));
  manageLibraries = (kind) => void project?.manageLibraries(kind);
  updateFilesDialog = new UpdateFilesDialog({
    project: { id: info.id, name: info.title || info.name, hasBoard: !!info.board },
    user: () => pageUser,
    updatePcb: info.board ? () => void project?.updatePcb.show() : null,
  });
  const updateFiles = updateFilesDialog;
  if (info.board) {
    params.set("doc", info.board);
    await startBoard(info);
  } else {
    await showProject(info, await resolveName(params), null);
    // (Whoever can only view the project isn't shown a board it doesn't have)
    if (!project!.session.readOnly) {
      newBoardPane(stage, info, (files) => updateFiles.open(files));
      views.offerNewBoard();
    }
  }
  // Back with the board Create Board made: the schematic's parts go on it next
  if (boardAdded() && info.sheets.some((s) => s.symbols)) void project?.updatePcb.show();
  // Back after the reload an import caused: its last step (Update PCB from Schematic)
  const after = UpdateFilesDialog.afterReload();
  if (after !== null) void updateFilesDialog.reopenAfterImport(after);
}

// ---- A link to a place (/go/<place>, which leads here with ?go=<place>)
const placePage: PlacePage = {
  views,
  menu: () => menuPlaces,
  board: () =>
    boardPlaces && boardSession && {
      readOnly: boardSession.readOnly,
      ...boardPlaces,
      showSetup: (page) => void boardSetup?.show(page as BoardSetupPage),
    },
  schematic: () =>
    project && {
      readOnly: project.session.readOnly,
      openFromBar: project.openFromBar,
      setTool: (tool) => project!.drawing.setTool(tool as SchDrawToolName),
      showSetup: (page) => void project!.setup.show(page as Exclude<SchSetupPage, "simulation">),
    },
  plugin(identifier, action) {
    const on = this.hasPlugin(identifier);
    if (on) plugins.choose(`plugin:${identifier}:${action}`);
    return on;
  },
  hasPlugin: (identifier) => plugins.list.on.some((p) => p.key === identifier),
  copyUrl(place) {
    if (!repoInfo) return null;
    const copy = `/new?copy=${encodeURIComponent(repoInfo.path)}&go=${encodeURIComponent(place)}`;
    return signedInMe?.user ? copy : `/login?next=${encodeURIComponent(copy)}`;
  },
  signInUrl(place) {
    // (No answer about who they are: a server without accounts)
    if (!signedInMe || signedInMe.user) return null;
    return `/login?next=${encodeURIComponent(`${location.pathname}?go=${encodeURIComponent(place)}`)}`;
  },
};

/** Open @a place, or say why it doesn't. */
async function showPlace(place: Place) {
  // (A plugin's place needs the list of them)
  if ("plugin" in place.open) await plugins.list.load();
  const came = await openPlace(place, placePage);
  if (came !== "opened") sayNotOpened(place, came, placePage);
  document.documentElement.dataset.place = `${place.id} ${came}`;
}

/** What the address asks for is opened once: a reload shows what the person did since. */
async function goToPlace() {
  const at = new URL(location.href);
  const id = at.searchParams.get("go");
  if (!id) return;
  at.searchParams.delete("go");
  history.replaceState(history.state, "", at);
  const place = placeOf(id);
  if (place && !("page" in place)) await showPlace(place);
}

if (repoPage || docParam) {
  const opened = () => {
    if (repoInfo) {
      void mergeCopy.opened(repoInfo.path);
      rememberProject({ path: repoInfo.path, url: location.pathname });
    }
    return goToPlace();
  };
  opening = pageTarget.then(
    (target) => {
      if (target?.kind === "project") return startProject(target.id).then(opened).catch((err) => failed(err, "Failed to load project"));
      params.set("doc", target!.id);
      return startBoard(null).then(opened).catch((err) => failed(err, "Collaboration failed"));
    },
    (err) => failed(err, "Failed to open this page"),
  );
} else if (boardParam) {
  void openUrl(boardParam).catch((err) => loadFailed(String(err)));
}

// ---- Send feedback (feedback/): the canvases for screenshots and pointing, the page's details, its file
const mm = (nm: number) => Math.round(nm / 1000) / 1000;
const boardDoc = () => params.get("doc");

/** A world box (nm) on @a v's canvas now, in CSS pixels from its top left. */
function boxOn(v: BoardView, [x, y, w, h]: number[]): Box | null {
  const a = v.worldToCss(x, y);
  const b = v.worldToCss(x + w, y + h);
  return a && b ? { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) } : null;
}

function boardSurface(v: BoardView): FeedbackSurface {
  return {
    canvas: v.canvas,
    read: () => client.request("sharedcopper.viewer.v1.Snapshot", { surface: "board" }),
    async pick(x, y) {
      const item = await v.hitTest(x, y);
      if (!item) return null;
      const pick: FeedbackPick = {
        kind: "board",
        type: item.type,
        class: item.class,
        text: item.text,
        uuid: item.uuid,
        ...(item.ref ? { ref: item.ref } : {}),
        layer: item.layerName,
        ...(item.netName ? { net: item.netName } : {}),
        bboxMm: item.bbox.map(mm) as [number, number, number, number],
        doc: boardDoc() ?? "",
        seq: boardSession?.serverSeq ?? null,
      };
      return { pick, box: boxOn(v, item.bbox) };
    },
    boxOf: (p) => (p.kind === "board" && p.doc === (boardDoc() ?? "") ? boxOn(v, p.bboxMm.map((n) => n * 1e6)) : null),
  };
}

function schematicSurface(p: NonNullable<typeof project>): FeedbackSurface {
  const v = p.pane.view;
  return {
    canvas: v.canvas,
    read: () => p.snapshot(),
    async pick(x, y) {
      const hit = await p.hitTest(x, y);
      if (!hit) return null;
      const sheet = p.current();
      const pick: FeedbackPick = {
        kind: "schematic",
        type: hit.type || "Net",
        ...(hit.uuid ? { uuid: hit.uuid } : {}),
        ...(hit.symbol ? { ref: hit.symbol.ref, value: hit.symbol.value } : {}),
        ...(hit.net ? { net: hit.net } : {}),
        ...(sheet ? { sheet: sheet.name || "/" } : {}),
        ...(hit.bbox ? { bboxMm: hit.bbox.map(mm) as [number, number, number, number] } : {}),
        doc: feedbackProject?.id ?? "",
        seq: p.session.serverSeq,
      };
      return { pick, box: hit.bbox ? boxOn(v, hit.bbox) : null };
    },
    boxOf: (pick) => (pick.kind === "schematic" && pick.bboxMm && pick.sheet === ((p.current()?.name || "/") ?? "") ? boxOn(v, pick.bboxMm.map((n) => n * 1e6)) : null),
  };
}

/** A live session's state for feedback: no content, only how it's doing. */
const sessionState = (s: CollabSession) => ({
  doc: s.doc,
  connected: s.connected,
  seq: s.serverSeq,
  others: s.peers.size,
  pending: s.pendingCount,
  rejected: s.rejected.length,
  lastError: s.lastError,
  recentEdits: s.latencies.slice(-50).map((l) => ({ seq: l.seq, by: l.kind === "ack" ? "you" : "someone else", ops: l.ops })),
});

setFeedbackPage({
  surfaces: () => [...(view ? [boardSurface(view)] : []), ...(project ? [schematicSurface(project)] : [])],
  app: () => ({
    repo: repoPath,
    project: feedbackProject?.id ?? null,
    board: boardDoc(),
    boardSeq: boardSession?.serverSeq ?? null,
    schematicSeq: project?.session.serverSeq ?? null,
    view: view || project ? views.mode : null,
  }),
  graphics: () => ({
    board: view?.rendererInfo ?? null,
    schematic: project?.pane.view?.rendererInfo ?? null,
  }),
  collab: () => {
    const sessions = { ...(boardSession ? { board: sessionState(boardSession) } : {}), ...(project ? { schematic: sessionState(project.session) } : {}) };
    return Object.keys(sessions).length ? sessions : null;
  },
  file: () => {
    if (feedbackProject)
      return { label: "A copy of this project (zip)", url: `/api/projects/${encodeURIComponent(feedbackProject.id)}/download?format=native`, name: `${feedbackProject.name}.zip` };
    const doc = boardDoc();
    if (doc && boardSession) return { label: "A copy of this board file", url: `/api/boards/${encodeURIComponent(doc)}/download?format=native`, name: `${$("board-name").textContent || doc}.kicad_pcb` };
    return null;
  },
});
// The toolbar's Feedback button & settings popover links: signed-in users (a server without accounts has none)
loadMe().then(
  (me) => {
    signedInMe = me;
    loadPlugins();
    editorFeedbackButton(!!me?.user);
    renderPopoverLinks();
  },
  (e) => console.error("feedback: who is signed in is unknown:", e),
);

installTestHooks({ client, ready, openUrl, getView: () => view, get3d: () => pane3d, getExport3d: () => export3d, views, themes, plugins });
