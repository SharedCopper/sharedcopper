// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESP32 (the first one, not S2/S3/C3): nearly any pin. The GPIO matrix brings most signals to any pad; the short table
// has what is wired to one pad only. Signals have ESP-IDF's names (SPI2 is the datasheet's HSPI, SPI3 its VSPI); `set`
// has the datasheet's.
//
// Left out: a 1.8 V flash (it needs GPIO12 high at reset), the SD host's port 1 and the pads GPIO6 to GPIO11 for anything but the flash, which sits there, and quad SPI.

import type { Chip, Fn, Package, Pad, Startup } from '../format.ts';

/** Wired to the pad: analog, and the IO MUX with its function number. */
const WIRED = `
GPIO0   ADC2_CH1 TOUCH1 I2S0_MCK:1:CLK_OUT1 I2S1_MCK:1:CLK_OUT1 EMAC_TX_CLK:5
GPIO1   UART0_TXD:0:U0TXD I2S0_MCK:1:CLK_OUT3 I2S1_MCK:1:CLK_OUT3 EMAC_RXD2:5
GPIO2   ADC2_CH2 TOUCH2 HS2_DATA0:3 SD_DATA0:4
GPIO3   UART0_RXD:0:U0RXD I2S0_MCK:1:CLK_OUT2 I2S1_MCK:1:CLK_OUT2
GPIO4   ADC2_CH0 TOUCH0 HS2_DATA1:3 SD_DATA1:4 EMAC_TX_ER:5
GPIO5   SPI3_CS0:1:VSPICS0 EMAC_RX_CLK:5
GPIO12  ADC2_CH5 TOUCH5 JTAG_MTDI:0:MTDI SPI2_Q:1:HSPIQ HS2_DATA2:3 SD_DATA2:4 EMAC_TXD3:5
GPIO13  ADC2_CH4 TOUCH4 JTAG_MTCK:0:MTCK SPI2_D:1:HSPID HS2_DATA3:3 SD_DATA3:4 EMAC_RX_ER:5
GPIO14  ADC2_CH6 TOUCH6 JTAG_MTMS:0:MTMS SPI2_CLK:1:HSPICLK HS2_CLK:3 SD_CLK:4 EMAC_TXD2:5
GPIO15  ADC2_CH3 TOUCH3 JTAG_MTDO:0:MTDO SPI2_CS0:1:HSPICS0 HS2_CMD:3 SD_CMD:4 EMAC_RXD3:5
GPIO16  UART2_RXD:4:U2RXD EMAC_CLK_OUT:5
GPIO17  UART2_TXD:4:U2TXD EMAC_CLK_OUT_180:5
GPIO18  SPI3_CLK:1:VSPICLK
GPIO19  SPI3_Q:1:VSPIQ UART0_CTS:3:U0CTS EMAC_TXD0:5
GPIO21  EMAC_TX_EN:5
GPIO22  UART0_RTS:3:U0RTS EMAC_TXD1:5
GPIO23  SPI3_D:1:VSPID
GPIO25  ADC2_CH8 DAC_1 EMAC_RXD0:5
GPIO26  ADC2_CH9 DAC_2 EMAC_RXD1:5
GPIO27  ADC2_CH7 TOUCH7 EMAC_RX_DV:5
GPIO32  ADC1_CH4 TOUCH9 XTAL_32K_P
GPIO33  ADC1_CH5 TOUCH8 XTAL_32K_N
GPIO34  ADC1_CH6
GPIO35  ADC1_CH7
GPIO36  ADC1_CH0
GPIO37  ADC1_CH1
GPIO38  ADC1_CH2
GPIO39  ADC1_CH3
GPIO6   FLASH_CLK:1:SPICLK
GPIO7   FLASH_Q:1:SPIQ
GPIO8   FLASH_D:1:SPID
GPIO9   FLASH_HD:1:SPIHD
GPIO10  FLASH_WP:1:SPIWP
GPIO11  FLASH_CS0:1:SPICS0
`;

const INPUT_ONLY = ['GPIO34', 'GPIO35', 'GPIO36', 'GPIO37', 'GPIO38', 'GPIO39'];

const AVOID: Record<string, string> = {
  GPIO1: 'The serial port that loads firmware and prints boot messages.',
  GPIO3: 'The serial port that loads firmware.',
};

/** The pulls are table IO_MUX's. The chip reads five of the pads at reset (section 3). */
const STARTUP: Record<string, Startup> = {
  GPIO0: { idle: 'pulled up', low: 'the chip waits for a download instead of starting the firmware.', needs: 'high' },
  GPIO1: { idle: 'driven' }, // the boot messages
  GPIO2: { idle: 'pulled down', high: 'no firmware can be loaded over the serial port.' },
  GPIO3: { idle: 'pulled up' },
  GPIO4: { idle: 'pulled down' },
  GPIO5: { idle: 'pulled up', low: 'the SDIO slave has other timing.' },
  GPIO12: {
    idle: 'pulled down',
    high: 'the flash gets 1.8 V, and one for 3.3 V does not start.',
    needs: 'low',
    unless: 'Flash supply fused',
  },
  GPIO13: { idle: 'pulled down' },
  GPIO14: { idle: 'pulled up' },
  GPIO15: { idle: 'pulled up', low: 'there are no boot messages, and the SDIO slave has other timing.' },
};
for (let n = 6; n <= 11; n++) STARTUP[`GPIO${n}`] = { idle: 'pulled up' };

/** Through the GPIO matrix, to any pad (an "in" to the input-only ones too): the datasheet's signal and its number. */
const MATRIX: { name: string; dir: 'in' | 'out' | 'io'; signal: string; number: number }[] = [];
const matrix = (dir: 'in' | 'out' | 'io', number: number, name: string, signal: string) =>
  MATRIX.push({ name, dir, signal, number });

for (const [spi, bus, first, cs1] of [[2, 'HSPI', 8, 61], [3, 'VSPI', 63, 69]] as const) {
  matrix('out', first, `SPI${spi}_CLK`, `${bus}CLK`);
  matrix('in', first + 1, `SPI${spi}_Q`, `${bus}Q`);
  matrix('out', first + 2, `SPI${spi}_D`, `${bus}D`);
  matrix('out', spi === 2 ? 11 : 68, `SPI${spi}_CS0`, `${bus}CS0`);
  matrix('out', cs1, `SPI${spi}_CS1`, `${bus}CS1`);
  matrix('out', cs1 + 1, `SPI${spi}_CS2`, `${bus}CS2`);
}
for (const [u, first] of [[0, 14], [1, 17], [2, 198]]) {
  matrix('in', first, `UART${u}_RXD`, `U${u}RXD`);
  matrix('out', first, `UART${u}_TXD`, `U${u}TXD`);
  matrix('in', first + 1, `UART${u}_CTS`, `U${u}CTS`);
  matrix('out', first + 1, `UART${u}_RTS`, `U${u}RTS`);
}
for (const [i, first] of [[0, 29], [1, 95]]) {
  matrix('io', first, `I2C${i}_SCL`, `I2CEXT${i}_SCL`);
  matrix('io', first + 1, `I2C${i}_SDA`, `I2CEXT${i}_SDA`);
}
for (const i of [0, 1]) {
  matrix('out', 23 + i, `I2S${i}_BCK`, `I2S${i}O_BCK`);
  matrix('out', 25 + i, `I2S${i}_WS`, `I2S${i}O_WS`);
  matrix('out', [163, 189][i], `I2S${i}_DOUT`, `I2S${i}O_DATA_out23`);
  matrix('in', [155, 181][i], `I2S${i}_DIN`, `I2S${i}I_DATA_in15`);
}
for (let c = 0; c < 8; c++) {
  matrix('out', 71 + c, `LEDC_HS${c}`, `ledc_hs_sig_out${c}`);
  matrix('out', 79 + c, `LEDC_LS${c}`, `ledc_ls_sig_out${c}`);
  matrix('out', 87 + c, `RMT${c}_OUT`, `rmt_sig_out${c}`);
  matrix('in', 83 + c, `RMT${c}_IN`, `rmt_sig_in${c}`);
  const pcnt = c < 5 ? 39 + 4 * c : 71 + 4 * (c - 5);
  ['sig_ch0', 'sig_ch1', 'ctrl_ch0', 'ctrl_ch1'].forEach((s, i) =>
    matrix('in', pcnt + i, `PCNT${c}_${s.toUpperCase()}`, `pcnt_${s}_in${c}`),
  );
}
for (const [unit, first] of [[0, 32], [1, 108]])
  ['0A', '0B', '1A', '1B', '2A', '2B'].forEach((o, i) =>
    matrix('out', first + i, `MCPWM${unit}_OUT${o}`, `pwm${unit}_out${o.toLowerCase()}`),
  );
matrix('in', 94, 'TWAI_RX', 'twai_rx');
matrix('out', 123, 'TWAI_TX', 'twai_tx');
matrix('out', 200, 'EMAC_MDC', 'emac_mdc');
matrix('io', 201, 'EMAC_MDIO', 'emac_mdi/mdo');

const pads: Record<string, Pad> = {};
for (const line of WIRED.trim().split('\n')) {
  const [pad, ...wired] = line.split(/\s+/);
  const functions = wired.map((w): Fn => {
    const [name, mux, signal] = w.split(':');
    return {
      name,
      ...(mux && { set: `IO MUX function ${mux}${signal ? ` (${signal})` : ''}` }),
      // Wi-Fi has the second ADC to itself.
      ...(name.startsWith('ADC2_') && { takes: { ADC2: 'ADC' } }),
    };
  });
  if (!functions.some(f => f.name.startsWith('FLASH_'))) {
    const input = INPUT_ONLY.includes(pad);
    functions.push({ name: input ? 'GPIO_IN' : 'GPIO' });
    for (const m of MATRIX)
      if ((!input || m.dir === 'in') && !functions.some(f => f.name === m.name))
        functions.push({
          name: m.name,
          set: `GPIO matrix signal ${m.number} (${m.signal})`,
          ...(m.name.startsWith('UART0_') && { avoid: 'UART0 loads firmware and prints boot messages.' }),
        });
  }
  pads[pad] = {
    functions,
    ...(AVOID[pad] && { avoid: AVOID[pad] }),
    ...(STARTUP[pad] && { startup: STARTUP[pad] }),
  };
}

/** "5:36": pin 5 is GPIO36. */
const pinsOf = (text: string) =>
  Object.fromEntries(text.split(' ').map(p => [p.split(':')[0], `GPIO${p.split(':')[1]}`]));

const WROOM = pinsOf(
  '4:36 5:39 6:34 7:35 8:32 9:33 10:25 11:26 12:27 13:14 14:12 16:13 23:15 24:2 25:0 26:4 27:16 28:17 29:5 30:18 ' +
    '31:19 33:21 34:3 35:1 36:22 37:23',
);

const packages: Package[] = [
  {
    name: 'QFN-48',
    parts: ['ESP32-D0WD-V3', 'ESP32-D0WD'],
    pins: pinsOf(
      '5:36 6:37 7:38 8:39 10:34 11:35 12:32 13:33 14:25 15:26 16:27 17:14 18:12 20:13 21:15 22:2 23:0 24:4 25:16 ' +
        '27:17 28:9 29:10 30:11 31:6 32:7 33:8 34:5 35:18 36:23 38:19 39:22 40:3 41:1 42:21',
    ),
  },
  { name: 'ESP32-WROOM-32E', parts: ['ESP32-WROOM-32E*', 'ESP32-WROOM-32UE*'], pins: WROOM },
  {
    name: 'ESP32-WROOM-32E with PSRAM',
    parts: ['ESP32-WROOM-32E*R2', 'ESP32-WROOM-32UE*R2'],
    pins: WROOM,
    taken: { GPIO16: "the module's PSRAM uses it" },
  },
];

const chip: Chip = {
  name: 'ESP32',
  maker: 'Espressif',
  sources: [
    {
      title: 'ESP32 Series Datasheet: table 2-1, section 3, appendix A (IO_MUX, GPIO_Matrix, Ethernet_MAC)',
      revision: 'v5.3',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32_datasheet_en.pdf',
    },
    {
      title: 'ESP32 Technical Reference Manual: table 22.1-1 (I2S), section 31.3.1 (ADC2 and Wi-Fi)',
      revision: 'v5.9',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32_technical_reference_manual_en.pdf',
    },
    {
      title: 'ESP32-WROOM-32E & ESP32-WROOM-32UE Datasheet: table 3',
      revision: 'v2.1',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-wroom-32e_esp32-wroom-32ue_datasheet_en.pdf',
    },
  ],
  packages,
  pads,
  kinds: {
    GPIO: { IN: 'GPIO GPIO_IN', OUT: 'GPIO', IO: 'GPIO', INT: 'GPIO GPIO_IN' },
    SPI: { SCK: 'SPI#_CLK', MOSI: 'SPI#_D', MISO: 'SPI#_Q', CS: 'SPI#_CS#' },
    UART: { TX: 'UART#_TXD', RX: 'UART#_RXD', CTS: 'UART#_CTS', RTS: 'UART#_RTS' },
    I2C: { SDA: 'I2C#_SDA', SCL: 'I2C#_SCL' },
    I2S: { SCK: 'I2S#_BCK', WS: 'I2S#_WS', SDO: 'I2S#_DOUT', SDI: 'I2S#_DIN', MCK: 'I2S#_MCK' },
    CAN: { TX: 'TWAI_TX', RX: 'TWAI_RX' },
    PWM: { OUT: 'LEDC_HS# LEDC_LS#' },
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
    'SD card': {
      CLK: 'HS2_CLK', CMD: 'HS2_CMD', D0: 'HS2_DATA0', D1: 'HS2_DATA1', D2: 'HS2_DATA2', D3: 'HS2_DATA3',
    },
    'Ethernet RMII': {
      TX_EN: 'EMAC_TX_EN', TXD0: 'EMAC_TXD0', TXD1: 'EMAC_TXD1', CRS_DV: 'EMAC_RX_DV', RXD0: 'EMAC_RXD0', RXD1: 'EMAC_RXD1',
      CLK_IN: 'EMAC_TX_CLK', CLK_OUT: 'EMAC_CLK_OUT EMAC_CLK_OUT_180', MDC: 'EMAC_MDC', MDIO: 'EMAC_MDIO',
    },
    '32 kHz crystal': { P: 'XTAL_32K_P', N: 'XTAL_32K_N' },
    JTAG: { TCK: 'JTAG_MTCK', TMS: 'JTAG_MTMS', TDI: 'JTAG_MTDI', TDO: 'JTAG_MTDO' },
    Flash: { CLK: 'FLASH_CLK', CS: 'FLASH_CS0', D0: 'FLASH_D', D1: 'FLASH_Q', D2: 'FLASH_WP', D3: 'FLASH_HD' },
  },
  shared: { LEDC: '', 'ADC#': '', DAC: '' },
  features: { 'Wi-Fi': { ADC2: 'Wi-Fi' } },
  config: {
    'Flash supply fused': {
      how: 'With the eFuses SDIO_FORCE, SDIO_TIEH, and XPD_SDIO burned, the flash always gets 3.3 V, whatever GPIO12 is.',
      permanent: true,
    },
  },
};

export default chip;
