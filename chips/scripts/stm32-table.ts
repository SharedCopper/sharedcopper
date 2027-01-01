// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes the tables of the STM32 dies (chips/modules/stm32/) from ST's STM32_open_pin_data (BSD-3-Clause):
//
//   node chips/scripts/stm32-table.ts <STM32_open_pin_data>/mcu <commit>
//
// A die has one table: every function a pad has on any chip made from it, in any package. What a product line lacks of
// that (an STM32F030 is an STM32F051 without the DAC) is listed for the line. ST also leaves a function out where the
// rest of its peripheral isn't brought out; a plan can't use such a peripheral anyway.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, commit] = process.argv.slice(2);
if (!commit) throw new Error('usage: stm32-table.ts <mcu dir> <commit>');
const out = new URL('../modules/stm32/', import.meta.url);

/**
 * Left out: the processors (MP1, MP2) and the N6, which start from other memories, and the radio chips that aren't
 * like the rest of the family (WB0, WL3, WL4).
 */
const SKIP = /^STM32(MP|N6|WB0|WL3|WL4)/;
/** No datasheet at st.com to check them against (2027-01-01): three of the U3's dies, and the WBA. */
const UNCHECKED = new Set(['DIE42B', 'DIE42C', 'DIE42D', 'DIE492', 'DIE4B0', 'DIE4B2']);

const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
/** PC14-OSC32_IN, PA13 (JTMS/SWDIO), PB8-BOOT0: the pad is what comes first. The H7's PC2_C is a pad of its own. */
const padOf = (name: string) => /^P[A-Z]\d+(_C)?/.exec(name)?.[0];
const order = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
/** STM32G431: the product line. */
const lineOf = (part: string) => part.slice(0, 9);

interface Package {
  name: string;
  parts: string[];
  pins: Map<string, string[]>;
}
interface Die {
  family: string;
  gpio: Set<string>;
  /** Product line -> pad -> functions. */
  lines: Map<string, Map<string, Set<string>>>;
  packages: Map<string, Package>;
  boot: Set<string>;
  reset: Set<string>;
}
const dies = new Map<string, Die>();

for (const file of readdirSync(dir).sort()) {
  if (!file.endsWith('.xml')) continue;
  const xml = readFileSync(join(dir, file), 'utf8');
  const mcu = /<Mcu [^>]*>/.exec(xml)?.[0];
  if (!mcu || SKIP.test(attr(mcu, 'Family'))) continue;
  const name = /<Die>(.*?)<\/Die>/.exec(xml)![1];
  if (UNCHECKED.has(name)) continue;
  const die: Die = dies.get(name) ?? {
    family: attr(mcu, 'Family'), gpio: new Set(), lines: new Map(), packages: new Map(), boot: new Set(), reset: new Set(),
  };
  dies.set(name, die);
  die.gpio.add(attr(/<IP [^>]*Name="GPIO"[^>]*>/.exec(xml)![0], 'Version'));

  // STM32G431C(6-8-B)Ux: the sizes in parentheses, and x for the temperature range. An STM32L152C6TxA is another chip
  // than an STM32L152C6Tx, so the x stands for one character, and what may follow (the reel) comes after the rest.
  const [, before, sizes, after] = /^([^(]*)(?:\(([^)]*)\))?(.*)$/.exec(attr(mcu, 'RefName'))!;
  const parts = (sizes ? sizes.split('-') : ['']).map(s => `${`${before}${s}${after}`.replace(/x/, '?')}*`);
  const line = die.lines.get(lineOf(before)) ?? new Map<string, Set<string>>();
  die.lines.set(lineOf(before), line);

  const pins = new Map<string, string[]>();
  const remapped: [pin: string, pad: string][] = [];
  for (const [, tag, body] of xml.matchAll(/<Pin ([^>]*[^>/])>(.*?)<\/Pin>/gs)) {
    const label = attr(` ${tag}`, 'Name');
    const pad = padOf(label);
    if (!pad) continue;
    if (/BOOT0/.test(label)) die.boot.add(pad);
    if (/NRST/.test(label)) die.reset.add(pad);
    const pin = attr(` ${tag}`, 'Position');
    if (attr(` ${tag}`, 'Variant').startsWith('PINREMAP')) remapped.push([pin, pad]);
    else pins.set(pin, [...(pins.get(pin) ?? []), pad]);
    const all = line.get(pad) ?? new Set();
    for (const [signal] of body.matchAll(/<Signal [^>]*>/g)) {
      const fn = attr(signal, 'Name');
      // GPIO is every pad's; ST also lists the EXTI triggers of ADCs and DACs, which take no pin's function.
      if (fn !== 'GPIO' && !/^(SD)?(ADC|DAC)\d?_EXTI/.test(fn)) all.add(fn.replaceAll(' ', ''));
    }
    line.set(pad, all);
  }
  // An STM32G030J6's reset pin has three pads on it too. On its sisters ST calls it PF2, here only NRST.
  const nrst = /<Pin Name="NRST" Position="(\w+)"/.exec(xml)?.[1];
  if (nrst && pins.has(nrst)) pins.get(nrst)!.unshift('NRST');
  // PA9 in the place of PA11, by a bit in SYSCFG: written PA9r, and only where PA9 has no pin of its own.
  const own = new Set([...pins.values()].flat());
  for (const [pin, pad] of remapped) if (!own.has(pad)) pins.set(pin, [...(pins.get(pin) ?? []), `${pad}r`]);

  const key = JSON.stringify([attr(mcu, 'Package'), [...pins]]);
  const pkg = die.packages.get(key) ?? { name: attr(mcu, 'Package'), parts: [], pins };
  pkg.parts.push(...parts);
  die.packages.set(key, pkg);
}

/** What selects a function on a pad: an alternate function number, or on an F1 the positions its peripheral can have. */
function selectors(gpio: Iterable<string>): Map<string, string> {
  const how = new Map<string, string>();
  for (const version of gpio) {
    const modes = readFileSync(join(dir, 'IP', `GPIO-${version}_Modes.xml`), 'utf8');
    for (const [, tag, body] of modes.matchAll(/<GPIO_Pin ([^>]*)>(.*?)<\/GPIO_Pin>/gs)) {
      const pad = padOf(attr(` ${tag}`, 'Name'));
      for (const [, signal, inner] of body.matchAll(/<PinSignal Name="([^"]*)">(.*?)<\/PinSignal>/gs)) {
        const key = `${pad} ${signal.replaceAll(' ', '')}`;
        const af = /<PossibleValue>GPIO_AF(\d+)_/.exec(inner)?.[1];
        if (af) how.set(key, af);
        // __HAL_AFIO_REMAP_TIM2_PARTIAL_2: "partial2". (I2S3 moves by SPI3's.) ENABLE is the only other position, or the full one.
        const positions = [...inner.matchAll(/<RemapBlock Name="([^"]*?)_REMAP\d+"([^>]*?)(?:\/>|>(.*?)<\/RemapBlock>)/gs)].map(
          ([, block, flags, set]) => {
            const macro = /__HAL_AFIO_REMAP_(\w+)/.exec(set ?? '')?.[1];
            if (!macro && !flags.includes('DefaultRemap="true"')) throw new Error(`${version} ${key}: what sets ${block}?`);
            const position = macro ? macro.replace(/^[A-Z\d]+_/, '').replace('_', '').toLowerCase() : 'none';
            return `${block}=${position === 'enable' ? 'full' : position}`;
          },
        );
        if (positions.length) how.set(key, [...new Set(positions)].join('|'));
      }
    }
  }
  return how;
}

const HEAD = `// Made by chips/scripts/stm32-table.ts from ST's STM32_open_pin_data at ${commit}:
// https://github.com/STMicroelectronics/STM32_open_pin_data
//
// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2020-2026 STMicroelectronics. All rights reserved. The license is in chips/licenses/STM32_open_pin_data.txt.
`;

mkdirSync(out, { recursive: true });
const index: string[] = [];
const madeFrom = new Map<string, string[]>();
for (const [name, die] of dies) for (const line of die.lines.keys()) madeFrom.set(line, [...(madeFrom.get(line) ?? []), name]);

for (const [name, die] of [...dies].sort(([a], [b]) => order(a, b))) {
  const how = selectors(die.gpio);
  const union = new Map<string, Set<string>>();
  for (const line of die.lines.values())
    for (const [pad, fns] of line) union.set(pad, new Set([...(union.get(pad) ?? []), ...fns]));
  const peripheral = (fn: string) => fn.split('_', 1)[0];

  const lacks = [...die.lines].sort(([a], [b]) => order(a, b)).map(([line, pads]) => {
    const has = new Set([...pads.values()].flatMap(fns => [...fns].map(peripheral)));
    const none = new Set<string>();
    for (const [pad, fns] of pads)
      for (const fn of union.get(pad)!) if (!fns.has(fn)) none.add(has.has(peripheral(fn)) ? `${pad}:${fn}` : peripheral(fn));
    return `  ${line}: '${[...none].sort(order).join(' ')}',`;
  });
  const pads = [...union].sort(([a], [b]) => order(a, b)).map(([pad, fns]) => {
    const list = [...fns].sort(order).map(fn => {
      // The two lists don't always name a signal the same: UCPD1_FRSTX1 and UCPD1_FRSTX.
      const set = how.get(`${pad} ${fn}`) ?? how.get(`${pad.replace('_C', '')} ${fn}`) ?? how.get(`${pad} ${fn.replace(/(_FRSTX)\d$/, '$1')}`);
      return set === undefined ? fn : `${fn}:${set}`;
    });
    return [pad, ...list].join(' ');
  });
  const packages = [...die.packages.values()].map(p => {
    const pins = [...p.pins].map(([pin, at]) => `${pin}:${at.join('+').replace('NRST', [...die.reset][0])}`).join(' ');
    return `  { name: '${p.name}', parts: '${p.parts.join(' ')}', pins: '${pins}' },`;
  });

  const file = `${name.toLowerCase()}.ts`;
  writeFileSync(
    new URL(file, out),
    `${HEAD}
import type { Die } from '../stm32.ts';

export const die: Die = {
  name: '${name}',
  family: '${die.family}',
  boot: '${[...die.boot].join(' ')}',
  reset: '${[...die.reset].join(' ')}',
  pads: \`
${pads.join('\n')}
\`,
  lacks: {
${lacks.map(l => `  ${l}`).join('\n')}
  },
  packages: [
${packages.map(p => `  ${p}`).join('\n')}
  ],
};
`,
  );

  // A line made from one die goes by its name. Where the size decides which die it is, the parts are listed.
  const parts = [...die.packages.values()].flatMap(p => p.parts);
  for (const line of [...die.lines.keys()].sort(order)) {
    const all = madeFrom.get(line)!.length > 1 ? parts.filter(p => lineOf(p) === line).sort(order) : [`${line}*`];
    index.push(`  ['${line}', '${all.join(' ')}', () => import('./${file}')],`);
  }
}

writeFileSync(
  new URL('index.ts', out),
  `${HEAD}
import type { Die } from '../stm32.ts';

/** Each product line on each die: its name, its part numbers, and the die's table. */
export const lines: [line: string, parts: string, load: () => Promise<{ die: Die }>][] = [
${index.sort(order).join('\n')}
];
`,
);
console.log(`${dies.size} dies, ${index.length} lines`);
