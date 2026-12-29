// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes the table of one STM32 die (chips/modules/stm32*-table.ts) from ST's STM32_open_pin_data (BSD-3-Clause):
//
//   node chips/scripts/stm32-table.ts <STM32_open_pin_data>/mcu DIE468 STM32G431 chips/modules/stm32g431-table.ts <commit>
//
// ST lists a function per package, and leaves it out where the rest of its peripheral isn't brought out. The table has
// what the die can do: every function a pad has in any package. A plan can't use the rest of such a peripheral anyway.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, die, parts, out, commit] = process.argv.slice(2);
if (!commit) throw new Error('usage: stm32-table.ts <mcu dir> <die> <part prefix> <out.ts> <commit>');

const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
/** PC14-OSC32_IN, PC14-OSC32_IN (PC14), PB8-BOOT0: the pad is what comes first. */
const padOf = (name: string) => /^P[A-Z]\d+/.exec(name)?.[0];

const functions = new Map<string, Set<string>>();
const packages: { name: string; parts: string[]; pins: [string, string][] }[] = [];
let gpio = '';

for (const file of readdirSync(dir).sort()) {
  if (!file.startsWith(parts) || !file.endsWith('.xml')) continue;
  const xml = readFileSync(join(dir, file), 'utf8');
  if (!xml.includes(`<Die>${die}</Die>`)) continue;
  const mcu = /<Mcu [^>]*>/.exec(xml)![0];
  gpio = attr(/<IP [^>]*Name="GPIO"[^>]*>/.exec(xml)![0], 'Version');
  // STM32G431C(6-8-B)Ux: the sizes in parentheses, and x for the temperature range.
  const [, before, sizes, after] = /^([^(]*)(?:\(([^)]*)\))?(.*)$/.exec(attr(mcu, 'RefName'))!;
  const names = (sizes ? sizes.split('-') : ['']).map(s => `${before}${s}${after}`.replace(/x/, '*'));
  const pins: [string, string][] = [];
  for (const [, tag, body] of xml.matchAll(/<Pin ([^>]*[^>/])>(.*?)<\/Pin>/gs)) {
    const pad = padOf(attr(` ${tag}`, 'Name'));
    if (!pad) continue;
    pins.push([attr(` ${tag}`, 'Position'), pad]);
    const all = functions.get(pad) ?? new Set();
    for (const [signal] of body.matchAll(/<Signal [^>]*>/g)) {
      const name = attr(signal, 'Name');
      // GPIO is every pad's; ST also lists the ADC's and DAC's EXTI triggers, which take no pin's function.
      if (name !== 'GPIO' && !/^(ADC|DAC)\d_EXTI/.test(name)) all.add(name);
    }
    functions.set(pad, all);
  }
  const key = JSON.stringify(pins);
  const same = packages.find(p => p.name === attr(mcu, 'Package') && JSON.stringify(p.pins) === key);
  if (same) same.parts.push(...names);
  else packages.push({ name: attr(mcu, 'Package'), parts: names, pins });
}
if (!packages.length) throw new Error(`no ${parts} with ${die} in ${dir}`);

const af = new Map<string, string>();
const modes = readFileSync(join(dir, 'IP', `GPIO-${gpio}_Modes.xml`), 'utf8');
for (const [, tag, body] of modes.matchAll(/<GPIO_Pin ([^>]*)>(.*?)<\/GPIO_Pin>/gs)) {
  const pad = padOf(attr(` ${tag}`, 'Name'));
  for (const [, signal, value] of body.matchAll(/<PinSignal Name="([^"]*)">.*?<PossibleValue>GPIO_AF(\d+)_/gs))
    af.set(`${pad} ${signal}`, value);
}

const order = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
const table = [...functions]
  .sort(([a], [b]) => order(a, b))
  .map(([pad, names]) => {
    const list = [...names].sort(order).map(n => (af.has(`${pad} ${n}`) ? `${n}:${af.get(`${pad} ${n}`)}` : n));
    return [pad, ...list].join(' ');
  });

writeFileSync(
  out,
  `// Made by chips/scripts/stm32-table.ts from ST's STM32_open_pin_data at ${commit}:
// https://github.com/STMicroelectronics/STM32_open_pin_data
//
// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2020-2026 STMicroelectronics. All rights reserved. The license is in chips/licenses/STM32_open_pin_data.txt.

/** What each pad can do, with the alternate function number (AF) that selects it; no number: analog, or always there. */
export const pads = \`
${table.join('\n')}
\`;

/** Package, its part numbers, and its pins. */
export const packages = [
${packages
  .map(
    p =>
      `  {\n    name: '${p.name}',\n    parts: '${p.parts.join(' ')}',\n    pins: '${p.pins.map(([n, pad]) => `${n}:${pad}`).join(' ')}',\n  },`,
  )
  .join('\n')}
];
`,
);
console.log(`${out}: ${functions.size} pads, ${packages.length} packages`);
