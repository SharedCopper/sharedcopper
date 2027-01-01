// SPDX-License-Identifier: AGPL-3.0-or-later
//
// STM32: a table for each die (stm32/, made by chips/scripts/stm32-table.ts) and the rules here, the same for all of
// them. What ST's data doesn't say is from the datasheets in SOURCES: how BOOT0 is read, the pulls after reset, and the
// pins on the backup supply.

import { type Chip, type Fn, instanceOf, matcher, type Package, type Pad, type Startup } from '../format.ts';

/** What the script gives for a die. */
export interface Die {
  name: string;
  family: string;
  /** The pads that are BOOT0 and the reset pin too, where those aren't pins of their own. */
  boot: string;
  reset: string;
  /**
   * A line for each pad: its functions, with the alternate function number that selects it (SPI1_SCK:5), or the
   * positions its peripheral can have for it (TIM2_CH1:TIM2=none|TIM2=partial2); nothing: analog, or always there.
   */
  pads: string;
  /** Each product line, and what it lacks: whole peripherals, or a function of a pad (PA9:TIM1_BKIN). */
  lacks: Record<string, string>;
  /** Pads joined on a pin have a + between them; PA9r is PA9 in another pad's place, by a bit in SYSCFG. */
  packages: { name: string; parts: string; pins: string }[];
}

// (TIM15 and the other small timers have two channels, but don't count an encoder)
const encoders = (channel: string) => [1, 2, 3, 4, 5, 8, 20, 21, 22].map(n => `TIM${n}_${channel}`).join(' ');
const debug = (names: string) => names.split(' ').flatMap(n => [`SYS_${n}`, `DEBUG_${n}`]).join(' ');
/** A signal of the first flash bank on a QUADSPI, and on the OCTOSPI, XSPI, and HSPI that came after it. */
const quad = (old: string, now: string) =>
  [`QUADSPI_${old} QUADSPI#_${old}`, ...['OCTOSPI#', 'OCTOSPIM_P#', 'XSPIM_P#', 'HSPI#'].flatMap(i => now.split(' ').map(n => `${i}_${n}`))].join(' ');

const KINDS: Chip['kinds'] = {
  GPIO: { IN: 'GPIO GPIO_IN', OUT: 'GPIO', IO: 'GPIO', INT: 'EXTI#' },
  SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_MOSI', MISO: 'SPI#_MISO', CS: 'SPI#_NSS' },
  UART: {
    TX: 'USART#_TX UART#_TX LPUART#_TX', RX: 'USART#_RX UART#_RX LPUART#_RX',
    CTS: 'USART#_CTS UART#_CTS LPUART#_CTS', RTS: 'USART#_RTS UART#_RTS LPUART#_RTS', DE: 'USART#_DE UART#_DE LPUART#_DE',
  },
  I2C: { SDA: 'I2C#_SDA FMPI2C#_SDA', SCL: 'I2C#_SCL FMPI2C#_SCL', SMBA: 'I2C#_SMBA FMPI2C#_SMBA' },
  I2S: {
    SCK: 'I2S#_CK I2S#_SCK', WS: 'I2S#_WS', SD: 'I2S#_SD', SDO: 'I2S#_SDO', SDI: 'I2S#_SDI', MCK: 'I2S#_MCK',
  },
  CAN: { TX: 'FDCAN#_TX CAN_TX CAN#_TX', RX: 'FDCAN#_RX CAN_RX CAN#_RX' },
  PWM: { OUT: 'TIM#_CH#' },
  'Motor PWM': {
    UH: 'TIM#_CH1', UL: 'TIM#_CH1N', VH: 'TIM#_CH2', VL: 'TIM#_CH2N', WH: 'TIM#_CH3', WL: 'TIM#_CH3N',
    BREAK: 'TIM#_BKIN TIM#_BK',
  },
  Encoder: { A: encoders('CH1'), B: encoders('CH2'), INDEX: encoders('ETR') },
  ADC: { IN: 'ADC#_IN# ADC_IN# ADC#_INP#' },
  DAC: { OUT: 'DAC#_OUT# DAC_OUT#' },
  USB: {
    DP: 'USB_DP USB_OTG_FS_DP USB_OTG_HS_DP', DM: 'USB_DM USB_OTG_FS_DM USB_OTG_HS_DM',
    VBUS: 'USB_OTG_FS_VBUS USB_OTG_HS_VBUS', ID: 'USB_OTG_FS_ID USB_OTG_HS_ID',
  },
  'USB-C': { CC1: 'UCPD#_CC1', CC2: 'UCPD#_CC2' },
  'SD card': {
    CLK: 'SDIO_CK SDMMC#_CK', CMD: 'SDIO_CMD SDMMC#_CMD',
    D0: 'SDIO_D0 SDMMC#_D0', D1: 'SDIO_D1 SDMMC#_D1', D2: 'SDIO_D2 SDMMC#_D2', D3: 'SDIO_D3 SDMMC#_D3',
  },
  'Quad SPI': {
    CLK: quad('CLK', 'CLK'), CS: quad('BK1_NCS', 'NCS NCS1'),
    D0: quad('BK1_IO0', 'IO0'), D1: quad('BK1_IO1', 'IO1'), D2: quad('BK1_IO2', 'IO2'), D3: quad('BK1_IO3', 'IO3'),
  },
  'Ethernet RMII': {
    TX_EN: 'ETH_TX_EN ETH_RMII_TX_EN', TXD0: 'ETH_TXD0 ETH_RMII_TXD0', TXD1: 'ETH_TXD1 ETH_RMII_TXD1',
    CRS_DV: 'ETH_CRS_DV ETH_RMII_CRS_DV', RXD0: 'ETH_RXD0 ETH_RMII_RXD0', RXD1: 'ETH_RXD1 ETH_RMII_RXD1',
    CLK_IN: 'ETH_REF_CLK ETH_RMII_REF_CLK', MDC: 'ETH_MDC', MDIO: 'ETH_MDIO',
  },
  SWD: {
    SWDIO: debug('JTMS-SWDIO SWDIO'), SWCLK: debug('JTCK-SWCLK SWCLK'), SWO: debug('JTDO-SWO JTDO-TRACESWO TRACESWO'),
  },
  Crystal: { IN: 'RCC_OSC_IN', OUT: 'RCC_OSC_OUT' },
  '32 kHz crystal': { IN: 'RCC_OSC32_IN', OUT: 'RCC_OSC32_OUT' },
  Clock: { OUT: 'RCC_MCO RCC_MCO# RCC_MCO_#' },
};

const SHARED: Record<string, string> = {
  'TIM#': 'frequency', 'LPTIM#': 'frequency', 'HRTIM#': '', HRTIM: '',
  'ADC#': '', ADC: '', 'DAC#': '', DAC: '', 'SAI#': '', TSC: '', RCC: '', RTC: '', TAMP: '', SYS: '', DEBUG: '', PWR: '',
};

/** SPI and I2S are one block. */
const I2S = matcher('I2S#');
/** An F103's USB and CAN share an SRAM that has room for one of them. */
const USB_OR_CAN = new Set(['DIE410', 'DIE412', 'DIE414', 'DIE430']);

const WEAK = 'Can sink only 3 mA, at 2 MHz at most.';
const DEBUG = 'Used to load and debug firmware.';
/** No battery supply, and so no switch that the pins on it have to share. */
const NO_BATTERY = new Set(['STM32C0', 'STM32L0', 'STM32L1']);

const LOADER: Startup = { high: 'the loader starts instead of the firmware (BOOT0).', needs: 'low', unless: 'BOOT0 pin off' };
/** What makes a shared BOOT0 pin an ordinary one; nSWBOOT0 on the others. */
const BOOT0_OFF: Record<string, string> = {
  STM32F0: 'Option bits BOOT_SEL = 0 and nBOOT0 = 1',
  STM32L0: 'Option bits nBOOT_SEL = 1 and nBOOT0 = 1',
};
/** Here the boot pin is off as the chip comes, and an option bit would turn it on. */
const BOOT0_IS_OFF = new Set(['STM32C0', 'STM32G0', 'STM32U0']);

/** Break inputs, which ST's data gives the number of the comparator that can drive them. */
const BREAKS = 'PA6 TIM1_BKIN:1, PA11 TIM1_BKIN2:2, PB12 TIM1_BKIN:1';
const BREAKS_L4PLUS = `${BREAKS}, PA6 TIM8_BKIN:3, PB6 TIM8_BKIN2:3, PB7 TIM8_BKIN:3, PC9 TIM8_BKIN2:1, PE14 TIM1_BKIN2:2, PE15 TIM1_BKIN:1`;
/** An F100's CEC is one of its remaps, which ST's data doesn't say. */
const CEC_F1 = 'PB8 CEC:CEC=none, PB10 CEC:CEC=full';
/** Where ST's data and the datasheets in SOURCES differ: what a die's pads have, and what its lines don't. */
const CORRECTIONS: Record<string, { has?: string; not?: [line: RegExp, pad: RegExp, fn: RegExp] }> = {
  DIE420: { has: CEC_F1 },
  DIE428: { has: CEC_F1 },
  DIE445: { has: 'PA9 RCC_MCO:5, PB13 I2C1_SCL:5, PB14 I2C1_SDA:5' },
  // Its high-speed PHY is inside, on other pins.
  DIE452: { not: [/^STM32F723/, /./, /ULPI/] },
  DIE455: { has: 'PG15 DCMI_D13:10, PG15 PSSI_D13:10' },
  DIE468: { has: 'PB7 SYS_PVD_IN', not: [/./, /^PA10$/, /^SYS_PVD_IN$/] },
  DIE470: { has: BREAKS_L4PLUS },
  DIE471: { has: BREAKS_L4PLUS },
  DIE472: { has: BREAKS_L4PLUS },
  DIE495: { has: BREAKS },
  DIE497: { has: BREAKS },
};
/** These take no alternate function, whatever number ST's data gives them. */
const NO_AF = /^(COMP\d_IN|RTC_TAMP|SYS_WKUP|SYS_V_REF|TS_G)/;
/** RTC_REFIN takes one on most families, but not here. */
const REFIN_NO_AF = new Set(['STM32F0', 'STM32L1']);

/** The datasheet each die's table was compared with: its number, its revision, and its name at st.com. */
export const SOURCES: Record<string, [title: string, revision: string, file: string]> = {
  DIE410: ['DS5319', 'Rev 20', 'stm32f103vb'],
  DIE411: ['DS6329', 'Rev 18', 'stm32f207ig'],
  DIE412: ['DocID15060', 'Rev 7', 'stm32f103r6'],
  DIE413: ['DS8626', 'Rev 12', 'stm32f407ig'],
  DIE414: ['DS5792', 'Rev 13', 'stm32f103ze'],
  DIE415: ['DS10198', 'Rev 11', 'stm32l476zg'],
  DIE416: ['DocID17659', 'Rev 12', 'stm32l152vb'],
  DIE417: ['DS10152', 'Rev 10', 'stm32l053r8'],
  DIE418: ['DocID15274', 'Rev 10', 'stm32f107vc'],
  DIE419: ['DS9405', 'Rev 14', 'stm32f429ni'],
  DIE420: ['DocID16455', 'Rev 9', 'stm32f100vb'],
  DIE421: ['DS10693', 'Rev 11', 'stm32f446ze'],
  DIE422: ['DS9118', 'Rev 14', 'stm32f303vc'],
  DIE423: ['DS9716', 'Rev 11', 'stm32f401vc'],
  DIE425: ['DS10668', 'Rev 6', 'stm32l031c6'],
  DIE427: ['DocID022799', 'Rev 13', 'stm32l152vc'],
  DIE428: ['DS5944', 'Rev 11', 'stm32f100ze'],
  DIE429: ['DocID17659', 'Rev 12', 'stm32l152vb'],
  DIE42A: ['DS15097', 'Rev 3', 'stm32u3b5zi'],
  DIE430: ['DocID16554', 'Rev 4', 'stm32f103zg'],
  DIE431: ['DS10314', 'Rev 8', 'stm32f411ve'],
  DIE432: ['DocID022691', 'Rev 7', 'stm32f373vc'],
  DIE433: ['DS10086', 'Rev 5', 'stm32f401ve'],
  DIE434: ['DS11189', 'Rev 8', 'stm32f469ni'],
  DIE435: ['DS11449', 'Rev 8', 'stm32l433vc'],
  DIE436: ['DS8576', 'Rev 13', 'stm32l152zd'],
  DIE437: ['DS10002', 'Rev 10', 'stm32l152ze'],
  DIE438: ['DS9994', 'Rev 9', 'stm32f334r8'],
  DIE439: ['DS9896', 'Rev 8', 'stm32f302r8'],
  DIE440: ['DocID022265', 'Rev 7', 'stm32f051r8'],
  DIE441: ['DS11139', 'Rev 9', 'stm32f412zg'],
  DIE442: ['DocID026284', 'Rev 4', 'stm32f091vc'],
  DIE443: ['DS13866', 'Rev 5', 'stm32c011f6'],
  DIE444: ['DocID025743', 'Rev 6', 'stm32f031c6'],
  DIE445: ['DocID025832', 'Rev 5', 'stm32f042c6'],
  DIE446: ['DocID026415', 'Rev 5', 'stm32f303ze'],
  DIE447: ['DS10685', 'Rev 7', 'stm32l073vz'],
  DIE448: ['DS9826', 'Rev 6', 'stm32f072vb'],
  DIE449: ['DS10916', 'Rev 5', 'stm32f746ng'],
  DIE44C: ['DS14721', 'Rev 2', 'stm32c051c8'],
  DIE44D: ['DS14720', 'Rev 3', 'stm32c092rc'],
  DIE450: ['DS12930', 'Rev 3', 'stm32h747xi'],
  DIE451: ['DS11532', 'Rev 9', 'stm32f767ni'],
  DIE452: ['DS11853', 'Rev 10', 'stm32f722ie'],
  DIE453: ['DS13867', 'Rev 4', 'stm32c031c6'],
  DIE454: ['DS14861', 'Rev 4', 'stm32u375vg'],
  DIE455: ['DS14217', 'Rev 5', 'stm32u535ve'],
  DIE456: ['DS13303', 'Rev 4', 'stm32g051c8'],
  DIE457: ['DocID027973', 'Rev 5', 'stm32l011k4'],
  DIE458: ['DS11144', 'Rev 8', 'stm32f410rb'],
  DIE459: ['DS14581', 'Rev 2', 'stm32u031r8'],
  DIE460: ['DS12232', 'Rev 5', 'stm32g071rb'],
  DIE461: ['DS11585', 'Rev 20', 'stm32l496ag'],
  DIE462: ['DS11912', 'Rev 7', 'stm32l452ve'],
  DIE463: ['DS11581', 'Rev 8', 'stm32f413zh'],
  DIE464: ['DS12469', 'Rev 9', 'stm32l412rb'],
  DIE466: ['DS12992', 'Rev 4', 'stm32g031c8'],
  DIE467: ['DS13560', 'Rev 6', 'stm32g0b1ve'],
  DIE468: ['DS12589', 'Rev 6', 'stm32g431vb'],
  DIE469: ['DS12288', 'Rev 6', 'stm32g474qe'],
  DIE470: ['DS12023', 'Rev 5', 'stm32l4r7ai'],
  DIE471: ['DS12903', 'Rev 3', 'stm32l4p5ae'],
  DIE472: ['DS12737', 'Rev 6', 'stm32l552ze'],
  DIE474: ['DS14053', 'Rev 5', 'stm32h503rb'],
  DIE476: ['DS14102', 'Rev 5', 'stm32u5g9nj'],
  DIE478: ['DS14540', 'Rev 3', 'stm32h523ze'],
  DIE479: ['DS13122', 'Rev 4', 'stm32g491ve'],
  DIE47A: ['DS14971', 'Rev 1', 'stm32h5e5lk'],
  DIE47C: ['DS15168', 'Rev 2', 'stm32h543zg'],
  DIE480: ['DS13195', 'Rev 8', 'stm32h7a3li'],
  DIE481: ['DS13633', 'Rev 3', 'stm32u599nj'],
  DIE482: ['DS13737', 'Rev 10', 'stm32u575ai'],
  DIE483: ['DS13311', 'Rev 5', 'stm32h725ig'],
  DIE484: ['DS14258', 'Rev 6', 'stm32h563li'],
  DIE485: ['DS14360', 'Rev 7', 'stm32h7r7l8'],
  DIE489: ['DS14548', 'Rev 2', 'stm32u073mc'],
  DIE493: ['DS14693', 'Rev 2', 'stm32c071rb'],
  DIE494: ['DS13258', 'Rev 10', 'stm32wb15cc'],
  DIE495: ['DS11929', 'Rev 18', 'stm32wb55vy'],
  DIE497: ['DS13293', 'Rev 5', 'stm32wl54jc'],
};

/** A function from the table: its name, and after the colon what selects it. */
function functionOf(entry: string, family: string): Fn {
  const [, name, how] = /^([^:]*):?(.*)$/.exec(entry)!;
  // The debug pins are to avoid for anything but debugging.
  const fn: Fn = { name, ...(/SWDIO|SWCLK/.test(name) && { avoid: '' }) };
  if (!how || NO_AF.test(name) || (name === 'RTC_REFIN' && REFIN_NO_AF.has(family))) return fn;
  if (!how.includes('=')) return { ...fn, set: `AF${how}` };
  const ways = how.split('|').map(way => {
    const [block, position] = way.split('=');
    // no TIM2 remap, TIM2 full remap, TIM2 partial remap 1, CAN1 remap 2
    const set = position === 'none' ? `no ${block} remap` : `${block} ${position.replace(/^(\D*)(\d?)$/, '$1 remap $2').trim()}`;
    return { set, takes: { [`${block} remap`]: position } };
  });
  return ways.length > 1 ? { ...fn, ways } : { ...fn, ...ways[0] };
}

const padsOn = (pin: string) => pin.split(' ');

/** One product line: its part of the die's table, and the rules. */
export function stm32(die: Die, line: string): Chip {
  const { family } = die;
  const packages = die.packages.flatMap((p): Package[] => {
    const parts = p.parts.split(' ').filter(part => part.startsWith(line));
    const pins = p.pins.split(' ').map(x => x.replaceAll('+', ' ')).join('\n').split(/\n(?=\w+:)/).map(x => x.split(':'));
    return parts.length ? [{ name: p.name, parts, pins: Object.fromEntries(pins) }] : [];
  });
  const pinned = () => new Set(packages.flatMap(p => Object.values(p.pins).flatMap(padsOn)));

  const lacks = new Set(die.lacks[line].split(' '));
  const pads: Record<string, Pad> = {};
  const used = pinned();
  const { has: more, not } = CORRECTIONS[die.name] ?? {};
  const added = (more?.split(', ') ?? []).map(x => x.split(' '));
  for (const row of die.pads.trim().split(/\r?\n/)) {
    const [pad, ...entries] = row.split(' ');
    if (!used.has(pad) && !used.has(`${pad}r`)) continue;
    for (const [at, entry] of added) {
      if (at !== pad) continue;
      const i = entries.findIndex(e => e.split(':')[0] === entry.split(':')[0]);
      entries.splice(i < 0 ? entries.length : i, 1, entry);
    }
    const lacking = ({ name }: Fn) =>
      lacks.has(name.split('_', 1)[0]) || lacks.has(`${pad}:${name}`) || (!!not && not[0].test(line) && not[1].test(pad) && not[2].test(name));
    const functions = entries.map(e => functionOf(e, family)).filter(f => !lacking(f));
    // An interrupt line has one pin: PA3 or PB3, not both.
    functions.push({ name: 'GPIO' }, { name: `EXTI${/\d+/.exec(pad)![0]}` });
    pads[pad] = { functions };
  }
  const having = (pattern: RegExp) => Object.keys(pads).filter(pad => pads[pad].functions.some(f => pattern.test(f.name)));

  // An F1's JTAG keeps its pins until the firmware lets go of them.
  if (family === 'STM32F1')
    for (const pad of ['PA15', 'PB3', 'PB4'])
      for (const fn of pads[pad]?.functions ?? []) {
        if (/^(SYS|DEBUG)_/.test(fn.name)) continue;
        const off = (set?: string) => [set, 'JTAG off (SWJ_CFG)'].filter(Boolean).join(', ');
        if (fn.ways) for (const way of fn.ways) way.set = off(way.set);
        else fn.set = off(fn.set);
      }

  // After reset the debug port has its pins, with these pulls.
  for (const pad of having(/_(JTMS-)?SWDIO$|_JTDI$|_N?JTRST$/)) pads[pad].startup = { idle: 'pulled up' };
  for (const pad of having(/_(JTCK-)?SWCLK$/)) pads[pad].startup = { idle: 'pulled down' };
  for (const pad of having(/_(JTMS-)?SWDIO$|_(JTCK-)?SWCLK$/)) pads[pad].avoid = DEBUG;
  if (!NO_BATTERY.has(family)) for (const pad of ['PC13', 'PC14', 'PC15', 'PI8']) if (pads[pad]) pads[pad].avoid = WEAK;
  for (const pad of having(/^UCPD\d_CC\d$/)) {
    const [, port, n] = pads[pad].functions.map(f => /^(UCPD\d)_CC(\d)$/.exec(f.name)).find(Boolean)!;
    const by = having(new RegExp(`^${port}_DB(CC)?${n}$`))[0];
    if (by) pads[pad].avoid = `Has a 5.1 kΩ pull-down after reset while ${by} is high (USB-C dead battery).`;
  }

  const config: NonNullable<Chip['config']> = {};
  const isBoot0 = (pad: Pad) => {
    pad.startup = LOADER;
    config['BOOT0 pin off'] = { how: `${BOOT0_OFF[family] ?? 'Option bits nSWBOOT0 = 0 and nBOOT0 = 1'}: the pin no longer starts the loader.` };
  };
  for (const pad of padsOn(die.boot)) if (pads[pad] && !BOOT0_IS_OFF.has(family)) isBoot0(pads[pad]);
  // PB9 of an L01 or L02 is BOOT0's input, and has no output.
  if (die.name === 'DIE457' && pads.PB9) pads.PB9.functions = pads.PB9.functions.map(f => (f.name === 'GPIO' ? { name: 'GPIO_IN' } : f));
  if (pads[die.reset]) {
    Object.assign(pads[die.reset], { startup: { idle: 'pulled up' }, config: 'Reset pin off' });
    config['Reset pin off'] = { how: `Option bits NRST_MODE = 2: ${die.reset} is a GPIO, and nothing outside can reset the chip.` };
  }

  /** A pad that is something else in some packages: there it goes by another name. */
  const instead = (pad: string, name: string, its: Pad, where: (p: Package) => boolean = () => true) => {
    for (const p of packages.filter(where))
      for (const [pin, at] of Object.entries(p.pins))
        if (padsOn(at).includes(pad)) {
          p.pins[pin] = padsOn(at).map(x => (x === pad ? name : x)).join(' ');
          pads[name] = its;
        }
  };
  // PA9 and PA10 in the place of PA11 and PA12. On an F0 it is the other way round, and both of them or none.
  const f0 = family === 'STM32F0';
  for (const [pad, by] of f0 ? [['PA11', 'PA9'], ['PA12', 'PA10']] : [['PA9', 'PA11'], ['PA10', 'PA12']]) {
    if (!used.has(`${pad}r`)) continue;
    const bit = f0 ? 'PA11_PA12_RMP' : `${by}_RMP`;
    const its = structuredClone(pads[pad]);
    for (const f of its.functions) {
      f.set = [f.set, `${bit} = 1`].filter(Boolean).join(', ');
      if (f0) f.takes = { [bit]: '1' };
    }
    if (f0) for (const f of pads[by].functions) f.takes = { [bit]: '0' };
    instead(`${pad}r`, `${pad}-${by}`, its);
  }
  // A small F04 or F070x6 has BOOT0 on PB8. Where PC13 is brought out it is a pin of its own (PF11).
  if (die.name === 'DIE445') {
    const boot = structuredClone(pads.PB8);
    const small = (p: Package) => !Object.values(p.pins).includes('PC13');
    if (packages.some(small)) isBoot0(boot);
    instead('PB8', 'PB8-BOOT0', boot, small);
  }
  const left = pinned();
  for (const pad of Object.keys(pads)) if (!left.has(pad)) delete pads[pad];

  const names = [...new Set(Object.values(pads).flatMap(p => p.functions.map(f => f.name)))];
  const instances = [...new Set(names.map(instanceOf))];
  const has = (patterns: string) => patterns.split(' ').filter(p => names.some(matcher(p))).join(' ');
  // Only what this line has.
  const kinds = Object.entries(KINDS)
    .map(([kind, signals]) => [kind, Object.fromEntries(Object.entries(signals).map(([s, p]) => [s, has(p)]).filter(([, p]) => p))] as const)
    .filter(([, signals]) => Object.keys(signals).length);
  // An F373's timers have one low side each: no three on the timer that has three high ones.
  const motor = kinds.find(([kind]) => kind === 'Motor PWM')?.[1];
  if (motor && !motor.WL) for (const low of ['UL', 'VL']) delete motor[low];
  const [title, revision, file] = SOURCES[die.name];
  return {
    name: line,
    maker: 'STMicroelectronics',
    sources: [
      { title, revision, url: `https://www.st.com/resource/en/datasheet/${file}.pdf` },
      { title: 'STM32_open_pin_data', revision: die.name, url: 'https://github.com/STMicroelectronics/STM32_open_pin_data' },
    ],
    packages,
    pads,
    kinds: Object.fromEntries(kinds),
    shared: Object.fromEntries(Object.entries(SHARED).filter(([p]) => instances.some(matcher(p)))),
    config,
    same: {
      ...Object.fromEntries(instances.filter(I2S).map(i => [i, i.replace('I2S', 'SPI')])),
      ...(USB_OR_CAN.has(die.name) && instances.includes('CAN') && instances.includes('USB') && { CAN: 'USB' }),
    },
  };
}
