// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A KiCad color theme as somebody has it: a file from KiCad's colors folder, for the board, the schematic, or both. What
// the canvases use of it is kept, and what a page needs before its core has started is worked out here. The server reads
// the themes in KiCad's catalog with this too (server/src/catalog.ts).

/** What a canvas of a theme looks like, without its colors. */
export interface CanvasOf {
  light: boolean;
  /** Its background, as "#rrggbb". */
  background: string;
}

type Colors = { [key: string]: string | boolean | Colors };

export interface ColorTheme {
  /** Its name and its content: other colors have another. Letters, digits, and dashes. */
  id: string;
  name: string;
  author?: string;
  license?: string;
  pcb?: CanvasOf;
  schematic?: CanvasOf;
  colors: { meta: { name: string; version: number }; board?: Colors; schematic?: Colors };
}

/** The most text a theme file has: KiCad's are 6 KB. */
export const MAX_THEME_BYTES = 256 * 1024;
const MAX_COLORS = 400;

type RGB = [number, number, number];

/** A color as KiCad writes them: "rgb(1, 2, 3)", "rgba(1, 2, 3, 0.4)", "#102030", or "#10203040". */
export function readColor(text: unknown): RGB | null {
  if (typeof text !== "string") return null;
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text.trim());
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as RGB;
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(,\s*[\d.]+\s*)?\)$/i.exec(text.trim());
  return rgb ? ([1, 2, 3].map((i) => Math.min(255, Number(rgb[i]))) as RGB) : null;
}

export const hexOf = (rgb: RGB) => `#${rgb.map((n) => n.toString(16).padStart(2, "0")).join("")}`;

/** As KiCad's COLOR4D::GetBrightness(). */
export const isLight = ([r, g, b]: RGB) => (r * 0.299 + g * 0.587 + b * 0.117) / 255 > 0.5;

/** KiCad's own backgrounds, which a theme that names none has. */
const BACKGROUNDS = { board: [0, 16, 35], schematic: [245, 244, 239] } satisfies Record<string, RGB>;

/** The colors in @a from: texts by name, some in a group of their own (the copper layers). */
function colorsIn(from: unknown, budget: { left: number }, deep = true): Colors {
  const out: Colors = {};
  if (!from || typeof from !== "object" || Array.isArray(from)) return out;
  for (const [key, value] of Object.entries(from)) {
    if (!/^[a-z0-9_]{1,40}$/i.test(key) || key === "__proto__") continue;
    if (deep && value && typeof value === "object") {
      const group = colorsIn(value, budget, false);
      if (Object.keys(group).length) out[key] = group;
    } else if (readColor(value) || (key === "override_item_colors" && typeof value === "boolean")) {
      if (--budget.left < 0) throw new Error("The color theme has too many colors");
      out[key] = value as string | boolean;
    }
  }
  return out;
}

/** 53 bits of @a text's content (cyrb53), as eleven letters and digits. */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, "0");
}

/** The theme in @a text, a file named @a file. Throws what is wrong with it. */
export function readTheme(text: string, file: string, by: { author?: string; license?: string } = {}): ColorTheme {
  let j: { meta?: { name?: unknown; version?: unknown }; board?: unknown; schematic?: unknown };
  try {
    j = JSON.parse(text.replace(/^\uFEFF/, "")) as typeof j;
  } catch {
    throw new Error(`"${file}" isn't a KiCad color theme`);
  }
  const budget = { left: MAX_COLORS };
  const board = colorsIn(j?.board, budget);
  const schematic = colorsIn(j?.schematic, budget);
  const [hasBoard, hasSchematic] = [board, schematic].map((c) => Object.keys(c).length > 0);
  if (!hasBoard && !hasSchematic) throw new Error(`"${file}" has no colors for a board or a schematic`);
  const given = typeof j.meta?.name === "string" ? j.meta.name.trim() : "";
  // (The catalog's say so in their names; here each shows what it's for)
  const name = (given || file.replace(/^.*\//, "").replace(/\.json$/i, "")).replace(/\s*\(schematic only\)$/i, "").slice(0, 80);
  const version = Number.isInteger(j.meta?.version) ? (j.meta!.version as number) : 0;
  const colors: ColorTheme["colors"] = { meta: { name, version }, ...(hasBoard ? { board } : {}), ...(hasSchematic ? { schematic } : {}) };
  const canvas = (c: Colors, or: RGB): CanvasOf => {
    const rgb = readColor(c.background) ?? or;
    return { light: isLight(rgb), background: hexOf(rgb) };
  };
  const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
  return {
    id: `${slug ? `${slug}-` : ""}${hash(JSON.stringify(colors))}`,
    name,
    ...(by.author ? { author: by.author.slice(0, 80) } : {}),
    ...(by.license ? { license: by.license.slice(0, 40) } : {}),
    ...(hasBoard ? { pcb: canvas(board, BACKGROUNDS.board) } : {}),
    ...(hasSchematic ? { schematic: canvas(schematic, BACKGROUNDS.schematic) } : {}),
    colors,
  };
}
