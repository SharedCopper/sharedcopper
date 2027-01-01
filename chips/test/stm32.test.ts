// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What differs from one STM32 to the next: remaps instead of alternate functions, pins that join pads, lines that lack a
// peripheral of their die, and where ST's data is corrected.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chipOf, entries, load } from '../modules/index.ts';
import { choices, type Use } from '../options.ts';
import { apply, fromAlternates, readDraft, type Subject, work } from '../plan.ts';
import { solve } from '../solve.ts';

const use = (name: string, kind: string, signals: string): Use => ({
  name,
  kind,
  // "TX@42": it has to be on pin 42.
  signals: signals.split(' ').map(s => ({ signal: s.split('@')[0], ...(s.includes('@') && { at: [s.split('@')[1]], locked: true }) })),
});
const solved = async (part: string, ...uses: Use[]) => {
  const { chip, pkg } = (await chipOf(part))!;
  return solve(choices(chip, pkg, { uses }));
};
/** The plan as { "a.TX": "42 USART1_TX, USART1 full remap" }, or the signals that clash. */
const plan = async (part: string, ...uses: Use[]) => {
  const s = await solved(part, ...uses);
  if (!s.ok) return 'clash' in s ? s.clash : s;
  return Object.fromEntries(s.picks.map(p => [p.id, [`${p.option.pins} ${p.option.function}`, p.option.set].filter(Boolean).join(', ')]));
};

test('part numbers find their die and package', async () => {
  const name = async (part: string) => {
    const is = await chipOf(part);
    return is && `${is.chip.name} ${is.pkg.name} ${Object.keys(is.pkg.pins).length}`;
  };
  assert.equal(await name('STM32F103C8T6'), 'STM32F103 LQFP48 37');
  assert.equal(await name('STM32F103C8Tx'), 'STM32F103 LQFP48 37');
  assert.equal(await name('STM32H743ZIT6TR'), await name('STM32H743ZITx'));
  // The A at the end makes it another die, with its own functions.
  const [a, b] = [await chipOf('STM32L152C6TxA'), await chipOf('STM32L152C6Tx')];
  assert.notEqual(a!.chip, b!.chip);
  assert.equal(await name('STM32'), undefined);
  assert.equal(await name('STM32MP157'), undefined);
});

test('STM32F103: a peripheral moves as a whole', async () => {
  assert.deepEqual(await plan('STM32F103C8T6', use('a', 'UART', 'TX@42 RX')), {
    'a.TX': '42 USART1_TX, USART1 full remap',
    'a.RX': '43 USART1_RX, USART1 full remap',
  });
  // TX on PB6 and RX on PA10 would be two positions at once.
  assert.deepEqual(await plan('STM32F103C8T6', use('a', 'UART', 'TX@42 RX@31')), ['a.TX', 'a.RX']);
  // One that suits both channels, of the four TIM2 has; JTAG gives its pins up.
  assert.deepEqual(await plan('STM32F103C8T6', use('a', 'PWM', 'OUT@38'), use('b', 'PWM', 'OUT@12')), {
    'a.OUT': '38 TIM2_CH1, TIM2 partial remap 1, JTAG off (SWJ_CFG)',
    'b.OUT': '12 TIM2_CH3, TIM2 partial remap 1',
  });
  // (every position has a name people can read)
  for (const entry of entries.filter(e => e.parts[0].startsWith('STM32F1')))
    for (const { functions } of Object.values((await load(entry)).pads))
      for (const { set } of functions.flatMap((f): { set?: string }[] => f.ways ?? [f]))
        assert.match(set ?? '', /^((no [A-Z\d]+|[A-Z\d]+( full| partial)?) remap( \d)?)?(, )?(JTAG off \(SWJ_CFG\))?$/);
  // USB and CAN share their memory.
  assert.ok(Array.isArray(await plan('STM32F103C8T6', use('usb', 'USB', 'DP DM'), use('can', 'CAN', 'RX TX'))));
});

test('pins that join several pads', async () => {
  // Eight pins: the reset pin is four more pads, once it isn't the reset pin.
  const s = await solved('STM32G030J6M6', use('led', 'GPIO', 'OUT@4'));
  assert.ok(!s.ok && 'notes' in s);
  assert.ok(s.notes.includes('The setting "Reset pin off" would free PA0.'), s.notes.join(' '));
  assert.deepEqual(await plan('STM32G030J6M6', use('u', 'UART', 'TX RX'), use('swd', 'SWD', 'SWDIO SWCLK')), {
    'u.TX': '5 USART1_TX, AF1, PA11_RMP = 1',
    'u.RX': '6 USART1_RX, AF1, PA12_RMP = 1',
    'swd.SWDIO': '7 SYS_SWDIO, AF0',
    'swd.SWCLK': '8 SYS_SWCLK, AF0',
  });
  // PA11 and PA12 take the place of PA9 and PA10: USB or the UART.
  assert.ok(Array.isArray(await plan('STM32F042F6P6', use('usb', 'USB', 'DP DM'), use('u', 'UART', 'TX@17 RX@18'))));
  const { chip, pkg } = (await chipOf('STM32F042F6P6'))!;
  assert.equal(chip.pads[pkg.pins[1]].startup?.needs, 'low');
});

test('a line has what its datasheet says, not all of its die', async () => {
  const has = async (part: string, pad: string, fn: string) => (await chipOf(part))!.chip.pads[pad].functions.find(f => f.name === fn);
  assert.ok((await chipOf('STM32F051C8T6'))!.chip.kinds.DAC);
  assert.ok(!(await chipOf('STM32F030C8T6'))!.chip.kinds.DAC);
  // Where ST's data differs from the datasheet.
  assert.equal((await has('STM32L4R5ZITx', 'PA6', 'TIM1_BKIN'))?.set, 'AF1');
  assert.equal((await has('STM32F042C6Tx', 'PA9', 'RCC_MCO'))?.set, 'AF5');
  assert.equal((await has('STM32G071CBTx', 'PC6', 'UCPD1_FRSTX1'))?.set, 'AF0');
  assert.equal((await has('STM32F100C8Tx', 'PB10', 'CEC'))?.set, 'CEC full remap');
  const comp = await has('STM32F051C8Tx', 'PA0', 'COMP1_INM');
  assert.ok(comp && !comp.set);
  assert.ok(await has('STM32G431CBTx', 'PB7', 'SYS_PVD_IN'));
  assert.ok(!(await has('STM32G431CBTx', 'PA10', 'SYS_PVD_IN')));
  assert.ok(await has('STM32F722ZETx', 'PA5', 'USB_OTG_HS_ULPI_CK'));
  assert.ok(!(await has('STM32F723ZETx', 'PA5', 'USB_OTG_HS_ULPI_CK')));
});

test('USB: both lines on the same port', async () => {
  assert.deepEqual(await plan('STM32F407VGT6', use('usb', 'USB', 'DP@71 DM')), {
    'usb.DP': '71 USB_OTG_FS_DP, AF10',
    'usb.DM': '70 USB_OTG_FS_DM, AF10',
  });
  assert.deepEqual(await plan('STM32F407VGT6', use('usb', 'USB', 'DP@71 DM@53')), ['usb.DP', 'usb.DM']);
});

test("KiCad's own spelling of a function is read and written", async () => {
  const subject = async (part: string, pins: Record<string, { alt?: string; alternates: string[] }>): Promise<Subject> => {
    const { chip, pkg } = (await chipOf(part))!;
    return { chip, pkg, pins: Object.keys(pkg.pins).map(number => ({ number, net: '', alt: '', ...(pins[number] ?? { alternates: [] }) })) };
  };
  // An older name of ST's, and a pin that joins two pads.
  const cases: [part: string, pad: string, fn: string, kicad: string, kind: string, signal: string][] = [
    ['STM32H563ZIT6', 'PA1', 'ETH_RMII_REF_CLK', 'ETH_REF_CLK', 'Ethernet RMII', 'CLK_IN'],
    ['STM32G030J6M6', 'PA9-PA11', 'USART1_TX', 'USART1_TX (PA9)', 'UART', 'TX'],
  ];
  for (const [part, pad, fn, kicad, kind, signal] of cases) {
    const { chip, pkg } = (await chipOf(part))!;
    assert.ok(chip.kinds[kind][signal], `${kind} has ${Object.keys(chip.kinds[kind])}`);
    const pin = Object.keys(pkg.pins).find(p => pkg.pins[p].split(' ').includes(pad))!;
    const bare = await subject(part, { [pin]: { alternates: [kicad] } });
    const draft = { uses: [{ name: 'x', kind, signals: [{ signal, to: { pins: [pin], function: fn } }] }], chip: [] };
    const a = apply(bare, draft, work(bare, draft), { uses: [], chip: [] });
    assert.deepEqual(a.alts, { [pin]: kicad });
    assert.doesNotMatch(a.field, /\(/);
    const sheet = await subject(part, { [pin]: { alt: kicad, alternates: [kicad] } });
    const back = readDraft(sheet, a.field);
    assert.equal(back.draft.uses[0].signals[0].function, fn);
    assert.deepEqual(apply(sheet, back.draft, work(sheet, back.draft), back.draft).alts, {});
    assert.deepEqual(fromAlternates(sheet).uses.map(u => u.signals[0].function), [fn]);
  }
});
