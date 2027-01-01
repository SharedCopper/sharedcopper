// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESP32-C6. Left out: the parallel port (PARLIO), the clock outputs, and GPIO15 at reset, which chooses where JTAG is
// only once a fuse for that is burned.

import { type Die, espressif, pinsOf } from './espressif.ts';

const WIRED = `
GPIO0   ADC1_CH0 XTAL_32K_P
GPIO1   ADC1_CH1 XTAL_32K_N
GPIO2   ADC1_CH2 LP_UART_RTSN 2:FSPIQ
GPIO3   ADC1_CH3 LP_UART_CTSN
GPIO4   ADC1_CH4 LP_UART_RXD 0:MTMS 2:FSPIHD
GPIO5   ADC1_CH5 LP_UART_TXD 0:MTDI 2:FSPIWP
GPIO6   ADC1_CH6 LP_I2C_SDA 0:MTCK 2:FSPICLK
GPIO7   LP_I2C_SCL 0:MTDO 2:FSPID
GPIO8
GPIO9
GPIO10
GPIO11
GPIO12  USB_D-
GPIO13  USB_D+
GPIO14
GPIO15
GPIO16  0:U0TXD 2:FSPICS0
GPIO17  0:U0RXD 2:FSPICS1
GPIO18  0:SDIO_CMD 2:FSPICS2
GPIO19  0:SDIO_CLK 2:FSPICS3
GPIO20  0:SDIO_DATA0 2:FSPICS4
GPIO21  0:SDIO_DATA1 2:FSPICS5
GPIO22  0:SDIO_DATA2
GPIO23  0:SDIO_DATA3
GPIO24  0:SPICS0
GPIO25  0:SPIQ
GPIO26  0:SPIWP
GPIO27
GPIO28  0:SPIHD
GPIO29  0:SPICLK
GPIO30  0:SPID
`;

const MATRIX = `
0   ledc_ls_sig_out0 ledc_ls_sig_out1 ledc_ls_sig_out2 ledc_ls_sig_out3 ledc_ls_sig_out4 ledc_ls_sig_out5
6   U0RXD_in|U0TXD_out U0CTS_in|U0RTS_out - U1RXD_in|U1TXD_out U1CTS_in|U1RTS_out
12  I2S_MCLK* I2SO_BCK* I2SO_WS* I2SI_SD_in|I2SO_SD_out
45  I2CEXT0_SCL* I2CEXT0_SDA*
63  FSPICLK* FSPIQ* FSPID* FSPIHD* FSPIWP* FSPICS0*
71  rmt_sig_in0|rmt_sig_out0 rmt_sig_in1|rmt_sig_out1 twai0_rx|twai0_tx
77  twai1_rx|twai1_tx
87  pwm0_out0a pwm0_out0b pwm0_out1a pwm0_out1b pwm0_out2a pwm0_out2b
101 pcnt_sig_ch0_in0|FSPICS1_out pcnt_sig_ch1_in0|FSPICS2_out pcnt_ctrl_ch0_in0|FSPICS3_out pcnt_ctrl_ch1_in0|FSPICS4_out
105 pcnt_sig_ch0_in1|FSPICS5_out pcnt_sig_ch1_in1 pcnt_ctrl_ch0_in1 pcnt_ctrl_ch1_in1
109 pcnt_sig_ch0_in2 pcnt_sig_ch1_in2 pcnt_ctrl_ch0_in2 pcnt_ctrl_ch1_in2
113 pcnt_sig_ch0_in3 pcnt_sig_ch1_in3 pcnt_ctrl_ch0_in3 pcnt_ctrl_ch1_in3
`;

const up = { idle: 'pulled up' } as const;
const startup: Die['startup'] = {
  GPIO4: { low: 'the SDIO slave has other timing.' },
  GPIO5: { high: 'the SDIO slave has other timing.' },
  GPIO6: up,
  GPIO8: { low: 'no firmware can be loaded over USB or the serial port.' },
  GPIO9: { ...up, low: 'the chip waits for a download instead of starting the firmware.', needs: 'high' },
  GPIO13: up, // by USB
  GPIO16: { idle: 'driven' }, // the boot messages
  GPIO17: up,
};
for (const n of [18, 19, 20, 21, 22, 23, 24, 25, 26, 28, 29, 30]) startup[`GPIO${n}`] = up;

const USB = { why: 'Used to load and debug firmware over USB.', but: /^USB_/ };

export default espressif({
  name: 'ESP32-C6',
  sources: [
    {
      title: 'ESP32-C6 Series Datasheet: tables 1-1, 2-1 to 2-11, and section 3 (boot)',
      revision: 'v1.6',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c6_datasheet_en.pdf',
    },
    {
      title: 'ESP32-C6 Technical Reference Manual: the GPIO matrix',
      revision: 'v1.2',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c6_technical_reference_manual_en.pdf',
    },
    {
      title: 'ESP32-C6-WROOM-1 & ESP32-C6-WROOM-1U Datasheet: the pins',
      revision: 'v1.4',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c6-wroom-1_wroom-1u_datasheet_en.pdf',
    },
    {
      title: 'ESP32-C6-MINI-1 & ESP32-C6-MINI-1U Datasheet: the pins',
      revision: 'v1.5',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c6-mini-1_mini-1u_datasheet_en.pdf',
    },
  ],
  packages: [
    { name: 'QFN-40', parts: ['ESP32-C6'], pins: pinsOf('6-19:0 20-26:24 27:15 29-36:16') },
    {
      name: 'QFN-32 with flash',
      parts: ['ESP32-C6FH4', 'ESP32-C6FH8'],
      pins: pinsOf('6-15:0 16:12 17:13 18:14 19:15 21-28:16'),
    },
    {
      name: 'ESP32-C6-WROOM-1',
      parts: ['ESP32-C6-WROOM-1*'],
      pins: pinsOf('4-7:4 8:0 9:1 10:8 11:10 12:11 13:12 14:13 15:9 16-21:18 23:15 24:17 25:16 26:3 27:2'),
    },
    {
      name: 'ESP32-C6-MINI-1',
      parts: ['ESP32-C6-MINI-1*'],
      pins: pinsOf('5:2 6:3 9:4 10:5 12:0 13:1 15:6 16:7 17:12 18:13 19:14 20:15 22:8 23:9 24-29:18 30:17 31:16'),
    },
  ],
  wired: WIRED,
  matrix: MATRIX,
  rmt: 2,
  avoid: {
    GPIO12: USB,
    GPIO13: USB,
    GPIO16: { why: 'The serial port that loads firmware and prints boot messages.' },
    GPIO17: { why: 'The serial port that loads firmware.' },
  },
  startup,
  freed: { GPIO27: 'VDD_SPI as GPIO' },
  config: {
    'VDD_SPI as GPIO': {
      how: 'With the eFuse VDD_SPI_AS_GPIO burned, this pin no longer powers the flash, which then needs its own supply.',
      permanent: true,
    },
  },
});
