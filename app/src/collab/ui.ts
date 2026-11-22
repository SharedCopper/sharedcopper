// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Page wiring for a collaborative session (`/?doc=<id>&name=<you>`): connect, open the server's
// snapshot of the board, then the select/move tool, the presence overlay, the session panel
// (collaborators, properties, DRC job) and keyboard shortcuts. Test hooks on window.kicadweb.collab.

import type { CoreClient } from "../client";
import type { HitItem, ItemInfo } from "../protocol";
import type { BoardView, ViewCallbacks } from "../view";
import { Overlay } from "./overlay";
import { CollabSession } from "./session";
import { SelectMoveTool } from "./tools";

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
  describe(item: HitItem | null, net: number): string;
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

  const tool = new SelectMoveTool(page.client, view, session, {
    onSelection(kiids, info) {
      $<HTMLButtonElement>("delete").disabled = !kiids.length;
      shown = info && info.class === "FOOTPRINT" ? info : null;
      propsBox.hidden = !shown;
      if (shown) {
        $("props-type").textContent = `${shown.type} on ${shown.layer}`;
        if (document.activeElement !== refInput) refInput.value = shown.reference ?? "";
        if (document.activeElement !== valInput) valInput.value = shown.value ?? "";
      }
    },
    onPick(item, net) {
      $("pick").textContent = page.describe(item, net);
    },
  });
  view.tool = tool;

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
  $("collab-panel").hidden = false;
  $("undo").addEventListener("click", () => void session.undo());
  $("redo").addEventListener("click", () => void session.redo());
  $("delete").addEventListener("click", () => void tool.deleteSelection());
  $("drc").addEventListener("click", () => session.runDrc());
  $("download").addEventListener("click", () =>
    void download(doc, $<HTMLSelectElement>("download-format").value, page.status).catch((e) => page.status(`Download failed: ${e}`)),
  );
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      void tool.deleteSelection();
    } else if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      void (e.shiftKey ? session.redo() : session.undo());
    } else if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      void session.redo();
    } else if (e.key === "Escape") {
      void tool.select([]);
    }
  });

  render();
  page.status(`${welcome.name}: live with ${session.peers.size} other(s) · seq ${welcome.seq}`);
  document.title = `${welcome.name} · SharedCopper`;

  // Hooks for the two-browser test (app/test/collab.mjs)
  const api = {
    session,
    tool,
    view,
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
