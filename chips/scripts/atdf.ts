// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads Microchip's device packs (Apache-2.0) and writes the tables made from them: for microchip-table.ts (SAM) and
// avr-table.ts. The packs are at https://packs.download.microchip.com/ (a .atpack is a zip), each unpacked in a folder
// named <name>_DFP.
//
// A family has one table: every function a pad has on any of its chips. Chips that have the same functions are one line,
// and what a line lacks of the table is listed for it.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const order = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

type Attrs = Record<string, string>;
const attrs = (tag: string): Attrs => Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
/** The elements of a name, with their attributes and what is inside. (None of these is inside another of its name.) */
export const elements = (xml: string, name: string): Attrs[] =>
  [...xml.matchAll(new RegExp(`<${name}(\\s[^>]*?)?(?:/>|>(.*?)</${name}>)`, 'gs'))].map(([, tag, body]) => ({
    ...attrs(tag ?? ''),
    body: body ?? '',
  }));

/** Pad -> function -> what selects it. */
export type Pads = Map<string, Map<string, string>>;
export interface Device {
  name: string;
  pads: Pads;
  packages: { name: string; pinout: string; parts: string[] }[];
}

/** A pack's name and version, and its device files. */
export function openPack(packs: string, name: string): { pack: string; files: string[] } {
  const dir = join(packs, name);
  const pdsc = readdirSync(dir).find(f => f.endsWith('.pdsc'));
  const version = pdsc && /<release [^>]*version="([^"]*)"/.exec(readFileSync(join(dir, pdsc), 'utf8'))?.[1];
  if (!version || !existsSync(join(dir, 'LICENSE.txt'))) throw new Error(`${dir}: no version or license`);
  return {
    pack: `${name} ${version}`,
    files: readdirSync(dir).filter(f => f.endsWith('.atdf')).sort(order).map(f => join(dir, f)),
  };
}

/** The pinouts of a device file, added to those of the family: "1:PA00 2:PA01". Returns the pads they have. */
export function readPinouts(file: string, xml: string, pad: RegExp, pinouts: Map<string, string>): Pads {
  const pads: Pads = new Map();
  for (const pinout of elements(xml, 'pinout')) {
    const pins = elements(pinout.body, 'pin').filter(p => pad.test(p.pad));
    for (const { pad } of pins) pads.set(pad, new Map());
    const text = pins.map(p => `${p.position}:${p.pad}`).sort(order).join(' ');
    if (pinouts.has(pinout.name) && pinouts.get(pinout.name) !== text) throw new Error(`${file}: ${pinout.name} differs`);
    pinouts.set(pinout.name, text);
  }
  return pads;
}
/** Several names for the same pins: the first one. */
export const samePinout = (pinouts: Map<string, string>, name: string) =>
  [...pinouts].find(([, pins]) => pins === pinouts.get(name))![0];

/** The same functions on the pads that both have. */
export const alike = (a: Pads, b: Pads) =>
  [...a].every(([pad, fns]) => {
    const others = b.get(pad);
    return !others || (fns.size === others.size && [...fns].every(([fn, how]) => others.get(fn) === how));
  });

/** The script that makes the tables, and where it has the functions from if not from the packs. */
type Script = string | { name: string; functions: string };

const head = (script: Script, pack: string) => `// Made by chips/scripts/${typeof script === 'string' ? script : script.name} from Microchip's device packs (${pack}):
// https://packs.download.microchip.com/${typeof script === 'string' ? '' : `\n// What each pin does is from ${script.functions}.`}
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.
`;
const peripheral = (fn: string) => fn.split('_', 1)[0];

export interface Table {
  /** SAMD21, or AVR DB. */
  name: string;
  file: string;
  pack: string;
  pinouts: Map<string, string>;
  /** More fields of the table, as they are written. */
  more?: string;
  lines: { name: string; devices: Device[] }[];
}

/** Writes a family's table. Returns its lines for the index. */
export function writeTable(out: URL, script: Script, module: string, { name, file, pack, pinouts, more, lines }: Table): string[] {
  const union: Pads = new Map();
  for (const { devices } of lines)
    for (const device of devices)
      for (const [pad, fns] of device.pads) {
        const all = union.get(pad) ?? new Map<string, string>();
        union.set(pad, all);
        for (const [fn, how] of fns) {
          if (all.has(fn) && all.get(fn) !== how) throw new Error(`${device.name} ${pad}: ${fn} by ${how}, elsewhere ${all.get(fn)}`);
          all.set(fn, how);
        }
      }

  const index: string[] = [];
  const needed = new Set<string>();
  const texts = lines.map(line => {
    const pads: Pads = new Map();
    for (const d of line.devices) for (const [pad, fns] of d.pads) pads.set(pad, fns);
    const has = new Set([...pads.values()].flatMap(fns => [...fns.keys()].map(peripheral)));
    const none = new Set<string>();
    for (const [pad, fns] of pads)
      for (const fn of union.get(pad)!.keys())
        if (!fns.has(fn)) none.add(has.has(peripheral(fn)) ? `${pad}:${fn}` : peripheral(fn));
    const packages = new Map<string, { name: string; pinout: string; parts: Set<string> }>();
    for (const d of line.devices)
      for (const p of d.packages) {
        const key = `${p.name} ${p.pinout}`;
        const pkg = packages.get(key) ?? { name: p.name, pinout: p.pinout, parts: new Set() };
        for (const part of p.parts) pkg.parts.add(part);
        packages.set(key, pkg);
        needed.add(p.pinout);
      }
    const all = [...packages.values()].map(p => ({ ...p, parts: [...p.parts].sort(order).join(' ') }));
    const parts = [...new Set(all.flatMap(p => p.parts.split(' ')))].sort(order).join(' ');
    index.push(`  ['${line.name}', '${parts}', () => import('./${file}')],`);
    return `    '${line.name}': {
      lacks: '${[...none].sort(order).join(' ')}',
      packages: [
${all.map(p => `        { name: '${p.name}', parts: '${p.parts}', pinout: '${p.pinout}' },`).join('\n')}
      ],
    },`;
  });
  const pads = [...union].sort(([a], [b]) => order(a, b)).map(([pad, fns]) => {
    const list = [...fns].sort(([a], [b]) => order(a, b)).map(([fn, how]) => (how ? `${fn}:${how}` : fn));
    return [pad, ...list].join(' ');
  });

  writeFileSync(
    new URL(file, out),
    `${head(script, pack)}
import type { Family } from '../${module}';

export const family: Family = {
  name: '${name}',
  pack: '${pack}',
  pads: \`
${pads.join('\n')}
\`,
${more ? `${more}\n` : ''}  lines: {
${texts.join('\n')}
  },
  pinouts: {
${[...pinouts].filter(([p]) => needed.has(p)).map(([name, pins]) => `    '${name}': '${pins}',`).join('\n')}
  },
};
`,
  );
  return index;
}

/** Writes the list of all lines. */
export function writeIndex(out: URL, script: Script, module: string, index: string[]) {
  writeFileSync(
    new URL('index.ts', out),
    `${head(script, 'the one each table names')}
import type { Family } from '../${module}';

/** Each line: its name, its part numbers, and its family's table. */
export const lines: [line: string, parts: string, load: () => Promise<{ family: Family }>][] = [
${index.join('\n')}
];
`,
  );
}
