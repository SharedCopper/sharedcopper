// SPDX-License-Identifier: AGPL-3.0-or-later
//
// RP2350: the RP2040's rule, longer, for two dies' worth of pins. The A has GPIO0 to GPIO29, the B has 48 and its ADC
// on other pins. An RP2354 is the same with a flash inside, which the QSPI pins also reach.

import type { Chip, Fn, Pad } from '../format.ts';

const CLOCKS: Record<number, string> = {
  12: 'GPIN0', 13: 'GPOUT0', 14: 'GPIN1', 15: 'GPOUT1', 20: 'GPIN0', 21: 'GPOUT0', 22: 'GPIN1', 23: 'GPOUT1', 24: 'GPOUT2', 25: 'GPOUT3',
};
/** What else F9 is: the chip select of a second flash or PSRAM, and the trace port. */
const F9: Record<number, string> = {
  0: 'QSPI_CS1n', 1: 'TRACE_CLK', 2: 'TRACE_D0', 3: 'TRACE_D1', 4: 'TRACE_D2', 5: 'TRACE_D3', 8: 'QSPI_CS1n', 19: 'QSPI_CS1n', 47: 'QSPI_CS1n',
};

/** UART and I2C repeat every 16 and 4 pins. F11 has a UART's data on the pins for its CTS and RTS. */
function serial(n: number): Fn[] {
  const uart = `UART${((n + 4) >> 3) & 1}`;
  return [
    { name: `${uart}_${['TX', 'RX', 'CTS', 'RTS'][n % 4]}`, set: 'F2' },
    { name: `I2C${(n >> 1) & 1}_${['SDA', 'SCL'][n % 2]}`, set: 'F3' },
    ...(n % 4 > 1 ? [{ name: `${uart}_${['TX', 'RX'][n % 2]}`, set: 'F11' }] : []),
  ];
}

function gpio(n: number, adc: number, large: boolean): Pad {
  const functions: Fn[] = [
    { name: `SPI${(n >> 3) & 1}_${['RX', 'CSn', 'SCK', 'TX'][n % 4]}`, set: 'F1' },
    ...serial(n),
    { name: `PWM${n < 32 ? (n >> 1) % 8 : 8 + ((n >> 1) % 4)}_${['A', 'B'][n % 2]}`, set: 'F4' },
    { name: 'GPIO', set: 'F5' },
    { name: `USB_${['OVCUR_DET', 'VBUS_DET', 'VBUS_EN'][n % 3]}`, set: 'F10' },
  ];
  // A use of PIO has a state machine: four in each of the three blocks. Each block reaches 32 pins in a row.
  const block = (pio: number) => (!large || (n >= 16 && n < 32) ? {} : { takes: { [`PIO${pio} reach`]: n < 16 ? 'GPIO0 to 31' : 'GPIO16 to 47' } });
  for (let sm = 0; sm < 12; sm++)
    functions.push({ name: `PIO${sm >> 2}SM${sm % 4}_IO`, set: `F${6 + (sm >> 2)}`, ...block(sm >> 2) });
  if (n >= 12 && n < 20) functions.push({ name: `HSTX_D${n - 12}`, set: 'F0' });
  if (CLOCKS[n]) functions.push({ name: `CLOCK_${CLOCKS[n]}`, set: 'F9' });
  if (F9[n]) functions.push({ name: F9[n], set: 'F9' });
  if (n >= adc) functions.push({ name: `ADC_IN${n - adc}` });
  return { functions, startup: { idle: 'pulled down' } };
}

/** The pins of the flash and of USB: free for a few functions on a board that has neither. */
function special(name: string, n: number, what: string, set?: string): Pad {
  const others: Fn[] = [...serial(n), { name: 'GPIO', set: 'F5' }];
  return { functions: [{ name, ...(set && { set }) }, ...others.map(f => ({ ...f, avoid: what }))] };
}
const FLASH = ['QSPI_SCLK', 'QSPI_CSn', 'QSPI_SD0', 'QSPI_SD1', 'QSPI_SD2', 'QSPI_SD3'];
const bank1: Record<string, Pad> = {
  USB_DP: special('USB_DP', 4, 'Used to load firmware over USB.'),
  USB_DM: special('USB_DM', 5, 'Used to load firmware over USB.'),
};
// (UART1's CTS and RTS, then UART0's four)
FLASH.forEach((pad, i) => (bank1[pad] = special(pad, i < 2 ? 6 + i : i - 2, 'The flash is on it.', 'F0')));
for (const pad of ['QSPI_SCLK', 'QSPI_SD0', 'QSPI_SD1']) bank1[pad].startup = { idle: 'pulled down' };
for (const pad of ['QSPI_SD2', 'QSPI_SD3']) bank1[pad].startup = { idle: 'pulled up' };
bank1.QSPI_CSn.startup = { idle: 'pulled up', low: 'the USB loader starts instead of the firmware (BOOTSEL).', needs: 'high' };

/** [pin, first GPIO, last]: GPIOs on pins in a row. The pins of USB and the flash start at @usb. */
function pinsOf(usb: number, runs: number[][]): Record<string, string> {
  const pins: Record<string, string> = { [usb]: 'USB_DM', [usb + 1]: 'USB_DP' };
  for (const [pin, first, last] of runs) for (let n = first; n <= last; n++) pins[pin + n - first] = `GPIO${n}`;
  const flash = ['QSPI_SD3', 'QSPI_SCLK', 'QSPI_SD0', 'QSPI_SD2', 'QSPI_SD1', 'QSPI_CSn'];
  flash.forEach((pad, i) => (pins[usb + 4 + i] = pad));
  return pins;
}

const numbered = (pattern: (n: number) => string, count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`D${n}`, pattern(n)]));

export function rp2350(letter: 'A' | 'B'): Chip {
  const large = letter === 'B';
  const gpios = Array.from({ length: large ? 48 : 30 }, (_, n) => `GPIO${n}`);
  return {
    name: `RP2350${letter}`,
    maker: 'Raspberry Pi',
    sources: [
      {
        title: 'RP2350 Datasheet: tables 3 and 5 (functions), section 14.8 (pins, pulls at reset), section 5.2.8 (boot), section 11 (GPIOBASE)',
        revision: 'release 9',
        url: 'https://datasheets.raspberrypi.com/rp2350/rp2350-datasheet.pdf',
      },
    ],
    packages: [
      large
        ? {
            name: 'QFN-80',
            parts: ['RP2350B*', 'RP2354B*'],
            pins: pinsOf(66, [[77, 0, 3], [1, 4, 7], [6, 8, 11], [11, 12, 15], [16, 16, 23], [25, 24, 27], [36, 28, 32], [42, 33, 40], [52, 41, 47]]),
          }
        : {
            name: 'QFN-60',
            parts: ['RP2350A*', 'RP2354A*'],
            pins: pinsOf(51, [[2, 0, 3], [7, 4, 7], [12, 8, 15], [27, 16, 18], [31, 19, 25], [40, 26, 29]]),
          },
    ],
    pads: { ...Object.fromEntries(gpios.map((pad, n) => [pad, gpio(n, large ? 40 : 26, large)])), ...bank1 },
    kinds: {
      GPIO: { IN: 'GPIO', OUT: 'GPIO', IO: 'GPIO', INT: 'GPIO' },
      SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_TX', MISO: 'SPI#_RX', CS: 'SPI#_CSn' },
      UART: { TX: 'UART#_TX', RX: 'UART#_RX', CTS: 'UART#_CTS', RTS: 'UART#_RTS' },
      I2C: { SDA: 'I2C#_SDA', SCL: 'I2C#_SCL' },
      PWM: { OUT: 'PWM#_A PWM#_B' },
      Counter: { IN: 'PWM#_B' },
      PIO: { IO: 'PIO#SM#_IO' },
      ADC: { IN: 'ADC_IN#' },
      // Each output sends any bit, or the clock.
      DVI: {
        CKP: 'HSTX_D#', CKN: 'HSTX_D#', D0P: 'HSTX_D#', D0N: 'HSTX_D#', D1P: 'HSTX_D#', D1N: 'HSTX_D#', D2P: 'HSTX_D#', D2N: 'HSTX_D#',
      },
      HSTX: numbered(n => `HSTX_D${n}`, 8),
      Clock: { IN: 'CLOCK_GPIN#', OUT: 'CLOCK_GPOUT#' },
      USB: { DP: 'USB_DP', DM: 'USB_DM', VBUS_DET: 'USB_VBUS_DET', VBUS_EN: 'USB_VBUS_EN', OVCUR_DET: 'USB_OVCUR_DET' },
      Flash: {
        CLK: 'QSPI_SCLK', CS: 'QSPI_CSn', D0: 'QSPI_SD0', D1: 'QSPI_SD1', D2: 'QSPI_SD2', D3: 'QSPI_SD3', CS1: 'QSPI_CS1n',
      },
      Trace: { CLK: 'TRACE_CLK', D0: 'TRACE_D0', D1: 'TRACE_D1', D2: 'TRACE_D2', D3: 'TRACE_D3' },
    },
    shared: { 'PWM#': 'frequency', ADC: '', CLOCK: '' },
    rows: { 'PIO#SM#_IO': gpios },
  };
}
