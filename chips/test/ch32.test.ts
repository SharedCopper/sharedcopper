// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WCH's RISC-V chips: their tables against the datasheets', both ways, and the rules between pins.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Chip, instanceOf } from '../format.ts';
import { SOURCES } from '../modules/ch32.ts';
import { chipOf } from '../modules/index.ts';
import { plan, read, same, use } from './tables.ts';

/** A pad's functions as the datasheets have them: "TIM1_CH1_2" in its second position, "USART2_TX:AF2" by alternate function. */
function namesOf(chip: Chip, pad: string): string[] {
  return chip.pads[pad].functions.flatMap(({ name, set = '', takes, ways = [{ set, takes }] }) => {
    // (ADC2 has the pins of ADC1, and the datasheets name neither.)
    if (/^(GPIO|EXTI|ADC2|RTC)/.test(name)) return [];
    return ways.map(way => {
      const position = Object.entries({ ...takes, ...way.takes }).find(([k]) => k.endsWith(' remap'))?.[1] ?? '0';
      const af = /\bAF\d+/.exec(way.set ?? '')?.[0];
      return name + (position === '0' ? '' : `_${position}`) + (af ? `:${af}` : '');
    });
  });
}

/** What only we have, and what only the datasheets' tables have. The manuals' registers say which is right. */
const ONLY_OURS: [table: RegExp, entry: RegExp][] = [
  // Signals that stay on their pin in this position.
  [/^ch32v[12]03/, /^PB1[34] USART3_(CTS|RTS)_1$/],
  [/^ch32v103/, /^(PA[0-3]|PA(8|9|1[0-2])|PB[01]) TIM[123]_/],
  // The V103's table says _1 for every position; its manual has two or three.
  [/^ch32v103/, /^(PA15|PB(3|4|5|10|11)|PC[6-9]) TIM[23]_(ETR|CH\d)_[23]$/],
  // (its number forgotten)
  [/^ch32v307/, /^PD12 ETH_MII_RXD3_1$/],
];
const ONLY_THEIRS: [table: RegExp, entry: RegExp][] = [
  [/^ch32v103/, /^(PA15|PB(3|4|5|10|11)|PC[6-9]) TIM[23]_(ETR|CH\d)_1$/],
  [/^ch32v307/, /^PD12 ETH_MII_RXD3$/],
  // Where these go in later chips when Ethernet or USBHS is on, and the chip has neither or not this one.
  [/^ch32v307/, /^(PA8 I2S3_MCK|PA9 I2S3_SD|PA15 SPI3_MOSI|PB14 SDIO_D0|PB15 SDIO_D1|PD2 FSMC_NADV)$/],
  // The V303's USB is a device only.
  [/^ch32v307/, /^PA(9 USBFS_VBUS|10 USBFS_ID)$/],
  // A footnote: with 100 pins only.
  [/^ch32v205/, /^PD0 CAN1_RX:AF6$/],
  // A footnote: with 20 pins, and in a QSOP28.
  [/^ch32x035/, /^PC3 SYS_NRST$/],
];
const named = (list: typeof ONLY_OURS, table: string, entry: string) => list.some(([t, e]) => t.test(table) && e.test(entry));

test('CH32: the functions and the pins are as the datasheets have them', async () => {
  const wrong: string[] = [];
  let pins = 0;
  for (const [, table] of SOURCES) {
    const rows = read(table);
    const parts = await Promise.all(rows.filter(r => r[0] === 'PIN').map(async ([, part, ...row]) => ({ part, row, ...(await chipOf(part))! })));
    for (const { part, row, chip, pkg } of parts) {
      // Where a pin is the crystal's and PD0 or PD1 too, the tables have the crystal's name.
      const padOf = (name: string) => (chip.pads[name] ? name : name.replace('OSC_IN', 'PD0').replace('OSC_OUT', 'PD1'));
      const ours = Object.entries(pkg.pins).flatMap(([pin, on]) => on.split(' ').map(pad => `${pad}:${pin}`));
      const theirs = row.map(x => x.replace(/^[^:]*/, padOf));
      wrong.push(...ours.filter(x => !theirs.includes(x)).map(x => `${part}: only ours, ${x}`));
      wrong.push(...theirs.filter(x => !ours.includes(x)).map(x => `${part}: only theirs, ${x}`));
      pins++;

      const functions = (of: typeof parts) =>
        new Set(
          of.flatMap(({ part, row }) => {
            const has = new Set(row.map(x => x.split(':')[0]));
            return rows
              .filter(([kind, parts, pad]) => kind === 'MUX' && parts.split(',').includes(part) && has.has(pad))
              .flatMap(([, , pad, ...names]) => names.map(f => `${padOf(pad)} ${f}`));
          }),
        );
      const here = ours.map(x => x.split(':')[0]).flatMap(pad => namesOf(chip, pad).map(f => `${pad} ${f}`));
      // The table of a small part leaves out the positions that are no use there: any table with this chip will do.
      const any = functions(parts.filter(p => p.chip === chip));
      wrong.push(...here.filter(x => !any.has(x) && !named(ONLY_OURS, table, x)).map(x => `${chip.name}: only ours, ${x}`));
      // The tables are for several chips, and the smaller ones lack some of it.
      const has = new Set(Object.values(chip.pads).flatMap(p => p.functions.map(f => instanceOf(f.name))));
      const more = [...functions(parts.filter(p => p.part === part))].filter(x => !here.includes(x) && has.has(instanceOf(x.split(' ')[1])));
      wrong.push(...more.filter(x => !named(ONLY_THEIRS, table, x)).map(x => `${chip.name}: only theirs, ${x}`));
    }
  }
  same('CH32', wrong, []);
  assert.ok(pins > 50, `${pins} packages`);
});

test('CH32: a peripheral moves as a whole, or pin by pin', async () => {
  assert.deepEqual(await plan('CH32V003F4P6', use('a', 'UART', 'TX@3 RX@2')), {
    'a.TX': '3 USART1_TX, USART1 remap 2',
    'a.RX': '2 USART1_RX, USART1 remap 2',
  });
  // TX in its first position, and RX in its second.
  assert.deepEqual(await plan('CH32V003F4P6', use('a', 'UART', 'TX@2 RX@11')), ['a.TX', 'a.RX']);
  // The CH32V205 has alternate functions instead.
  assert.deepEqual(await plan('CH32V205VCT6', use('a', 'UART', 'TX@15 RX@16')), { 'a.TX': '15 USART6_TX, AF2', 'a.RX': '16 USART6_RX, AF2' });
});

test('CH32: two pins are the crystal or GPIOs', async () => {
  assert.deepEqual(await plan('CH32V203C8T6', use('a', 'GPIO', 'OUT@5 IO@6')), { 'a.OUT': '5 GPIO, PD0PD1_RM = 1', 'a.IO': '6 GPIO, PD0PD1_RM = 1' });
  assert.ok(Array.isArray(await plan('CH32V203C8T6', use('x', 'Crystal', 'IN'), use('a', 'GPIO', 'OUT@6'))));
});

test('CH32V307: Ethernet moves the SD card, and without it those pins are to avoid', async () => {
  const sd = use('s', 'SD card', 'CLK CMD D0 D1 D2 D3');
  const at = async (...uses: Parameters<typeof plan>[1][]) => {
    const s = (await plan('CH32V307VCT6', sd, ...uses)) as Record<string, string>;
    return [s['s.D0'], s['s.D1']];
  };
  assert.deepEqual(await at(), ['65 SDIO_D0', '66 SDIO_D1']);
  assert.deepEqual(await at(use('e', 'Ethernet', 'TXP TXN RXP RXN')), ['53 SDIO_D0, with the Ethernet MAC on', '54 SDIO_D1, with the Ethernet MAC on']);
});

test('CH32: how they start, and the reset pin', async () => {
  const of = async (part: string, pad: string) => {
    const { chip, pkg } = (await chipOf(part))!;
    return { pad: chip.pads[pad], config: chip.config, pin: Object.values(pkg.pins).find(p => p.split(' ').includes(pad)) };
  };
  // BOOT0 has a pin, or shares PB8's, or is PE12; and a CH32X035 looks at PC17.
  for (const [part, pad, pin] of [['CH32V203C8T6', 'BOOT0', 'BOOT0'], ['CH32V203G6U6', 'BOOT0', 'BOOT0 PB8'], ['CH32V407VET6', 'PE12', 'PE12'], ['CH32X035C8T6', 'PC17', 'PC10 PC17']]) {
    const boot = await of(part, pad);
    assert.equal(boot.pad.startup?.needs, 'low', part);
    assert.equal(boot.pin, pin, part);
  }
  // A reset pin until an option byte makes it a GPIO, and on a CH32V007 a GPIO until one makes it the reset pin.
  assert.equal((await of('CH32V003F4P6', 'PD7')).pad.config, 'Reset pin off');
  assert.deepEqual(await plan('CH32V003F4P6', use('a', 'GPIO', 'OUT@4')), ['a.OUT']);
  const reset = await of('CH32V007K8U6', 'PC5');
  assert.equal(reset.config, undefined);
  assert.equal(reset.pad.functions.find(f => f.name === 'SYS_NRST')?.set, 'User option RST_MODE = 10');
});
