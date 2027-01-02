// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Espressif's chips after the ESP32 have in common: a GPIO matrix that brings nearly any signal to any pad, and an
// IO MUX that wires a few straight to one. A die is a table of each, in the datasheet's own names for the signals.

import type { Chip, Fn, Package, Pad, Startup } from '../format.ts';

export interface Die {
  name: string;
  sources: Chip['sources'];
  packages: Package[];
  /**
   * What is wired to each pad, a pad to a line: analog functions, and the IO MUX's with their number ("4:FSPIHD").
   * A pad that has a "0:SPI..." is the flash's and nothing else, but for one marked with a `!`.
   */
  wired: string;
  /**
   * The matrix: lines of a signal number and the signals from there on, "input|output". `FSPIQ*` is
   * "FSPIQ_in|FSPIQ_out", and `-` a number left out.
   */
  matrix: string;
  /** How many of the RMT's channels send; the ones that receive are numbered after them. */
  rmt: number;
  /** Pads that can't drive anything. */
  inputOnly?: string[];
  /** Why to avoid a pad, but for the functions in `but`. */
  avoid: Record<string, { why: string; but?: RegExp }>;
  startup: Record<string, Startup>;
  /** Pads that are something else until a lasting setting frees them. */
  freed?: Record<string, string>;
  adc2?: { avoid: string };
  features?: Chip['features'];
  config?: Chip['config'];
}

/** Our names for the datasheet's signals: ESP-IDF's words, instance first. */
function nameOf(signal: string, rmt: number): string {
  const plain = signal.replace(/_pad(?=_|$)/i, ''); // (the ESP32-P4's all have that)
  const s = plain.replace(/_(in|out)$/, '');
  const up = (text: string) => text.toUpperCase();
  const SPI: Record<string, string> = { CK: 'CLK', QO: 'Q', HOLD: 'HD', CS: 'CS0' };
  const rules: [RegExp, string | ((...m: string[]) => string)][] = [
    [/^FSPI(?=[A-Z])/, 'SPI2_'],
    [/^SPI(?=[A-Z])/, 'FLASH_'],
    [/^U(\d)(?=[RTC])/, 'UART$1_'],
    [/^LP_(UART|I2C)_(\w+?)N?$/, 'LP$10_$2'],
    [/^I2CEXT(\d)_/, 'I2C$1_'],
    [/^I2S(\d?)_MCLK$/, (_, n) => `I2S${n || 0}_MCK`],
    [/^I2S(\d?)([IO])_SD$/, (_, n, io) => `I2S${n || 0}_D${io === 'I' ? 'IN' : 'OUT'}`],
    [/^I2S(\d)O_DATA_out23$/, 'I2S$1_DOUT'], // (the ESP32-S2's: serial data is the last of its parallel port)
    [/^I2S(\d)I_DATA_in15$/, 'I2S$1_DIN'],
    [/^clk_i2s_mux$/, 'I2S0_MCK'],
    [/^I2S(\d?)O_/, (_, n) => `I2S${n || 0}_`],
    [/^ledc_ls_sig_out(?:_out)?(\d)$/, 'LEDC_CH$1'],
    [/^rmt_sig_out(\d)$/, 'RMT$1_OUT'],
    [/^rmt_sig_in(\d)$/, (_, n) => `RMT${Number(n) + rmt}_IN`],
    [/^pcnt_(\w+)_in(\d)$/, (_, s, n) => `PCNT${n}_${s.toUpperCase()}`],
    [/^pwm(\d)_out(\d)([ab])$/, (_, u, n, ab) => `MCPWM${u}_OUT${n}${ab.toUpperCase()}`],
    [/^sdhost_c(clk|cmd)_(?:in|out)_(\d)$/, (_, s, slot) => `SDHOST${slot}_${s.toUpperCase()}`],
    [/^sdhost_cdata_(?:in|out)_(\d)(\d)$/, 'SDHOST$1_D$2'],
    [/^(CAM|LCD)_DATA_(?:in|out)(?:_in|_out)?(\d+)$/i, (_, x, n) => `${up(x)}_D${n}`],
    [/^(CAM|LCD)_H_ENABLE$/i, (_, x) => `${up(x)}_DE`],
    [/^(CAM|LCD)_([HV])_SYNC$/i, (_, x, hv) => `${up(x)}_${up(hv)}SYNC`],
    [/^(cam|lcd)_(cs|dc|clk|pclk)$/, up],
    [/^SDIO_DATA(\d)$/, 'SDIO_D$1'],
    [/^(twai\d?)_([rt]x)$/, (_, t, x) => `${t.toUpperCase()}_${x.toUpperCase()}`],
    [/^(MT\w\w)$/, 'JTAG_$1'],
    [/^DAC(\d)$/, 'DAC_$1'],
    // The ESP32-P4's own words
    [/^uart\d_[rtc]\w\w$/i, up],
    [/^i2c\d_s\w\w$/, up],
    [/^i2s(\d)_mclk$/, 'I2S$1_MCK'],
    [/^i2s(\d)_o_(bck|ws)$/, (_, n, x) => `I2S${n}_${up(x)}`],
    [/^i2s(\d)_([io])_sd$/, (_, n, io) => `I2S${n}_D${io === 'i' ? 'IN' : 'OUT'}`],
    [
      /^spi(\d)_(ck|qo?|d|hold|wp|cs\d?)$/i,
      (_, n, x) => `SPI${n}_${SPI[up(x)] ?? up(x)}`,
    ],
    [/^pwm(\d)_ch(\d)_([ab])$/, (_, u, n, ab) => `MCPWM${u}_OUT${n}${up(ab)}`],
    [/^SD(\d)_C(CLK|CMD)$/, 'SDHOST$1_$2'],
    [/^SD(\d)_CDATA(\d)$/, 'SDHOST$1_D$2'],
    [/^sd_card_c(clk|cmd)_(\d)$/, (_, x, slot) => `SDHOST${slot}_${up(x)}`],
    [/^sd_card_cdata(\d)_(\d)$/, 'SDHOST$2_D$1'],
    [/^GMAC_PHY_(RX|TX)(DV|EN|ER)$/, 'EMAC_$1_$2'],
    [/^GMAC_PHY_([RT]XD\d)$/, 'EMAC_$1'],
    [/^GMAC_RMII_CLK$/, 'EMAC_REF_CLK'],
    [/^REF_50M_CLK$/, 'EMAC_CLK_OUT'],
    [/^gmii_mdc$/, 'EMAC_MDC'],
    [/^gmii_md[io]$/, 'EMAC_MDIO'],
    [/^USB1P1_([NP])(\d)$/, (_, np, n) => `USB${n}_D${np === 'N' ? '-' : '+'}`],
  ];
  for (const [is, to] of rules) for (const from of [s, plain]) if (is.test(from)) return from.replace(is, to as string);
  return s;
}

const numbered = (pattern: (n: number) => string, count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`D${n}`, pattern(n)]));

const KINDS: Chip['kinds'] = {
  GPIO: { IN: 'GPIO GPIO_IN', OUT: 'GPIO', IO: 'GPIO', INT: 'GPIO GPIO_IN' },
  SPI: { SCK: 'SPI#_CLK', MOSI: 'SPI#_D', MISO: 'SPI#_Q', CS: 'SPI#_CS#' },
  'Quad SPI': { CLK: 'SPI#_CLK', CS: 'SPI#_CS#', D0: 'SPI#_D', D1: 'SPI#_Q', D2: 'SPI#_WP', D3: 'SPI#_HD' },
  UART: { TX: 'UART#_TXD', RX: 'UART#_RXD', CTS: 'UART#_CTS', RTS: 'UART#_RTS' },
  'Low-power UART': { TX: 'LPUART#_TXD', RX: 'LPUART#_RXD', CTS: 'LPUART#_CTS', RTS: 'LPUART#_RTS' },
  I2C: { SDA: 'I2C#_SDA', SCL: 'I2C#_SCL' },
  'Low-power I2C': { SDA: 'LPI2C#_SDA', SCL: 'LPI2C#_SCL' },
  I2S: { SCK: 'I2S#_BCK', WS: 'I2S#_WS', SDO: 'I2S#_DOUT', SDI: 'I2S#_DIN', MCK: 'I2S#_MCK' },
  CAN: { TX: 'TWAI_TX TWAI#_TX', RX: 'TWAI_RX TWAI#_RX' },
  PWM: { OUT: 'LEDC_CH#' },
  'Motor PWM': {
    UH: 'MCPWM#_OUT0A', UL: 'MCPWM#_OUT0B',
    VH: 'MCPWM#_OUT1A', VL: 'MCPWM#_OUT1B',
    WH: 'MCPWM#_OUT2A', WL: 'MCPWM#_OUT2B',
  },
  Encoder: { A: 'PCNT#_SIG_CH0', B: 'PCNT#_CTRL_CH0' },
  Pulses: { OUT: 'RMT#_OUT', IN: 'RMT#_IN' },
  ADC: { IN: 'ADC#_CH#' },
  DAC: { OUT: 'DAC_#' },
  Touch: { IN: 'TOUCH#' },
  USB: { DP: 'USB_D+ USB#_D+', DM: 'USB_D- USB#_D-' },
  'Ethernet RMII': {
    TX_EN: 'EMAC_TX_EN',
    TXD0: 'EMAC_TXD0',
    TXD1: 'EMAC_TXD1',
    CRS_DV: 'EMAC_RX_DV',
    RXD0: 'EMAC_RXD0',
    RXD1: 'EMAC_RXD1',
    CLK_IN: 'EMAC_REF_CLK',
    CLK_OUT: 'EMAC_CLK_OUT',
    MDC: 'EMAC_MDC',
    MDIO: 'EMAC_MDIO',
  },
  'SD card': {
    CLK: 'SDHOST#_CLK', CMD: 'SDHOST#_CMD', D0: 'SDHOST#_D0', D1: 'SDHOST#_D1', D2: 'SDHOST#_D2', D3: 'SDHOST#_D3',
  },
  'SDIO slave': { CLK: 'SDIO_CLK', CMD: 'SDIO_CMD', D0: 'SDIO_D0', D1: 'SDIO_D1', D2: 'SDIO_D2', D3: 'SDIO_D3' },
  Camera: { XCLK: 'CAM_CLK', PCLK: 'CAM_PCLK', VSYNC: 'CAM_VSYNC', HREF: 'CAM_DE', HSYNC: 'CAM_HSYNC', ...numbered(n => `CAM_D${n}`, 16) },
  'Parallel LCD': { WR: 'LCD_PCLK', DC: 'LCD_DC', CS: 'LCD_CS', ...numbered(n => `LCD_D${n}`, 16) },
  'RGB LCD': { PCLK: 'LCD_PCLK', HSYNC: 'LCD_HSYNC', VSYNC: 'LCD_VSYNC', DE: 'LCD_DE', ...numbered(n => `LCD_D${n}`, 24) },
  '32 kHz crystal': { P: 'XTAL_32K_P', N: 'XTAL_32K_N' },
  JTAG: { TCK: 'JTAG_MTCK', TMS: 'JTAG_MTMS', TDI: 'JTAG_MTDI', TDO: 'JTAG_MTDO' },
  Flash: {
    CLK: 'FLASH_CLK', CS: 'FLASH_CS0', D0: 'FLASH_D', D1: 'FLASH_Q', D2: 'FLASH_WP', D3: 'FLASH_HD', CS1: 'FLASH_CS1',
  },
};

export function espressif(die: Die): Chip {
  // (a name may have two numbers: what an MDIO line receives, and what it sends)
  const matrix = new Map<string, { signals: Map<number, string[]>; out: boolean }>();
  for (const line of die.matrix.trim().split('\n')) {
    const [first, ...cells] = line.trim().split(/\s+/);
    cells.forEach((cell, i) => {
      if (cell === '-') return;
      const number = Number(first) + i;
      const signals = cell.replace(/^(.*)\*$/, '$1_in|$1_out').split('|');
      signals.forEach((signal, side) => {
        const name = nameOf(signal, die.rmt);
        const has = matrix.get(name) ?? { signals: new Map(), out: false };
        has.signals.set(number, [...(has.signals.get(number) ?? []), signal]);
        has.out ||= signals.length > 1 ? side === 1 : !/_in\d*$/.test(signal);
        matrix.set(name, has);
      });
    });
  }

  const pads: Record<string, Pad> = {};
  for (const line of die.wired.trim().split('\n')) {
    const [pad, ...wired] = line.trim().split(/\s+/);
    const avoid = die.avoid[pad];
    const unless = (name: string) => avoid?.but?.test(name) && { avoid: '' };
    const functions = wired.map((w): Fn => {
      const [, mux, signal] = /^(?:(\d):)?(.*?)!?$/.exec(w)!;
      const name = nameOf(signal, die.rmt);
      return {
        name,
        ...(mux && { set: `IO MUX function ${mux} (${signal})` }),
        // (Wi-Fi may have the second ADC to itself)
        ...(name.startsWith('ADC2_') && { takes: { ADC2: 'ADC' }, ...die.adc2 }),
        ...unless(name),
      };
    });
    if (!wired.some(w => /^0:SPI\w+$/.test(w))) {
      const inputOnly = die.inputOnly?.includes(pad);
      functions.push({ name: inputOnly ? 'GPIO_IN' : 'GPIO' });
      for (const [name, { signals, out }] of matrix)
        if (!functions.some(f => f.name === name) && (!inputOnly || !out || /^SPI\d_Q$/.test(name)))
          functions.push({
            name,
            set: `GPIO matrix signal ${[...signals].map(([n, s]) => `${n} (${s.join(', ')})`).join(' and ')}`,
            ...(name.startsWith('UART0_') && { avoid: 'UART0 loads firmware and prints boot messages.' }),
            ...unless(name),
          });
    }
    pads[pad] = {
      functions,
      ...(avoid && { avoid: avoid.why }),
      ...(die.startup[pad] && { startup: die.startup[pad] }),
      ...(die.freed?.[pad] && { config: die.freed[pad] }),
    };
  }

  const names = new Set(Object.values(pads).flatMap(p => p.functions.map(f => f.name)));
  const any = (pattern: string) =>
    pattern.split(' ').filter(p => {
      const is = new RegExp(`^${p.replace('+', '\\+').replaceAll('#', '\\d+')}$`);
      return [...names].some(n => is.test(n));
    }).join(' ');
  const kinds = Object.entries(KINDS)
    .map(([kind, signals]) => [kind, Object.fromEntries(Object.entries(signals).map(([s, p]) => [s, any(p)]).filter(([, p]) => p))] as const)
    .filter(([, signals]) => Object.keys(signals).length);
  return {
    name: die.name,
    maker: 'Espressif',
    sources: die.sources,
    packages: die.packages,
    pads,
    kinds: Object.fromEntries(kinds),
    shared: { LEDC: '', 'ADC#': '', ...(names.has('DAC_1') && { DAC: '' }) },
    ...(die.features && { features: die.features }),
    ...(die.config && { config: die.config }),
  };
}

/** "5:36": pin 5 is GPIO36. "4-9:0": pins 4 to 9 are GPIO0 to GPIO5. */
export const pinsOf = (text: string): Record<string, string> =>
  Object.fromEntries(
    text.trim().split(/\s+/).flatMap(run => {
      const [, first, last, gpio] = /^(\d+)(?:-(\d+))?:(\d+)$/.exec(run)!.map(Number);
      return Array.from({ length: (last || first) - first + 1 }, (_, i) => [`${first + i}`, `GPIO${gpio + i}`]);
    }),
  );

/** Every one of the GPIOs is taken by the same thing. */
export const each = (gpios: number[], what: string): Record<string, string> => Object.fromEntries(gpios.map(n => [`GPIO${n}`, what]));
