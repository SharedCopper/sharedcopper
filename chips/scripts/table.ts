// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writes the tables of a maker's families, for the scripts that read the data they are made from.
//
// A family has one table: every function a pad has on any of its chips. Chips that have the same functions are one line,
// and what a line lacks of the table is listed for it.

import { writeFileSync } from 'node:fs';

export const order = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/** Pad -> function -> what selects it. */
export type Pads = Map<string, Map<string, string>>;
export interface Device {
  name: string;
  pads: Pads;
  packages: { name: string; pinout: string; parts: string[] }[];
}

/** The same functions on the pads that both have. */
export const alike = (a: Pads, b: Pads) =>
  [...a].every(([pad, fns]) => {
    const others = b.get(pad);
    return !others || (fns.size === others.size && [...fns].every(([fn, how]) => others.get(fn) === how));
  });

/** What a file starts with: where its data is from, and the license. The argument is the version of that. */
export type Head = (pack: string) => string;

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
export function writeTable(out: URL, head: Head, module: string, { name, file, pack, pinouts, more, lines }: Table): string[] {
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
    `${head(pack)}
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
export function writeIndex(out: URL, head: Head, module: string, index: string[]) {
  writeFileSync(
    new URL('index.ts', out),
    `${head('the one each table names')}
import type { Family } from '../${module}';

/** Each line: its name, its part numbers, and its family's table. */
export const lines: [line: string, parts: string, load: () => Promise<{ family: Family }>][] = [
${index.join('\n')}
];
`,
  );
}
