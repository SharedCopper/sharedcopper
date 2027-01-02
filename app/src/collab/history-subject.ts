// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the History panel (history-panel.ts) shows the history of: a board here, a project's schematic in
// ../schematic/history.ts. Both have their versions, plans, and names from the same engine on the server; what differs is
// how a version gets on the canvas, how changes are drawn and found there, and which check runs after an operation.

import type { CoreClient } from "../client";
import type { BoardView } from "../view";
import { downloadPinMap } from "../schematic/pin-map";
import { versionFabFiles } from "./fab-outputs";
import { opDrcReport, type ChangeLists, type OpMarker, type OpReport } from "./history-report";
import type { Box, HistoryPlan, VersionInfo } from "./protocol";
import type { CollabSession } from "./session";

/** A row's menu item that only this kind of document has. */
export interface VersionAction {
  id: string;
  label: string;
  run(): unknown;
}

/** An item of a plan, as far as finding it goes (DiffItem, PlanConflict). */
export interface PlacedItem {
  kiid: string;
  sheet?: string;
  before?: Box;
  after?: Box;
}

export interface HistorySubject {
  /** What the panel calls it: "the live board". */
  readonly noun: "board" | "schematic";
  /** The address of its history: /api/boards/<id>/history. */
  readonly api: string;
  /** The live document in the core. */
  readonly live: number;
  /** The one on the canvas: the live one, or a version. */
  readonly shown: number;
  /** Version @a seq, loaded beside the live one. */
  open(seq: number): Promise<number>;
  /** The document a plan makes (GET .../plans/<id>/board), the same. */
  openResult(data: ArrayBuffer): Promise<number>;
  close(version: number): Promise<unknown>;
  /** Put a version, or the live one, on the canvas. */
  show(which: number): Promise<unknown>;
  /** Draw a plan's changes on what the canvas shows; @a before: what it was. 0 clears them. */
  showChanges(before: number, lists?: ChangeLists): Promise<{ shapes: number; ms: number }>;
  zoomToChanges(plan: HistoryPlan): Promise<unknown>;
  /** The check that runs after an operation. */
  readonly check: "DRC" | "ERC";
  /** Runs it, and says what it found where @a plan changed something. null: it didn't start (not connected). */
  runCheck(plan: HistoryPlan): Promise<OpReport | { error: string } | null>;
  /** Ring what it found on the canvas, or nothing. */
  focusMarkers(markers: OpMarker[]): void;
  /** Changes are listed by where they are, and pressing one goes there. Without this the list names them by kind. */
  readonly places?: {
    /** The heading an item is listed under ("Power, page 2"). */
    of(item: PlacedItem): string;
    goTo(item: PlacedItem): unknown;
    goToMarker(m: OpMarker): unknown;
  };
  /** A plan is on screen, or no longer (null). */
  planned?(plan: HistoryPlan | null): unknown;
  actions?(v: VersionInfo): VersionAction[];
}

/**
 * Waits for the check that @a start starts on the server, on the document with everything this page has sent. @a result:
 * the last one there is. null: it didn't start; `error`: it failed or took too long.
 */
export async function checkOnServer<T extends { seq: number }>(s: CollabSession, start: () => unknown, result: () => T | null): Promise<T | { error: string } | null> {
  await s.settled(20_000);
  const seq = s.serverSeq;
  const prior = result();
  if (!start()) return null;
  const found = await new Promise<T | null>((resolve) => {
    const done = (r: T | null) => {
      clearTimeout(timer);
      off();
      resolve(r);
    };
    const timer = setTimeout(() => done(null), 180_000);
    const off = s.onChange(() => {
      const r = result();
      if (r && r !== prior && r.seq >= seq) done(r);
      else if (s.job?.status === "error") done(null);
    });
  });
  return found ?? { error: s.job?.error ?? "" };
}

/** DRC once an operation's group is sequenced (the server's job, everyone gets the result): what it found where the
 *  operation made changes. */
export async function opDrc(s: CollabSession, plan: HistoryPlan): Promise<OpReport | { error: string } | null> {
  const drc = await checkOnServer(s, () => s.runDrc(), () => s.drc);
  return !drc || "error" in drc ? drc : opDrcReport(drc, plan);
}

/** A document of the server's, or why there is none. */
export async function documentFrom(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return res.arrayBuffer();
}

export function boardSubject(d: {
  client: CoreClient;
  session: CollabSession;
  view: BoardView;
  stage: HTMLElement;
  doc: string;
  /** The board's file stem, and its project file, to load a version as the live board was. */
  name: string;
  pro?: ArrayBuffer;
  /** The project it is in, if it is in one. */
  project(): string | undefined;
  status(text: string): void;
  focusMarkers(markers: OpMarker[]): void;
}): HistorySubject {
  const { client, view } = d;
  const url = `/api/boards/${encodeURIComponent(d.doc)}`;
  const openResult = async (pcb: ArrayBuffer) => {
    // A copy of the project file: the request hands its buffers over to the Worker
    const { board } = await client.request("sharedcopper.board.v1.OpenVersion", { name: d.name, pcb, pro: d.pro?.slice(0) });
    return board;
  };
  /** Named version @a v's fabrication files, downloaded. */
  const fabrication = async (v: VersionInfo) => {
    const what = `fabrication files for ${v.name}`;
    d.status(`Downloading ${what}…`);
    try {
      const { name, blob } = await versionFabFiles(d.doc, v.seq);
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      d.status(`Downloaded ${name}.`);
    } catch (e) {
      d.status(`Couldn't download ${what}: ${e instanceof Error ? e.message : e}`);
    }
  };
  const gerbers = (seq: number) => {
    if (!window.open(`/gerbers?board=${encodeURIComponent(d.doc)}&version=${seq}`, "_blank")) d.status("Your browser blocked the new tab. Allow pop-ups for this site and try again.");
  };
  return {
    noun: "board",
    api: `${url}/history`,
    live: view.shownBoard,
    get shown() {
      return view.shownBoard;
    },
    open: async (seq) => openResult(await documentFrom(`${url}/download?format=native&seq=${seq}`)),
    openResult,
    close: (board) => client.request("sharedcopper.board.v1.CloseVersion", { board }),
    show: (board) => view.showBoard(board),
    showChanges: (before, lists) => client.request("sharedcopper.viewer.v1.ShowDiff", { before, ...lists }),
    async zoomToChanges({ bbox: b }) {
      if (!b) return;
      const r = d.stage.getBoundingClientRect();
      const margin = 1.3;
      const nm = Math.max((b[2] * margin) / Math.max(1, r.width), (b[3] * margin) / Math.max(1, r.height), 2000);
      await view.setViewport(b[0] + b[2] / 2 - (r.width / 2) * nm, b[1] + b[3] / 2 - (r.height / 2) * nm, nm);
    },
    check: "DRC",
    runCheck: (plan) => opDrc(d.session, plan),
    focusMarkers: d.focusMarkers,
    // (Kept with every version that has a name: what was sent to a fab can be fetched again)
    actions: (v) => {
      const project = d.project();
      return v.name
        ? [
            { id: "fab", label: "Download fabrication files", run: () => fabrication(v) },
            { id: "gerbers", label: "Open in Gerber viewer", run: () => gerbers(v.seq) },
            ...(project ? [{ id: "pin-map", label: "Download pin map", run: () => downloadPinMap(project, "pin-map.h", d.status, v.name) }] : []),
          ]
        : [];
    },
  };
}
