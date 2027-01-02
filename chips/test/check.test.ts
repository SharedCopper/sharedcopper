// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Modules that somebody added to their project (check.ts): ours are all what a module may be, and what could do harm is
// refused, with words for its author.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isFor, MODULE_BYTES, readModule, wrongWith, writeModule } from '../check.ts';
import { readField, writeField } from '../field.ts';
import { type Chip, literal } from '../format.ts';
import { chipFor, entries, load } from '../modules/index.ts';

/** The made-up chip of README.md. */
const example = (): Chip => ({
  name: 'EX100',
  maker: 'Example',
  sources: [{ title: 'EX100 datasheet, table 5', revision: 'Rev 2', url: 'https://example.com/ex100.pdf' }],
  packages: [{ name: 'QFN-8', parts: ['EX100*'], pins: { 1: 'P0', 2: 'P1', 3: 'P2', 4: 'P3' } }],
  pads: {
    P0: { functions: [{ name: 'GPIO' }, { name: 'SPI0_SCK', set: 'MUX=1' }] },
    P1: { functions: [{ name: 'GPIO' }, { name: 'SPI0_MOSI', set: 'MUX=1' }] },
    P2: { functions: [{ name: 'GPIO' }, { name: 'TIM0_CH1', set: 'MUX=2' }] },
    P3: {
      functions: [{ name: 'GPIO' }, { name: 'TIM0_CH2', set: 'MUX=2' }],
      startup: { idle: 'pulled up', low: 'the loader starts instead of the firmware.', needs: 'high' },
    },
  },
  kinds: {
    GPIO: { IN: 'GPIO', OUT: 'GPIO' },
    SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_MOSI' },
    PWM: { OUT: 'TIM#_CH#' },
  },
  shared: { 'TIM#': 'frequency' },
});

test('every module of ours could be a file, and reads back the same', async () => {
  for (const entry of entries) {
    const chip = await load(entry);
    const file = writeModule(chip);
    assert.match(file.path, /^chips\/[a-z0-9]+(-[a-z0-9]+)*\.json$/);
    const back = readModule(file)!;
    assert.deepEqual('problems' in back ? back.problems : back.chip, JSON.parse(JSON.stringify(chip)), chip.name);
    assert.ok(file.text.length <= MODULE_BYTES, `${chip.name}: ${file.text.length}`);
    const names = [...Object.keys(chip.features ?? {}), ...Object.keys(chip.config ?? {})];
    assert.deepEqual(readField(writeField({ uses: [], chip: names })).chip, names, `${chip.name}: the field reads its names back`);
  }
});

test('the example of the README is a module', () => {
  assert.deepEqual(wrongWith(example()), []);
});

test('what a module may not have is refused, in words for its author', () => {
  const wrong = (change: (c: any) => void, says: RegExp) => {
    const c = JSON.parse(JSON.stringify(example()));
    change(c);
    const got = wrongWith(c);
    assert.ok(got.some(p => says.test(p)), `${change}: ${JSON.stringify(got)}`);
  };
  for (const v of [null, 1, 'x', [], undefined]) assert.match(wrongWith(v)[0], /chip must be an object/);
  wrong(c => delete c.pads, /chip has no "pads"/);
  wrong(c => (c.pads.P0.avoids = 'x'), /chip\.pads\.P0 can't have "avoids"/);
  wrong(c => (c.packages[0].pins[9] = 'P9'), /QFN-8 pin 9: no pad "P9"/);
  wrong(c => (c.packages[0].pins[9] = 'P0'), /pad "P0" is on two pins/);
  wrong(c => (c.packages = []), /packages is empty/);
  wrong(c => (c.kinds.SPI.CS = 'SPI#_NSS'), /nothing is a "SPI#_NSS"/);
  // Names that every object has, or that mean something in the field
  const named = (at: string) => JSON.parse(`{"__proto__": ${at}}`);
  wrong(c => (c.pads = { ...c.pads, constructor: c.pads.P0 }), /"constructor" is a word that JavaScript keeps/);
  wrong(c => (c.packages[0].pins = named('"P0"')), /"__proto__" is a word that JavaScript keeps/);
  wrong(c => (c.kinds = named('{"OUT": "GPIO"}')), /"__proto__" is a word that JavaScript keeps/);
  wrong(c => c.pads.P0.functions.push({ name: 'constructor_A' }), /"constructor_A" is a word that JavaScript keeps/);
  wrong(c => (c.pads.P0.functions[1].takes = { toString: 'x' }), /"toString" is a word that JavaScript keeps/);
  wrong(c => (c.config = { 'a, b: c': { how: 'x' } }), /"a, b: c" can't be empty/);
  // Patterns that are slow to match, or match everything
  wrong(c => (c.kinds.PWM.OUT = '##########'), /is not a pattern/);
  wrong(c => (c.kinds.PWM.OUT = 'TIM#1#1#1#1'), /is not a pattern/);
  wrong(c => (c.kinds.PWM.OUT = '(a+)+$'), /is not a pattern/);
  wrong(c => (c.packages[0].parts = ['*']), /must be a part number/);
  wrong(c => (c.packages[0].parts = ['E*X*1*0*0*']), /must be a part number/);
  // Text that is more than a line of text
  wrong(c => (c.pads.P0.avoid = 'a\n#define X'), /hidden or control character/);
  wrong(c => (c.pads.P0.avoid = 'a\u202eb'), /hidden or control character/);
  wrong(c => (c.pads.P0.avoid = 'x'.repeat(301)), /longer than 300/);
  wrong(c => (c.sources[0].url = 'javascript:alert(1)'), /must be an https/);
  wrong(c => (c.name = '*/ x'), /chip\.name/);
  // More than the planner could work with
  wrong(c => (c.pads.P0.functions = Array.from({ length: 251 }, (_, i) => ({ name: `X_${i}` }))), /more than 250/);
  const many = Array.from({ length: 250 }, (_, n) => ({ name: `X_${n}` }));
  wrong(c => Array.from({ length: 60 }, (_, i) => (c.pads[`Q${i}`] = { functions: many })), /15008 functions/);
  // (It ends after so many)
  assert.equal(wrongWith({ ...example(), pads: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`Q${i}`, {}])) }).length, 20);
});

test('a file in chips/ is a module, one with problems, or none at all', () => {
  const { path, text } = writeModule(example());
  assert.equal(path, 'chips/ex100.json');
  assert.deepEqual(readModule({ path, text }), { path, chip: example() });
  for (const other of ['{}', '[]', 'null', 'not json', '{"format": "something else"}']) assert.equal(readModule({ path, text: other }), null);
  const says = (content: string | null) => (readModule({ path, text: content }) as { problems: string[] }).problems.join();
  assert.match(says(null), /larger than/);
  assert.match(says(`<<<<<<< ours\n${text}`), /not valid JSON/);
  assert.match(says(text.replace('"version": 1', '"version": 2')), /newer version/);
  assert.match(says(text.replace('"maker"', '"makr"')), /can't have "makr"/);
});

test("a project's module goes before ours, the one that says most first", async () => {
  const stm32 = { value: 'STM32G431CBU6', symbol: 'STM32G431CBUx' };
  assert.equal((await chipFor(stm32))!.module, undefined);
  const mine = { ...example(), packages: [{ ...example().packages[0], parts: ['STM32G431CB*'] }] };
  const wide = { ...example(), name: 'Wide', packages: [{ ...example().packages[0], parts: ['STM32*'] }] };
  const own = [
    { path: 'chips/wide.json', chip: wide },
    { path: 'chips/mine.json', chip: mine },
  ];
  assert.equal((await chipFor(stm32, own))!.module, 'chips/mine.json');
  assert.equal((await chipFor({ value: 'MyPart', symbol: 'STM32F030F4Px' }, own))!.module, 'chips/wide.json');
  assert.equal((await chipFor({ value: 'RP2040', symbol: 'RP2040' }, own))!.module, undefined);
  assert.equal(await chipFor({ value: '100n', symbol: 'C' }, own), undefined);
  assert.ok(isFor(mine, stm32) && !isFor(mine, { value: 'RP2040', symbol: 'RP2040' }));
});

test('a part number matches its pattern, and a long one in no time', () => {
  const cases: [string, string, number][] = [
    ['EX100*', 'ex100-a', 5],
    ['EX?00', 'EX100', 4],
    ['EX?00', 'EX00', -1],
    ['*A*B', 'xxAyyB', 2],
    ['*A*B', 'xxAyyBz', -1],
    ['*A*B', 'AByB', 2],
    ['A*', 'A', 1],
    ['A', 'AB', -1],
    ['A.B', 'AxB', -1],
  ];
  for (const [pattern, part, n] of cases) assert.equal(literal(pattern, part), n, `${pattern} ${part}`);
  const t = performance.now();
  assert.equal(literal('a*a*a*b', 'a'.repeat(100_000)), -1);
  assert.ok(performance.now() - t < 1000);
});
