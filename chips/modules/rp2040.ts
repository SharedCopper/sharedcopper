// SPDX-License-Identifier: AGPL-3.0-or-later
//
// RP2040: a regular rule. The functions repeat every few pins, and PIO reaches every pin.

import type { Chip, Fn, Pad } from '../format.ts';

const GPIOS = Array.from({ length: 30 }, (_, n) => `GPIO${n}`);
const CLOCKS: Record<number, string> = { 20: 'GPIN0', 21: 'GPOUT0', 22: 'GPIN1', 23: 'GPOUT1', 24: 'GPOUT2', 25: 'GPOUT3' };

function gpio(n: number): Pad {
  const functions: Fn[] = [
    { name: `SPI${(n >> 3) & 1}_${['RX', 'CSn', 'SCK', 'TX'][n % 4]}`, set: 'F1' },
    { name: `UART${((n + 4) >> 3) & 1}_${['TX', 'RX', 'CTS', 'RTS'][n % 4]}`, set: 'F2' },
    { name: `I2C${(n >> 1) & 1}_${['SDA', 'SCL'][n % 2]}`, set: 'F3' },
    { name: `PWM${(n >> 1) % 8}_${['A', 'B'][n % 2]}`, set: 'F4' },
    { name: 'GPIO', set: 'F5' },
    { name: `USB_${['OVCUR_DET', 'VBUS_DET', 'VBUS_EN'][n % 3]}`, set: 'F9' },
  ];
  // A use of PIO has a state machine: four in each of the two blocks, and each reaches every pin.
  for (let sm = 0; sm < 8; sm++) functions.push({ name: `PIO${sm >> 2}SM${sm % 4}_IO`, set: `F${6 + (sm >> 2)}` });
  if (CLOCKS[n]) functions.push({ name: `CLOCK_${CLOCKS[n]}`, set: 'F8' });
  if (n >= 26) functions.push({ name: `ADC_IN${n - 26}` });
  return { functions, startup: { idle: 'pulled down' } };
}

const pins: Record<string, string> = { 46: 'USB_DM', 47: 'USB_DP' };
for (const [pin, first, last] of [[2, 0, 7], [11, 8, 15], [27, 16, 21], [34, 22, 29]])
  for (let n = first; n <= last; n++) pins[pin + n - first] = GPIOS[n];
const FLASH = ['QSPI_SD3', 'QSPI_SCLK', 'QSPI_SD0', 'QSPI_SD2', 'QSPI_SD1', 'QSPI_CSn'];
FLASH.forEach((pad, i) => (pins[51 + i] = pad));

const chip: Chip = {
  name: 'RP2040',
  maker: 'Raspberry Pi',
  sources: [
    {
      title: 'RP2040 Datasheet: table 280 (functions), section 5.5.3 (pins, pulls at reset), section 2.8.1 (boot)',
      revision: 'release 14, 2026-12-17',
      url: 'https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf',
    },
  ],
  packages: [{ name: 'QFN-56', parts: ['RP2040*'], pins }],
  pads: {
    ...Object.fromEntries(GPIOS.map((pad, n) => [pad, gpio(n)])),
    ...Object.fromEntries([...FLASH, 'USB_DM', 'USB_DP'].map(pad => [pad, { functions: [{ name: pad }] }])),
    QSPI_SCLK: { functions: [{ name: 'QSPI_SCLK' }], startup: { idle: 'pulled down' } },
    QSPI_CSn: {
      functions: [{ name: 'QSPI_CSn' }],
      startup: { idle: 'pulled up', low: 'the USB loader starts instead of the firmware (BOOTSEL).', needs: 'high' },
    },
  },
  kinds: {
    GPIO: { IN: 'GPIO', OUT: 'GPIO', IO: 'GPIO', INT: 'GPIO' },
    SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_TX', MISO: 'SPI#_RX', CS: 'SPI#_CSn' },
    UART: { TX: 'UART#_TX', RX: 'UART#_RX', CTS: 'UART#_CTS', RTS: 'UART#_RTS' },
    I2C: { SDA: 'I2C#_SDA', SCL: 'I2C#_SCL' },
    PWM: { OUT: 'PWM#_A PWM#_B' },
    Counter: { IN: 'PWM#_B' },
    PIO: { IO: 'PIO#SM#_IO' },
    ADC: { IN: 'ADC_IN#' },
    Clock: { IN: 'CLOCK_GPIN#', OUT: 'CLOCK_GPOUT#' },
    USB: { DP: 'USB_DP', DM: 'USB_DM', VBUS_DET: 'USB_VBUS_DET', VBUS_EN: 'USB_VBUS_EN', OVCUR_DET: 'USB_OVCUR_DET' },
    Flash: { CLK: 'QSPI_SCLK', CS: 'QSPI_CSn', D0: 'QSPI_SD0', D1: 'QSPI_SD1', D2: 'QSPI_SD2', D3: 'QSPI_SD3' },
  },
  shared: { 'PWM#': 'frequency', ADC: '', CLOCK: '' },
  rows: { 'PIO#SM#_IO': GPIOS },
};

export default chip;
