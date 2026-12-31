// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A document's history as people read it (B1): one version per accepted op group, with who made it,
// when, and a short summary of what it did ("Moved 3 footprints and routed 2 tracks"), derived from
// the group's ops. The summary is computed once, when the group is accepted, from the ops the client
// captured (they carry KiCad's class name and the properties that changed); groups journaled before
// B1 get one derived from the journaled ops (the item type read from each state, no property list).

import type { ApplyOp, CapturedOp, OpSource, VersionInfo } from "../../app/src/collab/protocol.ts";
import { followsFrom } from "./derived.ts";
import type { JournalEntry, VersionName } from "./journal.ts";

export type { VersionInfo } from "../../app/src/collab/protocol.ts";

/** The author of groups the server makes itself (a fill job's result). */
export const FILL_AUTHOR = "Automatic";
/** The groups (their ids' start) of the fills that follow an edit whose page left them to the server: its author's. */
export const AUTO_FILL = "fill-auto-";

/** A noun for each kind of item: KiCad class names (captured ops) and IPC-API message names
 *  (journaled states). [singular, plural] */
const NOUNS: Record<string, [string, string]> = {
  FOOTPRINT: ["footprint", "footprints"],
  FootprintInstance: ["footprint", "footprints"],
  PCB_TRACK: ["track", "tracks"],
  Track: ["track", "tracks"],
  PCB_ARC: ["track", "tracks"],
  Arc: ["track", "tracks"],
  PCB_VIA: ["via", "vias"],
  Via: ["via", "vias"],
  ZONE: ["zone", "zones"],
  Zone: ["zone", "zones"],
  PCB_SHAPE: ["graphic", "graphics"],
  BoardGraphicShape: ["graphic", "graphics"],
  PCB_TEXT: ["text", "texts"],
  BoardText: ["text", "texts"],
  PCB_TEXTBOX: ["text box", "text boxes"],
  BoardTextBox: ["text box", "text boxes"],
  Dimension: ["dimension", "dimensions"],
  PCB_GROUP: ["group", "groups"],
  Group: ["group", "groups"],
  PCB_TABLE: ["table", "tables"],
  Table: ["table", "tables"],
  PCB_REFERENCE_IMAGE: ["image", "images"],
  ReferenceImage: ["image", "images"],
  footprint: ["footprint", "footprints"],
  PAD: ["pad", "pads"],
  PCB_FIELD: ["field", "fields"],
  BARCODE: ["barcode", "barcodes"],
  PCB_POINT: ["point", "points"],
  PCB_GRIDITEM: ["sub-grid", "sub-grids"],
  SCH_SYMBOL: ["symbol", "symbols"],
  symbol: ["symbol", "symbols"],
  SchematicSymbol: ["symbol", "symbols"],
  LIB_SYMBOL: ["symbol", "symbols"],
  library_symbol: ["symbol", "symbols"],
  SCH_PIN: ["pin", "pins"],
  SCH_FIELD: ["field", "fields"],
  SCH_SHEET: ["sheet", "sheets"],
  SCH_GROUP: ["group", "groups"],
  sheet: ["sheet", "sheets"],
  SheetSymbol: ["sheet", "sheets"],
  SCH_LINE: ["wire", "wires"],
  SchematicLine: ["wire", "wires"],
  SCH_JUNCTION: ["junction", "junctions"],
  Junction: ["junction", "junctions"],
  SCH_NO_CONNECT: ["no-connect flag", "no-connect flags"],
  NoConnectMarker: ["no-connect flag", "no-connect flags"],
  SCH_BUS_WIRE_ENTRY: ["bus entry", "bus entries"],
  SCH_BUS_BUS_ENTRY: ["bus entry", "bus entries"],
  BusEntry: ["bus entry", "bus entries"],
  SCH_LABEL: ["label", "labels"],
  LocalLabel: ["label", "labels"],
  SCH_GLOBALLABEL: ["global label", "global labels"],
  GlobalLabel: ["global label", "global labels"],
  SCH_HIERLABEL: ["hierarchical label", "hierarchical labels"],
  HierarchicalLabel: ["hierarchical label", "hierarchical labels"],
  SCH_DIRECTIVE_LABEL: ["directive label", "directive labels"],
  DirectiveLabel: ["directive label", "directive labels"],
  SCH_TEXT: ["text", "texts"],
  SchematicText: ["text", "texts"],
  SCH_TEXTBOX: ["text box", "text boxes"],
  SchematicTextBox: ["text box", "text boxes"],
  SCH_SHAPE: ["graphic", "graphics"],
  SchematicGraphicShape: ["graphic", "graphics"],
  SCH_BITMAP: ["image", "images"],
  SchematicImage: ["image", "images"],
  SCH_RULE_AREA: ["rule area", "rule areas"],
  SchematicRuleArea: ["rule area", "rule areas"],
  DS_LINE: ["line", "lines"],
  DS_RECT: ["rectangle", "rectangles"],
  DS_TEXT: ["text", "texts"],
  DS_POLYGON: ["shape", "shapes"],
  DS_BITMAP: ["image", "images"],
};

/** Settings an op sets as a whole, by its KIID (core-harness/src/project_pieces.h, board_setup.h, sch_setup.h, and
 *  the like), as the history says them: "changed net classes". */
const SETTINGS: Record<string, string> = {
  "project-file": "the project settings",
  "net-settings": "net classes",
  "text-variables": "text variables",
  // A schematic's
  "erc-exclusions": "ERC exclusions",
  "bom-presets": "BOM presets",
  variants: "design variants",
  annotation: "annotation settings",
  "sch-formatting": "schematic formatting",
  "field-templates": "field name templates",
  "erc-severities": "ERC severities",
  "symbol-parity": "symbol comparison settings",
  "erc-pin-map": "the pin conflicts map",
  "bus-aliases": "bus aliases",
  "net-chains": "net chains",
  "embedded-files": "embedded files",
  "sch-page": "page settings",
  simulation: "simulation settings",
  // A board's
  "board-layers": "board layers",
  "board-stackup": "the physical stackup",
  "board-finish": "the board finish",
  "board-drill-chart": "the drill chart",
  "board-defaults": "text and graphics defaults",
  "board-formatting": "board formatting",
  "board-constraints": "constraints",
  "board-mask-paste": "solder mask and paste",
  "board-sizes": "predefined sizes",
  "board-via-stacks": "microvia stacks",
  "board-zones": "zone defaults",
  "board-teardrops": "teardrop settings",
  "board-tuning": "length-tuning patterns",
  "board-tuning-profiles": "tuning profiles",
  "board-component-classes": "component classes",
  "board-severities": "DRC severities",
  "board-drc-exclusions": "DRC exclusions",
  "design-rules": "custom rules",
  "board-layer-pairs": "layer pairs",
  "board-layer-presets": "layer presets",
  "board-viewports": "viewports",
  "board-embedded-files": "embedded files",
  "board-page": "page settings",
  "board-net-chains": "net chains",
  "board-origins": "origins",
  "board-variants": "design variants",
  "board-bom-presets": "BOM presets",
};

/** Setting @a kiid's name in a list ("Net classes"); undefined: it's an item of the design. */
export function settingName(kiid: string) {
  const s = SETTINGS[kiid]?.replace(/^the /, "");
  return s && s.charAt(0).toUpperCase() + s.slice(1);
}

const nounOf = (type: string): [string, string] =>
  NOUNS[type] ?? (/^PCB_DIM/.test(type) ? ["dimension", "dimensions"] : ["item", "items"]);

/**
 * The item type of a journaled state: a protobuf Any's message name (field 1, the type URL), the head
 * of an s-expression state (schematic symbols and sheets). "": neither (a setting's JSON).
 */
export function typeOfState(state: string | undefined): string {
  if (!state) return "";
  const bytes = Buffer.from(state.slice(0, 200), "base64");
  if (!bytes.length) return "";
  if (bytes[0] === 0x28 /* ( */) return /^\((\w+)/.exec(bytes.toString("latin1"))?.[1] ?? "";
  if (bytes[0] !== 0x0a) return "";
  // varint length of the type URL
  let len = 0;
  let shift = 0;
  let i = 1;
  for (; i < bytes.length && i < 6; i++) {
    len |= (bytes[i] & 0x7f) << shift;
    shift += 7;
    if (!(bytes[i] & 0x80)) break;
  }
  const url = bytes.toString("latin1", i + 1, i + 1 + len);
  return url.slice(url.lastIndexOf(".") + 1);
}

/** (The last two: a drawing sheet's items) */
const MOVE_PROPS = new Set(["Position X", "Position Y", "Start X", "Start Y", "End X", "End Y", "Center X", "Center Y", "Mid X", "Mid Y", "start", "end"]);

/** A library's own parts, as the core and their states name them. */
const LIBRARY_PARTS = new Set(["LIB_SYMBOL", "library_symbol", "FOOTPRINT", "footprint"]);

/** What an op did, as a verb. */
function verbOf(op: { kind: string; props?: string[] }, noun: string, type: string, library: boolean) {
  if (op.kind === "remove") return "deleted";
  if (op.kind === "add") {
    if (noun === "track") return "routed";
    // (What a library has isn't placed anywhere)
    if (library && LIBRARY_PARTS.has(type)) return "added";
    if (noun === "footprint" || noun === "symbol" || noun === "via") return "placed";
    if (noun === "wire" || noun === "zone" || noun === "graphic" || type === "DS_LINE" || type === "DS_RECT") return "drew";
    return "added";
  }
  const props = op.props ?? [];
  if (props.length && props.every((p) => MOVE_PROPS.has(p))) return "moved";
  if (library && LIBRARY_PARTS.has(type) && props.length === 1 && props[0] === "name") return "renamed";
  // (a footprint changes side only by flipping, which also mirrors its orientation)
  if (noun === "footprint" && props.includes("Layer")) return "flipped";
  if (["Orientation", "Angle", "rotation"].some((p) => props.includes(p))) return "rotated";
  return "edited";
}

/** A library part's name, from its state: (footprint "R" ...) or (library_symbol {"symbol": "(symbol \"R\" ..."}). */
function partName(state: string | undefined): string {
  let text = Buffer.from(state ?? "", "base64").toString("utf8");
  if (text.startsWith("(library_symbol ")) {
    try {
      text = String(JSON.parse(text.slice(16, text.lastIndexOf(")"))).symbol);
    } catch {
      return "";
    }
  }
  const name = /^\s*\((?:footprint|symbol)\s+"((?:[^"\\]|\\.)*)"/.exec(text)?.[1].replace(/\\(.)/g, "$1") ?? "";
  // (KiCad's escapes for what a name in a file can't hold: EscapeString())
  return name.replace(/\{(slash|backslash|lt|gt|colon|dblquote|brace)\}/g, (_, c: keyof typeof ESCAPED) => ESCAPED[c]);
}

const ESCAPED = { slash: "/", backslash: "\\", lt: "<", gt: ">", colon: ":", dblquote: '"', brace: "{" };

type SummaryOp = { kind: string; kiid?: string; type?: string; props?: string[]; parent?: string; state?: string; before?: string; after?: string };

/** "Moved 3 footprints, routed 2 tracks, and 1 other edit" (the two biggest kinds of change, then
 *  how many other edits; sentence case, the Oxford comma). @a opts.library: the document is a library. */
export function summarize(ops: SummaryOp[], opts: { fill?: boolean; library?: boolean } = {}) {
  if (!ops.length) return "No changes";
  const typeOf = (op: SummaryOp) => op.type || typeOfState(op.state ?? op.after);
  const settingOf = (op: SummaryOp) => (typeOf(op) === "DS_SETUP" ? "the margins and defaults" : SETTINGS[op.kiid ?? ""]);
  if (opts.library) {
    // (A rename also sets the Value field that repeats the name)
    const renamed = new Set(ops.filter((op) => verbOf(op, "", typeOf(op), true) === "renamed").map((op) => op.kiid));
    ops = ops.filter((op) => !(op.kind === "modify" && op.parent && renamed.has(op.parent) && /_FIELD$/.test(typeOf(op))));
  }
  // What only followed from the rest (zones refilled, teardrops made again) isn't what the person did
  const follows = new Map(ops.map((op) => [op, /^zone$/i.test(typeOf(op)) ? followsFrom(op.before, op.after) : undefined]));
  const done = ops.filter((op) => !follows.get(op));
  if (done.length) ops = done;
  const counts = new Map<string, { verb: string; nouns: [string, string]; n: number; first: number; setting?: string }>();
  ops.forEach((op, i) => {
    const setting = settingOf(op);
    if (setting) {
      counts.set(setting, { verb: "changed", nouns: [setting, setting], n: 1, first: i, setting });
      return;
    }
    const type = typeOf(op);
    const nouns = nounOf(type);
    let verb = verbOf(op, nouns[0], type, !!opts.library);
    if (nouns[0] === "zone" && verb === "edited" && (opts.fill || follows.get(op) === "fill")) verb = "filled";
    const key = `${verb} ${nouns[0]}`;
    const c = counts.get(key);
    if (c) c.n++;
    else counts.set(key, { verb, nouns, n: 1, first: i });
  });
  const parts = [...counts.values()].sort((a, b) => b.n - a.n || a.first - b.first);
  const phrase = (p: (typeof parts)[number]) => {
    // One of a library's parts goes by its name
    const op = ops[p.first];
    if (opts.library && p.n === 1 && LIBRARY_PARTS.has(typeOf(op))) {
      const was = partName(op.before);
      const now = partName(op.after ?? op.state);
      if (p.verb === "renamed" && was && now) return `renamed ${was} to ${now}`;
      if (now || was) return `${p.verb} ${now || was}`;
    }
    return p.setting ? `changed ${p.setting}` : `${p.verb} ${p.n} ${p.n === 1 ? p.nouns[0] : p.nouns[1]}`;
  };
  const shown = parts.slice(0, 2).map(phrase);
  const rest = parts.slice(2).reduce((s, p) => s + p.n, 0);
  if (rest) shown.push(`${rest} other edit${rest === 1 ? "" : "s"}`);
  const text = shown.length < 3 ? shown.join(" and ") : `${shown.slice(0, -1).join(", ")}, and ${shown[shown.length - 1]}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** A property of an item that changed, as the core says it (core-harness/src/item_changes.h). */
export interface ItemChange {
  name: string;
  before: string;
  after: string;
}

/** Changes of one item said before "2 more changes". */
const CHANGES_SHOWN = 3;
const VALUE_MAX = 40;

const valueText = (s: string) => {
  const text = s.replace(/\s+/g, " ").trim();
  return !text ? "(empty)" : text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - 1).trimEnd()}…` : text;
};

/** "Value: 10k → 22k"; what is on or off, as it is now: "Do not Populate: on", "Unlocked". */
function changeText(c: ItemChange) {
  if (/^(true|false)$/.test(c.after)) {
    const on = c.after === "true";
    return c.name === "Locked" ? (on ? "Locked" : "Unlocked") : `${c.name}: ${on ? "on" : "off"}`;
  }
  return `${c.name}: ${valueText(c.before)} → ${valueText(c.after)}`;
}

/** What a change of kind @a kind did to one item of @a type: "Placed", "Moved; Value: 10k → 22k", "Deleted". */
export function itemText(kind: string, type: string, changes: ItemChange[]) {
  const noun = nounOf(type)[0];
  if (kind === "remove" || kind === "add") {
    const verb = verbOf({ kind }, noun, type, false);
    return verb === "drew" ? "Drawn" : verb.charAt(0).toUpperCase() + verb.slice(1);
  }
  const names = new Set(changes.map((c) => c.name));
  // (A flip mirrors the orientation too)
  const flipped = noun === "footprint" && names.has("Layer");
  const did = [flipped ? "flipped" : "", [...names].some((n) => MOVE_PROPS.has(n)) ? "moved" : ""].filter(Boolean).join(" and ");
  const rest = changes.filter((c) => !MOVE_PROPS.has(c.name) && !(flipped && (c.name === "Layer" || c.name === "Orientation")));
  const parts = [
    ...(did ? [did.charAt(0).toUpperCase() + did.slice(1)] : []),
    ...rest.slice(0, CHANGES_SHOWN).map(changeText),
  ];
  const more = rest.length - CHANGES_SHOWN;
  if (more > 0) parts.push(`${more} more change${more === 1 ? "" : "s"}`);
  return parts.join("; ") || "Edited";
}

/** What the history operations (B1, B1b) name as a group's source. */
export const HISTORY_WHATS = ["Restore", "Restore area", "Restore selection", "Revert", "Replay"];

/** What else a group may say it was computed from on its own document: an autoroute run's routes
 *  (source.seq: the seq the board was exported at). Summarized as "Autoroute: added 3 tracks". */
export const OWN_SOURCE_WHATS = [...HISTORY_WHATS, "Autoroute"];

const versionText = (seq: number, nameOf: (seq: number) => string | undefined) => {
  const name = nameOf(seq);
  return `version ${seq}${name ? ` (${name})` : ""}`;
};

/** "12, 15, and 18" */
const listText = (items: string[]) =>
  items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;

/**
 * How the history lists a group made by a history operation on its own document (@a src), with the
 * versions' names: "Restored version 12 (Rev A)", "Restored an area to version 12", "Restored a
 * selection to version 12", "Reverted changes from version 14", "Replayed changes from versions 15 and 18". The client's copy is
 * in app/src/collab/history-panel.ts (sourceText). undefined: not a history operation.
 */
export function sourceText(doc: string, src: OpSource | undefined, nameOf: (seq: number) => string | undefined = () => undefined) {
  if (!src || src.doc !== doc) return undefined;
  switch (src.what) {
    case "Restore":
      return `Restored ${versionText(src.seq, nameOf)}`;
    case "Restore area":
      return `Restored an area to ${versionText(src.seq, nameOf)}`;
    case "Restore selection":
      return `Restored a selection to ${versionText(src.seq, nameOf)}`;
    case "Revert":
      return `Reverted changes from ${versionText(src.seq, nameOf)}`;
    case "Replay": {
      const seqs = src.seqs?.length ? src.seqs : [src.seq];
      const names = seqs.map((s) => `${s}${nameOf(s) ? ` (${nameOf(s)})` : ""}`);
      return `Replayed changes from version${seqs.length === 1 ? "" : "s"} ${listText(names)}`;
    }
    default:
      return undefined;
  }
}

/** The summary of an accepted group: what restored or computed it, then what its ops did. */
export function summaryOf(doc: string, captured: CapturedOp[] | ApplyOp[], opts: { source?: OpSource; fill?: boolean }) {
  const src = opts.source;
  const own = sourceText(doc, src);
  if (own) return own;
  const s = summarize(captured as SummaryOp[], { fill: opts.fill, library: /^u?lib:/.test(doc) });
  if (src) return `${src.what}: ${lowerFirst(s)}`;
  return s;
}

/** A journal entry as the history lists it. */
export function versionOf(doc: string, e: JournalEntry, names: Map<number, VersionName>): VersionInfo {
  const fill = e.clientId === "server" && e.gid.startsWith("fill-");
  const v: VersionInfo = {
    seq: e.seq,
    at: e.at,
    // Before B1 only a fill job's groups could be labelled: they came from the server
    author: e.author ?? (fill ? FILL_AUTHOR : null),
    clientId: e.clientId,
    ops: e.ops.length,
    summary: e.summary ?? summaryOf(doc, e.ops, { source: e.source, fill }),
  };
  if (e.source) v.source = e.source;
  if (fill && e.gid.startsWith(AUTO_FILL)) v.follows = true;
  const own = sourceText(doc, e.source, (s) => names.get(s)?.name);
  if (own) v.summary = own;
  const n = names.get(e.seq);
  if (n) v.name = n.name;
  return v;
}
