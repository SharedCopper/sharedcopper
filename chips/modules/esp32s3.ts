// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESP32-S3. Left out: the second flash bus (SUBSPI), eight data lines on SPI2, the RTC's own I2C, the clock outputs, and
// GPIO3 at reset, which chooses where JTAG is only once a fuse for that is burned.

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
GPIO17  ADC2_CH6 2:U1TXD
GPIO18  ADC2_CH7 2:U1RXD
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
GPIO47
GPIO48
`;

const MATRIX = `
12  U0RXD_in|U0TXD_out U0CTS_in|U0RTS_out - U1RXD_in|U1TXD_out U1CTS_in|U1RTS_out - U2RXD_in|U2TXD_out U2CTS_in|U2RTS_out
21  I2S1_MCLK* I2S0O_BCK* I2S0_MCLK* I2S0O_WS* I2S0I_SD_in|I2S0O_SD_out
28  I2S1O_BCK* I2S1O_WS* I2S1I_SD_in|I2S1O_SD_out
33  pcnt_sig_ch0_in0 pcnt_sig_ch1_in0 pcnt_ctrl_ch0_in0 pcnt_ctrl_ch1_in0
37  pcnt_sig_ch0_in1 pcnt_sig_ch1_in1 pcnt_ctrl_ch0_in1 pcnt_ctrl_ch1_in1
41  pcnt_sig_ch0_in2 pcnt_sig_ch1_in2 pcnt_ctrl_ch0_in2 pcnt_ctrl_ch1_in2
45  pcnt_sig_ch0_in3 pcnt_sig_ch1_in3 pcnt_ctrl_ch0_in3 pcnt_ctrl_ch1_in3
66  SPI3_CLK* SPI3_Q* SPI3_D* SPI3_HD* SPI3_WP* SPI3_CS0* SPI3_CS1_out
73  ledc_ls_sig_out0 ledc_ls_sig_out1 ledc_ls_sig_out2 ledc_ls_sig_out3
77  ledc_ls_sig_out4 ledc_ls_sig_out5 ledc_ls_sig_out6 ledc_ls_sig_out7
81  rmt_sig_in0|rmt_sig_out0 rmt_sig_in1|rmt_sig_out1 rmt_sig_in2|rmt_sig_out2 rmt_sig_in3|rmt_sig_out3
89  I2CEXT0_SCL* I2CEXT0_SDA* I2CEXT1_SCL* I2CEXT1_SDA*
101 FSPICLK* FSPIQ* FSPID* FSPIHD* FSPIWP*
110 FSPICS0* FSPICS1_out FSPICS2_out FSPICS3_out FSPICS4_out FSPICS5_out twai_rx|twai_tx
127 SPI3_CS2_out
132 LCD_CS
133 CAM_DATA_in0|LCD_DATA_out0 CAM_DATA_in1|LCD_DATA_out1 CAM_DATA_in2|LCD_DATA_out2 CAM_DATA_in3|LCD_DATA_out3
137 CAM_DATA_in4|LCD_DATA_out4 CAM_DATA_in5|LCD_DATA_out5 CAM_DATA_in6|LCD_DATA_out6 CAM_DATA_in7|LCD_DATA_out7
141 CAM_DATA_in8|LCD_DATA_out8 CAM_DATA_in9|LCD_DATA_out9 CAM_DATA_in10|LCD_DATA_out10 CAM_DATA_in11|LCD_DATA_out11
145 CAM_DATA_in12|LCD_DATA_out12 CAM_DATA_in13|LCD_DATA_out13 CAM_DATA_in14|LCD_DATA_out14 CAM_DATA_in15|LCD_DATA_out15
149 CAM_PCLK|CAM_CLK CAM_H_ENABLE|LCD_H_ENABLE CAM_H_SYNC|LCD_H_SYNC CAM_V_SYNC|LCD_V_SYNC LCD_DC LCD_PCLK
160 pwm0_out0a pwm0_out0b pwm0_out1a pwm0_out1b pwm0_out2a pwm0_out2b
166 pwm1_out0a pwm1_out0b pwm1_out1a pwm1_out1b pwm1_out2a pwm1_out2b
172 sdhost_cclk_out_1 sdhost_cclk_out_2
178 sdhost_ccmd_in_1|sdhost_ccmd_out_1 sdhost_ccmd_in_2|sdhost_ccmd_out_2
180 sdhost_cdata_in_10|sdhost_cdata_out_10 sdhost_cdata_in_11|sdhost_cdata_out_11
182 sdhost_cdata_in_12|sdhost_cdata_out_12 sdhost_cdata_in_13|sdhost_cdata_out_13
184 sdhost_cdata_in_14|sdhost_cdata_out_14 sdhost_cdata_in_15|sdhost_cdata_out_15
186 sdhost_cdata_in_16|sdhost_cdata_out_16 sdhost_cdata_in_17|sdhost_cdata_out_17
213 sdhost_cdata_in_20|sdhost_cdata_out_20 sdhost_cdata_in_21|sdhost_cdata_out_21
215 sdhost_cdata_in_22|sdhost_cdata_out_22 sdhost_cdata_in_23|sdhost_cdata_out_23
217 sdhost_cdata_in_24|sdhost_cdata_out_24 sdhost_cdata_in_25|sdhost_cdata_out_25
219 sdhost_cdata_in_26|sdhost_cdata_out_26 sdhost_cdata_in_27|sdhost_cdata_out_27
`;

const up = { idle: 'pulled up' } as const;
const startup: Die['startup'] = {
  GPIO0: { ...up, low: 'the chip waits for a download instead of starting the firmware.', needs: 'high' },
  GPIO18: { glitch: 'both' },
  GPIO19: { glitch: 'both' },
  GPIO20: { ...up, glitch: 'both' }, // by USB
  GPIO39: up,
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
for (let n = 1; n <= 17; n++) startup[`GPIO${n}`] = { glitch: 'low' };
for (let n = 26; n <= 32; n++) startup[`GPIO${n}`] = up;

const CHIP = pinsOf(
  '5-18:0 19:14 21-27:15 28:26 30:27 31:28 32:29 33:30 34:31 35:32 36:48 37:47 38-43:33 44:39 45:40 47:41 48:42 49:43 50:44 51:45 52:46',
);
const WROOM = pinsOf('4-7:4 8-11:15 12:8 13:19 14:20 15:3 16:46 17-22:9 23:21 24:47 25:48 26:45 27:0 28-35:35 36:44 37:43 38:2 39:1');
const { 28: _35, 29: _36, 30: _37, ...WROOM2 } = WROOM;
const MINI = pinsOf('4-25:0 26:26 27:47 28:33 29:34 30:48 31-38:35 39:43 40:44 41:45 44:46');

const FLASH = each([27, 28, 29, 30, 31, 32], 'the flash inside uses it');
const PSRAM = each([26], 'the PSRAM inside uses it');
const OCTAL = each([33, 34, 35, 36, 37], 'the PSRAM inside uses it');
const MODULE_OCTAL = each([35, 36, 37], "the module's PSRAM uses it");
const LOW_VOLTAGE = each([47, 48], 'Runs at 1.8 V on this part, like the memory inside.');
/** Where there is a PSRAM inside, Espressif has burned the fuses for the flash's supply. */
const FUSED = ['Flash supply fused'];

export default espressif({
  name: 'ESP32-S3',
  sources: [
    {
      title: 'ESP32-S3 Series Datasheet: tables 1-1, 2-1 to 2-9, and section 3 (boot)',
      revision: 'v2.2',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s3_datasheet_en.pdf',
    },
    {
      title: 'ESP32-S3 Technical Reference Manual: the GPIO matrix, chapter 8 (boot)',
      revision: 'v1.8',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s3_technical_reference_manual_en.pdf',
    },
    {
      title: 'ESP32-S3-WROOM-1 & ESP32-S3-WROOM-1U Datasheet: the variants and the pins',
      revision: 'v1.8',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf',
    },
    {
      title: 'ESP32-S3-WROOM-2 Datasheet: the pins',
      revision: 'v1.7',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s3-wroom-2_datasheet_en.pdf',
    },
    {
      title: 'ESP32-S3-MINI-1 & ESP32-S3-MINI-1U Datasheet: the variants and the pins',
      revision: 'v1.7',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s3-mini-1_mini-1u_datasheet_en.pdf',
    },
  ],
  packages: [
    { name: 'QFN-56', parts: ['ESP32-S3'], pins: CHIP },
    { name: 'QFN-56 with flash', parts: ['ESP32-S3FN8'], pins: CHIP, taken: FLASH },
    { name: 'QFN-56 with flash and PSRAM', parts: ['ESP32-S3FH4R2'], pins: CHIP, taken: { ...PSRAM, ...FLASH } },
    { name: 'QFN-56 with PSRAM', parts: ['ESP32-S3RH2', 'ESP32-S3R2'], pins: CHIP, taken: PSRAM },
    { name: 'QFN-56 with octal PSRAM', parts: ['ESP32-S3R8'], pins: CHIP, taken: { ...PSRAM, ...OCTAL } },
    {
      name: 'QFN-56 with 1.8 V PSRAM',
      parts: ['ESP32-S3R8V', 'ESP32-S3R16V'],
      pins: CHIP,
      taken: { ...PSRAM, ...OCTAL },
      avoid: LOW_VOLTAGE,
      config: FUSED,
    },
    {
      name: 'ESP32-S3-WROOM-1',
      parts: ['ESP32-S3-WROOM-1*'],
      pins: WROOM,
      avoid: each([35, 36, 37], 'Used by the PSRAM on modules with R8 or R16 in the part number.'),
    },
    {
      name: 'ESP32-S3-WROOM-1 without PSRAM',
      parts: ['N4', 'N8', 'N16', 'H4'].map(flash => `ESP32-S3-WROOM-1*-${flash}`),
      pins: WROOM,
    },
    { name: 'ESP32-S3-WROOM-1 with PSRAM', parts: ['ESP32-S3-WROOM-1*R2'], pins: WROOM, config: FUSED },
    {
      name: 'ESP32-S3-WROOM-1 with octal PSRAM',
      parts: ['ESP32-S3-WROOM-1*R8'],
      pins: WROOM,
      taken: MODULE_OCTAL,
      config: FUSED,
    },
    {
      name: 'ESP32-S3-WROOM-1 with 1.8 V PSRAM',
      parts: ['ESP32-S3-WROOM-1*R16V*'],
      pins: WROOM,
      taken: MODULE_OCTAL,
      avoid: LOW_VOLTAGE,
      config: FUSED,
    },
    { name: 'ESP32-S3-WROOM-2', parts: ['ESP32-S3-WROOM-2*'], pins: WROOM2, avoid: LOW_VOLTAGE, config: FUSED },
    {
      name: 'ESP32-S3-MINI-1',
      parts: ['ESP32-S3-MINI-1*'],
      pins: MINI,
      avoid: each([26], 'Used by the PSRAM on modules with R2 in the part number.'),
    },
    { name: 'ESP32-S3-MINI-1 without PSRAM', parts: ['ESP32-S3-MINI-1*-N8'], pins: MINI },
    { name: 'ESP32-S3-MINI-1 with PSRAM', parts: ['ESP32-S3-MINI-1*R2'], pins: MINI, taken: PSRAM, config: FUSED },
  ],
  wired: WIRED,
  matrix: MATRIX,
  rmt: 4,
  avoid: {
    GPIO19: { why: 'Used to load and debug firmware over USB.', but: /^USB_/ },
    GPIO20: { why: 'Used to load and debug firmware over USB.', but: /^USB_/ },
    GPIO43: { why: 'The serial port that loads firmware and prints boot messages.' },
    GPIO44: { why: 'The serial port that loads firmware.' },
  },
  startup,
  features: { 'Wi-Fi': { ADC2: 'Wi-Fi' } },
  config: {
    'Flash supply fused': {
      how: 'With the eFuses VDD_SPI_FORCE, VDD_SPI_TIEH, and VDD_SPI_XPD burned, they set the flash voltage, whatever GPIO45 is.',
      permanent: true,
    },
  },
});
