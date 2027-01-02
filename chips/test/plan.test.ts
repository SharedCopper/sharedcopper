// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The format, the options, and the solver, on one real sort of design for each sort of chip.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { problems } from '../format.ts';
import { chipOf, entries, load } from '../modules/index.ts';
import { type Choice, choices, clashes, type Need, type Option, routerUses, type Use } from '../options.ts';
import { newUse } from '../plan.ts';
import { solve } from '../solve.ts';

/** The chips of these tests. */
const known = new Map(
  await Promise.all(
    [
      ...['STM32G431CBU6', 'RP2040', 'RP2350B', 'ESP32-WROOM-32E'],
      ...['ESP32-S3', 'ESP32-S3R8V', 'ESP32-S3-WROOM-1-N8R8', 'ESP32-C3', 'ESP32-C6'],
    ].map(async part => [part, (await chipOf(part))!] as const),
  ),
);
const optionsOf = (part: string, need: Need) => choices(known.get(part)!.chip, known.get(part)!.pkg, need);
const use = (name: string, kind: string, signals: string, more: Partial<Use> = {}): Use => ({
  name,
  kind,
  // "SCK@13": it is on pin 13 now.
  signals: signals.split(' ').map(s => ({ signal: s.split('@')[0], ...(s.includes('@') && { at: [s.split('@')[1]] }) })),
  ...more,
});
/** The plan as { "flash.SCK": "13 SPI1_SCK" }, checked for clashes a second way. */
function plan(list: Choice[]): Record<string, string> {
  const s = solve(list);
  assert.ok(s.ok, JSON.stringify(s));
  assert.deepEqual(clashes(s.picks), []);
  return Object.fromEntries(s.picks.map(p => [p.id, `${p.option.pins.join('+')} ${p.option.function}`]));
}
function clash(list: Choice[]): string[] {
  const s = solve(list);
  assert.ok(!s.ok && 'clash' in s, JSON.stringify(s));
  return s.clash;
}

test('the modules are in order, are plain data, and need nothing but this folder', async () => {
  for (const entry of entries) {
    const chip = await load(entry);
    assert.deepEqual(problems(chip), [], chip.name);
    assert.deepEqual(JSON.parse(JSON.stringify(chip)), chip, chip.name);
  }
  const dir = new URL('../modules/', import.meta.url);
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    for (const [, from] of readFileSync(new URL(file.replaceAll('\\', '/'), dir), 'utf8').matchAll(/(?:^import .*? from |import\()'([^']*)'/gm))
      assert.match(from, /^(\.\/((stm32|sam|avr|avr-classic|ch32|ice40|ecp5)\/)?[\w-]+\.ts|\.\.\/(format|stm32|sam|avr|avr-classic|ch32|ice40|ecp5)\.ts)$/, file);
  }
});

test('part numbers and KiCad symbols find their package', async () => {
  const name = async (part: string) => (await chipOf(part))?.pkg.name;
  assert.equal(await name('STM32G431CBU6'), 'UFQFPN48');
  assert.equal(await name('STM32G431CBUx'), 'UFQFPN48');
  assert.equal(await name('STM32G431CBT6'), 'LQFP48');
  assert.equal(await name('RP2040'), 'QFN-56');
  assert.equal(await name('ESP32-WROOM-32E'), 'ESP32-WROOM-32E');
  assert.equal(await name('ESP32-WROOM-32E-R2'), 'ESP32-WROOM-32E with PSRAM');
  assert.equal(await name('RP2350A'), 'QFN-60');
  assert.equal(await name('RP2354B'), 'QFN-80');
  assert.equal(await name('ESP32-S3'), 'QFN-56');
  assert.equal(await name('ESP32-S3R8V'), 'QFN-56 with 1.8 V PSRAM');
  assert.equal(await name('ESP32-S3-WROOM-1'), 'ESP32-S3-WROOM-1');
  assert.equal(await name('ESP32-S3-WROOM-1U-N16'), 'ESP32-S3-WROOM-1 without PSRAM');
  assert.equal(await name('ESP32-S3-WROOM-1-N4R2'), 'ESP32-S3-WROOM-1 with PSRAM');
  assert.equal(await name('ESP32-S3-WROOM-1-N16R8'), 'ESP32-S3-WROOM-1 with octal PSRAM');
  assert.equal(await name('ESP32-S3-WROOM-1-N16R16VA'), 'ESP32-S3-WROOM-1 with 1.8 V PSRAM');
  assert.equal(await name('ESP32-S3-WROOM-2-N32R8V'), 'ESP32-S3-WROOM-2');
  assert.equal(await name('ESP32-C3FH4'), 'QFN-32 with flash');
  assert.equal(await name('ESP32-C3-WROOM-02-N4'), 'ESP32-C3-WROOM-02');
  assert.equal(await name('ESP32-C6-MINI-1-N4'), 'ESP32-C6-MINI-1');
  assert.equal(await name('ESP32-S2'), 'QFN-56');
  assert.equal(await name('ESP32-S2-MINI-2-N4R2'), 'ESP32-S2-MINI with PSRAM');
  assert.equal(await name('ESP32-S2-WROVER-I'), 'ESP32-S2-WROVER');
  assert.equal(await name('ESP32-H2FH4S'), 'QFN-32');
  assert.equal(await name('ESP32-H2-MINI-1-N4'), 'ESP32-H2-MINI-1');
  assert.equal(await name('ESP32-C5HF4'), 'QFN-48 with flash');
  assert.equal(await name('ESP32-C5-WROOM-1-N8R8'), 'ESP32-C5-WROOM-1 with PSRAM');
  assert.equal(await name('ESP32-P4NRW32'), 'QFN-104');
  assert.equal(await name('nRF52840'), 'aQFN-73');
  assert.equal(await name('nRF52832-QFAA-R'), 'QFN-48');
  assert.equal(await name('nRF52810-QCxx'), 'QFN-32');
  assert.equal(await name('nRF54L10-QFAA'), 'QFN-48');
  assert.equal(await name('ATSAMD21G18A-AU'), 'TQFP48');
  assert.equal(await name('ATSAMD21G18A-MUT'), 'QFN48');
  assert.equal(await name('ATSAMD21E15L-AF'), 'TQFP32');
  assert.equal(await name('ATSAMD51J19A-AU-EFP'), 'TQFP64');
  assert.equal(await name('ATSAMC21N18A-ANT'), 'TQFP100');
  // Another chip, and a board with one of these on it.
  assert.equal(await name('nRF52833_QDxx'), undefined);
  assert.equal(await name('ESP32-C3-DevKitM-1'), undefined);
  assert.equal(await name('ATmega328P-AU'), 'TQFP32');
  assert.equal(await name('ATtiny85-20PU'), 'PDIP8');
  assert.equal(await name('ATxmega128A1U-AU'), undefined);
  assert.equal(await name('CH32V003F4U6'), 'QFN20');
  assert.equal(await name('CH32V003FxPx'), 'TSSOP20');
  assert.equal(await name('CH32V203C8T6'), 'LQFP48');
  assert.equal(await name('CH32V30xVxTx'), 'LQFP100');
  assert.equal(await name('CH32X035G8U6'), 'QFN28');
  assert.equal(await name('CH32H417QEU6'), undefined);
  assert.equal(await name('ICE40UP5K-SG48ITR'), 'QFN-48');
  assert.equal(await name('ICE40HX1K-TQ144'), 'TQFP-144');
  assert.equal(await name('ICE40LP1K-CM36A'), 'ucBGA-36A');
  assert.equal(await name('ICE40LP1K-CM36TR'), 'ucBGA-36');
  assert.equal(await name('LFE5U-25F-6BG256C'), 'caBGA-256');
  assert.equal(await name('LFE5UM5G-85F-8BG381x'), 'caBGA-381');
  assert.equal(await name('LFXP2-5E-5TN144'), undefined);
});

test('all signals of each kind fit on one of the packages at once', async () => {
  for (const entry of entries.filter(e => !e.name.includes('STM32') || /STM32(G431|F373)/.test(e.parts.join()))) {
    const chip = await load(entry);
    for (const kind of Object.keys(chip.kinds)) {
      const need = { uses: [newUse(chip, { uses: [], chip: [] }, kind)], config: Object.keys(chip.config ?? {}) };
      assert.ok(chip.packages.some(pkg => solve(choices(chip, pkg, need)).ok), `${chip.name}: ${kind}`);
    }
  }
});

test('STM32G431: a design that fits stays where it is', () => {
  const list = optionsOf('STM32G431CBU6', {
    uses: [
      use('flash', 'SPI', 'SCK@13 MISO@14 MOSI@15'),
      use('usb', 'USB', 'DP@34 DM@33'),
      use('swd', 'SWD', 'SWDIO@36 SWCLK@37'),
      use('led', 'PWM', 'OUT@8'),
      use('button', 'GPIO', 'INT@11'),
    ],
  });
  assert.deepEqual(plan(list), {
    'flash.SCK': '13 SPI1_SCK',
    'flash.MISO': '14 SPI1_MISO',
    'flash.MOSI': '15 SPI1_MOSI',
    'usb.DP': '34 USB_DP',
    'usb.DM': '33 USB_DM',
    'swd.SWDIO': '36 SYS_JTMS-SWDIO',
    'swd.SWCLK': '37 SYS_JTCK-SWCLK',
    'led.OUT': '8 TIM2_CH1',
    'button.INT': '11 EXTI3',
  });
});

test('STM32G431: rules between pins', () => {
  // One interrupt line has one pin: PA3 (11) and PB3 (41) can't both have one.
  const buttons = (locked: boolean): Need => ({
    uses: ['11', '41'].map((pin, i) => ({ name: `button${i}`, kind: 'GPIO', signals: [{ signal: 'INT', at: [pin], locked }] })),
  });
  assert.deepEqual(clash(optionsOf('STM32G431CBU6', buttons(true))), ['button0.INT', 'button1.INT']);
  const s = solve(optionsOf('STM32G431CBU6', buttons(false)));
  assert.ok(s.ok);
  assert.equal(s.picks.filter(p => p.moved).length, 1);

  // All of a device's signals on one SPI, and each SPI for one device.
  const flash = use('flash', 'SPI', 'SCK MISO MOSI CS');
  const spis = (uses: Use[]) => optionsOf('STM32G431CBU6', { uses });
  const both = plan(spis([flash, use('radio', 'SPI', 'SCK MISO MOSI')]));
  const on = (name: string) => new Set(Object.entries(both).filter(([id]) => id.startsWith(name)).map(([, v]) => v.split(' ')[1].split('_')[0]));
  assert.equal(on('flash.').size, 1);
  assert.equal(on('radio.').size, 1);
  assert.notDeepEqual(on('flash.'), on('radio.'));

  // I2S2 is SPI2 under another name.
  const audio = use('audio', 'I2S', 'SCK WS SD', { on: 'I2S2' });
  assert.deepEqual(clash(spis([audio, use('flash', 'SPI', 'SCK', { on: 'SPI2' })])).map(id => id.split('.')[0]).slice(-1), ['flash']);

  // A timer makes one frequency: outputs with the same setting share it, others need one of their own.
  const pwm = (setting: string[], timer: string) =>
    spis(setting.map((s, i) => use(`out${i}`, 'PWM', 'OUT', { setting: s, on: timer })));
  plan(pwm(['1 kHz', '1 kHz'], 'TIM2'));
  assert.deepEqual(clash(pwm(['1 kHz', '20 kHz'], 'TIM2')), ['out0.OUT', 'out1.OUT']);
});

test('RP2040: a bus in a row, state machines, and a pin taken', () => {
  const leds = { name: 'leds', kind: 'PIO', signals: [{ signal: 'IO', width: 8 }] };
  const list = optionsOf('RP2040', {
    uses: [leds, use('sensor', 'I2C', 'SDA SCL'), use('volts', 'ADC', 'IN'), use('gps', 'UART', 'TX RX', { on: 'UART1' })],
    occupied: ['6'],
  });
  const p = plan(list);
  const { pkg } = known.get('RP2040')!;
  const gpio = p['leds.IO'].split(' ')[0].split('+').map(pin => Number(pkg.pins[pin].slice(4)));
  assert.deepEqual(gpio, gpio.map((_, i) => gpio[0] + i));
  assert.ok(!Object.values(p).some(v => v.split(' ')[0].split('+').includes('6')));

  // Eight state machines: a ninth use of PIO has none, and all nine are named.
  const pio = (n: number) => optionsOf('RP2040', { uses: Array.from({ length: n }, (_, i) => use(`p${i}`, 'PIO', 'IO')) });
  plan(pio(8));
  assert.equal(clash(pio(9)).length, 9);
});

test('ESP32: input-only pins, pins to avoid, and Wi-Fi', () => {
  const list = optionsOf('ESP32-WROOM-32E', {
    uses: [
      use('radio', 'SPI', 'SCK MISO MOSI CS'),
      use('sensor', 'I2C', 'SDA SCL'),
      use('motor', 'Motor PWM', 'UH UL VH VL WH WL'),
      use('button', 'GPIO', 'IN'),
      use('gps', 'UART', 'TX RX'),
      use('volts', 'ADC', 'IN'),
    ],
    features: ['Wi-Fi'],
  });
  const p = plan(list);
  assert.match(p['volts.IN'], /ADC1_/);
  assert.doesNotMatch(p['gps.TX'], /UART0/);
  const { pkg } = known.get('ESP32-WROOM-32E')!;
  for (const [id, v] of Object.entries(p)) {
    const pad = pkg.pins[v.split(' ')[0]];
    assert.equal(list.find(c => c.id === id)!.options.find(o => `${o.pins[0]} ${o.function}` === v)!.avoid, undefined, `${id} on ${pad}`);
    if (!/MISO|RX|IN$/.test(id)) assert.ok(!['GPIO34', 'GPIO35', 'GPIO36', 'GPIO39'].includes(pad), `${id} on ${pad}`);
  }

  // Six ADC1 pins on the module; with Wi-Fi on, a seventh input has no pin.
  const adc = (n: number, features: string[]) =>
    optionsOf('ESP32-WROOM-32E', { uses: Array.from({ length: n }, (_, i) => use(`a${i}`, 'ADC', 'IN')), features });
  plan(adc(7, []));
  const s = solve(adc(7, ['Wi-Fi']));
  assert.ok(!s.ok && 'clash' in s);
  assert.deepEqual(s.notes, ['ADC2 is not free: Wi-Fi uses it.']);
});

test('RP2350B: a PIO block reaches 32 pins, the lower or the upper ones', () => {
  const io = (name: string, pin: string, on: string): Use => ({ name, kind: 'PIO', on, signals: [{ signal: 'IO', at: [pin], locked: true }] });
  const uses = (a: string, b: string) => optionsOf('RP2350B', { uses: [io('low', '77', a), io('high', '58', b)] }); // GPIO0 and GPIO47
  assert.deepEqual(clash(uses('PIO0SM0', 'PIO0SM1')), ['low.IO', 'high.IO']);
  plan(uses('PIO0SM0', 'PIO1SM0'));
  const both = clashes(uses('PIO0SM0', 'PIO0SM1').map(c => ({ id: c.id, option: c.options[0] })));
  assert.equal(both[0].why, 'both need PIO0 reach, one for GPIO0 to 31 and one for GPIO16 to 47');

  // A row is within one or the other, whichever pad it starts on.
  const row = (width: number) => optionsOf('RP2350B', { uses: [{ name: 'leds', kind: 'PIO', signals: [{ signal: 'IO', width }] }] })[0].options;
  const reach = new Set(row(20).map(o => `${o.pins[0]} ${o.takes[`${o.function.slice(0, 4)} reach`]}`));
  assert.ok(reach.has('77 GPIO0 to 31')); // from GPIO0 on
  assert.ok(reach.has('25 GPIO16 to 47')); // from GPIO24 on
  assert.ok(row(32).length && !row(33).length);
});

test('ESP32-S3: what the memory inside takes, its supply, and the second ADC', () => {
  const out = (part: string, pin: string, more: Partial<Use['signals'][0]> = {}) =>
    optionsOf(part, { uses: [{ name: 'x', kind: 'GPIO', signals: [{ signal: 'OUT', at: [pin], locked: true, holds: 'nothing', ...more }] }] })[0];
  assert.equal(out('ESP32-S3-WROOM-1-N8R8', '28').notes[0], "GPIO35 is not free: the module's PSRAM uses it.");
  assert.match(out('ESP32-S3R8V', '36').options[0].avoid!, /1\.8 V/); // GPIO48
  assert.equal(out('ESP32-S3', '36').options[0].avoid, undefined);

  // GPIO45 high at reset means a flash at 1.8 V, unless the fuses say what it gets. In a chip with PSRAM they do.
  assert.equal(out('ESP32-S3', '51', { holds: 'high' }).options.length, 0);
  assert.equal(out('ESP32-S3R8V', '51', { holds: 'high' }).options[0].avoid, undefined);

  // GPIO18 moves by itself at power-up: bad for a gate that must stay off, and nothing to an LED.
  assert.equal(out('ESP32-S3', '24').options[0].avoid, undefined);
  assert.equal(
    out('ESP32-S3', '24', { needs: 'low' }).options[0].avoid,
    'GPIO18 goes high for a moment at power-up, but this signal must stay low.',
  );

  const adc2 = (features: string[]) =>
    optionsOf('ESP32-S3', { uses: [use('volts', 'ADC', 'IN')], features })[0].options.filter(o => o.function.startsWith('ADC2')).length;
  assert.equal(adc2([]), 10);
  assert.equal(adc2(['Wi-Fi']), 0);
});

test('ESP32-C3 and C6: USB, the pins of the start, and the one that powers the flash', () => {
  for (const [part, dm, dp, boot, supply, pad] of [
    ['ESP32-C3', '25', '26', '15', '18', 'GPIO11'],
    ['ESP32-C6', '18', '19', '15', '23', 'GPIO27'],
  ]) {
    const usb = optionsOf(part, { uses: [use('usb', 'USB', 'DP DM')] });
    assert.deepEqual(Object.values(plan(usb)), [`${dp} USB_D+`, `${dm} USB_D-`]);
    assert.ok(usb.every(c => c.options.every(o => !o.avoid)));

    const out = (pin: string, holds: 'low' | 'high' | 'nothing', config?: string[]) =>
      optionsOf(part, { uses: [{ name: 'x', kind: 'GPIO', signals: [{ signal: 'OUT', at: [pin], locked: true, holds }] }], config })[0];
    assert.equal(out(dp, 'nothing').options[0].avoid, 'Used to load and debug firmware over USB.');
    assert.equal(out(boot, 'low').options.length, 0);
    assert.equal(out(boot, 'high').options[0].avoid, undefined);
    assert.deepEqual(out(supply, 'nothing').notes, [`The setting "VDD_SPI as GPIO" would free ${pad}.`]);
    assert.equal(out(supply, 'nothing', ['VDD_SPI as GPIO']).options.length, 1);
  }
});

test('pins that are read at reset, or do something of their own then', () => {
  const pad = (part: string, id: string, need: Need) => {
    const list = optionsOf(part, need);
    const { pkg } = known.get(part)!;
    const at = (name: string) => list.find(c => c.id === id)!.options.find(o => pkg.pins[o.pins[0]] === name);
    return { at, notes: list.flatMap(c => c.notes).join('\n'), list };
  };
  // BOOT0 of an STM32 must be low. A CAN transceiver holds RX high, so the loader would start.
  const can = { uses: [use('can', 'CAN', 'TX RX'), use('usb', 'USB', 'DP DM')] };
  const rx = pad('STM32G431CBU6', 'can.RX', can);
  assert.equal(rx.at('PB8'), undefined);
  assert.match(rx.notes, /PB8 is read at reset, and is high then: the loader starts .* The setting "BOOT0 pin off" changes that/);
  assert.deepEqual(clash(rx.list).map(id => id.split('.')[0]), ['can', 'usb']);
  // With the option byte the pin is like any other.
  const freed = pad('STM32G431CBU6', 'can.RX', { ...can, config: ['BOOT0 pin off'] });
  assert.equal(freed.at('PB8')!.avoid, undefined);
  assert.match(plan(freed.list)['can.RX'], /^46 /);
  assert.throws(() => pad('RP2040', 'can.RX', { uses: [], config: ['BOOT0 pin off'] }), /has no setting/);

  // The ESP32's GPIO0 is the other way round: it can't be low. What nobody knows is only to avoid.
  const io = (signal: Partial<Use['signals'][0]>, config?: string[]) =>
    pad('ESP32-WROOM-32E', 'x.IO', { uses: [{ name: 'x', kind: 'GPIO', signals: [{ signal: 'IO', ...signal }] }], config }).at;
  assert.equal(io({ holds: 'low' })('GPIO0'), undefined);
  assert.equal(io({ holds: 'high' })('GPIO0')!.avoid, undefined);
  assert.equal(io({ holds: 'nothing' })('GPIO0')!.avoid, undefined); // its own pull-up does it
  assert.match(io({})('GPIO0')!.avoid!, /^GPIO0 is read at reset\. If low, the chip waits/);
  // GPIO12 can't be high, unless a fuse sets the flash's supply for good.
  assert.equal(io({ holds: 'high' })('GPIO12'), undefined);
  assert.equal(io({ holds: 'high' }, ['Flash supply fused'])('GPIO12')!.avoid, undefined);
  // GPIO15 may be low: it only silences the boot messages.
  assert.match(io({ holds: 'low' })('GPIO15')!.avoid!, /no boot messages/);

  // A gate that must be low until the firmware runs: not on a pin that sends something, better not on a pull-up.
  assert.equal(io({ needs: 'low' })('GPIO1'), undefined);
  assert.match(io({ needs: 'low' })('GPIO14')!.avoid!, /pulled up until the firmware runs/);
  assert.equal(io({ needs: 'low' })('GPIO13')!.avoid, undefined);
  assert.equal(io({ needs: 'low', holds: 'low' })('GPIO14')!.avoid, undefined); // the board has a resistor for it

  // The STM32's reset pin is a pin like any other only with its option byte.
  const led = { uses: [use('led', 'GPIO', 'OUT')] };
  assert.equal(pad('STM32G431CBU6', 'led.OUT', led).at('PG10'), undefined);
  assert.ok(pad('STM32G431CBU6', 'led.OUT', { ...led, config: ['Reset pin off'] }).at('PG10'));
});

test('a locked signal stays, and what the pins have now can be checked', () => {
  const list = optionsOf('STM32G431CBU6', {
    uses: [{ name: 'led', kind: 'PWM', signals: [{ signal: 'OUT', at: ['13'], function: 'TIM2_CH1', locked: true }] }],
  });
  assert.deepEqual(list[0].options.map(o => `${o.pins} ${o.function} ${o.set}`), ['13 TIM2_CH1 AF1']);
  const [a, b] = optionsOf('STM32G431CBU6', { uses: [use('x', 'PWM', 'OUT'), use('y', 'PWM', 'OUT')] });
  const at = (c: Choice, fn: string, pin: string) => ({ id: c.id, option: c.options.find(o => o.function === fn && o.pins[0] === pin)! });
  assert.deepEqual(clashes([at(a, 'TIM2_CH1', '8'), at(b, 'TIM2_CH1', '13')]), [
    { between: ['x.OUT', 'y.OUT'], why: 'both need TIM2_CH1' },
  ]);
});

test("the router's list: its shape, and no pin to avoid but the design's own", () => {
  const list = optionsOf('ESP32-WROOM-32E', { uses: [use('led', 'GPIO', 'OUT@24')] });
  const uses = routerUses(list);
  assert.deepEqual(uses[0].at, ['24']);
  const pins = uses[0].options.map(o => o.pins[0]);
  assert.ok(pins.includes('24') && !pins.includes('25') && !pins.includes('14'));
  assert.deepEqual(Object.keys(uses[0].options[0]).sort(), ['function', 'pins', 'takes']);
  assert.throws(() => routerUses(optionsOf('RP2040', { uses: [use('led', 'GPIO', 'OUT')] })), /has no pin yet/);
});

test('the solver agrees with trying everything', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let fits = 0;
  for (let round = 0; round < 400; round++) {
    const list: Choice[] = Array.from({ length: 2 + random(3) }, (_, i) => ({
      id: `s${i}`,
      at: random(2) ? [`${random(5)}`] : [],
      notes: [],
      options: Array.from({ length: 1 + random(4) }, (): Option => ({
        pins: [`${random(5)}`],
        function: 'F',
        takes: Object.fromEntries(Array.from({ length: random(3) }, () => [`T${random(3)}`, `${random(3)}`])),
        ...(random(4) === 0 && { avoid: 'no' }),
      })),
    }));
    const cost = (c: Choice, o: Option) => (o.pins[0] === c.at[0] ? 0 : (o.avoid ? 100 : 0) + (c.at.length ? 1 : 0));
    let best = Infinity;
    const all = (i: number, picks: { id: string; option: Option }[], spent: number): void => {
      if (i === list.length) best = Math.min(best, clashes(picks).length ? Infinity : spent);
      else for (const o of list[i].options) all(i + 1, [...picks, { id: list[i].id, option: o }], spent + cost(list[i], o));
    };
    all(0, [], 0);
    const s = solve(list);
    assert.equal(s.ok, best < Infinity, `round ${round}`);
    if (!s.ok) continue;
    fits++;
    assert.ok(s.best);
    assert.deepEqual(clashes(s.picks), []);
    assert.equal(s.picks.reduce((sum, p, i) => sum + cost(list[i], p.option), 0), best, `round ${round}`);
  }
  assert.ok(fits > 50 && fits < 390, `${fits} of 400 fit`);
});
