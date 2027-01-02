// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The SAM D, E5x, C, and L chips: their tables against the datasheets', both ways, and the rules between pins.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Chip } from '../format.ts';
import { chipOf, entries, load } from '../modules/index.ts';
import { choices, type Use } from '../options.ts';
import { solve } from '../solve.ts';
import { read, same } from './tables.ts';

const use = (name: string, kind: string, signals: string): Use => ({
  name,
  kind,
  // "TX@42": it has to be on pin 42.
  signals: signals.split(' ').map(s => ({ signal: s.split('@')[0], ...(s.includes('@') && { at: [s.split('@')[1]], locked: true }) })),
});
/** The plan as { "a.TX": "42 SERCOM0_TX, PMUX C, TXPO 0" }, or the signals that clash. */
const plan = async (part: string, ...uses: Use[]) => {
  const { chip, pkg } = (await chipOf(part))!;
  const s = solve(choices(chip, pkg, { uses }));
  if (!s.ok) return 'clash' in s ? s.clash : s;
  return Object.fromEntries(s.picks.map(p => [p.id, [`${p.option.pins} ${p.option.function}`, p.option.set].filter(Boolean).join(', ')]));
};

/** A chip's functions as the multiplexing tables have them ("PA08 C=SERCOM0PAD0"), and the sets of pins ("SERCOM0PAD0 1=PA08"). */
function tableOf(chip: Chip) {
  const mux: string[] = [];
  const sets: string[] = [];
  for (const [pad, { functions }] of Object.entries(chip.pads)) {
    mux.push(pad);
    for (const { name, set, takes = {}, ways = [{ set, takes }] } of functions) {
      if (/^(TCC\d_[HL]S|SWD_)/.test(name)) continue;
      for (const way of ways) {
        const letter = /^PMUX (\w)/.exec(way.set ?? '')?.[1];
        if (!letter) continue;
        const all = Object.entries({ ...takes, ...way.takes });
        const sercom = all.map(([thing]) => /^(SERCOM\d) (PAD\d)$/.exec(thing)).find(Boolean) ?? /^(SERCOM\d)_(SDA|SCL)$/.exec(name);
        const signal = sercom ? `${sercom[1]}${sercom[2].replace('SDA', 'PAD0').replace('SCL', 'PAD1')}` : name.replaceAll('_', '');
        mux.push(`${pad} ${letter}=${signal.replace('EICNMI', 'NMI').replace('RSTC', '')}`);
        for (const [thing, value] of all) if (thing.endsWith('(IOSET)') && !name.startsWith('USB')) sets.push(`${signal} ${value}=${pad}`);
      }
    }
  }
  return { mux, sets };
}

/** What only we have, and what only the datasheets have: a mistake in theirs, or in another of their tables. */
const ONLY_OURS: [line: RegExp, entry: RegExp][] = [
  // The header files have the D1x's comparator outputs at G; this table puts them with the analog functions, at B.
  [/^SAMD1[01]/, / G=ACCMP/],
  // I/O pins, by the count of them and by the header files; the table has only their ADC inputs.
  [/^SAMD21.*L/, /^PB0[01] [ADE]=/],
  [/^SAM(L2|D5|E5)/, / [HRS]=(SUP|RTC)/],
  [/^SAM(D5|E5)/, / H=TPIU/],
  [/^SAML1/, /=PTC(DRV|ECI)/],
];
const ONLY_THEIRS: [line: RegExp, entry: RegExp][] = [
  [/^SAMD1[01]/, / B=ACCMP/],
  // (one table for the D21 and the DA1, and for the D5x and the E5x)
  [/^SAMDA1/, /=TCC3/],
  [/^SAM(D51|E51)/, /=GMAC/],
  [/^SAM(D51|E53)/, /=CAN/],
  [/^SAM(D5|E5)/, / H=TRACE/],
  // (only the 64-pin ones: the larger have it on PC20)
  [/^SAME5\d[NP]/, /^PA16 L=GMACGRXDV/],
  // The C20 has one ADC and no DAC: its tables are copies of the C21's.
  [/^SAMC20/, /=(ADC1|SDADC|DAC)/],
];
const named = (list: typeof ONLY_OURS, line: string, entry: string) => list.some(([l, e]) => l.test(line) && e.test(entry));

const TABLES: [table: string, file: string, line: RegExp][] = [
  ...['SAMD09', 'SAMD10', 'SAMD11', 'SAMD20', 'SAML21', 'SAML22'].map((t): [string, string, RegExp] => [t, t.toLowerCase(), RegExp(`^${t}[A-Z]$`)]),
  ['SAMD21', 'samd21', /^SAMD(21[EGJ]|21[EGJ]17D|A1[EGJ]\w*)$/],
  ['SAMD21L', 'samd21', /^SAMD21[EG]17L$/],
  ['SAMD51', 'samd51', /^SAM(D51|E5\d)[GJNP]/],
  ['SAMC20', 'samc21', /^SAMC20[EGJ]$/],
  ['SAMC20N', 'samc21', /^SAMC20N$/],
  ['SAMC21', 'samc21', /^SAMC21[EGJ]$/],
  ['SAMC21N', 'samc21', /^SAMC21N$/],
  ['SAML11', 'saml11', /^SAML1[01][DE]$/],
];

test('SAM: the functions are as the datasheets have them', async () => {
  const chips = await Promise.all(entries.filter(e => e.name.includes('SAM')).map(load));
  for (const [table, file, line] of TABLES) {
    const of = chips.filter(c => line.test(c.name));
    assert.ok(of.length, table);
    const all = new Map<string, string[]>();
    for (const [, , pad, ...cells] of read(file).filter(r => r[0] === 'MUX' && r[1] === table))
      all.set(pad, [...(all.get(pad) ?? []), ...cells.filter(c => !/SW(DIO|CLK|O)-?$/.test(c))]);
    for (const c of of) {
      // A table is for all of a family: the smaller ones lack some of its peripherals.
      const has = new Set(Object.values(c.pads).flatMap(p => p.functions.map(f => f.name.split('_')[0])));
      const lacks = (x: string) => {
        const unit = /=((SERCOM|TCC?|SDHC|AC)\d|I2S|PTC|USB)/.exec(x)?.[1];
        return unit && !has.has(unit);
      };
      const ours = tableOf(c).mux.filter(x => !named(ONLY_OURS, c.name, x));
      const theirs = [...all].filter(([pad]) => c.pads[pad]).flatMap(([pad, cells]) => [pad, ...cells.map(x => `${pad} ${x}`)]);
      same(c.name, ours, theirs.filter(x => !lacks(x) && !named(ONLY_THEIRS, c.name, x)));
    }
  }
});

test('SAM: the pins are as the datasheets have them', async () => {
  let count = 0;
  for (const file of new Set(TABLES.map(t => t[1]))) {
    const rows = read(file).filter(r => r[0] === 'PIN');
    for (const part of new Set(rows.map(r => r[1]))) {
      const { pkg } = (await chipOf(part))!;
      same(part, Object.entries(pkg.pins).map(([pin, pad]) => `${pad} ${pin}`), rows.filter(r => r[1] === part).map(r => `${r[2]} ${r[3]}`));
      count++;
    }
  }
  assert.equal(count, 45);
});

test('SAM E54: the sets of pins that go together', async () => {
  const { chip } = (await chipOf('ATSAME54P20A-AU'))!;
  const rows = read('samd51').filter(r => r[0] === 'SET');
  same('sets', tableOf(chip).sets, rows.flatMap(([, unit, signal, ...pads]) => pads.map(p => `${unit}${signal.replace(/[[\]]/g, '')} ${p}`)));
});

test('SAMD21: what the pads of a SERCOM can be', async () => {
  // (the SPI of an Arduino Zero)
  assert.deepEqual(await plan('ATSAMD21G18A-AU', use('a', 'SPI', 'SCK@20 MOSI@19 MISO@22')), {
    'a.SCK': '20 SERCOM4_SCK, PMUX D, DOPO 1',
    'a.MOSI': '19 SERCOM4_MOSI, PMUX D, DOPO 1',
    'a.MISO': '22 SERCOM4_MISO, PMUX D, DIPO 1',
  });
  // The clock is never on pad 2, and TX never on pad 1.
  assert.deepEqual(await plan('ATSAMD21G18A-AU', use('a', 'SPI', 'SCK@19 MOSI@20 MISO@22')), ['a.SCK']);
  assert.deepEqual(await plan('ATSAMD21G18A-AU', use('a', 'UART', 'TX@14 RX@13')), ['a.TX']);
  // I2C is on pads 0 and 1, and only on some pins: PA10 is pad 2.
  assert.deepEqual(await plan('ATSAMD21G18A-AU', use('a', 'I2C', 'SDA@31 SCL@32')), {
    'a.SDA': '31 SERCOM3_SDA, PMUX C',
    'a.SCL': '32 SERCOM3_SCL, PMUX C',
  });
  assert.deepEqual(await plan('ATSAMD21G18A-AU', use('a', 'I2C', 'SDA@15 SCL')), ['a.SDA']);
});

test('SAM D5x: the pins of a peripheral are of one set', async () => {
  const spi = await plan('ATSAMD51J19A-AU', use('a', 'SPI', 'SCK@18 MOSI@17 MISO@19'));
  assert.deepEqual(spi, {
    'a.SCK': '18 SERCOM0_SCK, PMUX C, DOPO 0',
    'a.MOSI': '17 SERCOM0_MOSI, PMUX C, DOPO 0',
    'a.MISO': '19 SERCOM0_MISO, PMUX C, DIPO 2',
  });
  // PA05 is pad 1 of SERCOM0 too, but of set 3.
  assert.deepEqual(await plan('ATSAMD51J19A-AU', use('a', 'SPI', 'SCK@14 MOSI@17 MISO@19')), ['a.SCK', 'a.MISO']);
});

test('SAM: a motor has the pairs of one TCC, with dead time', async () => {
  const motor = (await plan('ATSAMD21G18A-AU', use('m', 'Motor PWM', 'UH UL VH VL WH WL'))) as Record<string, string>;
  const on = (signal: string) => motor[`m.${signal}`].replace(/^\d+ |, PMUX \w/g, '');
  assert.deepEqual(['UL', 'UH', 'VL', 'VH'].map(on), ['TCC0_LS0, WO0 with dead time', 'TCC0_HS0, WO4 with dead time', 'TCC0_LS1, WO1 with dead time', 'TCC0_HS1, WO5 with dead time']);
});

test('SAM: the pins of the start', async () => {
  const { chip } = (await chipOf('ATSAMD21G18A-AU'))!;
  assert.equal(chip.pads.PA30.startup?.needs, 'high');
  // The small ones have their reset on an I/O pin, and the D5x pulls its USB pins down.
  assert.equal((await chipOf('ATSAMD11C14A-SSU'))!.chip.pads.PA28.startup?.needs, 'high');
  assert.equal((await chipOf('ATSAMD51J19A-AU'))!.chip.pads.PA24.startup?.idle, 'pulled down');
});
