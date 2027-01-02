// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESP32-P4. Left out: eight data lines on SPI2, the parallel port (PARLIO), I3C, the analog comparators, the clock
// outputs, the low-power GPIO matrix, and Ethernet through the GPIO matrix, but for its management lines (RMII is on the
// wired pads). MIPI, USB High-Speed, and the flash have pins of their own, which can do nothing else. Of the pads at
// reset, GPIO34 chooses where JTAG is only once a fuse for that is burned, and GPIO37 and GPIO38 are read only for a
// download over SPI. Espressif calls the datasheet preliminary.

import { type Die, espressif, pinsOf } from './espressif.ts';

const WIRED = `
GPIO0   XTAL_32K_N
GPIO1   XTAL_32K_P
GPIO2   TOUCH1 0:MTCK
GPIO3   TOUCH2 0:MTDI
GPIO4   TOUCH3 0:MTMS
GPIO5   TOUCH4 0:MTDO
GPIO6   TOUCH5 3:SPI2_HOLD_PAD
GPIO7   TOUCH6 3:SPI2_CS_PAD
GPIO8   TOUCH7 2:UART0_RTS_PAD 3:SPI2_D_PAD
GPIO9   TOUCH8 2:UART0_CTS_PAD 3:SPI2_CK_PAD
GPIO10  TOUCH9 2:UART1_TXD_PAD 3:SPI2_Q_PAD
GPIO11  TOUCH10 2:UART1_RXD_PAD 3:SPI2_WP_PAD
GPIO12  TOUCH11 2:UART1_RTS_PAD
GPIO13  TOUCH12 2:UART1_CTS_PAD
GPIO14  TOUCH13 LP_UART_TXD_PAD
GPIO15  TOUCH14 LP_UART_RXD_PAD
GPIO16  ADC1_CH0
GPIO17  ADC1_CH1
GPIO18  ADC1_CH2
GPIO19  ADC1_CH3
GPIO20  ADC1_CH4
GPIO21  ADC1_CH5
GPIO22  ADC1_CH6
GPIO23  ADC1_CH7 3:REF_50M_CLK_PAD
GPIO24  USB1P1_N0
GPIO25  USB1P1_P0
GPIO26  USB1P1_N1
GPIO27  USB1P1_P1
GPIO28  2:SPI2_CS_PAD 3:GMAC_PHY_RXDV_PAD
GPIO29  2:SPI2_D_PAD 3:GMAC_PHY_RXD0_PAD
GPIO30  2:SPI2_CK_PAD 3:GMAC_PHY_RXD1_PAD
GPIO31  2:SPI2_Q_PAD 3:GMAC_PHY_RXER_PAD
GPIO32  2:SPI2_HOLD_PAD 3:GMAC_RMII_CLK_PAD
GPIO33  2:SPI2_WP_PAD 3:GMAC_PHY_TXEN_PAD
GPIO34  3:GMAC_PHY_TXD0_PAD
GPIO35  3:GMAC_PHY_TXD1_PAD
GPIO36  3:GMAC_PHY_TXER_PAD
GPIO37  0:UART0_TXD_PAD
GPIO38  0:UART0_RXD_PAD
GPIO39  0:SD1_CDATA0_PAD 3:REF_50M_CLK_PAD
GPIO40  0:SD1_CDATA1_PAD 3:GMAC_PHY_TXEN_PAD
GPIO41  0:SD1_CDATA2_PAD 3:GMAC_PHY_TXD0_PAD
GPIO42  0:SD1_CDATA3_PAD 3:GMAC_PHY_TXD1_PAD
GPIO43  0:SD1_CCLK_PAD 3:GMAC_PHY_TXER_PAD
GPIO44  0:SD1_CCMD_PAD 3:GMAC_RMII_CLK_PAD
GPIO45  0:SD1_CDATA4_PAD 3:GMAC_PHY_RXDV_PAD
GPIO46  0:SD1_CDATA5_PAD 3:GMAC_PHY_RXD0_PAD
GPIO47  0:SD1_CDATA6_PAD 3:GMAC_PHY_RXD1_PAD
GPIO48  0:SD1_CDATA7_PAD 3:GMAC_PHY_RXER_PAD
GPIO49  ADC2_CH0 3:GMAC_PHY_TXEN_PAD
GPIO50  ADC2_CH1 3:GMAC_RMII_CLK_PAD
GPIO51  ADC2_CH2 3:GMAC_PHY_RXDV_PAD
GPIO52  ADC2_CH3 3:GMAC_PHY_RXD0_PAD
GPIO53  ADC2_CH4 3:GMAC_PHY_RXD1_PAD
GPIO54  ADC2_CH5 3:GMAC_PHY_RXER_PAD
`;

const MATRIX = `
0   sd_card_cclk_2_pad_out sd_card_ccmd_2_pad* sd_card_cdata0_2_pad* sd_card_cdata1_2_pad* sd_card_cdata2_2_pad* sd_card_cdata3_2_pad*
10  uart0_rxd_pad_in|uart0_txd_pad_out uart0_cts_pad_in|uart0_rts_pad_out
13  uart1_rxd_pad_in|uart1_txd_pad_out uart1_cts_pad_in|uart1_rts_pad_out
16  uart2_rxd_pad_in|uart2_txd_pad_out uart2_cts_pad_in|uart2_rts_pad_out
19  uart3_rxd_pad_in|uart3_txd_pad_out uart3_cts_pad_in|uart3_rts_pad_out
22  uart4_rxd_pad_in|uart4_txd_pad_out uart4_cts_pad_in|uart4_rts_pad_out
25  i2s0_o_bck_pad* i2s0_mclk_pad* i2s0_o_ws_pad* i2s0_i_sd_pad_in|i2s0_o_sd_pad_out
31  i2s1_o_bck_pad* i2s1_mclk_pad* i2s1_o_ws_pad* i2s1_i_sd_pad_in|i2s1_o_sd_pad_out
37  i2s2_o_bck_pad* i2s2_mclk_pad* i2s2_o_ws_pad* i2s2_i_sd_pad_in|i2s2_o_sd_pad_out
45  spi3_cs2_pad_out spi3_cs1_pad_out spi3_ck_pad* spi3_q_pad_in|spi3_qo_pad_out spi3_d_pad* spi3_hold_pad* spi3_wp_pad* spi3_cs_pad*
53  spi2_ck_pad* spi2_q_pad* spi2_d_pad* spi2_hold_pad* spi2_wp_pad*
62  spi2_cs_pad* spi2_cs1_pad_out spi2_cs2_pad_out spi2_cs3_pad_out spi2_cs4_pad_out spi2_cs5_pad_out
68  i2c0_scl_pad* i2c0_sda_pad* i2c1_scl_pad* i2c1_sda_pad*
80  twai0_rx_pad_in|twai0_tx_pad_out
83  twai1_rx_pad_in|twai1_tx_pad_out
86  twai2_rx_pad_in|twai2_tx_pad_out
89  pwm0_ch0_a_pad_out pwm0_ch0_b_pad_out pwm0_ch1_a_pad_out pwm0_ch1_b_pad_out pwm0_ch2_a_pad_out pwm0_ch2_b_pad_out
95  pwm1_ch0_a_pad_out pwm1_ch0_b_pad_out pwm1_ch1_a_pad_out pwm1_ch1_b_pad_out pwm1_ch2_a_pad_out pwm1_ch2_b_pad_out
107 gmii_mdi_pad_in gmii_mdc_pad_out gmii_mdo_pad_out
126 ledc_ls_sig_out_pad_out0 ledc_ls_sig_out_pad_out1 ledc_ls_sig_out_pad_out2 ledc_ls_sig_out_pad_out3
130 ledc_ls_sig_out_pad_out4 ledc_ls_sig_out_pad_out5 ledc_ls_sig_out_pad_out6 ledc_ls_sig_out_pad_out7
141 pcnt_sig_ch0_pad_in0 pcnt_sig_ch0_pad_in1 pcnt_sig_ch0_pad_in2
144 pcnt_sig_ch0_pad_in3|lcd_cs_pad_out pcnt_sig_ch1_pad_in0|lcd_dc_pad_out pcnt_sig_ch1_pad_in1
147 pcnt_sig_ch1_pad_in2 pcnt_sig_ch1_pad_in3 pcnt_ctrl_ch0_pad_in0|lcd_pclk_pad_out
150 pcnt_ctrl_ch0_pad_in1|cam_clk_pad_out pcnt_ctrl_ch0_pad_in2|lcd_h_enable_pad_out pcnt_ctrl_ch0_pad_in3|lcd_h_sync_pad_out
153 pcnt_ctrl_ch1_pad_in0|lcd_v_sync_pad_out pcnt_ctrl_ch1_pad_in1|lcd_data_out_pad_out0 pcnt_ctrl_ch1_pad_in2|lcd_data_out_pad_out1
156 pcnt_ctrl_ch1_pad_in3|lcd_data_out_pad_out2 lcd_data_out_pad_out3 cam_pclk_pad_in|lcd_data_out_pad_out4
159 cam_h_enable_pad_in|lcd_data_out_pad_out5 cam_h_sync_pad_in|lcd_data_out_pad_out6 cam_v_sync_pad_in|lcd_data_out_pad_out7
162 cam_data_in_pad_in0|lcd_data_out_pad_out8 cam_data_in_pad_in1|lcd_data_out_pad_out9 cam_data_in_pad_in2|lcd_data_out_pad_out10
165 cam_data_in_pad_in3|lcd_data_out_pad_out11 cam_data_in_pad_in4|lcd_data_out_pad_out12 cam_data_in_pad_in5|lcd_data_out_pad_out13
168 cam_data_in_pad_in6|lcd_data_out_pad_out14 cam_data_in_pad_in7|lcd_data_out_pad_out15 cam_data_in_pad_in8|lcd_data_out_pad_out16
171 cam_data_in_pad_in9|lcd_data_out_pad_out17 cam_data_in_pad_in10|lcd_data_out_pad_out18 cam_data_in_pad_in11|lcd_data_out_pad_out19
174 cam_data_in_pad_in12|lcd_data_out_pad_out20 cam_data_in_pad_in13|lcd_data_out_pad_out21 cam_data_in_pad_in14|lcd_data_out_pad_out22
177 cam_data_in_pad_in15|lcd_data_out_pad_out23
246 rmt_sig_pad_in0|rmt_sig_pad_out0 rmt_sig_pad_in1|rmt_sig_pad_out1 rmt_sig_pad_in2|rmt_sig_pad_out2 rmt_sig_pad_in3|rmt_sig_pad_out3
`;

const up = { idle: 'pulled up' } as const;
const startup: Die['startup'] = {
  GPIO2: up,
  GPIO25: up, // by USB
  GPIO35: { ...up, low: 'the chip waits for a download instead of starting the firmware.', needs: 'high' },
  GPIO36: { low: 'holding GPIO35 low does not start a download.' },
  GPIO37: { idle: 'driven' }, // the boot messages
};

const USB = { why: 'Used to load and debug firmware over USB.', but: /^USB/ };

export default espressif({
  name: 'ESP32-P4',
  sources: [
    {
      title: 'ESP32-P4 Series Datasheet (preliminary): tables 1-1, 2-1 to 2-9, and section 3 (boot)',
      revision: 'v0.7',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-p4_datasheet_en.pdf',
    },
    {
      title: 'ESP32-P4 Technical Reference Manual: the GPIO matrix',
      revision: 'v1.0',
      url: 'https://www.espressif.com/sites/default/files/documentation/esp32-p4_technical_reference_manual_en.pdf',
    },
  ],
  packages: [
    {
      name: 'QFN-104',
      parts: ['ESP32-P4', 'ESP32-P4NRW*'],
      pins: pinsOf(
        '1-8:1 10-20:9 22-25:20 52-53:24 55-58:26 60-61:30 63-66:32 68-70:36 80-84:39 86-90:44 92-95:49 97-98:53 104:0',
      ),
    },
  ],
  wired: WIRED,
  matrix: MATRIX,
  rmt: 4,
  avoid: {
    GPIO24: USB,
    GPIO25: USB,
    GPIO37: { why: 'The serial port that loads firmware and prints boot messages.' },
    GPIO38: { why: 'The serial port that loads firmware.' },
  },
  startup,
});
