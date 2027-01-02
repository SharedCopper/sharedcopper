// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The AVRs with a PORTMUX: their tables against the datasheets', both ways, and the rules between pins.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Chip } from '../format.ts';
import { SOURCES } from '../modules/avr.ts';
import { chipOf, entries, load } from '../modules/index.ts';
import { plan, read, same, use } from './tables.ts';

/** A chip's functions as the datasheets have them: "PA1 USART0_TXD*", * where PORTMUX has to be set for it. */
function tableOf(chip: Chip): string[] {
  const out: string[] = [];
  for (const [pad, { functions }] of Object.entries(chip.pads))
    for (const { name, set = '', ways = [{ set }] } of functions) {
      if (/^(GPIO|TCE0_[HL]S)/.test(name)) continue;
      // (Timer outputs on port A are their first position; those of a second TCA on port B.)
      const first = name.startsWith('TCA1') ? /= PORTB\b/ : /= (DEFAULT|PORTA)\b/;
      // The second port of a TWI has no mark, and nor has a second position on the same pins.
      const unmarked = name.endsWith('_DUAL') || (name.startsWith('TWI') && ways.some(w => first.test(w.set ?? '')));
      for (const { set: way = '' } of ways) out.push(`${pad} ${name}${way.includes('PORTMUX') && !first.test(way) && !unmarked ? '*' : ''}`);
    }
  return out;
}

/** What only we have, and what only the datasheets' tables have. Their registers, or their overviews, say which is right. */
const ONLY_OURS: [table: RegExp, entry: RegExp][] = [
  // Ports that are only for the second, client side of a TWI: only the newest tables have them on these pins.
  [/^(atmega|avr\d+d[ab])/, / TWI\d_S.._DUAL$/],
  [/^attiny/, / PTC_DS\d+$/],
  [/^avr\d+db/, /^PC6 TCB4_WO\*/],
  // (TCD0's first position and ALT4 have the same two pins)
  [/^avr\d+dd/, /^PA[45] TCD0_WO[AB]\*/],
  [/^attiny(8|16|32)27/, /^PB4 CCL_LUT0_OUT\*/],
];
const ONLY_THEIRS: [table: RegExp, entry: RegExp][] = [
  // PA0 is the reset pin only by a fuse.
  [/^attiny/, /^PA0 RESET$/],
  // (a mark forgotten)
  [/^attiny(8|16|32)27/, /^PB4 CCL_LUT0_OUT$/],
  // A footnote: with 14 pins only.
  [/^attiny4[01]6/, /^PA[67] SPI0_M(OSI|ISO)\*/],
  // A footnote: with 14 and 20 pins only.
  [/^avr64du/, /^PA[01] CLKCTRL_XTAL32K/],
  // LUT inputs have no second position.
  [/^avr32eb/, / CCL_LUT\d_IN\d\*/],
];
const named = (list: typeof ONLY_OURS, table: string, entry: string) => list.some(([t, e]) => t.test(table) && e.test(entry));
/** Package names without what the makers write one way here and another there. */
const kind = (pkg: string) => pkg.replace('UQFN', 'VQFN').replace('TSSOP', 'SSOP');

test('AVR: the functions and the pins are as the datasheets have them', async () => {
  const chips = await Promise.all(entries.filter(e => e.name.includes('newer AVRs')).map(load));
  let pins = 0;
  for (const [parts, table] of SOURCES) {
    const rows = read(table);
    const of = chips.filter(c => c.packages.some(p => p.parts.some(x => parts.test(x))));
    assert.ok(of.length, table);
    // These have the alternate positions in italics, and say "EVOUT" for all of them.
    const plain = (x: string) => (/^attiny160[467]/.test(table) ? x.replace(/\*$/, '').replace(/EVOUT\d/, 'EVOUT') : x);
    for (const c of of) {
      const packages = c.packages.flatMap(p => p.name.split('/').map(name => ({ name: kind(name), pins: p.pins })));
      const here = rows.filter(r => r[0] === 'MUX' && c.pads[r[2]] && r[1].split('/').some(p => packages.some(q => q.name === kind(p))));
      // A table is for several sizes: the smaller ones lack some of its timers and zero-cross detectors.
      const units = new Set(Object.values(c.pads).flatMap(p => p.functions.map(f => f.name.split('_')[0])));
      const lacks = (x: string) => /^(TCB|ZCD)/.test(x.split(' ')[1]) && !units.has(x.split(' ')[1].split('_')[0]);
      const theirs = here.flatMap(([, , pad, ...fns]) => fns.map(f => `${pad} ${f}`)).filter(x => !lacks(x));
      const ours = tableOf(c).map(plain);
      const only = (a: string[], b: string[], known: typeof ONLY_OURS) => a.filter(x => !b.includes(x) && !named(known, table, x));
      same(`${table} ${c.name}`, only(ours, theirs, ONLY_OURS), []);
      same(`${table} ${c.name}, theirs`, only(theirs, ours, ONLY_THEIRS), []);
      for (const p of packages) {
        const row = rows.find(r => r[0] === 'PIN' && kind(r[1]) === p.name);
        // (The ATtiny3216 came in a VQFN later than its datasheet.)
        if (!row && table === 'attiny3217' && p.name === 'VQFN20') continue;
        assert.ok(row, `${table}: no ${p.name}`);
        same(`${table} ${p.name}`, Object.entries(p.pins).map(([pin, pad]) => `${pad}:${pin}`), row.slice(2));
        pins++;
      }
    }
  }
  assert.ok(pins > 50, `${pins} packages`);
});

test('AVR: all pins of a peripheral are in one position', async () => {
  assert.deepEqual(await plan('ATmega4809-AFR', use('a', 'I2C', 'SDA@12 SCL@13')), {
    'a.SDA': '12 TWI0_SDA, PORTMUX TWI0 = ALT2',
    'a.SCL': '13 TWI0_SCL, PORTMUX TWI0 = ALT2',
  });
});

test('AVR EB: a motor has pairs with dead time', async () => {
  const motor = (await plan('AVR32EB28-I/SS', use('m', 'Motor PWM', 'UH UL VH VL WH WL'))) as Record<string, string>;
  for (const phase of 'UVW') {
    const unit = (side: string) => /TCE0_[HL]S(\d)/.exec(motor[`m.${phase}${side}`])?.[1];
    assert.ok(unit('H') && unit('H') === unit('L'), JSON.stringify(motor));
  }
});

test('AVR: the reset pin and UPDI', async () => {
  // PF6 is an input only, except on the megas.
  assert.deepEqual(await plan('AVR128DB48-I/PT', use('a', 'GPIO', 'OUT@40')), ['a.OUT']);
  assert.deepEqual(await plan('AVR128DB48-I/PT', use('a', 'GPIO', 'IN@40')), { 'a.IN': '40 GPIO_IN' });
  // UPDI has a pin of its own on a DB. On a DD and a tinyAVR only a fuse frees it.
  assert.equal((await chipOf('AVR64DD32-I/PT'))!.chip.pads.PF7.config, 'UPDI pin off');
  assert.equal((await chipOf('ATtiny1616-MNR'))!.chip.pads.PA0.config, 'UPDI pin off');
  assert.ok(Object.values((await chipOf('AVR128DB48-I/PT'))!.chip.pads).every(p => !p.config));
  assert.deepEqual(await plan('ATtiny412-SSN', use('a', 'GPIO', 'OUT@6')), ['a.OUT']);
});
