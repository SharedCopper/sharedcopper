// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESP32-C5. Left out: the parallel port (PARLIO), the analog comparator, the clock outputs, and three pads at reset:
// GPIO7, which chooses where JTAG is only once a fuse for that is burned, GPIO26, which is read only while GPIO27 and
// GPIO28 are low, and GPIO2, which the datasheet lists but gives no meaning.

import { type Die, each, espressif, pinsOf } from './espressif.ts';

const WIRED = `
GPIO0   XTAL_32K_P
GPIO1   ADC1_CH0 XTAL_32K_N
GPIO2   ADC1_CH1 LP_UART_RTSN LP_I2C_SDA 0:MTMS 2:FSPIQ
GPIO3   ADC1_CH2 LP_UART_CTSN LP_I2C_SCL 0:MTDI
GPIO4   ADC1_CH3 LP_UART_RXD 0:MTCK 2:FSPIHD
GPIO5   ADC1_CH4 LP_UART_TXD 0:MTDO 2:FSPIWP
GPIO6   ADC1_CH5 2:FSPICLK
GPIO7   0:SDIO_DATA1 2:FSPID
GPIO8   0:SDIO_DATA0
GPIO9   0:SDIO_CLK
GPIO10  0:SDIO_CMD 2:FSPICS0
GPIO11  0:U0TXD
GPIO12  0:U0RXD
GPIO13  USB_D- 0:SDIO_DATA3
GPIO14  USB_D+ 0:SDIO_DATA2
GPIO15  0:SPICS1!
GPIO16  0:SPICS0
GPIO17  0:SPIQ
GPIO18  0:SPIWP
GPIO19
GPIO20  0:SPIHD
GPIO21  0:SPICLK
GPIO22  0:SPID
GPIO23
GPIO24
GPIO25
GPIO26
GPIO27
GPIO28
`;

const MATRIX = `
0   ledc_ls_sig_out0 ledc_ls_sig_out1 ledc_ls_sig_out2 ledc_ls_sig_out3 ledc_ls_sig_out4 ledc_ls_sig_out5
6   U0RXD_in|U0TXD_out U0CTS_in|U0RTS_out - U1RXD_in|U1TXD_out U1CTS_in|U1RTS_out
12  I2S_MCLK* I2SO_BCK* I2SO_WS* I2SI_SD_in|I2SO_SD_out
46  I2CEXT0_SCL* I2CEXT0_SDA*
56  FSPICLK* FSPIQ* FSPID* FSPIHD* FSPIWP* FSPICS0*
64  rmt_sig_in0|rmt_sig_out0 rmt_sig_in1|rmt_sig_out1 twai0_rx|twai0_tx
70  twai1_rx|twai1_tx
80  pwm0_out0a pwm0_out0b pwm0_out1a pwm0_out1b pwm0_out2a pwm0_out2b
101 pcnt_sig_ch0_in0|FSPICS1_out pcnt_sig_ch1_in0|FSPICS2_out pcnt_ctrl_ch0_in0|FSPICS3_out pcnt_ctrl_ch1_in0|FSPICS4_out
105 pcnt_sig_ch0_in1|FSPICS5_out pcnt_sig_ch1_in1 pcnt_ctrl_ch0_in1 pcnt_ctrl_ch1_in1
109 pcnt_sig_ch0_in2 pcnt_sig_ch1_in2 pcnt_ctrl_ch0_in2 pcnt_ctrl_ch1_in2
113 pcnt_sig_ch0_in3 pcnt_sig_ch1_in3 pcnt_ctrl_ch0_in3 pcnt_ctrl_ch1_in3
`;

const up = { idle: 'pulled up' } as const;
const startup: Die['startup'] = {
  GPIO3: { high: 'the SDIO slave has other timing.' },
  GPIO4: up,
  GPIO11: { idle: 'driven' }, // the boot messages
  GPIO12: up,
  GPIO14: up, // by USB
  GPIO25: { low: 'the SDIO slave has other timing.' },
  GPIO27: { ...up, low: 'no firmware can be loaded over USB.' },
  GPIO28: { ...up, low: 'the chip waits for a download instead of starting the firmware.', needs: 'high' },
};
for (const n of [15, 16, 17, 18, 20, 21, 22]) startup[`GPIO${n}`] = up;

const CHIP = pinsOf('9-23:0 25-38:15');
// (With flash inside, the pins of its bus and its supply are not connected)
const FLASH = pinsOf('9-23:0 25:15 33-38:23');
const WROOM = pinsOf('4-5:2 6-7:0 8-12:6 13-14:13 15:28 16:5 17:4 18:27 19:15 21:23 23:24 24:12 25:11 26-27:25');
const MINI = pinsOf('4:28 6-10:2 16-17:0 19-22:7 23-24:13 26:15 31-35:23 39-40:11');
const PSRAM = each([15], 'the PSRAM inside uses it');
const MAYBE = each([15], 'Used by the PSRAM on modules with R2 or R8 in the part number.');
const USB = { why: 'Used to load and debug firmware over USB.', but: /^USB_/ };

export default espressif({
  name: 'ESP32-C5',
  sources: [
    {
      title: 'ESP32-C5 Series Datasheet: tables 1-1, 2-1 to 2-9, and section 3 (boot)',
      revision: 'v1.5',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c5_datasheet_en.pdf',
    },
    {
      title: 'ESP32-C5 Technical Reference Manual: the GPIO matrix, the eFuses',
      revision: 'v1.1',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c5_technical_reference_manual_en.pdf',
    },
    {
      title: 'ESP32-C5-WROOM-1 & ESP32-C5-WROOM-1U Datasheet: the variants and the pins',
      revision: 'v1.3',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c5-wroom-1_wroom-1u_datasheet_en.pdf',
    },
    {
      title: 'ESP32-C5-MINI-1 & ESP32-C5-MINI-1U Datasheet: the variants and the pins',
      revision: 'v1.4',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c5-mini-1_mini-1u_datasheet_en.pdf',
    },
  ],
  packages: [
    { name: 'QFN-48', parts: ['ESP32-C5', 'ESP32-C5HR2', 'ESP32-C5HR8'], pins: CHIP, taken: PSRAM },
    { name: 'QFN-48 with flash', parts: ['ESP32-C5HF4'], pins: FLASH },
    { name: 'LGA-48 with flash and PSRAM', parts: ['ESP32-C5NF8R2LA'], pins: pinsOf('9-23:0 33-38:23') },
    { name: 'ESP32-C5-WROOM-1', parts: ['ESP32-C5-WROOM-1*'], pins: WROOM, avoid: MAYBE },
    { name: 'ESP32-C5-WROOM-1 without PSRAM', parts: ['ESP32-C5-WROOM-1*-N4'], pins: WROOM },
    {
      name: 'ESP32-C5-WROOM-1 with PSRAM',
      parts: ['ESP32-C5-WROOM-1*R2', 'ESP32-C5-WROOM-1*R8'],
      pins: WROOM,
      taken: PSRAM,
    },
    { name: 'ESP32-C5-MINI-1', parts: ['ESP32-C5-MINI-1*'], pins: MINI, avoid: MAYBE },
    { name: 'ESP32-C5-MINI-1 without PSRAM', parts: ['ESP32-C5-MINI-1*-N4', 'ESP32-C5-MINI-1*-H4'], pins: MINI },
    {
      name: 'ESP32-C5-MINI-1 with PSRAM',
      parts: ['ESP32-C5-MINI-1*R2', 'ESP32-C5-MINI-1*R8'],
      pins: MINI,
      taken: PSRAM,
    },
  ],
  wired: WIRED,
  matrix: MATRIX,
  rmt: 2,
  avoid: {
    GPIO11: { why: 'The serial port that loads firmware and prints boot messages.' },
    GPIO12: { why: 'The serial port that loads firmware.' },
    GPIO13: USB,
    GPIO14: USB,
  },
  startup,
  freed: { GPIO19: 'VDD_SPI as GPIO' },
  config: {
    'VDD_SPI as GPIO': {
      how: 'With the eFuse VDD_SPI_AS_GPIO burned, this pin no longer powers the flash, which then needs its own supply.',
      permanent: true,
    },
  },
});
