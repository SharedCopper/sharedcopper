// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The modules against the makers' own tables (datasheets/, read out of the PDFs by scripts/datasheet-tables.py), both
// ways: nothing the datasheet lacks, and nothing left out but what is named here.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Chip, Package } from '../format.ts';
import { chipOf } from '../modules/index.ts';

const read = (name: string) =>
  readFileSync(new URL(`datasheets/${name}.txt`, import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter(l => l && !l.startsWith('#'))
    .map(l => l.split(' '));
/** Those with a table here: one STM32 for all of them, which are made the same way. */
const chips = await Promise.all(['STM32G431CBU6', 'RP2040', 'ESP32-WROOM-32E'].map(async part => (await chipOf(part))!.chip));
const chip = (name: string): Chip => chips.find(c => c.name === name)!;
const squash = (s: string) => s.replaceAll('_', '');
const same = (what: string, ours: Iterable<string>, theirs: Iterable<string>) =>
  assert.deepEqual([...new Set(ours)].sort(), [...new Set(theirs)].sort(), what);
const pinsOf = (pkg: Package) => Object.entries(pkg.pins).map(([pin, pad]) => `${squash(pad)} ${pin}`);

test('what the pads do at reset', () => {
  // A pad with no pull in the datasheet floats. The ESP32's GPIO1 has a pull-up during reset, then sends the boot messages.
  const drives: Record<string, string[]> = { ESP32: ['GPIO1'], STM32G431: [], RP2040: [] };
  // The STM32's reset pin has its pull-up in table 11.
  const elsewhere = ['PG10 Pull-Up'];
  for (const c of chips) {
    const theirs = read(c.name.toLowerCase()).filter(r => r[0] === 'RESET').map(([, pad, pull]) => `${pad} ${pull}`);
    const ours = Object.entries(c.pads).flatMap(([pad, { startup }]) =>
      startup?.idle ? [`${squash(pad)} ${startup.idle === 'pulled down' ? 'Pull-Down' : 'Pull-Up'}`] : [],
    );
    same(c.name, ours.filter(x => !elsewhere.includes(x)), theirs);
    same(c.name, Object.keys(c.pads).filter(p => c.pads[p].startup?.idle === 'driven'), drives[c.name]);
  }
  // ESP32 datasheet, table 3-1; DS12589, 3.7; RP2040 datasheet, 2.8.1.
  const readAtReset = (name: string) => Object.entries(chip(name).pads).filter(([, p]) => p.startup?.low || p.startup?.high).map(([pad]) => pad);
  same('ESP32', readAtReset('ESP32'), ['GPIO0', 'GPIO2', 'GPIO5', 'GPIO12', 'GPIO15']);
  same('STM32G431', readAtReset('STM32G431'), ['PB8']);
  same('RP2040', readAtReset('RP2040'), ['QSPI_CSn']);
});

test('RP2040: functions and pins', async () => {
  const c = chip('RP2040');
  const rows = read('rp2040');
  const gpios = rows.filter(r => r[0] === 'GPIO');
  assert.equal(gpios.length, 30);
  for (const [, n, ...cells] of gpios) {
    const ours = c.pads[`GPIO${n}`].functions
      .filter(f => f.set)
      .map(f => `${f.set!.slice(1)}=${squash(f.name === 'GPIO' ? 'SIO' : f.name.replace(/SM\d_IO$/, ''))}`);
    same(`GPIO${n}`, ours, cells);
  }
  const pins = rows.filter(r => r[0] === 'PIN');
  same('pins', pinsOf((await chipOf('RP2040'))!.pkg), pins.map(([, pad, pin]) => `${pad.split('/')[0]} ${pin}`));
  same(
    'ADC',
    Object.entries(c.pads).flatMap(([pad, { functions }]) =>
      functions.filter(f => f.name.startsWith('ADC')).map(f => `${pad}/${f.name.replace('_IN', '')}`),
    ),
    pins.map(p => p[1]).filter(p => p.includes('/')),
  );
});

test('STM32G431: functions and pins', () => {
  const c = chip('STM32G431');
  const rows = read('stm32g431');
  // The datasheet's names for functions that ST's own data calls something else.
  const names: Record<string, string> = {
    'SYS_JTMS-SWDIO': 'SWDIO-JTMS',
    'SYS_JTCK-SWCLK': 'SWCLK-JTCK',
    'SYS_JTDO-SWO': 'JTDO-TRACESWO',
    SYS_TRACECLK: 'TRACECK',
    CRS_SYNC: 'USBCRSSYNC',
    I2S_CKIN: 'I2SCKIN',
    UCPD1_FRSTX1: 'UCPD1FRSTX',
    UCPD1_FRSTX2: 'UCPD1FRSTX',
  };
  const plain = (n: string) =>
    names[n] ??
    squash(
      n
        .replace(/^(SYS|RCC)_/, '')
        .replace(/^(USART\d)_NSS$/, '$1_CTS')
        .replace(/^(\w+)_(RTS|DE)$/, '$1_RTSDE')
        .replace(/_VIN([MP])(\d|_SEC)$/, '_VIN$1'),
    );
  const own = (pad: string, af: boolean) =>
    c.pads[pad].functions.filter(f => f.name !== 'GPIO' && !f.name.startsWith('EXTI') && !!f.set === af);

  const af = rows.filter(r => r[0] === 'AF');
  same('pads', Object.keys(c.pads), af.map(r => r[1]));
  for (const [, pad, ...cells] of af) {
    const theirs = cells.flatMap(x => {
      const [n, fns] = x.split('=');
      return fns.split('/').map(f => `${n}=${f}`);
    });
    same(
      `${pad} alternate functions`,
      own(pad, true).map(f => `${f.set!.slice(2)}=${plain(f.name)}`),
      theirs.filter(x => !x.endsWith('=EVENTOUT')),
    );
  }

  const pins = rows.filter(r => r[0] === 'PIN');
  same('pads', Object.keys(c.pads), pins.map(r => r[1]));
  const packages = ['UFQFPN32', 'LQFP32', 'UFQFPN48', 'LQFP48', 'WLCSP49', 'LQFP64', 'UFBGA64', 'LQFP80', 'LQFP100'];
  same('packages', c.packages.map(p => p.name), packages);
  packages.forEach((name, i) => {
    const theirs = pins.map(r => `${r[1]} ${r[2].split(',')[i]}`).filter(p => !p.endsWith(' -'));
    // Misprinted: a WLCSP49 has balls A1 to G7. ST's own data and KiCad have A4.
    if (name === 'WLCSP49') theirs[theirs.indexOf('PB5 A43')] = 'PB5 A4';
    same(name, pinsOf(c.packages.find(p => p.name === name)!), theirs);
  });
  for (const [, pad, , ...extra] of pins)
    same(
      `${pad} additional functions`,
      own(pad, false).map(f => plain(f.name)),
      extra.filter(n => n !== 'NRST').flatMap(n => (n.startsWith('ADC12') ? [n.replace('12', '1'), n.replace('12', '2')] : [n])),
    );
});

test('ESP32: wired functions, matrix signals, and pins', async () => {
  const c = chip('ESP32');
  const rows = read('esp32');
  // The datasheet's names in ESP-IDF's words, as the module has them.
  const idf = (n: string) =>
    n
      .replace(/^CLKOUT\d$/, 'I2SMCK')
      .replace(/^U(\d)(?=[RTC])/, 'UART$1')
      .replace(/^HSPI/, 'SPI2')
      .replace(/^VSPI/, 'SPI3')
      .replace(/^SPI(?=[A-Z])/, 'FLASH');
  // Left out: the SD host's port 1, and quad SPI's two extra lines.
  const leftOut = /^\d=(GPIO|HS1|[HV]SPI(HD|WP)$)/;

  const pads = rows.filter(r => r[0] === 'PAD');
  same('pads', Object.keys(c.pads), pads.map(r => r[1]));
  for (const [, pad, , ...cells] of pads) {
    const { functions } = c.pads[pad];
    const theirs = cells.map(x => x.split(':')[0]).filter(x => !leftOut.test(x));
    const flash = theirs.some(x => /=SPI/.test(x));
    const ours = functions
      .filter(f => !f.set?.startsWith('GPIO matrix') && !f.name.startsWith('GPIO'))
      .map(f => {
        const mux = /^IO MUX function (\d)/.exec(f.set ?? '')?.[1];
        return `${mux ? `${mux}=` : ''}${squash(f.name).replace(/^I2S\dMCK$/, 'I2SMCK')}`;
      });
    same(
      `${pad} wired`,
      ours,
      theirs.filter(x => !flash || /=SPI/.test(x)).map(x => x.replace(/(?<==).*/, idf)),
    );
    const drives = cells.some(x => /=GPIO.*:.*O/.test(x));
    assert.equal(functions.some(f => f.name === 'GPIO'), drives && !flash, `${pad} as an output`);
    assert.equal(functions.some(f => f.name === 'GPIO_IN'), !drives, `${pad} as an input only`);
  }

  const matrix = new Map(rows.filter(r => r[0] === 'MATRIX').map(([, n, input, output]) => [n, { input, output }]));
  // The datasheet has "92 rmt_sig_out6" and no 93; ESP-IDF's gpio_sig_map.h has 92 rmt_sig_out5, 93 rmt_sig_out6.
  assert.equal(matrix.get('92')?.output, 'rmtsigout6');
  matrix.set('92', { input: '—', output: 'rmtsigout5' });
  matrix.set('93', { input: '—', output: 'rmtsigout6' });
  const inputs = new Set(c.pads.GPIO34.functions.map(f => f.name)); // an input-only pad has just the inputs
  const seen = new Set<string>();
  for (const { functions } of Object.values(c.pads))
    for (const { name, set } of functions) {
      const m = /^GPIO matrix signal (\d+) \((.*)\)$/.exec(set ?? '');
      if (!m || seen.has(name)) continue;
      seen.add(name);
      const row = matrix.get(m[1]);
      const signal = squash(m[2]);
      if (name === 'EMAC_MDIO') assert.deepEqual(row, { input: 'emacmdii', output: 'emacmdoo' });
      else {
        const cell = (inputs.has(name) ? row?.input : row?.output)?.replace(/outmux$/, 'out');
        assert.ok([signal, `${signal}in`, `${signal}out`, `${signal}o`].includes(cell ?? ''), `${name}: ${m[2]}, not ${cell}`);
      }
    }
  assert.equal(seen.size, 116);

  same('chip pins', pinsOf((await chipOf('ESP32-D0WD-V3'))!.pkg), pads.map(r => `${r[1]} ${r[2]}`));
  const module = rows.filter(r => r[0] === 'MODULE').map(r => `${r[1]} ${r[2]}`);
  same('module pins', pinsOf((await chipOf('ESP32-WROOM-32E'))!.pkg), module);
});
