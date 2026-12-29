# Chip modules

A chip module says what each pin of a chip can do and which choices get in each other's way. The pin planner picks from that. The plan is in [plans/pin-planner.md](../plans/pin-planner.md).

- `format.ts`: what a module gives, with every field explained.
- `modules/`: one file for each chip or family. Three show the range: `rp2040.ts` (a rule), `stm32g431.ts` (a table), `esp32.ts` (nearly any pin).
- `options.ts`: from what a design needs to a list of choices for each signal, and that list for the router.
- `solve.ts`: picks one choice for each signal, or names the signals that can't all be placed.

## Writing a module

A module knows nothing about any design. It runs once and gives plain data, so it can be a loop where the chip is regular and a table where it isn't. It imports only `../format.ts` and files beside it. This is a whole module, for a made-up chip:

```ts
const chip: Chip = {
  name: 'EX100',
  maker: 'Example',
  sources: [{ title: 'EX100 datasheet, table 5', revision: 'Rev 2', url: 'https://example.com/ex100.pdf' }],
  packages: [{ name: 'QFN-8', parts: ['EX100*'], pins: { 1: 'P0', 2: 'P1', 3: 'P2', 4: 'P3' } }],
  pads: {
    P0: { functions: [{ name: 'GPIO' }, { name: 'SPI0_SCK', set: 'MUX=1' }] },
    P1: { functions: [{ name: 'GPIO' }, { name: 'SPI0_MOSI', set: 'MUX=1' }] },
    P2: { functions: [{ name: 'GPIO' }, { name: 'TIM0_CH1', set: 'MUX=2' }] },
    P3: { functions: [{ name: 'GPIO' }, { name: 'TIM0_CH2', set: 'MUX=2' }], avoid: 'Read at reset: low starts the loader.' },
  },
  kinds: {
    GPIO: { IN: 'GPIO', OUT: 'GPIO' },
    SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_MOSI' },
    PWM: { OUT: 'TIM#_CH#' },
  },
  shared: { 'TIM#': 'frequency' },
};
```

Rules between pins, from the usual to the odd:

| The rule | How to say it |
| --- | --- |
| A device's signals are all on one SPI, and that SPI has no other device | Nothing: this is so for every instance (the name before the first `_`) |
| A timer's outputs serve several uses, all at one frequency | `shared: { 'TIM#': 'frequency' }` |
| An ADC's inputs serve several uses | `shared: { 'ADC#': '' }` |
| I2S2 and SPI2 are the same hardware | `same: { I2S2: 'SPI2' }` |
| PA3 and PB3 share an interrupt line | A function `EXTI3` on both: an instance has one use |
| Several pins must be in a row | `rows`, with the pads in order |
| Wi-Fi has ADC2 to itself | `takes: { ADC2: 'ADC' }` on its functions, and `features: { 'Wi-Fi': { ADC2: 'Wi-Fi' } }` |
| The whole peripheral moves at once (STM32F1 remap, AVR PORTMUX) | `takes: { 'USART1 remap': '1' }` on each function of that position |
| A bank of pins has one voltage | `takes: { 'bank 3': '1.8 V' }` |
| It works, but costs something (read at reset, the debug port) | `avoid`, with the reason. It is used only if nothing else fits, and the router never moves anything there |

`takes` is what the last ones are made of: things, each with a value. Two choices that name the same thing with the same value share it, and with different values exclude each other.

## Checking a module

Compare it with the maker's datasheet, both ways, and not with memory or with another tool's data: ST's own pin data has `PVD_IN` on the wrong pin. `scripts/datasheet-tables.py` reads the tables out of the PDFs into `test/datasheets/`, and `test/datasheet.test.ts` compares them.

```bash
cd chips && bun install && bun run typecheck && bun run test
```

An STM32 with alternate function numbers needs only its table and what to avoid. `scripts/stm32-table.ts` makes the table from [ST's open pin data](https://github.com/STMicroelectronics/STM32_open_pin_data) (BSD-3-Clause, [license](licenses/STM32_open_pin_data.txt)).
