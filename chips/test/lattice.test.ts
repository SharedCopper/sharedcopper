// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Lattice's FPGAs: our tables, which are from open ones, against Lattice's pinout files, both ways, and the rules
// between pins.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Chip, packageOf } from '../format.ts';
import { entries, load } from '../modules/index.ts';
import { choices, settingOf, type Use, volts } from '../options.ts';
import { apply, type Draft, forRouter, offers, subjectOf, work } from '../plan.ts';
import { solve } from '../solve.ts';
import { plan, read, same, use } from './tables.ts';

const FPGAS = entries.filter(e => e.name.endsWith('FPGAs'));
/** Every line of a family: one with a PLL and one without can have the same pads. */
const chips = await Promise.all(FPGAS.map(load));
const of = (part: string) => {
  for (const chip of chips) {
    const pkg = packageOf(chip, part);
    if (pkg) return { chip, pkg };
  }
  throw new Error(`no ${part}`);
};

/** The file counts the WLCSP-16's three pads at the top on their own, and each is several of the die's. */
const SWG16: Record<string, string> = { IOT_0: 'IOT_85', IOT_1: 'IOT_94', IOT_2: 'IOT_75' };
const nameIn = (part: string, pad: string) => (/^ICE40LP(640|1K-SWG16)/.test(part) && SWG16[pad]) || pad;

/** The special functions of a pad that Lattice's files name. */
function specials(chip: Chip, pad: string): string[] {
  const names = chip.pads[pad].functions.map(f => f.name);
  return [...new Set(names.flatMap(n => /^(G(?:BIN)?\d)_IN$|^(SPI_\w+|PCLKT\d_\d|GR_PCLK\d_\d|VREF1_\d|[UL][LR]C_GPLL\dT_IN)$/.exec(n)?.slice(1) ?? []).filter(Boolean))];
}

test('FPGAs: every pin of every package is as Lattice has it', () => {
  const wrong: string[] = [];
  const seen = new Set<string>();
  for (const [, parts, ...pins] of ['ice40', 'ecp5'].flatMap(read).filter(r => r[0] === 'PIN'))
    for (const part of parts.split(',')) {
      const row = pins.map(x => x.replace(/^[^:]+/, pad => nameIn(part, pad)));
      const { chip, pkg } = of(part);
      seen.add(`${chip.name} ${pkg.name}`);
      const ours = Object.entries(pkg.pins).flatMap(([pin, on]) => on.split(' ').filter(p => p !== 'CDONE').map(pad => `${pad}:${pin}`));
      // IceStorm and the data sheet have 167 I/Os here. The file names eleven more.
      const more = part === 'ICE40LP4K-CM225' ? / (C2|B1|G3|G1|K3|L1|L14|M14|J13|K14|A10)$/ : /^$/;
      wrong.push(...ours.filter(x => !row.includes(x)).map(x => `${part}: only ours, ${x}`));
      wrong.push(...row.filter(x => !ours.includes(x) && !more.test(x.replace(':', ' '))).map(x => `${part}: only theirs, ${x}`));
    }
  same('pins', wrong, []);
  same('packages', chips.flatMap(c => c.packages.map(p => `${c.name} ${p.name}`)), seen);
});

test('FPGAs: each pad has the bank, the pair, and the special functions Lattice gives it', () => {
  const wrong: string[] = [];
  const rows = ['ice40', 'ecp5'].flatMap(read).filter(r => r[0] === 'PAD');
  let pads = 0;
  for (const chip of chips) {
    const part = chip.name.split(' ')[0];
    // (A pad that is CDONE too in some package is there twice.)
    const theirs = new Map<string, string[]>();
    for (const [, parts, name, ...is] of rows)
      if (parts.split(',').includes(part)) theirs.set(nameIn(part, name), [...(theirs.get(nameIn(part, name)) ?? []), ...is]);
    for (const [pad, { bank, functions }] of Object.entries(chip.pads)) {
      if (!bank || !/^(IO|P|RGB|IRLED|BARCODE)/.test(pad)) continue;
      const is = theirs.get(pad);
      if (!is) {
        wrong.push(`${chip.name}: only ours, ${pad}`);
        continue;
      }
      pads++;
      if (`bank ${is[0].slice(5)}` !== bank) wrong.push(`${chip.name}: ${pad} ${bank}, ${is[0]}`);
      const other = is.find(w => w.startsWith('with:'))?.slice(5);
      const pair = functions.map(f => /^(IO[BT]\d+)_IN([PN])$/.exec(f.name)).find(Boolean);
      // A comparator has two inputs with pads of their own, next to each other. (Of two SPI pins it is none.)
      if (pair && pair[1].replace(/(\d)/, '_$1') !== [pad, other!].sort((a, b) => Number(a.match(/\d+/)) - Number(b.match(/\d+/)))[0].slice(0, -1))
        wrong.push(`${chip.name}: ${pad} ${pair[0]}, ${other}`);
      const dqs = is.find(w => w.startsWith('dqs:'))?.slice(4);
      if (part.startsWith('LFE') && dqs) {
        const [, edge, strobe = '', n] = /^([LR])DQ(SN?)?(\d+)$/.exec(dqs)!;
        if (!functions.some(f => f.name === `${edge}DQ${n}_DQ${strobe}`)) wrong.push(`${chip.name}: ${pad} no ${dqs}`);
      }
      const named = is.filter(w => /^(G(BIN)?\d|SPI_\w+|PCLKT\w+|GR_PCLK\w+|VREF1_\d|[UL][LR]C_GPLL\dT_IN)$/.test(w));
      const ours = specials(chip, pad);
      for (const w of [...new Set([...named, ...ours])]) if (!named.includes(w) || !ours.includes(w)) wrong.push(`${chip.name}: ${pad} ${named.includes(w) ? 'only theirs' : 'only ours'}, ${w}`);
    }
  }
  same('pads', wrong, []);
  assert.ok(pads > 2000, `${pads} pads`);
});

/** A use whose pins have this voltage. */
const at = (voltage: string, u: Use): Use => ({ ...u, setting: voltage });
const clash = async (part: string, ...uses: Use[]) => assert.ok(Array.isArray(await plan(part, ...uses)), JSON.stringify(uses));

test('FPGAs: a bank has one voltage', async () => {
  for (const [text, is] of [['3V3', '3.3 V'], ['3.3', '3.3 V'], ['3.30V', '3.3 V'], ['1,8 V', '1.8 V'], ['2.5v', '2.5 V'], ['VCC', 'VCC']]) assert.equal(volts(text), is);
  const hx = 'ICE40HX1K-TQ144';
  // Pins 1 and 2 are in bank 3, and 37 in bank 2.
  const three = [at('3.3 V', use('a', 'GPIO', 'OUT@1')), at('3V3', use('b', 'GPIO', 'OUT@2')), at('1.8 V', use('c', 'GPIO', 'OUT@37'))];
  assert.deepEqual(await plan(hx, ...three), { 'a.OUT': '1 GPIO', 'b.OUT': '2 GPIO', 'c.OUT': '37 GPIO' });
  await clash(hx, at('3.3 V', use('a', 'GPIO', 'OUT@1')), at('1.8 V', use('b', 'GPIO', 'OUT@2')));
  // One that doesn't say goes with any.
  assert.deepEqual(await plan(hx, at('3.3 V', use('a', 'GPIO', 'OUT@1')), use('b', 'GPIO', 'OUT@2')), { 'a.OUT': '1 GPIO', 'b.OUT': '2 GPIO' });
  // LVDS is 2.5 V, and only bank 3 has it.
  await clash(hx, at('3.3 V', use('a', 'GPIO', 'OUT@1')), use('v', 'LVDS input', 'P N'));
  const lvds = await plan(hx, at('2.5 V', use('a', 'GPIO', 'OUT@1')), use('v', 'LVDS input', 'P@4 N@3'));
  assert.deepEqual(lvds, { 'a.OUT': '1 GPIO', 'v.P': '4 IOL2_RXP', 'v.N': '3 IOL2_RXN' });
  // In this package banks 2 and 3 and the flash's have one supply pin.
  await clash('ICE40LP1K-SWG16', at('3.3 V', use('a', 'GPIO', 'OUT@B2')), at('1.8 V', use('f', 'Flash', 'CLK CS D0 D1')));

  const { chip, pkg } = of(hx);
  const [choice] = choices(chip, pkg, { uses: [use('a', 'GPIO', 'OUT')] });
  assert.equal(settingOf(chip, pkg, choice.options), 'voltage');
});

test('FPGAs: pairs', async () => {
  // Both halves are on one pair, each on its own pad. On the left of an iCE40 B is the positive one.
  await clash('ICE40HX1K-TQ144', use('v', 'LVDS input', 'P@3 N@4'));
  await clash('ICE40HX1K-TQ144', use('v', 'LVDS input', 'P@4 N@1'));
  // An ECP5's pads A and B at the sides drive LVDS, and C and D, the top, and the bottom only with resistors.
  const part = 'LFE5U-25F-6BG381C';
  const { chip, pkg } = of(part);
  const out = (pad: string) => chip.pads[pad].functions.find(f => /_TX[PN]$/.test(f.name))!;
  assert.equal(out('PL26A').avoid, undefined);
  assert.match(out('PL26C').avoid!, /resistors/);
  assert.match(out('PT4A').avoid!, /resistors/);
  assert.ok(!chip.pads.PT4A.functions.some(f => /_RX/.test(f.name)));
  const pair = (await plan(part, use('a', 'LVDS output', 'P N'))) as Record<string, string>;
  assert.match(['a.P', 'a.N'].map(id => pkg.pins[pair[id].split(' ')[0]]).join(' '), /^P([LR]\d+)A P\1B$/);
});

test("iCE40: a PLL's clock comes out where a pin's input was", async () => {
  const { chip, pkg } = of('ICE40UP5K-SG48I');
  const with35 = (signal: string, features: string[]) => solve(choices(chip, pkg, { uses: [use('a', 'GPIO', `${signal}@35`)], features })).ok;
  assert.equal(pkg.pins['35'], 'IOT_46B');
  assert.ok(with35('IN', []));
  assert.ok(!with35('IN', ['PLL']));
  assert.ok(with35('OUT', ['PLL']));
  assert.ok(solve(choices(chip, pkg, { uses: [use('a', 'PLL clock', 'IN')], features: ['PLL'] })).ok);
  // The QFN-84 has no supply pin for it.
  assert.equal(of('ICE40LP1K-QN84').chip.features, undefined);
  assert.deepEqual(Object.keys(of('ICE40HX8K-CT256').chip.features!), ['PLL 0', 'PLL 0 with both outputs', 'PLL 1', 'PLL 1 with both outputs']);
});

test('ECP5: a byte of DDR3 is one DQS group, and its bank has the reference', async () => {
  const part = 'LFE5U-25F-6BG381C';
  const { chip, pkg } = of(part);
  const byte = (await plan(part, use('a', 'DDR3 byte', 'DQS_P DQS_N DQ0 DQ1 DQ2 DQ3 DQ4 DQ5 DQ6 DQ7 DM'))) as Record<string, string>;
  const on = Object.entries(byte).map(([id, x]) => [id.slice(2), ...x.split(' ')]);
  assert.equal(new Set(on.map(([, , fn]) => fn.split('_')[0])).size, 1);
  const { bank } = chip.pads[pkg.pins[on[0][1]]];
  const [reference] = Object.entries(pkg.pins).find(([, pad]) => chip.pads[pad].bank === bank && chip.pads[pad].functions.some(f => f.name.startsWith('VREF1')))!;
  const there = use('a', 'DDR3 byte', on.map(([signal, pin]) => `${signal}@${pin}`).join(' '));
  assert.ok(!Array.isArray(await plan(part, there, use('v', 'DDR3 reference', `VREF@${reference}`))));
  await clash(part, there, use('led', 'GPIO', `OUT@${reference}`));
});

test('FPGAs: the flash they load from', async () => {
  const flash = await plan('ICE40UP5K-SG48I', use('f', 'Flash', 'CLK CS D0 D1'));
  assert.deepEqual(flash, { 'f.CLK': '15 SPI_SCK', 'f.CS': '16 SPI_SS', 'f.D0': '14 SPI_SO', 'f.D1': '17 SPI_SI' });
  // An ECP5's flash clock has a pin of its own, and the design gets to it through a primitive.
  assert.deepEqual(await plan('LFE5U-25F-6BG256C', use('f', 'Flash', 'CLK')), { 'f.CLK': 'N9 MSPI_MCLK, USRMCLK' });
  // Held low as it starts, the select pin makes an iCE40 wait for someone else to load it.
  assert.match(of('ICE40UP5K-SG48I').chip.pads.IOB_35B.startup!.low!, /waits/);
  // CDONE shares an I/O's pin in the small packages.
  const { chip, pkg } = of('ICE40UP5K-UWG30');
  assert.equal(pkg.pins.D3, 'IOB_12A CDONE');
  assert.equal(chip.pads.CDONE.startup!.idle, 'driven');
});

test('a symbol with several units: nets stay on theirs, and a unit that is not placed has no pins', () => {
  const is = of('ICE40UP5K-SG48I');
  // KiCad's symbol has a unit for each bank.
  const symbol = (nets: Record<string, string>, units = [0, 1, 2]) =>
    Object.entries(is.pkg.pins)
      .map(([number, pad]) => ({ number, alt: '', alternates: [], net: nets[number] ?? '', unit: Number(is.chip.pads[pad].bank!.slice(5)) }))
      .filter(p => units.includes(p.unit));
  const one = (signal: object): Draft => ({ uses: [{ name: 'a', kind: 'GPIO', signals: [{ signal: 'OUT', at: ['2'], function: 'GPIO', moves: true, ...signal }] }], chip: [] });
  const bank = (pin: string) => is.chip.pads[is.pkg.pins[pin]].bank;

  const s = subjectOf(is, symbol({ 2: 'LED' }));
  assert.equal(s.pkg, is.pkg);
  const draft = one({});
  const all = offers(s, draft, work(s, draft), 'a.OUT');
  assert.ok(all.length > 5 && all.every(o => bank(o.pins[0]) === 'bank 2'), JSON.stringify(all.map(o => o.pins)));
  const may = forRouter(s, draft, []);
  assert.ok(may && 'pins' in may && may.pins.every(p => bank(p) === 'bank 2'));
  // Nothing is on the pin: the signal can go anywhere, and no net moves.
  const bare = subjectOf(is, symbol({}));
  const moved = one({ to: { pins: ['36'], function: 'GPIO' } });
  const live = work(bare, moved);
  assert.deepEqual(live.reasons, []);
  assert.deepEqual(apply(bare, moved, live, draft).moves, []);
  // A voltage only another unit has
  const two: Draft = { uses: [{ ...draft.uses[0], setting: '1.8 V' }, { name: 'b', kind: 'GPIO', setting: '3.3 V', signals: [{ signal: 'OUT', at: ['4'], function: 'GPIO' }] }], chip: [] };
  assert.match(work(subjectOf(is, symbol({ 2: 'LED', 4: 'EN' })), two).reasons.join(' '), /can't move to another unit of the symbol: .*a\.OUT/);

  const part = subjectOf(is, symbol({}, [2]));
  assert.ok(part.missing! > 20);
  const nine: Draft = { uses: [{ name: 'bus', kind: 'Parallel LCD', signals: Object.keys(is.chip.kinds['Parallel LCD']).map(signal => ({ signal })) }], chip: [] };
  const no = work(part, nine);
  assert.match(no.reasons.join(' '), /units of the symbol aren't on the schematic/);
});
