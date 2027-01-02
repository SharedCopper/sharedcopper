// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The field "SharedCopper Pins", and a plan from the schematic's pins to what applying it changes.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readField, writeField } from '../field.ts';
import { chipOf } from '../modules/index.ts';
import {
  apply,
  assign,
  type Draft,
  findOnSheet,
  follow,
  forRouter,
  freeSignal,
  fromAlternates,
  type Live,
  newUse,
  offers,
  readDraft,
  rebase,
  release,
  type Subject,
  work,
} from '../plan.ts';

/** A chip's symbol with these nets on it; KiCad's alternates as its STM32 symbols have them. */
async function subject(part: string, nets: Record<string, string> = {}, alts: Record<string, string> = {}): Promise<Subject> {
  const { chip, pkg } = (await chipOf(part))!;
  const pins = Object.entries(pkg.pins).map(([number, pad]) => ({
    number,
    net: nets[number] ?? '',
    alt: alts[number] ?? '',
    alternates: chip.name.startsWith('STM32')
      ? pad.split(' ').flatMap(p => chip.pads[p].functions.map(f => f.name)).filter(n => n !== 'GPIO' && !n.startsWith('EXTI'))
      : [],
  }));
  return { chip, pkg, pins };
}
const none: Draft = { uses: [], chip: [] };
const placed = (live: Live) => {
  assert.deepEqual(live.reasons, []);
  return Object.fromEntries([...live.picks].map(([id, o]) => [id, `${o.pins.join('+')} ${o.function}`]));
};

test('the field reads back as it was written, and says what it cannot read', () => {
  const text =
    'flash: SPI | SCK 13, MISO 14, MOSI 15 may move; motor: Motor PWM, 20 kHz | UH 30, UL 15 may move held low needs low; ' +
    'leds: PIO | IO 15+16+17 (PIO0SM0_IO) held by nothing; chip: Wi-Fi, BOOT0 pin off';
  const { errors, ...field } = readField(text);
  assert.deepEqual(errors, []);
  assert.equal(writeField(field), text);
  assert.deepEqual(field.uses[1], {
    name: 'motor',
    kind: 'Motor PWM',
    setting: '20 kHz',
    signals: [
      { signal: 'UH', at: ['30'] },
      { signal: 'UL', at: ['15'], moves: true, holds: 'low', needs: 'low' },
    ],
  });
  assert.deepEqual(field.chip, ['Wi-Fi', 'BOOT0 pin off']);
  assert.deepEqual(readField(''), { uses: [], chip: [], errors: [] });
  const bad = readField('flash; a: SPI; b: SPI | SCK, MISO 3 maybe; b: SPI | SCK 1; c: I2C | SDA 4');
  assert.equal(bad.errors.length, 5);
  assert.deepEqual(bad.uses.map(u => u.name), ['b', 'c']);
});

test('a new chip: uses get pins, and applying writes them down', async () => {
  const s = await subject('STM32G431CBU6');
  const flash = newUse(s.chip, none, 'SPI');
  assert.deepEqual(flash.signals.map(x => x.signal), ['SCK', 'MOSI', 'MISO']);
  let draft: Draft = { uses: [flash], chip: [] };
  const first = work(s, draft);
  // Another use leaves what was placed where it was.
  draft = { ...draft, uses: [...draft.uses, newUse(s.chip, draft, 'SPI')] };
  draft = { ...draft, uses: [...draft.uses, newUse(s.chip, draft, 'I2C')] };
  assert.deepEqual(draft.uses.map(u => u.name), ['spi', 'spi2', 'i2c']);
  const live = work(s, draft, first);
  for (const [id, at] of Object.entries(placed(first))) assert.equal(placed(live)[id], at);

  const a = apply(s, draft, live, none);
  assert.deepEqual(a.moves, []);
  assert.equal(Object.keys(a.alts).length, 8);
  assert.equal(a.changes.length, 8);
  // KiCad's alternates say the functions, so the field doesn't.
  assert.doesNotMatch(a.field, /\(/);

  // Back from the sheet, nothing is left to change.
  const again = await subject('STM32G431CBU6', {}, a.alts);
  const back = readDraft(again, a.field);
  assert.deepEqual(back.errors, []);
  const b = apply(again, back.draft, work(again, back.draft), back.draft);
  assert.deepEqual([b.moves, b.alts, b.changes, b.field], [[], {}, [], a.field]);

  // A use taken away gives its pins' functions back.
  const less = { ...back.draft, uses: back.draft.uses.slice(1) };
  const c = apply(again, less, work(again, less), back.draft);
  assert.deepEqual(Object.values(c.alts), ['', '', '']);
});

test('a symbol without alternates has its functions in the field', async () => {
  const s = await subject('RP2040');
  const draft = { uses: [newUse(s.chip, none, 'I2C')], chip: [] };
  const a = apply(s, draft, work(s, draft), none);
  assert.deepEqual(a.alts, {});
  assert.match(a.field, /^i2c: I2C \| SDA \d+ \(I2C\d_SDA\), SCL \d+ \(I2C\d_SCL\)$/);
  assert.deepEqual(readDraft(s, a.field).draft.uses[0].signals.map(x => x.function?.slice(4)), ['_SDA', '_SCL']);
  // A plain pin needs no word for it.
  const led = readDraft(s, 'led: GPIO | IO 37').draft;
  assert.deepEqual(apply(s, led, work(s, led), led).changes, []);
});

test('nets: found by name, stay where they are, and move only if they may', async () => {
  const nets = { 13: '/FLASH_SCK', 14: '/FLASH_MISO', 15: '/FLASH_MOSI', 41: '/LED', 8: 'Net-(U1-PA0)' };
  const s = await subject('STM32G431CBU6', nets);
  const flash = findOnSheet(s, none, { ...newUse(s.chip, none, 'SPI'), name: 'flash' });
  assert.deepEqual(flash.signals.map(x => [x.signal, x.at?.[0], x.function]), [
    ['SCK', '13', 'SPI1_SCK'],
    ['MOSI', '15', 'SPI1_MOSI'],
    ['MISO', '14', 'SPI1_MISO'],
  ]);
  const led = findOnSheet(s, none, { ...newUse(s.chip, none, 'PWM'), name: 'led' });
  assert.deepEqual(led.signals[0].at, ['41']);
  // A flash that is only written has no MISO net: the others are enough, and MISO goes with them.
  const written = await subject('STM32G431CBU6', { 13: '/FLASH_SCK', 15: '/FLASH_MOSI' });
  const some = findOnSheet(written, none, { ...newUse(s.chip, none, 'SPI'), name: 'flash' });
  assert.deepEqual(some.signals.map(x => x.at?.[0]), ['13', '15', undefined]);
  assert.match(placed(work(written, { uses: [some], chip: [] }))['flash.MISO'], / SPI1_MISO$/);
  // Nothing on the sheet is like it: no guess.
  assert.equal(findOnSheet(s, none, newUse(s.chip, none, 'I2C')).signals[0].at, undefined);

  // They stay where they are, and may not all be at one pin.
  const draft: Draft = { uses: [flash], chip: [] };
  assert.equal(placed(work(s, draft))['flash.SCK'], '13 SPI1_SCK');
  const withDac = (moves: boolean): Draft => ({
    chip: [],
    uses: [
      { ...flash, signals: flash.signals.map(x => ({ ...x, ...(moves && { moves: true as const }) })) },
      { name: 'dac', kind: 'DAC', signals: [{ signal: 'OUT', to: { pins: ['13'], function: 'DAC1_OUT2' } }] },
    ],
  });
  const stuck = work(s, withDac(false));
  assert.deepEqual([...stuck.clash].sort(), ['dac.OUT', 'flash.SCK']);
  assert.deepEqual(stuck.reasons, ['flash.SCK and dac.OUT: both are on pin 13.']);

  // SPI1 has another pin for SCK, but the LED is on it, so the whole flash goes to another SPI.
  const moved = work(s, withDac(true));
  const at = placed(moved);
  assert.equal(at['dac.OUT'], '13 DAC1_OUT2');
  assert.ok(!Object.values(at).some(v => v.startsWith('41 ')));
  const a = apply(s, withDac(true), moved, draft);
  // The nets' moves close: as many pins get one as give one.
  assert.deepEqual(a.moves.map(m => m.from).sort(), a.moves.map(m => m.to).sort());
  for (const x of flash.signals) {
    const to = at[`flash.${x.signal}`].split(' ')[0];
    if (to !== x.at![0]) assert.ok(a.moves.some(m => m.from === x.at![0] && m.to === to), x.signal);
  }
  assert.ok(a.moves.length >= 2);
});

test('pin by pin: functions join the use that has the peripheral', async () => {
  const s = await subject('STM32G431CBU6');
  let d = assign(s, none, '13', 'SPI1_SCK');
  d = assign(s, d, '14', 'SPI1_MISO');
  d = assign(s, d, '26', 'SPI2_SCK');
  d = assign(s, d, '8', 'TIM2_CH1');
  d = assign(s, d, '9', 'TIM2_CH2');
  assert.deepEqual(d.uses.map(u => `${u.name} ${u.kind} ${u.signals.map(x => x.signal)}`), [
    'spi1 SPI SCK,MISO',
    'spi2 SPI SCK',
    'pwm PWM OUT',
    'pwm2 PWM OUT',
  ]);
  // Another function takes the pin from what had it.
  d = assign(s, d, '13', 'TIM2_CH1', 'PWM');
  assert.deepEqual(d.uses[0].signals.map(x => x.signal), ['MISO']);
  assert.equal(release(release(d, '14'), '26').uses.length, 3);

  // The same from KiCad's alternates.
  const set = await subject('STM32G431CBU6', {}, { 13: 'SPI1_SCK', 14: 'SPI1_MISO', 34: 'USB_DP', 33: 'USB_DM' });
  assert.deepEqual(
    fromAlternates(set).uses.map(u => `${u.kind} ${u.signals.map(x => x.signal).sort()}`).sort(),
    ['SPI MISO,SCK', 'USB DM,DP'],
  );
});

test('a custom use: signals with names of their own, on any pin', async () => {
  const s = await subject('STM32G431CBU6', { 41: '/LED' });
  let use = newUse(s.chip, none, 'Custom');
  assert.deepEqual(use, { name: 'custom', kind: 'Custom', signals: [{ signal: 'IO1' }] });
  use = { ...use, name: 'keypad', signals: [{ signal: 'ROW1' }, { signal: 'ROW2' }] };
  assert.deepEqual([freeSignal(use.signals), freeSignal(use.signals, 'ROW1'), freeSignal(use.signals, 'my row.3')], ['IO1', 'ROW3', 'my_row_3']);
  const draft: Draft = { uses: [use], chip: [] };
  const live = work(s, draft);
  assert.deepEqual(Object.values(placed(live)).map(p => p.split(' ')[1]), ['GPIO', 'GPIO']);
  const all = offers(s, draft, live, 'keypad.ROW1');
  assert.ok(all.length > 30 && all.every(o => o.function === 'GPIO'));
  // On the symbol and back
  const { field } = apply(s, draft, live, none);
  assert.match(field, /^keypad: Custom \| ROW1 \d+, ROW2 \d+$/);
  const back = readDraft(s, field);
  assert.deepEqual(back.errors, []);
  assert.equal(apply(s, back.draft, work(s, back.draft), back.draft).field, field);
});

test('a custom signal may need a function that no kind is for', async () => {
  const s = await subject('STM32G431CBU6', { 13: '/A', 14: '/B' });
  let d = assign(s, none, '13', 'TIM2_CH1', 'Custom');
  d = assign(s, d, '14', 'GPIO', 'Custom', 'custom');
  d = assign(s, d, '15', 'SPI1_MOSI', 'Custom', 'custom');
  // (several peripherals in one use: its signals have nothing to do with each other)
  assert.deepEqual(placed(work(s, d)), { 'custom.IO1': '13 TIM2_CH1', 'custom.IO2': '14 GPIO', 'custom.IO3': '15 SPI1_MOSI' });
  // The same pin again: the signal stays, with the other function
  const again = assign(s, d, '15', 'TIM3_CH2', 'Custom', 'custom');
  assert.deepEqual(again.uses[0].signals[2], { signal: 'IO3', at: ['15'], function: 'TIM3_CH2' });
  // What it takes is not free for others
  const spi = work(s, { ...d, uses: [...d.uses, { name: 'flash', kind: 'SPI', signals: [{ signal: 'SCK', to: { pins: ['41'], function: 'SPI1_SCK' } }] }] });
  assert.match(spi.reasons.join(' '), /SPI1/);
  // Where else: only pins with that function
  const moves = { ...d, uses: [{ ...d.uses[0], signals: d.uses[0].signals.map(x => ({ ...x, moves: true as const })) }] };
  assert.ok(offers(s, moves, work(s, moves), 'custom.IO1').every(o => o.function === 'TIM2_CH1'));
  const router = forRouter(s, { ...moves, uses: [{ ...moves.uses[0], signals: moves.uses[0].signals.slice(0, 2) }] }, []);
  assert.ok(router && 'uses' in router);
  assert.ok(router.uses[0].options.every(o => o.function === 'TIM2_CH1') && router.uses[1].options.every(o => o.function === 'GPIO'));
  // After the router, a signal still has the function it needs
  const other = router.uses[0].options.find(o => o.pins[0] !== '13')!.pins[0];
  const two: Draft = { ...moves, uses: [{ ...moves.uses[0], signals: moves.uses[0].signals.slice(0, 2) }] };
  const swapped = s.pins.map(p => ({ ...p, net: p.number === other ? '/A' : p.number === '13' ? '' : p.net }));
  const after = follow(s, two, swapped, new Map([['13', other], [other, '13']]));
  assert.deepEqual(after.reasons, []);
  assert.equal(after.alts[other], 'TIM2_CH1');
});

test('a custom use gets the nets that have its name', async () => {
  const s = await subject('RP2040', { 2: '/KEYPAD_ROW1', 3: '/KEYPAD_ROW2', 4: '/io/KEYPAD_COL1', 5: '/KEY', 6: '/IO1' });
  const use = findOnSheet(s, none, { name: 'keypad', kind: 'Custom', signals: [{ signal: 'IO1' }] });
  assert.deepEqual(use.signals, [
    { signal: 'ROW1', at: ['2'], function: 'GPIO', found: true },
    { signal: 'ROW2', at: ['3'], function: 'GPIO', found: true },
    { signal: 'COL1', at: ['4'], function: 'GPIO', found: true },
  ]);
  // A net called IO1 is no reason to take it, and signals of one's own keep their names
  assert.deepEqual(findOnSheet(s, none, newUse(s.chip, none, 'Custom')).signals, [{ signal: 'IO1' }]);
  const own = findOnSheet(s, none, { name: 'keypad', kind: 'Custom', signals: [{ signal: 'row2' }, { signal: 'LED' }] });
  assert.deepEqual(own.signals, [{ signal: 'row2', at: ['3'], function: 'GPIO', found: true }, { signal: 'LED' }]);
});

test('where a signal could go', async () => {
  const s = await subject('STM32G431CBU6', { 13: '/FLASH_SCK', 14: '/FLASH_MISO', 41: '/LED' });
  const flash = findOnSheet(s, none, {
    name: 'flash',
    kind: 'SPI',
    signals: [{ signal: 'SCK' }, { signal: 'MISO' }],
  });
  const draft: Draft = { uses: [flash, newUse(s.chip, none, 'UART', 'TX')], chip: [] };
  const live = work(s, draft);
  const sck = offers(s, draft, live, 'flash.SCK');
  // First where it is; SPI2 is no use to it while MISO stays on SPI1; not onto the LED's net.
  assert.deepEqual([sck[0].pins, sck[0].function, sck[0].not], [['13'], 'SPI1_SCK', undefined]);
  assert.deepEqual(sck.find(o => o.function === 'SPI2_SCK')?.not, ['flash.MISO']);
  assert.ok(!sck.some(o => o.pins[0] === '41'));
  // A signal without a pin may be the net that is there.
  const all = offers(s, draft, live, 'uart.TX');
  assert.ok(all.length > 3 && all.every(o => o.function.endsWith('_TX')));
  const led = offers(s, { ...draft, uses: [flash, newUse(s.chip, none, 'PWM')] }, live, 'pwm.OUT');
  assert.equal(led.find(o => o.pins[0] === '41')?.net, '/LED');
  assert.ok(led.find(o => o.pins[0] === '13')?.not);
});

test('a plan goes on after someone moved its nets', async () => {
  const field = (sck: string) => ({ chip: [], uses: [{ name: 'a', kind: 'SPI', signals: [{ signal: 'SCK', at: [sck], function: 'SPI1_SCK' }] }] });
  const draft = { ...field('13'), chip: ['BOOT0 pin off'] };
  assert.deepEqual(rebase(draft, field('41'), [], []), { ...field('41'), chip: ['BOOT0 pin off'] });
  // Not in the symbol's plan yet: it goes with its net.
  const [then, now] = [await subject('STM32G431CBU6', { 13: '/A' }), await subject('STM32G431CBU6', { 41: '/A' })];
  assert.deepEqual(rebase(field('13'), none, then.pins, now.pins).uses[0].signals[0].at, ['41']);
  assert.deepEqual(rebase(field('13'), none, then.pins, then.pins), field('13'));
});

test('what is wrong is said in words', async () => {
  const s = await subject('STM32G431CBU6', { 46: '/CAN_RX', 47: '/CAN_TX' });
  const can = { ...newUse(s.chip, none, 'CAN'), signals: [{ signal: 'TX', at: ['47'] }, { signal: 'RX', at: ['46'] }] };
  const draft = { uses: [can], chip: [] };
  const live = work(s, draft);
  assert.deepEqual(live.clash, ['can.RX']);
  assert.match(live.reasons[0], /^Pin 46 \(PB8\) can't be used for can\.RX\. PB8 is read at reset\. If it is high then, the loader starts/);
  assert.equal(live.reasons.length, 1);
  assert.equal(placed(work(s, { ...draft, chip: ['BOOT0 pin off'] }))['can.RX'], '46 FDCAN1_RX');

  const e = readDraft(s, 'x: Laser | A 1; y: SPI | SCK 99, MISO 14; chip: Warp drive').errors;
  assert.deepEqual(e, ['STM32G431 has no Laser (x)', 'there is no pin 99 for y.SCK', 'STM32G431 has no "Warp drive"']);
});
