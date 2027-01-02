// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESP32-S2. Left out: the second flash bus (SUBSPI), eight data lines on SPI2 and for the flash, the RTC's own I2C, the
// clock outputs, and the I2S's parallel port (LCD and camera).

import { type Die, each, espressif, pinsOf } from './espressif.ts';

const WIRED = `
GPIO0
GPIO1   ADC1_CH0 TOUCH1
GPIO2   ADC1_CH1 TOUCH2
GPIO3   ADC1_CH2 TOUCH3
GPIO4   ADC1_CH3 TOUCH4
GPIO5   ADC1_CH4 TOUCH5
GPIO6   ADC1_CH5 TOUCH6
GPIO7   ADC1_CH6 TOUCH7
GPIO8   ADC1_CH7 TOUCH8
GPIO9   ADC1_CH8 TOUCH9 4:FSPIHD
GPIO10  ADC1_CH9 TOUCH10 4:FSPICS0
GPIO11  ADC2_CH0 TOUCH11 4:FSPID
GPIO12  ADC2_CH1 TOUCH12 4:FSPICLK
GPIO13  ADC2_CH2 TOUCH13 4:FSPIQ
GPIO14  ADC2_CH3 TOUCH14 4:FSPIWP
GPIO15  ADC2_CH4 XTAL_32K_P 2:U0RTS
GPIO16  ADC2_CH5 XTAL_32K_N 2:U0CTS
GPIO17  ADC2_CH6 DAC1 2:U1TXD
GPIO18  ADC2_CH7 DAC2 2:U1RXD
GPIO19  ADC2_CH8 USB_D- 2:U1RTS
GPIO20  ADC2_CH9 USB_D+ 2:U1CTS
GPIO21
GPIO26  0:SPICS1!
GPIO27  0:SPIHD
GPIO28  0:SPIWP
GPIO29  0:SPICS0
GPIO30  0:SPICLK
GPIO31  0:SPIQ
GPIO32  0:SPID
GPIO33  2:FSPIHD
GPIO34  2:FSPICS0
GPIO35  2:FSPID
GPIO36  2:FSPICLK
GPIO37  2:FSPIQ
GPIO38  2:FSPIWP
GPIO39  0:MTCK
GPIO40  0:MTDO
GPIO41  0:MTDI
GPIO42  0:MTMS
GPIO43  0:U0TXD
GPIO44  0:U0RXD
GPIO45
GPIO46
`;

const MATRIX = `
14  U0RXD_in|U0TXD_out U0CTS_in|U0RTS_out - U1RXD_in|U1TXD_out U1CTS_in|U1RTS_out
23  I2S0O_BCK*
25  I2S0O_WS*
29  I2CEXT0_SCL* I2CEXT0_SDA*
39  pcnt_sig_ch0_in0 pcnt_sig_ch1_in0 pcnt_ctrl_ch0_in0 pcnt_ctrl_ch1_in0
43  pcnt_sig_ch0_in1 pcnt_sig_ch1_in1 pcnt_ctrl_ch0_in1 pcnt_ctrl_ch1_in1
47  pcnt_sig_ch0_in2 pcnt_sig_ch1_in2 pcnt_ctrl_ch0_in2 pcnt_ctrl_ch1_in2
51  pcnt_sig_ch0_in3 pcnt_sig_ch1_in3 pcnt_ctrl_ch0_in3 pcnt_ctrl_ch1_in3
72  SPI3_CLK* SPI3_Q* SPI3_D* SPI3_HD* SPI3_CS0* SPI3_CS1_out SPI3_CS2_out
79  ledc_ls_sig_out0 ledc_ls_sig_out1 ledc_ls_sig_out2 ledc_ls_sig_out3
83  rmt_sig_in0|ledc_ls_sig_out4 rmt_sig_in1|ledc_ls_sig_out5 rmt_sig_in2|ledc_ls_sig_out6 rmt_sig_in3|ledc_ls_sig_out7
87  rmt_sig_out0 rmt_sig_out1 rmt_sig_out2 rmt_sig_out3
95  I2CEXT1_SCL* I2CEXT1_SDA*
108 FSPICLK* FSPIQ* FSPID* FSPIHD* FSPIWP*
117 FSPICS0* FSPICS1_out FSPICS2_out FSPICS3_out FSPICS4_out FSPICS5_out twai_rx|twai_tx
158 I2S0I_DATA_in15
166 I2S0O_DATA_out23
251 clk_i2s_mux
`;

const up = { idle: 'pulled up' } as const;
const startup: Die['startup'] = {
  GPIO0: { ...up, low: 'the chip waits for a download instead of starting the firmware.', needs: 'high' },
  GPIO43: { idle: 'driven' }, // the boot messages
  GPIO44: up,
  GPIO45: {
    idle: 'pulled down',
    high: 'the flash gets 1.8 V, and one for 3.3 V does not start.',
    needs: 'low',
    unless: 'Flash supply fused',
  },
  GPIO46: { idle: 'pulled down', high: 'holding GPIO0 low does not start a download.' },
};
for (let n = 26; n <= 32; n++) startup[`GPIO${n}`] = up;

const CHIP = pinsOf('5-19:0 21-26:15 28:21 29:26 31-44:27 46-50:41 55:46');
const WROOM = pinsOf('3-24:0 25:26 27-40:33');
const MINI = pinsOf('4-25:0 26:26 28-29:33 31-41:35 44:46');
const SOLO = pinsOf(
  '4-7:4 8-11:15 12:8 13-14:19 15:3 16:46 17-22:9 23:21 24-25:33 26:45 27:0 28-35:35 36:44 37:43 38:2 39:1',
);
const FLASH = each([27, 28, 29, 30, 31, 32], 'the flash inside uses it');
const PSRAM = each([26], 'the PSRAM inside uses it');
const MAYBE = each([26], 'Used by the PSRAM on modules with R2 in the part number.');
const USB = { why: 'Used to load firmware over USB.', but: /^USB_/ };
const JTAG = { why: 'The debug port (JTAG).', but: /^JTAG_/ };

export default espressif({
  name: 'ESP32-S2',
  sources: [
    {
      title: 'ESP32-S2 Series Datasheet: tables 1-1, 2-1 to 2-9, and section 3 (boot)',
      revision: 'v1.9',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s2_datasheet_en.pdf',
    },
    {
      title: 'ESP32-S2 Technical Reference Manual: the GPIO matrix',
      revision: 'v1.3',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s2_technical_reference_manual_en.pdf',
    },
    {
      title: 'ESP32-S2-WROOM & ESP32-S2-WROOM-I Datasheet: the pins',
      revision: 'v1.5',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s2-wroom_esp32-s2-wroom-i_datasheet_en.pdf',
    },
    {
      title: 'ESP32-S2-WROVER & ESP32-S2-WROVER-I Datasheet: the pins',
      revision: 'v1.4',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s2-wrover_esp32-s2-wrover-i_datasheet_en.pdf',
    },
    {
      title: 'ESP32-S2-SOLO-2 & ESP32-S2-SOLO-2U Datasheet: the pins',
      revision: 'v1.4',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s2-solo-2_esp32-s2-solo-2u_datasheet_en.pdf',
    },
    {
      title: 'ESP32-S2-MINI-1 & ESP32-S2-MINI-1U Datasheet: the variants and the pins',
      revision: 'v1.6',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s2-mini-1_esp32-s2-mini-1u_datasheet_en.pdf',
    },
    {
      title: 'ESP32-S2-MINI-2 & ESP32-S2-MINI-2U Datasheet: the variants and the pins',
      revision: 'v1.4',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s2-mini-2_esp32-s2-mini-2u_datasheet_en.pdf',
    },
  ],
  packages: [
    { name: 'QFN-56', parts: ['ESP32-S2'], pins: CHIP },
    { name: 'QFN-56 with flash', parts: ['ESP32-S2FH2', 'ESP32-S2FH4'], pins: CHIP, taken: FLASH },
    { name: 'QFN-56 with flash and PSRAM', parts: ['ESP32-S2FN4R2'], pins: CHIP, taken: { ...PSRAM, ...FLASH } },
    { name: 'QFN-56 with PSRAM', parts: ['ESP32-S2R2'], pins: CHIP, taken: PSRAM },
    { name: 'ESP32-S2-WROOM', parts: ['ESP32-S2-WROOM', 'ESP32-S2-WROOM-I'], pins: WROOM },
    {
      name: 'ESP32-S2-WROVER',
      parts: ['ESP32-S2-WROVER', 'ESP32-S2-WROVER-I'],
      pins: WROOM,
      taken: each([26], "the module's PSRAM uses it"),
    },
    { name: 'ESP32-S2-SOLO-2', parts: ['ESP32-S2-SOLO-2*'], pins: SOLO },
    { name: 'ESP32-S2-MINI', parts: ['ESP32-S2-MINI-1*', 'ESP32-S2-MINI-2*'], pins: MINI, avoid: MAYBE },
    {
      name: 'ESP32-S2-MINI without PSRAM',
      parts: ['ESP32-S2-MINI-1*-N4', 'ESP32-S2-MINI-1*-H4', 'ESP32-S2-MINI-2*-N4', 'ESP32-S2-MINI-2*-H4'],
      pins: MINI,
    },
    { name: 'ESP32-S2-MINI with PSRAM', parts: ['ESP32-S2-MINI-1*R2', 'ESP32-S2-MINI-2*R2'], pins: MINI, taken: PSRAM },
  ],
  wired: WIRED,
  matrix: MATRIX,
  rmt: 0, // (each channel sends or receives)
  inputOnly: ['GPIO46'],
  avoid: {
    GPIO19: USB,
    GPIO20: USB,
    GPIO39: JTAG,
    GPIO40: JTAG,
    GPIO41: JTAG,
    GPIO42: JTAG,
    GPIO43: { why: 'The serial port that loads firmware and prints boot messages.' },
    GPIO44: { why: 'The serial port that loads firmware.' },
  },
  startup,
  features: { 'Wi-Fi': { ADC2: 'Wi-Fi' } },
  config: {
    'Flash supply fused': {
      how: 'With the eFuses VDD_SPI_FORCE and VDD_SPI_TIEH burned, they set the flash voltage, whatever GPIO45 is.',
      permanent: true,
    },
  },
});
