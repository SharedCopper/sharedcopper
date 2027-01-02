// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pin map: what it says of a chip, its C header, what is different between two, and the plan after a swap.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chipOf } from '../modules/index.ts';
import { changes, type ChipMap, chipMap, header, type MapPart, type PinMap } from '../pinmap.ts';
import { follow, readDraft, type SymbolPin } from '../plan.ts';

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
