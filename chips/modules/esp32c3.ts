// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESP32-C3. Left out: the clock outputs.

import { type Die, each, espressif, pinsOf } from './espressif.ts';

const WIRED = `
GPIO0   ADC1_CH0 XTAL_32K_P
GPIO1   ADC1_CH1 XTAL_32K_N
GPIO2   ADC1_CH2 2:FSPIQ
GPIO3   ADC1_CH3
GPIO4   ADC1_CH4 0:MTMS 2:FSPIHD
GPIO5   ADC2_CH0 0:MTDI 2:FSPIWP
GPIO6   0:MTCK 2:FSPICLK
GPIO7   0:MTDO 2:FSPID
GPIO8
GPIO9
GPIO10  2:FSPICS0
GPIO11
GPIO12  0:SPIHD
GPIO13  0:SPIWP
GPIO14  0:SPICS0
GPIO15  0:SPICLK
GPIO16  0:SPID
GPIO17  0:SPIQ
GPIO18  USB_D-
GPIO19  USB_D+
GPIO20  0:U0RXD
GPIO21  0:U0TXD
`;

const MATRIX = `
6   U0RXD_in|U0TXD_out U0CTS_in|U0RTS_out - U1RXD_in|U1TXD_out U1CTS_in|U1RTS_out
12  I2S_MCLK* I2SO_BCK* I2SO_WS* I2SI_SD_in|I2SO_SD_out
45  ledc_ls_sig_out0 ledc_ls_sig_out1 ledc_ls_sig_out2 ledc_ls_sig_out3 ledc_ls_sig_out4 ledc_ls_sig_out5
51  rmt_sig_in0|rmt_sig_out0 rmt_sig_in1|rmt_sig_out1 I2CEXT0_SCL* I2CEXT0_SDA*
63  FSPICLK* FSPIQ* FSPID* FSPIHD* FSPIWP*
68  FSPICS0* FSPICS1_out FSPICS2_out FSPICS3_out FSPICS4_out FSPICS5_out twai_rx|twai_tx
`;

const up = { idle: 'pulled up' } as const;
const startup: Die['startup'] = {
  GPIO2: { low: 'the firmware may not start. Espressif recommends a pull-up.' },
  GPIO6: { ...up, glitch: 'low' },
  GPIO7: { glitch: 'low' },
  GPIO8: { low: 'no firmware can be loaded over USB or the serial port.' },
  GPIO9: { ...up, low: 'the chip waits for a download instead of starting the firmware.', needs: 'high' },
  GPIO10: { glitch: 'low' },
  GPIO18: { glitch: 'high' },
  GPIO19: up, // by USB
  GPIO20: { ...up, glitch: 'low' },
  GPIO21: { idle: 'driven' }, // the boot messages
};
for (let n = 12; n <= 17; n++) startup[`GPIO${n}`] = up;

const LOW_PINS = '4-6:0 8-10:3 12-16:6 18:11';
const SUPPLY = each([11], 'it powers the flash inside');
const USB = { why: 'Used to load and debug firmware over USB.', but: /^USB_/ };

export default espressif({
  name: 'ESP32-C3',
  sources: [
    {
      title: 'ESP32-C3 Series Datasheet: tables 1-1, 2-1 to 2-7, and section 3 (boot)',
      revision: 'v2.5',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c3_datasheet_en.pdf',
    },
    {
      title: 'ESP32-C3 Technical Reference Manual: the GPIO matrix, chapter 7 (boot)',
      revision: 'v1.4',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c3_technical_reference_manual_en.pdf',
    },
    {
      title: 'ESP32-C3-WROOM-02 & ESP32-C3-WROOM-02U Datasheet: the pins',
      revision: 'v1.7',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c3-wroom-02_datasheet_en.pdf',
    },
    {
      title: 'ESP32-C3-MINI-1 & ESP32-C3-MINI-1U Datasheet: the pins',
      revision: 'v2.3',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c3-mini-1_datasheet_en.pdf',
    },
  ],
  packages: [
    { name: 'QFN-32', parts: ['ESP32-C3'], pins: pinsOf(`${LOW_PINS} 19-28:12`) },
    {
      name: 'QFN-32 with flash',
      parts: ['ESP32-C3FN4', 'ESP32-C3FH4', 'ESP32-C3FH8X'],
      pins: pinsOf(`${LOW_PINS} 19-28:12`),
      taken: { ...SUPPLY, ...each([12, 13, 14, 15, 16, 17], 'the flash inside uses it') },
    },
    {
      name: 'QFN-32 with flash, its pins not connected',
      parts: ['ESP32-C3FH4X', 'ESP32-C3FH4AZ'],
      pins: pinsOf(`${LOW_PINS} 25-28:18`),
      taken: SUPPLY,
    },
    {
      name: 'ESP32-C3-WROOM-02',
      parts: ['ESP32-C3-WROOM-02*'],
      pins: pinsOf('3-8:4 10:10 11:20 12:21 13:18 14:19 15:3 16:2 17:1 18:0'),
    },
    {
      name: 'ESP32-C3-MINI-1',
      parts: ['ESP32-C3-MINI-1*'],
      pins: pinsOf('5:2 6:3 12:0 13:1 16:10 18-23:4 26:18 27:19 30:20 31:21'),
    },
  ],
  wired: WIRED,
  matrix: MATRIX,
  rmt: 2,
  avoid: {
    GPIO18: USB,
    GPIO19: USB,
    GPIO20: { why: 'The serial port that loads firmware.' },
    GPIO21: { why: 'The serial port that loads firmware and prints boot messages.' },
  },
  startup,
  freed: { GPIO11: 'VDD_SPI as GPIO' },
  adc2: { avoid: 'ADC2 does not work on some revisions of the chip.' },
  config: {
    'VDD_SPI as GPIO': {
      how: 'With the eFuse VDD_SPI_AS_GPIO burned, this pin no longer powers the flash, which then needs its own supply.',
      permanent: true,
    },
  },
});
