// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESP32-H2. Left out: the parallel port (PARLIO), the analog comparator, the clock outputs, and GPIO25 at reset, which
// chooses where JTAG is only once a fuse for that is burned. The flash is in the package, and has no pins.

import { type Die, espressif, pinsOf } from './espressif.ts';

const WIRED = `
GPIO0   2:FSPIQ
GPIO1   ADC1_CH0 2:FSPICS0
GPIO2   ADC1_CH1 0:MTMS 2:FSPIWP
GPIO3   ADC1_CH2 0:MTDO 2:FSPIHD
GPIO4   ADC1_CH3 0:MTCK 2:FSPICLK
GPIO5   ADC1_CH4 0:MTDI 2:FSPID
GPIO8
GPIO9
GPIO10
GPIO11
GPIO12
GPIO13  XTAL_32K_P
GPIO14  XTAL_32K_N
GPIO22
GPIO23  0:U0RXD 2:FSPICS1
GPIO24  0:U0TXD 2:FSPICS2
GPIO25  2:FSPICS3
GPIO26  USB_D- 2:FSPICS4
GPIO27  USB_D+ 2:FSPICS5
`;

const MATRIX = `
0   ledc_ls_sig_out0 ledc_ls_sig_out1 ledc_ls_sig_out2 ledc_ls_sig_out3 ledc_ls_sig_out4 ledc_ls_sig_out5
6   U0RXD_in|U0TXD_out U0CTS_in|U0RTS_out - U1RXD_in|U1TXD_out U1CTS_in|U1RTS_out
12  I2S_MCLK* I2SO_BCK* I2SO_WS* I2SI_SD_in|I2SO_SD_out
45  I2CEXT0_SCL* I2CEXT0_SDA*
55  I2CEXT1_SCL* I2CEXT1_SDA*
63  FSPICLK* FSPIQ* FSPID* FSPIHD* FSPIWP* FSPICS0*
71  rmt_sig_in0|rmt_sig_out0 rmt_sig_in1|rmt_sig_out1 twai0_rx|twai0_tx
87  pwm0_out0a pwm0_out0b pwm0_out1a pwm0_out1b pwm0_out2a pwm0_out2b
101 pcnt_sig_ch0_in0|FSPICS1_out pcnt_sig_ch1_in0|FSPICS2_out pcnt_ctrl_ch0_in0|FSPICS3_out pcnt_ctrl_ch1_in0|FSPICS4_out
105 pcnt_sig_ch0_in1|FSPICS5_out pcnt_sig_ch1_in1 pcnt_ctrl_ch0_in1 pcnt_ctrl_ch1_in1
109 pcnt_sig_ch0_in2 pcnt_sig_ch1_in2 pcnt_ctrl_ch0_in2 pcnt_ctrl_ch1_in2
113 pcnt_sig_ch0_in3 pcnt_sig_ch1_in3 pcnt_ctrl_ch0_in3 pcnt_ctrl_ch1_in3
`;

const startup: Die['startup'] = {
  GPIO8: { low: 'no firmware can be loaded over USB or the serial port.' },
  GPIO9: { idle: 'pulled up', low: 'the chip waits for a download instead of starting the firmware.', needs: 'high' },
  GPIO23: { idle: 'pulled up' },
  GPIO24: { idle: 'driven' }, // the boot messages
  GPIO27: { idle: 'pulled up' }, // by USB
};

const USB = { why: 'Used to load and debug firmware over USB.', but: /^USB_/ };

export default espressif({
  name: 'ESP32-H2',
  sources: [
    {
      title: 'ESP32-H2 Series Datasheet: tables 1-1, 2-1 to 2-6, and section 3 (boot)',
      revision: 'v1.3',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-h2_datasheet_en.pdf',
    },
    {
      title: 'ESP32-H2 Technical Reference Manual: the GPIO matrix',
      revision: 'v1.2',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-h2_technical_reference_manual_en.pdf',
    },
    {
      title: 'ESP32-H2-MINI-1 & ESP32-H2-MINI-1U Datasheet: the pins',
      revision: 'v1.6',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-h2-mini-1_mini-1u_datasheet_en.pdf',
    },
    {
      title: 'ESP32-H2-WROOM-02C Datasheet: the pins',
      revision: 'v1.2',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-h2-wroom-02c_datasheet_en.pdf',
    },
  ],
  packages: [
    { name: 'QFN-32', parts: ['ESP32-H2', 'ESP32-H2FH*'], pins: pinsOf('3-8:0 10-16:8 21-26:22') },
    {
      name: 'ESP32-H2-MINI-1',
      parts: ['ESP32-H2-MINI-1*'],
      pins: pinsOf('5-6:2 9-10:0 12-13:13 16:12 18-19:4 20-21:10 22-23:8 24:22 25-27:25 30-31:23'),
    },
    {
      name: 'ESP32-H2-WROOM-02C',
      parts: ['ESP32-H2-WROOM-02C*'],
      pins: pinsOf('3-4:4 5-6:10 7-8:8 10-12:12 15:22 20:25 21-22:23 23-24:26 25:3 26:2 27:1 28:0'),
    },
  ],
  wired: WIRED,
  matrix: MATRIX,
  rmt: 2,
  avoid: {
    GPIO23: { why: 'The serial port that loads firmware.' },
    GPIO24: { why: 'The serial port that loads firmware and prints boot messages.' },
    GPIO26: USB,
    GPIO27: USB,
  },
  startup,
});
