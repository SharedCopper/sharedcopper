// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the History panel says about a plan (B1b; the server's plan: POST .../history/plan) and what
// DRC found after it: pure functions, no DOM (unit tests: app/test/unit/history-report.test.ts).

import type { Box, DiffItem, DrcMarker, DrcResult, HistoryPlan, NetChange, OpSource, PlanConflict } from "./protocol";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12, 15, and 18" (the Oxford comma). */
export const listText = (items: string[]) =>
  items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;

const versionText = (seq: number, nameOf: (seq: number) => string | undefined) => {
  const name = nameOf(seq);
  return `version ${seq}${name ? ` (${name})` : ""}`;
};

/** "versions 12 (Rev A) and 15", "version 15". */
export function versionsText(seqs: number[], nameOf: (seq: number) => string | undefined = () => undefined) {
  return `version${seqs.length === 1 ? "" : "s"} ${listText(seqs.map((s) => `${s}${nameOf(s) ? ` (${nameOf(s)})` : ""}`))}`;
}

/**
 * How the history lists a group a history operation made on its own document: "Restored version 12
 * (Rev A)", "Restored an area to version 12", "Reverted changes from version 14", "Replayed changes from
 * versions 15 and 18". undefined: not one. (The server's copy, server/src/history.ts sourceText, writes
 * the summaries.)
 */
export function sourceText(src: OpSource | undefined, nameOf: (seq: number) => string | undefined = () => undefined) {
  if (!src) return undefined;
  switch (src.what) {
    case "Restore":
      return `Restored ${versionText(src.seq, nameOf)}`;
    case "Restore area":
      return `Restored an area to ${versionText(src.seq, nameOf)}`;
    case "Restore selection":
      return `Restored a selection to ${versionText(src.seq, nameOf)}`;
    case "Revert":
      return `Reverted changes from ${versionText(src.seq, nameOf)}`;
    case "Replay":
      return `Replayed changes from ${versionsText(src.seqs?.length ? src.seqs : [src.seq], nameOf)}`;
    default:
      return undefined;
  }
}

/** The history operations a version row can come from. */
export const isHistoryOp = (src: OpSource | undefined, doc: string) => !!src && src.doc === doc && sourceText(src) !== undefined;

/** The kiids to draw in each colour (the canvas diff, ShowDiff). Skipped conflicts are drawn too. */
/** What a plan itself changes, without what follows from it; that, when there is nothing else. */
function madeBy(plan: HistoryPlan): DiffItem[] {
  const made = plan.diff.filter((d) => !d.follows);
  return made.length ? made : plan.diff;
}

export function diffLists(plan: HistoryPlan) {
  // (A pour that was refilled would cover what changed: it shows only when nothing else did)
  const made = madeBy(plan);
  const of = (c: DiffItem["change"]) => made.filter((d) => d.change === c).map((d) => d.kiid);
  const inDiff = new Set(plan.diff.map((d) => d.kiid));
  return {
    added: of("added"),
    removed: of("removed"),
    changed: of("changed"),
    conflict: plan.conflicts.filter((c) => !c.taken && !inDiff.has(c.kiid)).map((c) => c.kiid),
  };
}

/** What a skipped item or a conflict says: "Changed later in version 21 by Alice, 2:41 PM PST". */
export function conflictText(c: PlanConflict, time: (t: number) => string) {
  const by = c.by ? ` in ${c.reason === "between" ? "unselected " : ""}version ${c.by.seq}${c.by.author ? ` by ${c.by.author}` : ""}, ${time(c.by.at)}` : "";
  if (c.reason === "between") return `Also changed${by || " in an unselected version"}`;
  if (c.reason === "deleted") return `Deleted later${by}`;
  return `Changed later${by}`;
}

/** "2 zones refilled and teardrops updated": what followed from a plan's changes, or "". */
export function followsText(plan: Pick<HistoryPlan, "diff">): string {
  const fills = plan.diff.filter((d) => d.follows === "fill").length;
  const drops = plan.diff.some((d) => d.follows === "teardrop");
  return [fills ? `${fills} zone${fills === 1 ? "" : "s"} refilled` : "", drops ? "teardrops updated" : ""].filter(Boolean).join(" and ");
}

/** "Track · GND: GND in version 12 → VCC" (or "on live" for an item the plan does not set). */
export const netChangeText = (n: NetChange) =>
  `${n.label}: ${n.expected || "no net"} ${n.from === undefined ? "on live" : `in version ${n.from}`} → ${n.got || "no net"}`;

// ---- DRC after an operation

export interface OpDrcReport {
  /** The seq DRC ran on. */
  seq: number;
  dangling: DrcMarker[];
  unconnected: DrcMarker[];
  other: DrcMarker[];
  netChanges: NetChange[];
}

/** The DRC rule keys of a dangling track or via (KiCad's DRCE_DANGLING_TRACK, DRCE_DANGLING_VIA). */
const DANGLING = new Set(["track_dangling", "via_dangling"]);

/** Checks of the footprints against the libraries: about the project's library set, not the board's
 *  geometry, so never something an operation left (KiCad's DRCE_LIB_FOOTPRINT_ISSUES, _MISMATCH). */
const LIBRARY = new Set(["lib_footprint_issues", "lib_footprint_mismatch"]);

/** Boxes grow this much (nm) before a marker's position is tested against them: a marker sits on an
 *  item's end, which its bounding box touches. */
const SLACK = 100_000;

const inside = (x: number, y: number, b: Box) => x >= b[0] - SLACK && x <= b[0] + b[2] + SLACK && y >= b[1] - SLACK && y <= b[1] + b[3] + SLACK;

/**
 * What an operation left, from a DRC run after it: the violations and unconnected items that involve
 * an item it changed (by KIID) or lie within one (its KiCad bounding box before or after, so a track
 * it deleted counts where it was), sorted into dangling tracks and vias, unconnected items and the rest,
 * with the nets KiCad's commit gave items (the plan's net changes).
 */
export function opDrcReport(drc: DrcResult, plan: HistoryPlan): OpDrcReport {
  // (A refilled pour's box holds the whole board)
  const made = madeBy(plan);
  const kiids = new Set(made.map((d) => d.kiid));
  const boxes = made.flatMap((d) => [d.before, d.after]).filter((b): b is Box => !!b);
  const ours = (m: DrcMarker) => m.items.some((k) => kiids.has(k)) || boxes.some((b) => inside(m.x, m.y, b));
  const violations = drc.markers.filter((m) => !LIBRARY.has(m.type) && ours(m));
  return {
    seq: drc.seq,
    dangling: violations.filter((m) => DANGLING.has(m.type)),
    unconnected: (drc.unconnectedItems ?? []).filter(ours),
    other: violations.filter((m) => !DANGLING.has(m.type)),
    netChanges: plan.netChanges,
  };
}

/** "1 dangling track, 2 unconnected items, and 1 other violation"; "" when DRC found nothing. Net
 *  changes are not DRC violations: they are listed apart. */
export function reportText(r: OpDrcReport) {
  const tracks = r.dangling.filter((m) => m.type === "track_dangling").length;
  const vias = r.dangling.length - tracks;
  const parts = [
    tracks ? plural(tracks, "dangling track") : "",
    vias ? plural(vias, "dangling via") : "",
    r.unconnected.length ? plural(r.unconnected.length, "unconnected item") : "",
    r.other.length ? plural(r.other.length, "other violation") : "",
  ].filter(Boolean);
  return parts.length ? listText(parts) : "";
}

/** The report's summary line: "1 dangling track in changed items (version 31)." */
export function reportSummary(r: OpDrcReport) {
  const found = reportText(r);
  return found ? `${found.charAt(0).toUpperCase()}${found.slice(1)} in changed items (version ${r.seq}).` : `No DRC violations in changed items (version ${r.seq}).`;
}
