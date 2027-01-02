// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes the tables of WCH's CH32V, CH32X, and CH32L (chips/modules/ch32/) from the CH32 RISC-V User Group's device data
// (MIT): https://github.com/ch32-riscv-ug/ch32-device-data, read from WCH's datasheets in both languages.
//
//   node chips/scripts/ch32-table.ts <folder with ch32-device-data>
//
// The datasheets' pin tables are for several parts at once, and name peripherals that some of them don't have. What a
// part has is in their comparison tables (capabilities.csv here), and what it hasn't is left out.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { alike, type Device, type Head, order, type Pads, writeIndex, writeTable } from './table.ts';

const [data] = process.argv.slice(2);
if (!data) throw new Error('usage: ch32-table.ts <folder with ch32-device-data>');
const commit = execFileSync('git', ['-C', data, 'rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8' }).trim();

type Row = Record<string, string>;
/** A table of the data. */
function read(name: string): Row[] {
  const [head, ...rows] = readFileSync(join(data, 'index', `${name}.csv`), 'utf8').trim().split(/\r?\n/);
  const cells = (line: string) =>
    [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(([, quoted, plain]) => quoted ?? plain);
  const columns = cells(head);
  return rows.map(r => Object.fromEntries(cells(r).map((c, i) => [columns[i], c])));
}

/** The chips that share a table, its name, and its file. Not the CH32H and CH32X3, nor the CH32M, which are motor drivers. */
const FAMILIES: [chips: RegExp, name: string, file: string][] = [
  [/^CH32V003/, 'CH32V003', 'v003.ts'],
  [/^CH32V00[24567]/, 'CH32V00x', 'v00x.ts'],
  [/^CH32V103/, 'CH32V103', 'v103.ts'],
  [/^CH32V20(3(?!CC)|8)/, 'CH32V20x', 'v20x.ts'],
  [/^CH32V20(3CC|5)/, 'CH32V205', 'v205.ts'],
  [/^CH32V30/, 'CH32V30x', 'v30x.ts'],
  [/^CH32V317/, 'CH32V317', 'v317.ts'],
  [/^CH32V4/, 'CH32V4x7', 'v4x7.ts'],
  [/^CH32L/, 'CH32L103', 'l103.ts'],
  [/^CH32X03/, 'CH32X035', 'x035.ts'],
];
const PARTS = /^CH32(V|X03|L)/;
/** KiCad's symbols for several parts, and the part that each stands for here. */
const SYMBOLS: Record<string, string> = {
  CH32V003A4M6: 'CH32V003AxMx',
  CH32V003F4P6: 'CH32V003FxPx',
  CH32V003F4U6: 'CH32V003FxUx',
  CH32V003J4M6: 'CH32V003JxMx',
  CH32V203C8T6: 'CH32V203CxTx',
  CH32V203G6U6: 'CH32V203GxUx',
  CH32V303CBT6: 'CH32V30xCxTx',
  CH32V305FBP6: 'CH32V30xFxPx',
  CH32V307RCT6: 'CH32V30xRxTx',
  CH32V307VCT6: 'CH32V30xVxTx',
  CH32V307WCU6: 'CH32V30xWxUx',
};

const parts = new Map(read('parts').map(p => [p.part_number, p]));
/** Part -> capability -> what its comparison table says: "2", or "SPI1 SPI3/I2S3". */
const capabilities = new Map<string, Map<string, string>>();
for (const r of read('capabilities')) {
  const all = capabilities.get(r.part_number) ?? new Map<string, string>();
  capabilities.set(r.part_number, all);
  const name = /^(usb-fs|timer-general)$/.test(r.capability) && r.qualifier ? `${r.capability}/${r.qualifier}` : r.capability;
  all.set(name, r.value || r.count || r.stated);
}
/** These have the V205's die, whatever they are called. */
const isV205 = (part: string) => parts.get(part)!.family === 'CH32V205';

/** The peripherals of a pin table that the part doesn't have by its comparison table. */
function missing(part: string, rows: Row[]): (peripheral: string, role?: string) => boolean {
  const { series } = parts.get(part)!;
  const has = capabilities.get(part)!;
  const gone = new Set<string>();
  /** As many as the table counts, or the ones it names; first those that have the signals they can't do without. */
  const count = (said: string | undefined, prefix: string, needs: string[], numbers?: number[]) => {
    const here = [...new Set(rows.filter(r => r.role && new RegExp(`^${prefix}\\d+$`).test(r.peripheral)).map(r => r.peripheral))]
      .filter(p => !numbers || numbers.includes(Number(p.slice(prefix.length))))
      .sort(order);
    const named = [...(said ?? '').matchAll(new RegExp(`${prefix.replace('USART', 'US?ART')}(\\d+)`, 'g'))].map(m => `${prefix}${m[1]}`);
    const whole = (p: string) => needs.every(role => rows.some(r => r.peripheral === p && r.role === role));
    const first = [...here.filter(whole), ...here.filter(p => !whole(p))].slice(0, Number.parseInt(said ?? '0', 10));
    for (const p of here) if (!(named.length ? named : first).includes(p)) gone.add(p);
  };
  const only = (capability: string, ...peripherals: string[]) => {
    if (!has.get(capability)) for (const p of peripherals) gone.add(p);
  };
  if (/^CH32(V103|V20[38]|V3|L1)/.test(series) && !isV205(part)) {
    count(has.get('usart'), 'USART', ['TX', 'RX']);
    count(has.get('spi'), 'SPI', ['SCK', 'MOSI']);
    count(has.get('i2c'), 'I2C', ['SDA', 'SCL']);
  }
  if (/^CH32V(20[38]|3)/.test(series) && !isV205(part)) {
    count(has.get('can'), 'CAN', ['TX', 'RX']);
    count(has.get('opa-cmp') ?? has.get('opa'), 'OPA', []);
    const general = ['16bit', '32bit'].map(w => Number.parseInt(has.get(`timer-general/${w}`) ?? '0', 10));
    count(has.get('timer-advanced'), 'TIM', [], [1, 8, 9, 10]);
    count(`${general[0] + general[1]}`, 'TIM', [], [2, 3, 4, 5]);
    only('ethernet', 'ETH');
  }
  if (/^CH32V20[38]/.test(series) && !isV205(part)) {
    only('usb-fs/usbd', 'USB');
    only('usb-fs/usbhd', 'USBFS');
  }
  if (series.startsWith('CH32V3')) {
    only('usb-fs/usbhd', 'OTG');
    only('usb-hs', 'USBHS');
    only('dvp', 'DVP');
    count(has.get('i2s')?.replace(/^2$/, 'I2S2 I2S3'), 'I2S', []);
  }
  if (/^CH32V[34]/.test(series)) only('sdio', 'SDIO');
  if (/^CH32V([34]|205)/.test(series)) only('fsmc', 'FSMC');
  if (series.startsWith('CH32V4')) {
    only('dvp', 'DVP');
    only('ltdc', 'LTDC');
    if (has.get('usb-hs')!.startsWith('1')) gone.add('USBHS2');
  }
  // A V303's USB is a host or a device, and no OTG.
  return (peripheral, role = '') => gone.has(peripheral) || (series === 'CH32V303' && /^FS_(ID|VBUS)$/.test(role));
}

/**
 * The pad, and not what else the pin table calls it by: PA0-WKUP, PC14-OSC32_IN. OSC_IN is PD0 too, except where PD0 has
 * a pin of its own, or the pin is for a crystal only. (The data says which, but not for a V205, where PD0 is on it as well.)
 */
function padOf(r: Row, rows: Row[]): string | undefined {
  if (r.kind === 'power' || r.kind === 'nc' || /^(NRST|BOOT1|ANT)$/.test(r.pad)) return undefined;
  const osc = /^OSC(?:8M)?_(IN|OUT)$/.exec(r.pad);
  if (!osc) return r.pad.replace(/^(P[A-Z]\d+)-.*$/, '$1');
  const pad = `PD${osc[1] === 'IN' ? 0 : 1}`;
  return r.gpio || rows.some(q => q.pin === r.pin && q.pad === pad) ? pad : r.pad;
}

/** One name for a function: the datasheet's, where all the datasheets have the same. */
function nameOf({ peripheral, role, signal }: Row): string | undefined {
  if (!role || /^(BOOT[01]|ANT)$/.test(role)) return undefined;
  if (peripheral === 'SYS') return 'SYS_NRST'; // (RST in some)
  if (peripheral === 'OTG') return `USB${role}`; // OTG_FS_DP here, and USBFS_DP elsewhere
  const instance = { OSC8M: 'OSC', USBHD: 'USBFS' }[peripheral] ?? (signal.startsWith('UART') ? peripheral.replace('USART', 'UART') : peripheral);
  // (The V103 has an SMBAI, and a V407 a position in a name.)
  return `${instance}_${role.replace('SMBAI', 'SMBA').replace(/^CH1_3$/, 'CH1')}`;
}

/** What has to be on for a function to have its second place, by the bits in the data's conditions. */
const WITH: [bit: string, key: string, peripheral: string][] = [
  ['ETHMACEN=1', 'ETH', 'ETH'],
  ['ETH10M=1', 'PHY', 'ETH'],
  ['USBHSEN=1', 'USBHS', 'USBHS'],
  ['USBHS1EN=1', 'USBHS1', 'USBHS1'],
  ['USBHS2EN=1', 'USBHS2', 'USBHS2'],
];

const all = read('pinout').filter(r => PARTS.test(r.part_number));
// (Left out of the data: PA8 is joined with PC9 in these two, by a note under their datasheet's pin table.)
for (const part_number of ['CH32V305FBP6', 'CH32V305GBU6']) {
  const { pin } = all.find(r => r.part_number === part_number && r.pad === 'PC9')!;
  all.push(...all.filter(r => r.part_number === 'CH32V305RBT6' && r.pad === 'PA8').map(r => ({ ...r, part_number, pin })));
}
const head: Head = version => `// Made by chips/scripts/ch32-table.ts from the CH32 RISC-V User Group's device data (${version}):
// https://github.com/ch32-riscv-ug/ch32-device-data
//
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CH32 RISC-V User Group. The license is in chips/licenses/ch32-device-data.txt.
`;
const out = new URL('../modules/ch32/', import.meta.url);
mkdirSync(out, { recursive: true });
const index: string[] = [];

for (const [chips, name, file] of FAMILIES) {
  const rows = all.filter(r => chips.test(r.part_number));
  if (!rows.length) throw new Error(`no ${name}`);
  // (A selector with one value in the whole family selects nothing.)
  const values = new Map<string, Set<string>>();
  for (const r of rows) if (r.selector) values.set(r.selector, (values.get(r.selector) ?? new Set()).add(r.value));

  const pinouts = new Map<string, string>();
  const devices = [...new Set(rows.map(r => r.part_number))].sort(order).map((part): Device => {
    const own = rows.filter(r => r.part_number === part);
    const gone = missing(part, own);
    const pads: Pads = new Map();
    const pins = new Map<string, Set<string>>();
    const ways = new Map<string, Set<string>>();
    for (const r of own) {
      const pad = padOf(r, own);
      if (!pad) continue;
      pins.set(r.pin, (pins.get(r.pin) ?? new Set()).add(pad));
      if (!pads.has(pad)) pads.set(pad, new Map());
      const fn = nameOf(r);
      if (!fn || gone(r.peripheral, r.role)) continue;
      // (By the datasheet's note: on this pin PD0 has no CAN_RX.)
      if (fn === 'CAN1_RX' && pad === 'PD0' && /^CH32V205[CR]/.test(part)) continue;
      let how = '';
      const position = /^CH\d_(\d)$/.exec(r.role)?.[1]; // (in the name, on a V407)
      if (r.route.startsWith('af-')) how = `AF${r.route.slice(3)}`;
      else if (r.selector && !/^IN\d+$/.test(r.role) && values.get(r.selector)!.size > 1) {
        const block = r.selector.replace(/^afio-|-(remap|rm)$/g, '').toUpperCase().replaceAll('-', '_');
        how = block === r.peripheral || `${block}1` === r.peripheral ? (position ?? r.value) : `${block}=${r.value}`;
      } else if (pad === 'PD12' && fn === 'ETH_MII_RXD3') how = '1'; // (left out of the data: the other four are here in position 1)
      // The bits that choose between the places this signal has in the same position.
      let never = false;
      const conditions: string[] = [];
      for (const [bit, key, peripheral] of WITH) {
        const with_ = (q: Row) => q.condition.split('|').map(c => c.split('&').includes(bit));
        if (!own.some(q => q.signal === r.signal && q.value === r.value && with_(q).includes(true))) continue;
        const states = new Set(with_(r));
        if (gone(peripheral)) never ||= !states.has(false);
        else if (states.size === 1) conditions.push(`${key}=${states.has(true) ? 'on' : 'off'}`);
      }
      if (never) continue;
      const key = `${pad} ${fn}`;
      ways.set(key, (ways.get(key) ?? new Set()).add([how, ...conditions].join('&')));
    }
    for (const [key, set] of ways) {
      const [pad, fn] = key.split(' ');
      pads.get(pad)!.set(fn, [...set].sort(order).join('|'));
    }
    const text = [...pins].map(([pin, on]) => `${pin}:${[...on].sort(order).join('+')}`).sort(order).join(' ');
    const same = [...pinouts].find(([, t]) => t === text)?.[0];
    if (!same) pinouts.set(part, text);
    return {
      name: part,
      pads,
      packages: [
        {
          // (QFN48X7 is a QFN48 of 7 mm, LQFP64M one of 10 mm)
          name: parts.get(part)!.package.replace(/(\d)(X\d+|[ML])$/, '$1'),
          pinout: same ?? part,
          parts: [`${part}*`, ...(SYMBOLS[part] ? [SYMBOLS[part]] : [])],
        },
      ],
    };
  });

  // The pin table of a small part leaves out positions that are no use there, and one without Ethernet what that changes.
  // The fullest goes for all.
  const fullest = new Map<string, string>();
  const places = (how: string) => how.split('|').map(w => w.replace(/&.*/, ''));
  for (const d of devices)
    for (const [pad, fns] of d.pads)
      for (const [fn, how] of fns) {
        const key = `${pad} ${fn}`;
        const [short, long] = [fullest.get(key) ?? how, how].sort((a, b) => a.length - b.length);
        if (!places(short).every(p => places(long).includes(p))) throw new Error(`${d.name} ${key}: ${how}, elsewhere ${fullest.get(key)}`);
        fullest.set(key, long);
      }
  for (const d of devices) for (const [pad, fns] of d.pads) for (const fn of fns.keys()) fns.set(fn, fullest.get(`${pad} ${fn}`)!);

  // Parts of a series with the same functions are one line: CH32V003, or CH32V203F6/G6.
  const bySeries = new Map<string, Device[][]>();
  const units = (d: Device) => [...new Set([...d.pads.values()].flatMap(fns => [...fns.keys()].map(f => f.split('_', 1)[0])))].sort(order).join(' ');
  for (const d of devices) {
    const { series } = parts.get(d.name)!;
    const lines = bySeries.get(series) ?? [];
    bySeries.set(series, lines);
    const line = lines.find(l => l.every(o => alike(o.pads, d.pads)));
    if (line) line.push(d);
    else lines.push([d]);
  }
  const lines = [...bySeries].flatMap(([series, groups]) =>
    groups.map(group => {
      const code = (d: Device) => d.name.slice(8, 10);
      const clash = (d: Device) => groups.some(g => g !== group && g.some(o => code(o) === code(d)));
      const codes = [...new Set(group.map(d => (clash(d) ? d.name.slice(8, 11) : code(d))))];
      const whole = groups.length === 1 && all.every(r => chips.test(r.part_number) || parts.get(r.part_number)!.series !== series);
      return { name: !whole ? `${series}${codes.join('/')}` : series, devices: group };
    }),
  );
  index.push(...writeTable(out, head, 'ch32.ts', { name, file, pack: commit, pinouts, lines }));
  for (const l of lines) console.log(l.name, '|', [...new Set(l.devices.map(units))].join(' || '));
}
writeIndex(out, head, 'ch32.ts', index);
console.log(`${FAMILIES.length} families, ${index.length} lines`);
