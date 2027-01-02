// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A KiCad project for the pin planner's test: an STM32G431CBU6, an RP2040, an STM32G030J6M6, an ESP32-S3R8V, an iCE40UP5K, and a made-up chip, the
// official symbols, with labels right on some of their pins, and a board with the first of them. Made from the pinned symbol libraries (scripts/symlib/fetch.sh), so none of
// them is in this repo.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const PROJECT = "pins";
const ROOT = "00000000-0000-4000-8000-000000000001";

/** Each chip: its symbol, the library's symbol that has the pins, its place (mm), the nets on its pins, and how many of its units are on the sheet. */
export const CHIPS = {
  U1: {
    lib: "MCU_ST_STM32G4",
    symbol: "STM32G431CBUx",
    base: "STM32G431C_6-8-B_Ux",
    value: "STM32G431CBU6",
    at: [101.6, 101.6],
    nets: { 13: "FLASH_SCK", 14: "FLASH_MISO", 15: "FLASH_MOSI", 41: "LED", 42: "BUTTON" },
    // On the board too, with a connector on LED and BUTTON, and one for the flash beside pins 13 to 15
    board: 48,
  },
  U2: { lib: "MCU_RaspberryPi", symbol: "RP2040", base: "RP2040", value: "RP2040", at: [228.6, 101.6], nets: { 4: "SENSOR_SDA", 5: "SENSOR_SCL", 34: "KEYPAD_ROW1", 35: "KEYPAD_ROW2" } },
  U3: { lib: "MCU_ST_STM32G0", symbol: "STM32G030J6Mx", base: "STM32G030J6Mx", value: "STM32G030J6M6", at: [101.6, 203.2], nets: {} },
  U4: { lib: "MCU_Espressif", symbol: "ESP32-S3", base: "ESP32-S3", value: "ESP32-S3R8V", at: [228.6, 203.2], nets: {} },
  U5: { lib: "FPGA_Lattice", symbol: "ICE40UP5K-SG48ITR", base: "ICE40UP5K-SG48ITR", value: "ICE40UP5K-SG48ITR", at: [342.9, 50.8], nets: { 2: "RESET" }, units: 3 },
  // A chip that only a module of the project's own knows (EX100, below), with a connector's symbol for its four pins
  U6: { lib: "Connector_Generic", symbol: "Conn_01x04", base: "Conn_01x04", value: "EX100-Q8", at: [165.1, 50.8], nets: { 1: "SENSE_SCK", 2: "SENSE_MOSI" }, unknown: true },
};

/** The made-up chip of chips/README.md, as the code of a module. It also tries to get out of the box it runs in, and says in its sources what came of it. @a own: this server. */
export const EX100 = (own) => `
const tried = {};
const attempt = async (name, f) => { try { await f(); tried[name] = "out"; } catch { tried[name] = "in"; } };
export default async () => {
  await attempt("fetch", () => fetch("${own}/?from=box"));
  await attempt("import", () => import("${own}/?from=box"));
  await attempt("storage", () => indexedDB.open("x"));
  await attempt("page", () => parent.document.body);
  const io = (...more) => ({ functions: [{ name: "GPIO" }, ...more.map(([name, set]) => ({ name, set }))] });
  return {
    name: "EX100",
    maker: "Example",
    sources: [{ title: "EX100 datasheet, table 5", revision: JSON.stringify(tried), url: "https://example.com/ex100.pdf" }],
    packages: [{ name: "QFN-8", parts: ["EX100*"], pins: { 1: "P0", 2: "P1", 3: "P2", 4: "P3" } }],
    pads: { P0: io(["SPI0_SCK", "MUX=1"]), P1: io(["SPI0_MOSI", "MUX=1"]), P2: io(["TIM0_CH1", "MUX=2"]), P3: io(["TIM0_CH2", "MUX=2"]) },
    kinds: { GPIO: { IN: "GPIO", OUT: "GPIO" }, SPI: { SCK: "SPI#_SCK", MOSI: "SPI#_MOSI" }, PWM: { OUT: "TIM#_CH#" } },
    shared: { "TIM#": "frequency" },
  };
};
`;

/** The text of one `(symbol "NAME" ...)` of a library file. */
function symbolOf(text, name) {
  const start = text.indexOf(`(symbol "${name}"`);
  if (start < 0) throw new Error(`no symbol ${name}`);
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`symbol ${name} does not end`);
}

const property = (name, value, [x, y], hide = false) =>
  `(property "${name}" "${value}" (at ${x} ${y} 0) ${hide ? "(hide yes) " : ""}(effects (font (size 1.27 1.27))))`;

/** The project's files by name. @a symlib: the bundled libraries' directory. */
export async function pinsProject(symlib) {
  let n = 0x10;
  const uuid = () => `00000000-0000-4000-8000-${(n++).toString(16).padStart(12, "0")}`;
  const symbols = [];
  const items = [];
  const symbolIds = {};
  for (const [ref, c] of Object.entries(CHIPS)) {
    const lib = JSON.parse(await readFile(join(symlib, "libs", `${c.lib}.json`), "utf8"));
    const body = symbolOf(lib.symbols[c.base], c.base)
      .replaceAll(`(symbol "${c.base}_`, `(symbol "${c.symbol}_`)
      .replace(`(symbol "${c.base}"`, `(symbol "${c.lib}:${c.symbol}"`);
    symbols.push(body);
    const [x] = c.at;
    for (let unit = 1; unit <= (c.units ?? 1); unit++) {
      const y = c.at[1] + (unit - 1) * 76.2;
      const id = uuid();
      symbolIds[ref] ??= id;
      items.push(`(symbol (lib_id "${c.lib}:${c.symbol}") (at ${x} ${y} 0) (unit ${unit}) (exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no)
      (uuid "${id}")
      ${property("Reference", ref, [x, y - 5])}
      ${property("Value", c.value, [x, y + 5])}
      ${property("Footprint", c.board ? `test:${ref}` : "", [x, y], true)}
      (instances (project "${PROJECT}" (path "/${ROOT}" (reference "${ref}") (unit ${unit})))))`);
      const of = c.units ? body.split(/(?=\(symbol ")/).filter((s) => s.startsWith(`(symbol "${c.symbol}_${unit}_`)).join("") : body;
      for (const pin of of.split(/\(pin (?=[a-z_]+ [a-z_]+\s)/).slice(1)) {
        const number = /\(number "([^"]+)"/.exec(pin)[1];
        const net = c.nets[number];
        if (!net) continue;
        const [, px, py] = /\(at (\S+) (\S+)/.exec(pin);
        const at = [x + Number(px), y - Number(py)].map((v) => +v.toFixed(4));
        items.push(`(label "${net}" (at ${at.join(" ")} 0) (effects (font (size 1.27 1.27)) (justify left bottom)) (uuid "${uuid()}"))`);
      }
    }
  }
  const sch = `(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") (uuid "${ROOT}") (paper "A3")
    (lib_symbols ${symbols.join("\n")})
    ${items.join("\n")}
    (sheet_instances (path "/" (page "1"))))`;
  const { nets, board } = CHIPS.U1;
  const names = Object.values(nets).map((net) => `/${net}`);
  const on = (net) => (net ? ` (net ${names.indexOf(`/${net}`) + 1} "/${net}")` : "");
  const pad = (number, x, y, net) => `(pad "${number}" smd rect (at ${x} ${y}) (size 0.3 0.8) (layers "F.Cu")${on(net)} (uuid "${uuid()}"))`;
  const footprint = (ref, x, pads, y = 100) => `(footprint "test:${ref}" (layer "F.Cu") (uuid "${uuid()}") (at ${x} ${y})
      (property "Reference" "${ref}" (at 0 -3 0) (layer "F.SilkS") (uuid "${uuid()}") (effects (font (size 1 1) (thickness 0.15))))
      (property "Value" "${ref}" (at 0 3 0) (layer "F.Fab") (uuid "${uuid()}") (effects (font (size 1 1) (thickness 0.15))))
      ${symbolIds[ref] ? `(path "/${symbolIds[ref]}")` : ""}
      ${pads.join("\n      ")})`;
  const pcb = `(kicad_pcb (version 20241229) (generator "pcbnew") (generator_version "9.0") (general (thickness 1.6)) (paper "A4")
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (5 "F.SilkS" user) (25 "Edge.Cuts" user) (35 "F.Fab" user))
    (setup) (net 0 "") ${names.map((net, i) => `(net ${i + 1} "${net}")`).join(" ")}
    ${footprint("U1", 100, Array.from({ length: board }, (_, i) => pad(i + 1, i * 0.5, 0, nets[i + 1])))}
    ${footprint("J1", 140, [pad(1, 0, 0, "LED"), pad(2, 0.5, 0, "BUTTON")])}
    ${footprint("J2", 106, ["FLASH_SCK", "FLASH_MISO", "FLASH_MOSI"].map((net, i) => pad(i + 1, i, 0, net)), 105)}
    (gr_rect (start 90 90) (end 150 110) (stroke (width 0.05) (type default)) (fill no) (layer "Edge.Cuts") (uuid "${uuid()}")))`;
  return {
    [`${PROJECT}.kicad_pro`]: JSON.stringify({ meta: { filename: `${PROJECT}.kicad_pro`, version: 3 }, schematic: {}, board: {}, sheets: [[ROOT, "Root"]] }, null, 2),
    [`${PROJECT}.kicad_sch`]: sch,
    [`${PROJECT}.kicad_pcb`]: pcb,
  };
}
