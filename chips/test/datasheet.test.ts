// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The modules against the makers' own tables (datasheets/, read out of the PDFs by scripts/datasheet-tables.py), both
// ways: nothing the datasheet lacks, and nothing left out but what is named here.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Chip, Package } from '../format.ts';
import { chipOf } from '../modules/index.ts';
import nrf54l15 from '../modules/nrf54l15.ts';

const read = (name: string) =>
  readFileSync(new URL(`datasheets/${name}.txt`, import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter(l => l && !l.startsWith('#'))
    .map(l => l.split(' '));
/** Those with a table here: one STM32 for all of them, which are made the same way. */
const parts = [
  ...['STM32G431CBU6', 'RP2040', 'RP2350A', 'RP2350B', 'ESP32-WROOM-32E'],
  ...['ESP32-S2', 'ESP32-S3', 'ESP32-C3', 'ESP32-C5', 'ESP32-C6', 'ESP32-H2', 'ESP32-P4'],
];
const chips = await Promise.all(parts.map(async part => (await chipOf(part))!.chip));
const chip = (name: string): Chip => chips.find(c => c.name === name)!;
const squash = (s: string) => s.replaceAll('_', '');
const same = (what: string, ours: Iterable<string>, theirs: Iterable<string>) =>
  assert.deepEqual([...new Set(ours)].sort(), [...new Set(theirs)].sort(), what);
const pinsOf = (pkg: Package) => Object.entries(pkg.pins).map(([pin, pad]) => `${squash(pad)} ${pin}`);

test('what the pads do at reset', () => {
  // A pad with no pull in the datasheet floats. An ESP32's serial output has a pull-up during reset, then sends the boot
  // messages.
  const drives: Record<string, string> = {
    ...{ ESP32: 'GPIO1', 'ESP32-S2': 'GPIO43', 'ESP32-S3': 'GPIO43', 'ESP32-C3': 'GPIO21' },
    ...{ 'ESP32-C5': 'GPIO11', 'ESP32-C6': 'GPIO16', 'ESP32-H2': 'GPIO24', 'ESP32-P4': 'GPIO37' },
  };
  // The STM32's reset pin has its pull-up in table 11, and MTCK has one in a note under the ESP32-S3's and C3's tables.
  const elsewhere = ['STM32G431 PG10 Pull-Up', 'ESP32-S3 GPIO39 Pull-Up', 'ESP32-C3 GPIO6 Pull-Up'];
  // The serial outputs of these two have no pull in the tables.
  elsewhere.push('ESP32-C5 GPIO11 Pull-Up', 'ESP32-P4 GPIO37 Pull-Up');
  for (const c of chips) {
    const rows = read(c.name.toLowerCase().replace(/^(rp2350)[ab]$/, '$1')).filter(r => r[0] === 'RESET');
    const theirs = rows.map(([, pad, pull]) => `${pad.replace('QSPISS', 'QSPICSn')} ${pull}`);
    const ours = Object.entries(c.pads).flatMap(([pad, { startup }]) =>
      startup?.idle ? [`${squash(pad)} ${startup.idle === 'pulled down' ? 'Pull-Down' : 'Pull-Up'}`] : [],
    );
    const more = c.name === 'RP2350A' ? theirs.filter(x => Number(/^GPIO(\d+)/.exec(x)?.[1]) >= 30) : [];
    same(c.name, ours.filter(x => !elsewhere.includes(`${c.name} ${x}`)), theirs.filter(x => !more.includes(x)));
    same(c.name, Object.keys(c.pads).filter(p => c.pads[p].startup?.idle === 'driven'), drives[c.name] ? [drives[c.name]] : []);
  }
  // ESP32 datasheet, table 3-1; DS12589, 3.7; RP2040 datasheet, 2.8.1; RP2350 datasheet, 5.2.
  const readAtReset = (name: string) => Object.entries(chip(name).pads).filter(([, p]) => p.startup?.low || p.startup?.high).map(([pad]) => pad);
  same('ESP32', readAtReset('ESP32'), ['GPIO0', 'GPIO2', 'GPIO5', 'GPIO12', 'GPIO15']);
  same('STM32G431', readAtReset('STM32G431'), ['PB8']);
  for (const c of ['RP2040', 'RP2350A', 'RP2350B']) same(c, readAtReset(c), ['QSPI_CSn']);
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

for (const letter of ['A', 'B'])
  test(`RP2350${letter}: functions and pins`, async () => {
    const c = chip(`RP2350${letter}`);
    const rows = read('rp2350');
    const plain = (f: { name: string }) =>
      f.name === 'GPIO'
        ? 'SIO'
        : squash(f.name.replace(/SM\d_IO$/, '').replace(/^HSTX_D\d$/, 'HSTX').replace(/^TRACE_D(?=\d)/, 'TRACEDATA').replace('QSPI_CSn', 'QMICS0n').replace(/^QSPI_/, 'QMI'));
    const gpios = rows.filter(r => r[0] === 'GPIO').slice(0, letter === 'A' ? 30 : 48);
    same('GPIOs', Object.keys(c.pads).filter(p => p.startsWith('GPIO')), gpios.map(r => `GPIO${r[1]}`));
    const bank1 = rows.filter(r => r[0] === 'BANK1');
    assert.equal(bank1.length, 8);
    for (const [bank, n, ...cells] of [...gpios, ...bank1]) {
      // (Table 5 has the clock as QSPI_SCK, the pin tables as QSPI_SCLK)
      const pad = bank === 'GPIO' ? `GPIO${n}` : n.replace(/^(QSPI|USB)/, '$1_').replace('SCK', 'SCLK');
      const ours = c.pads[pad].functions.filter(f => f.set).map(f => `${f.set!.slice(1)}=${plain(f).replace('QMISCLK', 'QMISCK')}`);
      same(pad, ours, cells);
    }

    const pins = rows.filter(r => r[0] === 'PIN').map(([, pad, a, b]) => [pad, letter === 'A' ? a : b]).filter(([, pin]) => pin !== '-');
    const pkg = (await chipOf(`RP2350${letter}`))!.pkg;
    same('pins', pinsOf(pkg), pins.map(([pad, pin]) => `${pad.split('ADC')[0].replace('QSPISS', 'QSPICSn')} ${pin}`));
    same(
      'ADC',
      Object.entries(c.pads).flatMap(([pad, { functions }]) =>
        functions.filter(f => f.name.startsWith('ADC')).map(f => `${pad}${f.name.replace('_IN', '')}`),
      ),
      pins.map(p => p[0]).filter(p => p.includes('ADC')),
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
      .replace(/^SPI(?=[A-Z])/, 'FLASH')
      .replace(/^MT/, 'JTAGMT');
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

for (const [name, modules] of [
  ['ESP32-S3', ['WROOM-1', 'WROOM-2', 'MINI-1']],
  ['ESP32-C3', ['WROOM-02', 'MINI-1']],
  ['ESP32-C6', ['WROOM-1', 'MINI-1']],
  ['ESP32-S2', ['WROOM', 'WROVER', 'SOLO-2', 'MINI-1', 'MINI-2']],
  ['ESP32-H2', ['MINI-1', 'WROOM-02C']],
  ['ESP32-C5', ['WROOM-1', 'MINI-1']],
  ['ESP32-P4', []],
] as const)
  test(`${name}: wired functions, matrix signals, pins, and the start`, async () => {
    const c = chip(name);
    const rows = read(name.toLowerCase());
    const of = (what: string) => rows.filter(r => r[0] === what).map(r => r.slice(1));
    /** What the datasheet calls a function: our names are ESP-IDF's, and `set` has the signals. */
    const signals = (set = '') => [...set.matchAll(/(\d+) \(([^)]*)\)/g)].flatMap(([, n, s]) => s.split(', ').map(x => `${n} ${squash(x)}`));

    // Left out, as the modules say: eight data lines and the second flash bus, clock outputs, two modem lines, and the
    // analog comparators.
    const leftOut = /^\d=(SUBSPI|F?SPI2?(IO\d|DQS)|SPICLK[NP]DIFF|CLKOUT\d)|^LPUARTD[TS]RN$|^(ZCD|PADCOMP|ANACOMP)\d$/;
    /** The ESP32-P4's words for what the others have too. */
    const plain = (x: string) =>
      x
        .replace(/^(TOUCH|ADC\d)CHANNEL/, (_, what) => (what === 'TOUCH' ? what : `${what}CH`))
        .replace(/^USB1P1([NP])(\d)$/, (_, np, n) => `USB${n}D${np === 'N' ? '-' : '+'}`)
        .replace(/^LPUART([RT]XD)PAD$/, 'LPUART$1');
    same('pads', Object.keys(c.pads), of('PAD').map(r => r[0]));
    for (const [pad, ...cells] of of('PAD')) {
      const ours = c.pads[pad].functions
        .filter(f => !f.set?.startsWith('GPIO matrix') && !/^GPIO(_IN)?$/.test(f.name))
        .map(f => signals(f.set)[0]?.replace(' ', '=') ?? squash(f.name));
      const theirs = cells.map(x => x.split(':')[0]).filter(x => !leftOut.test(x));
      same(`${pad} wired`, ours, theirs.map(x => plain(x).replace(/^LP(UART|I2C)(.*?)N?$/, 'LP$10$2')));
    }

    // Left out of the matrix besides those: the flash bus (it stays on its own pads), a second clock for I2S to receive
    // with, what is no part of a use here (sigma-delta, Motor PWM's inputs, PARLIO, I3C), and what never leaves the chip.
    const unused = new RegExp(
      '^(-|—|SPI(Q|D|HD|WP|D\\d|DQS|CS\\d)(in|out)|SPICLKout|SUBSPI.*|FSPI(IO\\d|DQS)(in|out)|CLKOUTout\\d|U\\dD[ST]R(in|out)|' +
        // (the second SPI's lines for a display, and the parallel port of the ESP32-S2's I2S)
        'FSPI(HSYNC|VSYNC|DE|CD)out|SPI3(CD|DQS)out|I2S0([IO]DATA(in|out)\\d+|I[HV](SYNC|ENABLE))|' +
        'I2S\\d?I(BCK|WS)(in|out)|I2S\\d?(ISD\\din|OSD1out)|gpiosd\\dout|pwm\\d(sync|f|cap)\\din|parl.*|' +
        // (and of the ESP32-P4: its SD host's second four data lines, and the RMII data that its own pads have)
        'sdcard(cdata[4-7]2(in|out)|detect.*|int.*|writeprt.*)|sd(datastrobe|rstn|ccmdod).*|spi2(io\\d|dqs)(in|out)|gmac.*|' +
        'uart\\d(dsr|dtr|slpclk)(in|out)|i2s\\di(bck|ws)(in|out)|i2s\\d(isd|osd)\\d(in|out)|i3c.*|ulpi.*|emacptp.*|' +
        'pcntrstin\\d|cteant\\d+|constant\\dout|coregpio.*|anacomp\\dout|' +
        'twai\\d?(busoffon|clkout|standby)(out)?|sd-?host(ccmdod|card|data|rstn).*|sdiotohostintout|' +
        'siginfunc\\d*|(Core1|cpu|proalone)gpio(in|out)\\d|gpio(bt|wlan).*|antsel\\d+|usb.*|extadcstart)$',
    );
    const theirs = of('MATRIX').flatMap(([n, ...cells]) => cells.map(x => `${n} ${x.replace(/outmux$/, 'out')}`));
    const ours = Object.values(c.pads).flatMap(p => p.functions).flatMap(f => {
      return f.set?.startsWith('GPIO matrix') ? signals(f.set) : [];
    });
    const has = new Set(ours);
    same('matrix signals', ours, theirs.filter(x => has.has(x) || !unused.test(x.split(' ')[1].replace('pad', ''))));

    same('chip pins', pinsOf((await chipOf(name))!.pkg), of('PIN').filter(r => r[0] === '0').map(r => `${r[1]} ${r[2]}`));
    if (name === 'ESP32-C6')
      same('small chip pins', pinsOf((await chipOf('ESP32-C6FH4'))!.pkg), of('PIN').filter(r => r[0] === '1').map(r => `${r[1]} ${r[2]}`));
    for (const m of modules)
      same(m, pinsOf((await chipOf(`${name}-${m}`))!.pkg), of('MODULE').filter(r => r[0] === m.toLowerCase()).map(r => `${r[1]} ${r[2]}`));

    const startup = Object.entries(c.pads).flatMap(([pad, p]) => (p.startup ? [[pad, p.startup] as const] : []));
    same(
      'glitches',
      startup.flatMap(([pad, { glitch }]) => (glitch === 'both' ? ['low', 'high'] : glitch ? [glitch] : []).map(l => `${pad} ${l}`)),
      of('GLITCH').map(r => r.join(' ')),
    );
    // The first of each chooses where JTAG is, and only once a fuse for that is burned. The rest matter only when
    // another pad has already chosen a download, and the ESP32-C5's GPIO2 has no meaning in the datasheet.
    const idle: Record<string, string[]> = {
      ...{ 'ESP32-S3': ['GPIO3'], 'ESP32-C6': ['GPIO15'], 'ESP32-H2': ['GPIO25'] },
      ...{ 'ESP32-C5': ['GPIO7', 'GPIO26', 'GPIO2'], 'ESP32-P4': ['GPIO34', 'GPIO37', 'GPIO38'] },
    };
    same('read at reset', startup.filter(([, s]) => s.low || s.high).map(([pad]) => pad), of('STRAP').map(r => r[0]).filter(p => !idle[name]?.includes(p)));
  });

for (const part of ['nRF52840-QIAA', 'nRF52832-QFAA', 'nRF52810-QFAA', 'nRF54L15-QFAA'])
  test(`${part.slice(0, -5)}: what the pads have, the peripherals and their signals, and pins`, async () => {
    const { chip: c } = (await chipOf(part))!;
    const rows = read(c.name.toLowerCase());
    const of = (what: string) => rows.filter(r => r[0] === what).map(r => r.slice(1));
    const own = (pad: string) => c.pads[pad].functions.map(f => f.name);
    const last = (name: string) => name.split('_').at(-1)!;
    const L = c.name.startsWith('nRF54L');

    same('pads', Object.keys(c.pads), of('PAD').map(r => r[0]));
    for (const [pad, ...words] of of('PAD')) {
      // (TRACE_CLK is TRACECLK, TRACE_D0 is TRACEDATA0, and nRESET is RESET in the nRF52832's)
      const ours = own(pad)
        .filter(n => /^(SAADC|LFXO|NFCT|TRACE|RESET|FLPR|GRTC)_/.test(n) || (pad.startsWith('P2') && !n.startsWith('GPIO')))
        .map(n => n.replace(/^TRACE_(CLK|D(?=\d))/, (_, s) => `TRACE${s === 'D' ? 'DATA' : s}`))
        .map(n => n.replace('FLPR_', '').replace(/^(QSPI|GRTC|[A-Z]+\d\d)_/, '$1.'))
        .map(n => (n.includes('.') ? n : last(n)));
      // "SPIM00/20.SCK" is for two of them
      const theirs = words.flatMap(w => {
        const two = /^(\w+?)(\d\d)\/(\d\d)(\..*)$/.exec(w);
        return two ? [two[1] + two[2] + two[4], two[1] + two[3] + two[4]] : [w.replace(/^RESET$/, 'nRESET')];
      });
      same(pad, ours, theirs.filter(w => w !== 'CLOCK'));
      if (L) {
        const clocks = own(pad).filter(n => /^(SPI[MS]|TWI[MS]|PDM|I2S)\d+_(SCK|SCL|CLK|MCK)$/.test(n));
        assert.equal(clocks.length > 0, words.includes('CLOCK'), `${pad} as a clock`);
      }
    }

    // Which peripherals share an address, and so can't be used at once. SAADC, NFCT, and USBD have pins of their own, and
    // the comparators are left out.
    const at = new Map<string, string[]>();
    for (const [address, name] of of('ID').filter(r => !/COMP|SAADC|NFCT|USBD/.test(r[1])))
      at.set(address, [...(at.get(address) ?? []), name]);
    const shares = new Map<string, Set<string>>();
    for (const n of Object.keys(c.pads).flatMap(own).map(n => n.split('_')[0]).filter(n => /^(SPI|TWI|UARTE|PWM|PDM|I2S|QDEC|QSPI)/.test(n))) {
      const hardware = c.same?.[n] ?? n;
      shares.set(hardware, (shares.get(hardware) ?? new Set()).add(n));
    }
    same('hardware', [...shares.values()].map(s => [...s].sort().join(' ')), [...at.values()].map(s => s.sort().join(' ')));

    // The PSEL registers. Not among them: a cross-reference to OUT[n], SCK in the chapter about TWIM (a misprint), and
    // the nRF54L's MOSI and MISO, which its register tables call SDO and SDI.
    for (const [type, ...signals] of of('PSEL'))
      same(
        `${type} signals`,
        Object.values(c.pads)
          .flatMap(p => p.functions)
          .filter(f => new RegExp(`^${type}\\d*_`).test(f.name))
          .map(f => f.set!.replace(/^PSEL\.?/, '')),
        signals.filter(s => s !== 'OUT' && !(type === 'TWIM' && s === 'SCK') && !(L && /^(MOSI|MISO)$/.test(s))),
      );

    const packages = [...new Set(of('PIN').map(r => r[0]))];
    same('packages', c.packages.map(p => p.name.replace('-', '')), packages);
    for (const name of packages) {
      const pkg = c.packages.find(p => p.name.replace('-', '') === name)!;
      const here = Object.values(pkg.pins);
      const pins = of('PIN').filter(r => r[0] === name);
      same(name, pinsOf(pkg), pins.map(r => `${r[1]} ${r[2]}`));
      // Near the radio: the nRF52840 says so for each package, the others in a table for all
      const low = [...pins.filter(r => r[3] === 'LOW').map(r => r[1]), ...of('LOW').map(r => r[0]).filter(p => here.includes(p))];
      const near = here.filter(p => c.pads[p].functions.some(f => f.name === 'UARTE0_TXD' && f.avoid?.includes('radio')));
      same(`${name}, near the radio`, near, low);
    }
  });

test('nRF54L15: a peripheral has one port', () => {
  const ports: Record<string, string> = { '00': 'P2', 20: 'P1 P2', 21: 'P1 P2', 22: 'P1', 30: 'P0' };
  const seen = new Map<string, Set<string>>();
  for (const [pad, { functions }] of Object.entries(nrf54l15.pads))
    for (const { name, takes } of functions) {
      const instance = /^[A-Z0-9]*?[A-Z]\d\d(?=_)/.exec(name)?.[0];
      if (!instance) continue;
      const port = pad.slice(0, 2);
      seen.set(instance, (seen.get(instance) ?? new Set()).add(port));
      if (/^(SPI[MS]|UARTE)2[01]$/.test(instance)) assert.deepEqual(takes, { [`the port ${instance} is on`]: port }, name);
    }
  for (const [instance, on] of seen) {
    // (TWI, PWM, PDM, I2S, and QDEC have nothing on P2)
    const there = ports[instance.slice(-2)];
    assert.equal([...on].sort().join(' '), /^(SPI|UARTE)/.test(instance) ? there : there.slice(0, 2), instance);
  }
});
