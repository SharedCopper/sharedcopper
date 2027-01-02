// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pin map: what it says of a chip, its C header, what is different between two, and the plan after a swap.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chipOf } from '../modules/index.ts';
import { changes, type ChipMap, chipMap, header, type MapPart, type PinMap } from '../pinmap.ts';
import { follow, forRouter, type Movable, readDraft, type SymbolPin } from '../plan.ts';

const g431 = (await chipOf('STM32G431CBU6'))!;
const rp2040 = (await chipOf('RP2040'))!;

/** Pins of a symbol: { 13: "FLASH_SCK" }, and KiCad's functions where it lists them: { 13: "SPI1_SCK" }. */
const pinsOf = (nets: Record<string, string>, alts: Record<string, string> = {}, lists = true): SymbolPin[] =>
  Object.keys(g431.pkg.pins).map(number => ({
    number,
    alt: alts[number] ?? '',
    alternates: lists ? g431.pkg.pins[number].split(' ').flatMap(p => g431.chip.pads[p].functions.map(f => f.name)).filter(f => f !== 'GPIO') : [],
    net: nets[number] ?? '',
  }));
const FLASH = { 13: '/FLASH_SCK', 14: '/FLASH_MISO', 15: '/FLASH_MOSI' };
const ALTS = { 13: 'SPI1_SCK', 14: 'SPI1_MISO', 15: 'SPI1_MOSI' };
const PLAN = 'flash: SPI | SCK 13, MISO 14, MOSI 15 may move';
const part = (more: Partial<MapPart> = {}): MapPart => ({ ref: 'U1', value: 'STM32G431CBU6', field: PLAN, pins: pinsOf({ ...FLASH, 41: '/LED' }, ALTS), ...more });
const mapOf = (...chips: ChipMap[]): PinMap => ({
  format: 'sharedcopper-pin-map',
  version: 1,
  project: 'motor',
  revision: { name: 'Rev A', at: '2027-01-01T20:00:00.000Z', schematic: 4, board: 7 },
  chips,
});

test('a pin has its pad, net, use, function, and what to set', () => {
  const map = chipMap(g431, part());
  assert.deepEqual(map.problems, []);
  assert.deepEqual(map.pins[0], { pin: '13', pad: 'PA5', net: '/FLASH_SCK', use: 'flash', kind: 'SPI', signal: 'SCK', function: 'SPI1_SCK', set: 'AF5' });
  assert.deepEqual(map.pins.at(-1), { pin: '41', pad: 'PB3', net: '/LED' });
  assert.equal(map.pins.length, 4);
});

test("without a plan, KiCad's pin functions say what the pins do", () => {
  const map = chipMap(g431, part({ field: '' }));
  assert.equal(map.pins[0].function, 'SPI1_SCK');
  assert.equal(map.pins[0].set, 'AF5');
});

test('the header names the version, else the time, else the version numbers', () => {
  const first = (revision: PinMap['revision']) => header({ ...mapOf(), revision }).split('\n')[0];
  assert.equal(first({ at: '2027-01-01T20:00:00.000Z', schematic: 4, board: 7 }), '// Pin map for motor, the design as of 2027-01-01T20:00:00.000Z.');
  assert.equal(first({ schematic: 4, board: 7 }), '// Pin map for motor, schematic version 4, board version 7.');
  assert.equal(first({ schematic: 4, board: null }), '// Pin map for motor, schematic version 4.');
});

test('the header has a port, pin, and alternate function, or a GPIO number', () => {
  const pico = chipMap(rp2040, {
    ref: 'U2',
    value: 'RP2040',
    field: 'i2c: I2C | SDA 4 (I2C1_SDA), SCL 5 (I2C1_SCL)',
    pins: ['4', '5', '6'].map(number => ({ number, alt: '', alternates: [], net: { 4: '/SDA', 5: '/SCL', 6: 'Net-(R1-Pad1)' }[number]! })),
  });
  const text = header(mapOf(chipMap(g431, part()), pico));
  for (const line of [
    '// Pin map for motor, version "Rev A".',
    '// flash SCK: pin 13 (PA5), net FLASH_SCK, SPI1_SCK, AF5',
    '#define U1_FLASH_SCK_PORT GPIOA',
    '#define U1_FLASH_SCK_PIN 5',
    '#define U1_FLASH_SCK_AF 5',
    '#define U1_LED_PORT GPIOB',
    '#define U2_I2C_SDA_GPIO 2',
  ])
    assert.ok(text.split('\n').includes(line), `${line}\n${text}`);
  assert.ok(!text.includes('#warning') && !text.includes('R1'));
});

test('a SAM pin has its group, number, and multiplexer setting', async () => {
  const map = chipMap((await chipOf('ATSAMD21G18A-AU'))!, {
    ref: 'U3',
    value: 'ATSAMD21G18A-AU',
    field: 'imu: I2C | SDA 31 (SERCOM3_SDA), SCL 32 (SERCOM3_SCL); led: GPIO | OUT 48 (GPIO)',
    pins: ['31', '32', '48'].map(number => ({ number, alt: '', alternates: [], net: `N${number}` })),
  });
  const text = header(mapOf(map));
  for (const line of ['#define U3_IMU_SDA_PORT 0', '#define U3_IMU_SDA_PIN 22', '#define U3_IMU_SDA_PMUX 2', '#define U3_LED_OUT_PORT 1', '#define U3_LED_OUT_PIN 3'])
    assert.ok(text.split('\n').includes(line), `${line}\n${text}`);
});

test('an AVR pin has its port and number', async () => {
  const map = chipMap((await chipOf('AVR128DB48-I/PT'))!, {
    ref: 'U4',
    value: 'AVR128DB48-I/PT',
    field: 'led: GPIO | OUT 11 (GPIO)',
    pins: [{ number: '11', alt: '', alternates: [], net: 'LED' }],
  });
  const text = header(mapOf(map));
  const pad = map.pins[0].pad;
  for (const line of [`#define U4_LED_OUT_PORT PORT${pad[1]}`, `#define U4_LED_OUT_PIN ${pad.slice(2)}`]) assert.ok(text.split('\n').includes(line), `${line}\n${text}`);
});

test('a CH32 pin has its port, number, and alternate function', async () => {
  const map = chipMap((await chipOf('CH32V205VCT6'))!, {
    ref: 'U5',
    value: 'CH32V205VCT6',
    field: 'log: UART | TX 15 (USART6_TX)',
    pins: [{ number: '15', alt: '', alternates: [], net: 'LOG_TX' }],
  });
  const text = header(mapOf(map));
  for (const line of ['#define U5_LOG_TX_PORT GPIOC', '#define U5_LOG_TX_PIN 0', '#define U5_LOG_TX_AF 2']) assert.ok(text.split('\n').includes(line), `${line}\n${text}`);
});

test('names in the header are unique, and nothing in a name gets out of its comment', () => {
  const nets = { 41: '/a/LED', 42: '/b/LED', 43: '/USB_D+', 45: '/USB_D-', 46: '/X\\\n#define EVIL 1' };
  const text = header(mapOf(chipMap(g431, part({ field: '', pins: pinsOf(nets) }))));
  const names = [...text.matchAll(/^#define (\S+)/gm)].map(m => m[1]);
  assert.equal(new Set(names).size, names.length);
  for (const n of ['U1_A_LED_PIN', 'U1_B_LED_PIN', 'U1_USB_D_P_PIN', 'U1_USB_D_N_PIN']) assert.ok(names.includes(n), `${n}: ${names}`);
  assert.ok(!names.includes('EVIL') && !text.includes('\\'));
});

test('a board that is not as the schematic is a problem, and the header warns', () => {
  const board = { 13: '/FLASH_SCK', 14: '/FLASH_MOSI', 15: '/FLASH_MISO', 41: '/LED', 42: 'unconnected-(U1-PB5-Pad42)' };
  const map = chipMap(g431, part({ board }));
  assert.deepEqual(map.problems, [
    'Pin 14 is FLASH_MISO on the schematic and FLASH_MOSI on the board.',
    'Pin 15 is FLASH_MOSI on the schematic and FLASH_MISO on the board.',
  ]);
  assert.match(header(mapOf(map)), /^#warning "U1: Pin 14 is /m);
  assert.deepEqual(chipMap(g431, part({ board: null })).problems, ['Not on the board.']);
});

test('a plan that does not fit is a problem', () => {
  assert.match(chipMap(g431, part({ field: 'flash: SPI | SCK 39, MISO 14, MOSI 15', pins: pinsOf(FLASH) })).problems.join(), /flash\.SCK/);
});

test('what moved is a change for the firmware; a new name for a use is not', () => {
  const a = chipMap(g431, part());
  const moved = { 41: '/FLASH_SCK', 14: '/FLASH_MISO', 15: '/FLASH_MOSI', 43: '/LED' };
  const b = chipMap(g431, part({ field: 'memory: SPI | SCK 41 (SPI1_SCK), MISO 14, MOSI 15; button: GPIO | IN 22', pins: pinsOf(moved) }));
  assert.deepEqual(b.problems, []);
  assert.deepEqual(changes(a, a), []);
  const text = changes(a, b).map(c => `${c.id}: ${c.from ?? 'new'} → ${c.to ?? 'gone'}`);
  assert.equal(text.length, 3, text.join('\n'));
  assert.match(text.join('\n'), /memory\.SCK: PA5 · SPI1_SCK \(AF5\) → PB3 · SPI1_SCK \(AF5\)/);
  assert.match(text.join('\n'), /button\.IN: new → /);
  assert.match(text.join('\n'), /LED: PB3 → PB5/);
});

test('the plan follows pins the router swapped, with the functions of the new ones', () => {
  // Two GPIOs and the SPI data lines: MISO and MOSI can't trade, GPIOs can
  const field = `${PLAN}; led: GPIO | OUT 41; button: GPIO | IN 42 needs low`;
  const was = { ...g431, pins: pinsOf({ ...FLASH, 41: '/LED', 42: '/BUTTON' }, ALTS) };
  const { draft } = readDraft(was, field);
  const gpios = follow(was, draft, pinsOf({ ...FLASH, 41: '/BUTTON', 42: '/LED' }, ALTS), new Map([['41', '42'], ['42', '41']]));
  assert.deepEqual(gpios, { alts: {}, field: field.replace('OUT 41', 'OUT 42').replace('IN 42', 'IN 41'), reasons: [] });

  const nets = { 13: '/FLASH_SCK', 14: '/FLASH_MOSI', 15: '/FLASH_MISO', 41: '/LED', 42: '/BUTTON' };
  const spi = follow(was, draft, pinsOf(nets, ALTS), new Map([['14', '15'], ['15', '14']]));
  assert.ok(spi.reasons.length);
  assert.deepEqual(spi.alts, { 14: '', 15: '' });
  assert.match(spi.field, /MISO 15, MOSI 14 may move/);
});

test('a swapped signal keeps its peripheral and gets the function of its new pin', () => {
  const was = { ...g431, pins: pinsOf({ 13: '/FLASH_SCK', 41: '/LED' }, { 13: 'SPI1_SCK' }) };
  const { draft } = readDraft(was, 'flash: SPI | SCK 13; led: GPIO | OUT 41');
  const r = follow(was, draft, pinsOf({ 41: '/FLASH_SCK', 13: '/LED' }, { 13: 'SPI1_SCK' }), new Map([['13', '41'], ['41', '13']]));
  assert.deepEqual(r.reasons, []);
  assert.equal(r.field, 'flash: SPI | SCK 41; led: GPIO | OUT 13');
  assert.deepEqual(r.alts, { 13: '', 41: 'SPI1_SCK' });
});

// ---- What the router may do with the pins

const movable = (field: string, nets: Record<string, string>, groups: string[][] = []) => {
  const subject = { ...g431, pins: pinsOf(nets) };
  return forRouter(subject, readDraft(subject, field).draft, groups);
};
const pinsIn = (m: Movable, at: string) => [...new Set(m.uses.find(u => u.at[0] === at)!.options.map(o => o.pins[0]))];

test('the router gets what may move, where the chip can have it, and what the rest takes up', () => {
  const nets = { ...FLASH, 41: '/LED' };
  const may = movable('flash: SPI | SCK 13 (SPI1_SCK), MISO 14 (SPI1_MISO), MOSI 15 (SPI1_MOSI) may move', nets) as Movable;
  assert.deepEqual(pinsIn(may, '13'), ['13']);
  assert.ok(pinsIn(may, '15').length > 1);
  // Not where LED is: nothing says that it may go
  assert.ok(!may.pins.includes('41') && !may.pins.includes('13') && may.pins.includes('15'));
  for (const u of may.uses) for (const o of u.options) if (u.at[0] === '15') assert.ok(g431.pkg.pins[o.pins[0]].split(' ').some(p => g431.chip.pads[p].functions.some(f => f.name === o.function)));
  assert.equal(movable('flash: SPI | SCK 13 (SPI1_SCK), MISO 14 (SPI1_MISO), MOSI 15 (SPI1_MOSI)', nets), null);
});

test('a planned signal in a Swap group goes only to pins of the group that can do its job', () => {
  const nets = { ...FLASH, 41: '/LED', 42: '/BUTTON' };
  const fixed = 'flash: SPI | SCK 13 (SPI1_SCK), MISO 14 (SPI1_MISO), MOSI 15 (SPI1_MOSI)';
  // PB3 (41) can be SPI1_SCK, PB4 (42) can't
  const may = movable(fixed, nets, [['13', '41', '42']]) as Movable;
  assert.deepEqual(pinsIn(may, '13').sort(), ['13', '41']);
  assert.deepEqual(pinsIn(may, '41'), ['13', '41', '42']);
  assert.deepEqual(pinsIn(may, '14'), ['14']);
  assert.deepEqual([...may.pins].sort(), ['13', '41', '42']);
});

test('the router is offered a pin to avoid only where the Swap field lists it', () => {
  // PB4 (42) is JTAG's NJTRST at reset
  const nets = { 41: '/LED', 42: '/BUTTON' };
  assert.ok(!pinsIn(movable('gpio: GPIO | IN 41 may move', { 41: '/LED' }) as Movable, '41').includes('42'));
  const may = movable('gpio: GPIO | IN 41', nets, [['41', '42']]) as Movable;
  assert.deepEqual(pinsIn(may, '41').sort(), ['41', '42']);
  assert.deepEqual(pinsIn(may, '42'), ['41', '42']);
});

test('a signal without a net stays, and a plan that does not fit moves nothing', () => {
  assert.equal(movable('flash: SPI | SCK 13 (SPI1_SCK) may move', {}), null);
  const wrong = movable('flash: SPI | SCK 14 may move, MISO 13 may move', FLASH);
  assert.ok(wrong && 'reasons' in wrong && wrong.reasons.length);
});

test('a use that went to another peripheral takes its signals that kept their pins along', () => {
  // PB4 (42) is the MISO of SPI1 and of SPI3, PA5 (13) only SPI1's SCK, and PC10 (39) only SPI3's
  const plan = 'flash: SPI | SCK 13 (SPI1_SCK) may move, MISO 42 (SPI1_MISO) may move';
  const was = { ...g431, pins: pinsOf({ 13: '/SCK', 42: '/MISO' }, { 13: 'SPI1_SCK', 42: 'SPI1_MISO' }) };
  const now = pinsOf({ 39: '/SCK', 42: '/MISO' }, { 13: 'SPI1_SCK', 42: 'SPI1_MISO' });
  const r = follow(was, readDraft(was, plan).draft, now, new Map([['13', '39'], ['39', '13']]));
  assert.deepEqual(r.reasons, []);
  assert.deepEqual(r.alts, { 13: '', 39: 'SPI3_SCK', 42: 'SPI3_MISO' });
  assert.equal(r.field, 'flash: SPI | SCK 39 may move, MISO 42 may move');
});
