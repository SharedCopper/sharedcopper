// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes the tables of Microchip's SAM chips (chips/modules/sam/) from its device packs (Apache-2.0), which are at
// https://packs.download.microchip.com/ (a .atpack is a zip):
//
//   node chips/scripts/microchip-table.ts <folder with the unpacked packs, each in <name>_DFP>
//
// A family has one table: every function a pad has on any of its chips. Chips of a size that have the same functions are
// one line (SAMD21G), and what a line lacks of the table is listed for it.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [packs] = process.argv.slice(2);
if (!packs) throw new Error('usage: microchip-table.ts <folder with the packs>');

/**
 * The Cortex-M0+, M23, and M4 chips with SERCOMs. Not the SAM3, 4, E70, S70, V7, and the processors. The C20N and C21N
 * have timers on other letters than the rest of the C20 and C21.
 */
const SAM = ['D09', 'D10', 'D11', 'D20', 'D21', 'DA1', 'D51', 'E51', 'E53', 'E54', 'C20', 'C20N', 'C21', 'C21N', 'L10', 'L11', 'L21', 'L22'];

const order = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
type Attrs = Record<string, string>;
const attrs = (tag: string): Attrs => Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
/** The elements of a name, with their attributes and what is inside. (None of these is inside another of its name.) */
const elements = (xml: string, name: string): Attrs[] =>
  [...xml.matchAll(new RegExp(`<${name}(\\s[^>]*?)?(?:/>|>(.*?)</${name}>)`, 'gs'))].map(([, tag, body]) => ({
    ...attrs(tag ?? ''),
    body: body ?? '',
  }));

/** What a signal is called here, or undefined for what only the maker's tests use. */
function nameOf(instance: string, { group, index = '', function: how }: Attrs): string | undefined {
  if (/^(PORT|PM|NVMCTRL)$/.test(instance) || how === 'VREG' || how === 'XOSC') return undefined;
  if (group === 'EXTINT') return `EXTINT${index}`;
  const crystal = /^(XIN|XOUT)(32)?$/.exec(group);
  if (crystal) return `XOSC${crystal[2] ? '32K' : index}_${group}`;
  return `${instance}_${group}${index}`;
}

interface Device {
  name: string;
  /** Pad -> function -> what selects it: the letter in PMUX, and the set (IOSET) it belongs to. */
  pads: Map<string, Map<string, string>>;
  packages: { name: string; pinout: string; part: string }[];
}

function read(file: string, pinouts: Map<string, string>, tcc: Map<string, string>): Device {
  const xml = readFileSync(file, 'utf8');
  const pads = new Map<string, Map<string, string>>();
  for (const pinout of elements(xml, 'pinout')) {
    const pins = elements(pinout.body, 'pin').filter(p => /^P[A-D]\d\d$/.test(p.pad));
    for (const { pad } of pins) pads.set(pad, new Map());
    const text = pins.map(p => `${p.position}:${p.pad}`).sort(order).join(' ');
    if (pinouts.has(pinout.name) && pinouts.get(pinout.name) !== text) throw new Error(`${file}: ${pinout.name} differs`);
    pinouts.set(pinout.name, text);
  }
  const device = elements(xml, 'device')[0];
  for (const instance of elements(device.body, 'instance')) {
    for (const signal of elements(instance.body, 'signal')) {
      const name = nameOf(instance.name, signal);
      const fns = pads.get(signal.pad);
      if (!name || !fns) continue;
      // (The AC's sets mean nothing: its outputs don't belong together.)
      const sets = instance.name === 'AC' ? '' : (signal.ioset ?? '').trim().replaceAll(' ', '+');
      const how = /^X(IN|OUT)/.test(signal.group) ? '' : signal.function + sets;
      const before = fns.get(name);
      fns.set(name, before === undefined || before === how ? how : `${before}|${how}`);
    }
    if (/^TCC\d?$/.test(instance.name)) {
      const params = Object.fromEntries(elements(instance.body, 'param').map(p => [p.name, p.value]));
      const text = `${params.CC_NUM}${params.DTI === '1' ? ' dead time' : ''}`;
      if (tcc.has(instance.name) && tcc.get(instance.name) !== text) throw new Error(`${file}: ${instance.name} differs`);
      tcc.set(instance.name, text);
    }
  }
  // Several names for the same pins: the first one.
  const same = (pinout: string) => [...pinouts].find(([, pins]) => pins === pinouts.get(pinout))![0];
  const packages = elements(xml, 'variant').map(v => {
    const code = Object.entries(v).find(([k]) => k.endsWith(':ordercode'))?.[1] ?? v.ordercode;
    // ATSAMD21G18A-AU: after the dash the package (A), then the temperature, and the reel.
    const part = /^(?:AT)?(SAM\w+-[A-Z])/.exec(code)?.[1];
    if (!part) throw new Error(`${file}: what package is ${code}?`);
    return { name: v.package, pinout: same(v.pinout), part: `AT${part}*` };
  });
  return { name: device.name.replace(/^AT/, ''), pads, packages };
}

/** The same functions on the pads that both have. */
const alike = (a: Device['pads'], b: Device['pads']) =>
  [...a].every(([pad, fns]) => {
    const others = b.get(pad);
    return !others || (fns.size === others.size && [...fns].every(([fn, how]) => others.get(fn) === how));
  });

const out = new URL('../modules/sam/', import.meta.url);
mkdirSync(out, { recursive: true });
const head = (pack: string) => `// Made by chips/scripts/microchip-table.ts from Microchip's device packs (${pack}):
// https://packs.download.microchip.com/
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.
`;
const index: string[] = [];
const peripheral = (fn: string) => fn.split('_', 1)[0];

for (const family of SAM) {
  const packName = `SAM${family.slice(0, 3)}_DFP`;
  const dir = join(packs, packName);
  const pdsc = readdirSync(dir).find(f => f.endsWith('.pdsc'));
  const version = pdsc && /<release [^>]*version="([^"]*)"/.exec(readFileSync(join(dir, pdsc), 'utf8'))?.[1];
  if (!version || !existsSync(join(dir, 'LICENSE.txt'))) throw new Error(`${dir}: no version or license`);
  const pack = `${packName} ${version}`;

  const pinouts = new Map<string, string>();
  const tcc = new Map<string, string>();
  const lines: { size: string; devices: Device[] }[] = [];
  for (const file of readdirSync(dir).filter(f => f.endsWith('.atdf')).sort(order)) {
    const device = read(join(dir, file), pinouts, tcc);
    const size = /^SAM[A-Z]+\d+[A-Z]/.exec(device.name)![0];
    const table = SAM.includes(size.slice(3)) ? size : size.slice(0, -1);
    if (table !== `SAM${family}`) continue;
    const line = lines.find(l => l.size === size && l.devices.every(d => alike(d.pads, device.pads)));
    if (line) line.devices.push(device);
    else lines.push({ size, devices: [device] });
  }

  const union = new Map<string, Map<string, string>>();
  for (const { devices } of lines)
    for (const { name, pads } of devices)
      for (const [pad, fns] of pads) {
        const all = union.get(pad) ?? new Map<string, string>();
        union.set(pad, all);
        for (const [fn, how] of fns) {
          if (all.has(fn) && all.get(fn) !== how) throw new Error(`${name} ${pad}: ${fn} by ${how}, elsewhere ${all.get(fn)}`);
          all.set(fn, how);
        }
      }

  const file = `${family.toLowerCase()}.ts`;
  const needed = new Set<string>();
  const texts = lines.map(({ size, devices }) => {
    // The main line of a size goes by its name, and the others by their chips.
    const main = Math.max(...lines.filter(l => l.size === size).map(l => l.devices.length)) === devices.length;
    const name = main ? size : devices.map((d, i) => (i ? d.name.slice(size.length) : d.name)).join('/');
    const pads = new Map<string, Map<string, string>>();
    for (const d of devices) for (const [pad, fns] of d.pads) pads.set(pad, fns);
    const has = new Set([...pads.values()].flatMap(fns => [...fns.keys()].map(peripheral)));
    const none = new Set<string>();
    for (const [pad, fns] of pads)
      for (const fn of union.get(pad)!.keys())
        if (!fns.has(fn)) none.add(has.has(peripheral(fn)) ? `${pad}:${fn}` : peripheral(fn));
    const packages = new Map<string, { name: string; pinout: string; parts: Set<string> }>();
    for (const d of devices)
      for (const p of d.packages) {
        const key = `${p.name} ${p.pinout}`;
        const pkg = packages.get(key) ?? { name: p.name, pinout: p.pinout, parts: new Set() };
        pkg.parts.add(p.part);
        packages.set(key, pkg);
        needed.add(p.pinout);
      }
    const all = [...packages.values()].map(p => ({ ...p, parts: [...p.parts].sort(order).join(' ') }));
    const parts = [...new Set(all.flatMap(p => p.parts.split(' ')))].sort(order).join(' ');
    index.push(`  ['${name}', '${parts}', () => import('./${file}')],`);
    return `    '${name}': {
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
import type { Family } from '../sam.ts';

export const family: Family = {
  name: 'SAM${family}',
  pack: '${pack}',
  pads: \`
${pads.join('\n')}
\`,
  tcc: { ${[...tcc].sort(([a], [b]) => order(a, b)).map(([name, text]) => `${name}: '${text}'`).join(', ')} },
  lines: {
${texts.join('\n')}
  },
  pinouts: {
${[...pinouts].filter(([p]) => needed.has(p)).map(([name, pins]) => `    '${name}': '${pins}',`).join('\n')}
  },
};
`,
  );
}

writeFileSync(
  new URL('index.ts', out),
  `${head('the one each table names')}
import type { Family } from '../sam.ts';

/** Each line: its name, its part numbers, and its family's table. */
export const lines: [line: string, parts: string, load: () => Promise<{ family: Family }>][] = [
${index.join('\n')}
];
`,
);
console.log(`${SAM.length} families, ${index.length} lines`);
