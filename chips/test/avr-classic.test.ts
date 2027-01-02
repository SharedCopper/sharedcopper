// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The AVRs from before the PORTMUX: their tables against the datasheets', both ways, and the rules between pins.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Chip } from '../format.ts';
import { CHIPS } from '../modules/avr-classic.ts';
import { chipOf, entries, load } from '../modules/index.ts';
import { plan, read, same, use } from './tables.ts';

/** A chip's functions as the datasheets have them: "PA0 USI_DI*", * where a bit puts it in its second place. */
function tableOf(chip: Chip): string[] {
  const out: string[] = [];
  for (const [pad, { functions }] of Object.entries(chip.pads))
    for (const { name, set = '' } of functions) {
      if (/^GPIO/.test(name)) continue;
      const routed = /TOCPMSA\.(TOCC\d)/.exec(set)?.[1];
      out.push(routed ? `${pad} TOCC_${routed}` : `${pad} ${name}${/^(REMAP|GTCCR|USIPP|MCUCR)\.\w+ = 1/.test(set) ? '*' : ''}`);
    }
  return out;
}

/** What the tables in the datasheets have wrong, or not at all: their figures of the pins, or the registers, say so. */
const WRONG: Record<string, { ours?: string; theirs?: string }> = {
  atmega328pb: {
    ours: 'PD0 USART0_RXD, PB5 USART1_XCK, PB7 PCINT7, PD2 PCINT18',
    theirs: 'PD0 USART1_RXD, PB5 USART0_XCK',
  },
  atmega168pb: { ours: 'PB7 PCINT7, PC5 PCINT13', theirs: 'PC0 SPI1_MISO, PC1 SPI1_SCK' },
  atmega16u4: {
    ours: 'PB5 TC4_OC4B_N, PC6 TC4_OC4A_N, PD6 TC4_OC4D_N',
    theirs: 'PB5 TC4_OC4B, PC6 TC4_OC4A, PD6 TC4_OC4D',
  },
  atmega16u2: { ours: 'PC2 AC_AIN2, PD4 AC_AIN3, PD5 AC_AIN4, PD6 AC_AIN5, PD7 AC_AIN6' },
  at90usb1286: { ours: 'PE4 TC2_TOSC1', theirs: 'PE4 TC2_TOSC2' },
  atmega128: { ours: 'PG3 TC0_TOSC2, PG4 TC0_TOSC1', theirs: 'PG3 TC2_TOSC2, PG4 TC2_TOSC1' },
  attiny261a: {
    ours: 'PA0 USI_DI*, PA0 USI_SDA*, PA1 USI_DO*, PA2 USI_USCK*, PA2 USI_SCL*',
    theirs: 'PA0 USI_DI, PA0 USI_SDA, PA1 USI_DO, PA2 USI_USCK, PA2 USI_SCL',
  },
  attiny102: { ours: 'PB1 USART0_XCK' },
};
/** What the smaller chips of a datasheet don't have. */
const LACKS: [chip: string, entry: RegExp][] = [
  ['ATmega164/324/644', / TC3_/],
  ['ATtiny4/9', / ADC_/],
  ['ATtiny2313', / PCINT([89]|1\d)$/],
];

test('classic AVR: the functions are as the datasheets have them', async () => {
  const chips = await Promise.all(entries.filter(e => e.name.includes('classic AVRs')).map(load));
  assert.equal(chips.length, 34);
  const seen = new Set<Chip>();
  for (const [parts, { table }] of CHIPS) {
    const of = chips.filter(c => c.packages[0].parts.some(p => parts.test(p.split('-')[0].replace(/[LV]$/, ''))));
    assert.ok(of.length, table);
    // The registers have numbers that these tables leave out, or the other way around.
    const number = (fn: string) =>
      /^atmega(328p|168pb|169a)$/.test(table) ? fn.replace('USART_', 'USART0_').replace('TWI0_', 'TWI_') : fn;
    const rows = read(table);
    for (const c of of) {
      seen.add(c);
      const theirs = rows.filter(([pad]) => c.pads[pad]).flatMap(([pad, ...fns]) => fns.map(f => `${pad} ${number(f)}`));
      const pads = new Set(rows.map(r => r[0]));
      const ours = tableOf(c).filter(x => pads.has(x.split(' ')[0]));
      const lacks = LACKS.filter(([chip]) => chip === c.name);
      const list = (text = '') => text.split(', ').filter(x => x && c.pads[x.split(' ')[0]]);
      same(`${table} ${c.name}`, ours.filter(x => !theirs.includes(x)), list(WRONG[table]?.ours));
      const missing = theirs.filter(x => !ours.includes(x) && !lacks.some(([, e]) => e.test(x)));
      same(`${table} ${c.name}, theirs`, missing, list(WRONG[table]?.theirs));
      for (const [, entry] of lacks) assert.ok(!ours.some(x => entry.test(x)), c.name);
    }
  }
  same('the chips', [...seen].map(c => c.name), chips.map(c => c.name));
});

test('classic AVR: the pins are as the figures have them', async () => {
  const pad = async (part: string, pin: string) => (await chipOf(part))!.pkg.pins[pin];
  assert.equal(await pad('ATmega328P-AU', '1'), 'PD3');
  assert.equal(await pad('ATmega328P-PU', '28'), 'PC5');
  assert.equal(await pad('ATmega328P-MMH', '1'), 'PD3');
  assert.equal(await pad('ATmega32U4-AU', '33'), 'PE2');
  assert.equal(await pad('ATmega2560-16AU', '78'), 'PA0');
  assert.equal(await pad('ATmega2560-16CU', 'K5'), 'XTAL1');
  assert.equal(await pad('ATmega16U2-MU', '1'), 'XTAL1');
  assert.equal(await pad('ATtiny84A-PU', '13'), 'PA0');
  assert.equal(await pad('ATtiny84-20MU', '5'), 'PA0');
  assert.equal(await pad('ATtiny85V-10SU', '1'), 'PB5');
  assert.equal(await pad('ATtiny167-XU', '20'), 'PB0');
  assert.equal(await pad('ATtiny1634-SU', '14'), 'PC3');
});

test('classic AVR: both places of a peripheral, and a bit that chooses', async () => {
  assert.deepEqual(await plan('ATtiny861A-SU', use('a', 'I2C', 'SDA@20 SCL@18')), {
    'a.SDA': '20 USI_SDA, USIPP.USIPOS = 1',
    'a.SCL': '18 USI_SCL, USIPP.USIPOS = 1',
  });
  // (one signal by each setting of it)
  assert.ok(Array.isArray(await plan('ATtiny861A-SU', use('a', 'I2C', 'SDA@20 SCL@3'))));
  // An output of a timer is on one pad at a time, on an ATtiny841 where a register puts it.
  const pwm = (await plan('ATtiny841-SSU', use('a', 'PWM', 'OUT'), use('b', 'PWM', 'OUT'), use('c', 'PWM', 'OUT'))) as Record<string, string>;
  const outputs = Object.values(pwm).map(p => /OC\d[AB]$/.exec(p)![0]);
  assert.equal(new Set(outputs).size, 3, JSON.stringify(pwm));
});

test('classic AVR: a motor has pairs with dead time', async () => {
  const motor = use('m', 'Motor PWM', 'UH UL VH VL WH WL');
  assert.deepEqual(await plan('ATmega32U4-AU', motor), {
    'm.UH': '32 TC4_OC4A', 'm.UL': '31 TC4_OC4A_N, inverted, with dead time',
    'm.VH': '30 TC4_OC4B', 'm.VL': '29 TC4_OC4B_N, inverted, with dead time',
    'm.WH': '27 TC4_OC4D', 'm.WL': '26 TC4_OC4D_N, inverted, with dead time',
  });
  assert.ok(!('Motor PWM' in (await chipOf('ATtiny85-20PU'))!.chip.kinds));
});

test('classic AVR: the pins for reset, JTAG, and the bootloader', async () => {
  const chip = async (part: string) => (await chipOf(part))!.chip;
  assert.equal((await chip('ATmega328P-AU')).pads.PC6.config, 'Reset pin off');
  assert.equal((await chip('ATtiny85-20PU')).pads.PB5.config, 'Reset pin off');
  // An ATmega2560 has a pin for reset alone.
  assert.equal((await chip('ATmega2560-16AU')).config, undefined);
  assert.match((await chip('ATmega2560-16AU')).pads.PF4.avoid!, /JTAG/);
  assert.equal((await chip('ATmega32U4-AU')).pads.PE2.startup?.needs, 'high');
  assert.equal((await chip('ATmega16U2-AU')).pads.PD7.startup?.needs, 'high');
  // The reset pin of an ATmega169 is an input at most.
  assert.ok((await chip('ATmega169PA-AU')).pads.PG5.functions.some(f => f.name === 'GPIO_IN'));
  // A TWI that is a client only is to avoid, and an ATtiny1634 has a USI besides.
  assert.match((await plan('ATtiny1634-SU', use('a', 'I2C', 'SDA SCL')) as Record<string, string>)['a.SDA'], /USI_SDA/);
});
