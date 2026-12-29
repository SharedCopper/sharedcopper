// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the Gerber viewer calls things: layers by what they are on the board, X2's words in plain ones, lengths in the
// unit in use, and what became of each file. (Nothing of the page: test/unit/gerbers.test.ts)

import type { GerberAperture, GerberItem, GerberLayer, GerberMessage, GerberUnits } from "./types";

const SIDES: Record<string, string> = { F: "Front", B: "Back" };
const OF_A_SIDE: Record<string, string> = {
  Cu: "copper",
  Mask: "solder mask",
  Paste: "solder paste",
  SilkS: "silkscreen",
  Silkscreen: "silkscreen",
  Adhes: "adhesive",
  Adhesive: "adhesive",
  CrtYd: "courtyard",
  Courtyard: "courtyard",
  Fab: "fabrication",
};
const ALONE: Record<string, string> = {
  "Edge.Cuts": "Board outline",
  "Dwgs.User": "Drawings",
  "Cmts.User": "Comments",
  "Eco1.User": "ECO 1",
  "Eco2.User": "ECO 2",
  Margin: "Margin",
};

/** A board layer in words: "Front copper", "Inner copper 1", "Board outline"; its own name when there are none. */
export function boardLayerTitle(name: string): string {
  if (ALONE[name]) return ALONE[name];
  const inner = /^In(\d+)\.Cu$/.exec(name);
  if (inner) return `Inner copper ${inner[1]}`;
  const user = /^User\.(\d+)$/.exec(name);
  if (user) return `User ${user[1]}`;
  const [side, what] = name.split(".");
  return SIDES[side] && OF_A_SIDE[what] ? `${SIDES[side]} ${OF_A_SIDE[what]}` : name;
}

/** Holes, from a drill file's function: ["Plated", "1", "4", "PTH"], ["NonPlated", "1", "4", "NPTH"], ["Plated", "1", "2", "Blind"]. */
function holesTitle(f: string[]): string {
  const [plating, from, to, kind] = f;
  const holes = plating === "Plated" ? "Plated holes" : plating === "NonPlated" ? "Non-plated holes" : "Holes";
  return kind === "Blind" || kind === "Buried" ? `${kind} holes, layers ${from} to ${to}` : holes;
}

/** The file's own name, without the folders it's in. */
export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** What a layer is, or its file's name when nothing says. */
export function layerTitle(l: Pick<GerberLayer, "boardLayer" | "function" | "name" | "drill">): string {
  if (l.boardLayer === "holes" || (l.drill && !l.boardLayer)) return holesTitle(l.function);
  if (l.boardLayer) return boardLayerTitle(l.boardLayer);
  return fileName(l.name);
}

/** Which side of the board shows it. */
export function sideOf(l: Pick<GerberLayer, "boardLayer" | "drill">): "front" | "back" | "inner" | "both" {
  const name = l.boardLayer ?? "";
  return name.startsWith("F.") ? "front" : name.startsWith("B.") ? "back" : /^In\d/.test(name) ? "inner" : "both";
}

/** What several files are together: their zip, the job file's board, the start their names share, or just how many. */
export function filesTitle(layers: Pick<GerberLayer, "name" | "archive">[], job: { name: string } | null): string {
  if (!layers.length) return "";
  const archives = new Set(layers.map((l) => l.archive));
  if (archives.size === 1 && layers[0].archive) return layers[0].archive;
  if (job?.name) return job.name;
  const names = layers.map((l) => fileName(l.name));
  if (names.length === 1) return names[0];
  let same = names[0];
  for (const n of names) while (!n.startsWith(same)) same = same.slice(0, -1);
  // (All up to a separator: not half a word)
  const start = same.replace(/[^-_. ]*$/, "").replace(/[-_. ]+$/, "");
  return start.length >= 3 ? start : `${names.length} files`;
}

const FUNCTIONS: Record<string, string> = {
  ComponentPad: "Through-hole pad",
  SMDPad: "SMD pad",
  BGAPad: "BGA pad",
  ConnectorPad: "Edge connector pad",
  HeatsinkPad: "Heatsink pad",
  ThermalReliefPad: "Thermal relief",
  WasherPad: "Washer pad",
  ViaPad: "Via pad",
  TestPad: "Test pad",
  CastellatedPad: "Castellated pad",
  FiducialPad: "Fiducial",
  AntiPad: "Antipad",
  OtherPad: "Other pad",
  EtchedComponent: "Etched component",
  Conductor: "Track or copper area",
  NonConductor: "Copper on no net",
  CopperBalancing: "Copper balancing",
  Border: "Border",
  OtherCopper: "Other copper",
  Profile: "Board outline",
  Material: "Material",
  NonMaterial: "No material",
  ViaDrill: "Via hole",
  BackDrill: "Back drill",
  ComponentDrill: "Component hole",
  MechanicalDrill: "Mechanical hole",
  CastellatedDrill: "Castellated hole",
  OtherDrill: "Other hole",
  Slot: "Slot",
  CutOut: "Cutout",
  Cavity: "Cavity",
  Drawing: "Drawing",
  Other: "Other",
};

/** Words after the name that say more about it. */
const DETAILS: Record<string, string> = { CuDef: "copper-defined", SMDef: "mask-defined", Local: "local", Global: "global", Main: "main", PressFit: "press-fit" };

/** X2's aperture function in words: "SMDPad,CuDef" is "SMD pad, copper-defined". */
export function functionTitle(value: string): string {
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  // A drill's: "Plated,PTH,ViaDrill"
  const plating = parts[0] === "Plated" ? "plated" : parts[0] === "NonPlated" ? "non-plated" : "";
  const [name, ...rest] = plating ? parts.slice(2) : parts;
  if (!name) return plating ? `${plating[0].toUpperCase()}${plating.slice(1)}` : value;
  const words = FUNCTIONS[name] ?? name.replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
  return [words, plating, ...rest.map((r) => DETAILS[r] ?? r)].filter(Boolean).join(", ");
}

const PER_UNIT: Record<GerberUnits, number> = { mm: 1e6, in: 25.4e6, mils: 25_400 };
const DIGITS: Record<GerberUnits, number> = { mm: 4, in: 5, mils: 2 };
export const unitName = (u: GerberUnits) => (u === "mils" ? "mil" : u);

/** A length (nm) as a number in a unit; @a fixed: always as many decimals, for what changes while it's read. */
export function lengthText(nm: number, units: GerberUnits, fixed = false): string {
  const s = (nm / PER_UNIT[units]).toFixed(DIGITS[units]);
  const t = fixed ? s : s.replace(/\.?0+$/, "");
  return /^-0(\.0*)?$/.test(t) ? t.slice(1) : t;
}

/** A length as a number in a unit, and back. */
export const inUnit = (nm: number, units: GerberUnits) => +lengthText(nm, units);
export const fromUnit = (v: number, units: GerberUnits) => Math.round(v * PER_UNIT[units]);

/** What a file calls an aperture, or a drill file a tool: "D12", "T3". */
export const apertureCode = (dcode: number, drill = false) => `${drill ? "T" : "D"}${dcode}`;

export const withUnit = (nm: number, units: GerberUnits) => `${lengthText(nm, units)}\u00a0${unitName(units)}`;

/** An aperture's shape and size: "Circle, 0.2 mm", "Rectangle, 1 × 0.5 mm". */
export function apertureText(a: Omit<GerberAperture, "layer" | "items">, units: GerberUnits, drill = false): string {
  const [w, h] = a.size;
  const size = a.type === "circle" || Math.abs(w - h) < 1 ? withUnit(w, units) : `${lengthText(w, units)} × ${withUnit(h, units)}`;
  const shape = drill ? "Drill" : { circle: "Circle", rect: Math.abs(w - h) < 1 ? "Square" : "Rectangle", oval: "Oval", polygon: "Polygon", macro: a.macro ?? "Macro" }[a.type];
  return `${shape}, ${size}`;
}

/** What an item is: "SMD pad", "Track, 0.2 mm wide". */
export function itemTitle(item: GerberItem, layer: Pick<GerberLayer, "drill" | "boardLayer"> | undefined): string {
  if (layer?.drill) return item.shape === "flash" ? "Hole" : "Slot";
  if (item.clear) return "Cleared area";
  const copper = !!layer?.boardLayer?.endsWith(".Cu");
  const f = item.function ? functionTitle(item.function) : "";
  if (f && item.function !== "Conductor") return f;
  switch (item.shape) {
    case "line":
    case "arc":
      return copper ? (item.shape === "arc" ? "Curved track" : "Track") : item.shape === "arc" ? "Arc" : "Line";
    case "region":
      return copper ? "Copper area" : "Filled area";
    case "circle":
      return "Circle";
    case "flash":
      return item.pad ? "Pad" : "Flash";
  }
}

const list = (names: string[], most = 3) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} others`] : names);

/** What to say about the files that didn't just open, those of a kind together. */
export function openedNotes(messages: GerberMessage[]): string[] {
  const of = (kind: GerberMessage["kind"]) => [...new Set(messages.filter((m) => m.kind === kind).map((m) => fileName(m.file)))];
  const notes: string[] = [];
  const say = (kind: GerberMessage["kind"], one: (name: string) => string, many: (names: string) => string) => {
    const names = of(kind);
    if (names.length) notes.push(names.length === 1 ? one(names[0]) : many(list(names)));
  };
  say("unknown", (n) => `${n} isn't a Gerber or drill file, so it wasn't opened.`, (n) => `${n} aren't Gerber or drill files, so they weren't opened.`);
  say("unreadable", (n) => `${n} couldn't be read.`, (n) => `${n} couldn't be read.`);
  say("zip-bad", (n) => `${n} couldn't be unzipped. It may be damaged.`, (n) => `${n} couldn't be unzipped. They may be damaged.`);
  say("no-room", (n) => `${n} wasn't opened. At most 128 layers can be open at once.`, (n) => `${n} weren't opened. At most 128 layers can be open at once.`);
  say("memory", (n) => `${n} is too large to open here.`, (n) => `${n} are too large to open here.`);
  say("job-old", (n) => `${n} is a job file in an old format, so its board details weren't read.`, (n) => `${n} are job files in an old format, so their board details weren't read.`);
  say("job-bad", (n) => `${n} is a job file that couldn't be read.`, (n) => `${n} are job files that couldn't be read.`);
  return notes;
}
