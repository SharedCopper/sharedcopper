// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes the tables of Microchip's SAM chips (chips/modules/sam/) from its device packs (see atdf.ts):
//
//   node chips/scripts/microchip-table.ts <folder with the unpacked packs, each in <name>_DFP>
//
// Chips of a size that have the same functions are one line (SAMD21G).

import { mkdirSync, readFileSync } from 'node:fs';
import { elements, microchip, openPack, readPinouts, samePinout } from './atdf.ts';
import { alike, type Device, order, writeIndex, writeTable } from './table.ts';

const [packs] = process.argv.slice(2);
if (!packs) throw new Error('usage: microchip-table.ts <folder with the packs>');

/**
 * The Cortex-M0+, M23, and M4 chips with SERCOMs. Not the SAM3, 4, E70, S70, V7, and the processors. The C20N and C21N
 * have timers on other letters than the rest of the C20 and C21.
 */
const SAM = ['D09', 'D10', 'D11', 'D20', 'D21', 'DA1', 'D51', 'E51', 'E53', 'E54', 'C20', 'C20N', 'C21', 'C21N', 'L10', 'L11', 'L21', 'L22'];

/** What a signal is called here, or undefined for what only the maker's tests use. */
function nameOf(instance: string, { group, index = '', function: how }: Record<string, string>): string | undefined {
  if (/^(PORT|PM|NVMCTRL)$/.test(instance) || how === 'VREG' || how === 'XOSC') return undefined;
  if (group === 'EXTINT') return `EXTINT${index}`;
  const crystal = /^(XIN|XOUT)(32)?$/.exec(group);
  if (crystal) return `XOSC${crystal[2] ? '32K' : index}_${group}`;
  return `${instance}_${group}${index}`;
}

/** What selects a function is the letter in PMUX, and the set of pins (IOSET) it belongs to. */
function read(file: string, pinouts: Map<string, string>, tcc: Map<string, string>): Device {
  const xml = readFileSync(file, 'utf8');
  const pads = readPinouts(file, xml, /^P[A-D]\d\d$/, pinouts);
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
  const packages = elements(xml, 'variant').map(v => {
    const code = Object.entries(v).find(([k]) => k.endsWith(':ordercode'))?.[1] ?? v.ordercode;
    // ATSAMD21G18A-AU: after the dash the package (A), then the temperature, and the reel.
    const part = /^(?:AT)?(SAM\w+-[A-Z])/.exec(code)?.[1];
    if (!part) throw new Error(`${file}: what package is ${code}?`);
    return { name: v.package, pinout: samePinout(pinouts, v.pinout), parts: [`AT${part}*`] };
  });
  return { name: device.name.replace(/^AT/, ''), pads, packages };
}

const out = new URL('../modules/sam/', import.meta.url);
mkdirSync(out, { recursive: true });
const index: string[] = [];

for (const family of SAM) {
  const { pack, files } = openPack(packs, `SAM${family.slice(0, 3)}_DFP`);
  const pinouts = new Map<string, string>();
  const tcc = new Map<string, string>();
  const lines: { size: string; devices: Device[] }[] = [];
  for (const file of files) {
    const device = read(file, pinouts, tcc);
    const size = /^SAM[A-Z]+\d+[A-Z]/.exec(device.name)![0];
    const table = SAM.includes(size.slice(3)) ? size : size.slice(0, -1);
    if (table !== `SAM${family}`) continue;
    const line = lines.find(l => l.size === size && l.devices.every(d => alike(d.pads, device.pads)));
    if (line) line.devices.push(device);
    else lines.push({ size, devices: [device] });
  }
  const named = lines.map(({ size, devices }) => {
    // The main line of a size goes by its name, and the others by their chips.
    const main = Math.max(...lines.filter(l => l.size === size).map(l => l.devices.length)) === devices.length;
    return { name: main ? size : devices.map((d, i) => (i ? d.name.slice(size.length) : d.name)).join('/'), devices };
  });
  const more = `  tcc: { ${[...tcc].sort(([a], [b]) => order(a, b)).map(([name, text]) => `${name}: '${text}'`).join(', ')} },`;
  const file = `${family.toLowerCase()}.ts`;
  index.push(...writeTable(out, microchip('microchip-table.ts'), 'sam.ts', { name: `SAM${family}`, file, pack, pinouts, more, lines: named }));
}
writeIndex(out, microchip('microchip-table.ts'), 'sam.ts', index);
console.log(`${SAM.length} families, ${index.length} lines`);
