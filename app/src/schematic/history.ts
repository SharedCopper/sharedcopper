// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A schematic's history for the History panel (../collab/history-panel.ts): a version's sheets take the place of the
// live ones on the canvas and in the Sheets panel, and what changed is found sheet by sheet.

import type { CoreClient } from "../client";
import { opErcReport, type OpMarker } from "../collab/history-report";
import { checkOnServer, documentFrom, type HistorySubject, type PlacedItem } from "../collab/history-subject";
import type { Box, HistoryPlan } from "../collab/protocol";
import type { CollabSession } from "../collab/session";
import type { SheetInfo } from "../protocol";
import type { SchematicPane } from "./pane";

export function schematicSubject(d: {
  client: CoreClient;
  session: CollabSession;
  pane: SchematicPane;
  project: string;
  /** The live schematic in the core (sch.v1.Open). */
  live: number;
  status(text: string): void;
  /** Ring these on the sheets they're on. */
  focusMarkers(markers: OpMarker[]): void;
}): HistorySubject {
  const { client, pane, session } = d;
  const api = `/api/projects/${encodeURIComponent(d.project)}/schematic/history`;
  /** The sheets of each version that is open. */
  const versions = new Map<number, SheetInfo[]>();
  let shown = d.live;
  /** The plan on screen, and the sheet its changes were last brought into view on. */
  let planned: HistoryPlan | null = null;
  let zoomed: string | undefined;

  const openResult = async (sheets: ArrayBuffer) => {
    const r = await client.request("sharedcopper.sch.v1.OpenVersion", { sheets });
    versions.set(r.sch, r.sheets);
    return r.sch;
  };
  const boxesIn = (plan: HistoryPlan, file: string) =>
    plan.diff.filter((x) => x.sheet === file).flatMap((x) => [x.before, x.after].filter((b): b is Box => !!b));
  const withChanges = (plan: HistoryPlan) => pane.sheets.filter((s) => boxesIn(plan, s.file).length);
  /** The sheet that shows @a file, the one on the canvas first. */
  const sheetOf = (file: string) => (pane.current?.file === file ? pane.current : pane.sheets.find((s) => s.file === file));
  const fileOf = (path: string) => pane.sheets.find((s) => s.path === path)?.file;

  const goTo = async (item: PlacedItem) => {
    const sheet = item.sheet ? sheetOf(item.sheet) : undefined;
    if (!sheet) return d.status("That sheet isn't in the version shown.");
    if (sheet.path !== pane.current?.path) await pane.showSheet(sheet.path);
    await pane.focus([item.before, item.after].filter((b): b is Box => !!b));
  };

  return {
    noun: "schematic",
    api,
    live: d.live,
    get shown() {
      return shown;
    },
    open: async (seq) => openResult(await documentFrom(`${api}/${seq}/document`)),
    openResult,
    async close(version) {
      versions.delete(version);
      await client.request("sharedcopper.sch.v1.CloseVersion", { sch: version });
    },
    async show(which) {
      shown = which;
      await pane.showVersion(which === d.live ? 0 : which, versions.get(which) ?? null);
    },
    showChanges: (before, lists) => client.request("sharedcopper.viewer.v1.ShowDiff", { surface: "sch", before, ...lists }),
    async zoomToChanges(plan) {
      // The changes on this sheet first, then those on the next sheet that has any
      const sheets = withChanges(plan);
      if (!sheets.length) return;
      const here = sheets.findIndex((s) => s.path === pane.current?.path);
      let next = sheets[here];
      if (here < 0) {
        const at = pane.sheets.findIndex((s) => s.path === pane.current?.path);
        next = sheets.find((s) => pane.sheets.indexOf(s) > at) ?? sheets[0];
      } else if (zoomed === next.path) next = sheets[(here + 1) % sheets.length];
      if (next.path !== pane.current?.path) await pane.showSheet(next.path);
      zoomed = next.path;
      await pane.focus(boxesIn(plan, next.file));
    },
    check: "ERC",
    async runCheck(plan) {
      const erc = await checkOnServer(session, () => session.runErcOnServer(), () => session.erc);
      return !erc || "error" in erc ? erc : opErcReport(erc, plan, fileOf);
    },
    focusMarkers: d.focusMarkers,
    places: {
      of({ sheet: file }) {
        if (!file) return "Settings";
        const on = pane.sheets.filter((s) => s.file === file);
        if (!on.length) return file;
        const label = pane.sheetLabel(on[0]);
        return on.length > 1 ? `${label} and ${on.length - 1} more sheet${on.length > 2 ? "s" : ""} using this file` : `${label}, page ${on[0].page}`;
      },
      goTo,
      async goToMarker(m) {
        if (m.sheet && pane.sheet(m.sheet) && pane.current?.path !== m.sheet) await pane.showSheet(m.sheet);
        await pane.setViewport({ cx: m.x, cy: m.y, nmPerCssPixel: 12700 });
      },
    },
    async planned(plan) {
      const first = plan && !planned;
      planned = plan;
      if (!plan) {
        zoomed = undefined;
        return pane.setMarks(null);
      }
      const marks = new Map<string, number>();
      for (const x of plan.diff) if (x.sheet && !x.follows) marks.set(x.sheet, (marks.get(x.sheet) ?? 0) + 1);
      pane.setMarks(marks);
      // (Changes that are all on other sheets: to the first of them)
      const sheets = withChanges(plan);
      if (first && sheets.length && !sheets.some((s) => s.path === pane.current?.path)) await pane.showSheet(sheets[0].path);
    },
  };
}
