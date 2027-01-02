# Chip modules

A chip module says what each pin of a chip can do and which choices get in each other's way. The pin planner picks from that. The plan is in [plans/pin-planner.md](../plans/pin-planner.md).

- `format.ts`: what a module gives, with every field explained.
- `modules/`: one file for each chip or family. Three show the range: `rp2040.ts` (a rule), `stm32.ts` (tables), `esp32.ts` (nearly any pin). `index.ts` lists them, and one loads only when a part with its name turns up.
- `modules/stm32/`: a table for each STM32 die, made by `scripts/stm32-table.ts`. Don't edit them: what ST's data has wrong is corrected in `modules/stm32.ts`.
- `modules/kinds.ts`: the kinds of a family, without what a chip of it doesn't have.
- `options.ts`: from what a design needs to a list of choices for each signal, and that list for the router.
- `solve.ts`: picks one choice for each signal, or names the signals that can't all be placed.
- `plan.ts`: a plan for one chip on a schematic while someone works on it, and what applying it changes. The app's Pin Planner shows it.
- `pinmap.ts`: the pin map for the firmware, as JSON and as a C header, and what changed between two of them. The server gives it out (`server/src/pin-map.ts`).
- `check.ts`: whether data that somebody else made is a module, and the file that a project keeps it in.
- `field.ts`: the symbol field `SharedCopper Pins`, where the plan is kept.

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
    P3: {
      functions: [{ name: 'GPIO' }, { name: 'TIM0_CH2', set: 'MUX=2' }],
      startup: { idle: 'pulled up', low: 'the loader starts instead of the firmware.', needs: 'high' },
    },
  },
  kinds: {
    GPIO: { IN: 'GPIO', OUT: 'GPIO' },
    SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_MOSI' },
    PWM: { OUT: 'TIM#_CH#' },
  },
  shared: { 'TIM#': 'frequency' },
};
```

Every chip also has the kind `Custom`, which no module lists: signals the design names itself, each on any GPIO, or on a pin with the function it needs. So a function that no kind is for is still worth listing on its pads.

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
| The whole peripheral moves at once (STM32F1 remap, AVR PORTMUX) | `takes: { 'USART1 remap': '1' }` on each function of that position. Where several positions give the pad the same function, `ways` lists them |
| One peripheral moves another (Ethernet on a CH32V307 moves the SD card's pins) | `takes: { 'Ethernet MAC': 'on' }` on both, and `with: 'Ethernet MAC'` on the one that moves: without the other in the design, its new pins are to avoid |
| A bank of pins has the voltage the design gives it (an FPGA) | `bank: 'bank 3'` on the pads. A use's setting is then its voltage, and `voltage: '2.5 V'` on a function is what it needs where the use doesn't say. `banks` on a package joins banks that have one supply pin there |
| Part of a package is different (a pad at 1.8 V, memory inside that uses pads, fuses already burned) | `avoid`, `taken`, and `config` on the package |
| It works, but costs something (the debug port, a weak output) | `avoid`, with the reason. It is used only if nothing else fits, and the router never moves anything there |

`takes` is what most of these are made of: things, each with a value. Two choices that name the same thing with the same value share it, and with different values exclude each other.

## Modules for one project

A project can have modules of its own, for a chip that isn't here or in place of one that is. Write the module as one JavaScript file with the chip as its default export, or a function that makes it (`async` is fine):

```js
/** @type {import('./format.ts').Chip} */
export default {
  name: 'EX100',
  maker: 'Example',
  // ... as above
};
```

The comment is only for your editor, if `format.ts` is beside the file. Use plain JavaScript in one file: TypeScript and `import` don't work. In the schematic editor, open the **Pin Planner** and, under **Chip Modules**, click **Add Chip Module…** ([guide](https://app.sharedcopper.com/docs/schematic-editor#add-a-chip-module)).

The code runs once, in your browser, in the sandbox that plugins run in: no network, no access to the project or to the browser's storage, and 10 seconds to finish. What it exports becomes `chips/<name>.json` in the project's repository:

```jsonc
{ "format": "sharedcopper-chip", "version": 1, "chip": { "name": "EX100", "maker": "Example" /* ... as above */ } }
```

Only that data is used from then on, by everyone's editor and by the server. You can also choose such a `.json` file in **Add Chip Module…** (the chip alone is enough there), or push it to `chips/` with Git. Other JSON files in `chips/`, and its subfolders, are ignored.

`check.ts` checks the data's format wherever it is read, and says what is wrong in words for its author. It can't know whether the pins are right: compare them with the datasheet. It allows at most 1 MB for a module and 50 modules for a project. A part number has at least three characters besides `*` and `?`, so that no module takes every chip, and a name can't have characters that the field `SharedCopper Pins` uses to separate things, such as commas. Where a project's module and one from here are both for a part, the project's wins (`chipFor` in `modules/index.ts`).

## From reset until the firmware runs

Some pads are read at reset and are free after that, and some have a pull or send something by themselves. `startup` on the pad says so:

| What the chip does | How to say it |
| --- | --- |
| The pad has a pull, or sends something | `idle: 'pulled up'`, `'pulled down'`, or `'driven'` |
| BOOT0 must be low (STM32), or GPIO0 must be high (ESP32) | What the wrong level does, and the right one: `high: 'the loader starts ...', needs: 'low'` |
| The level chooses something, and the chip starts either way | Only what the unusual level does: `low: 'there are no boot messages.'` |
| It puts the pad at a level for a moment as it gets power | `glitch`: `'low'`, `'high'`, or `'both'`. It matters only to a signal that must be at the other level |
| An option byte or a fuse turns that off | `unless`, with a name from the chip's `config`, which says how, and whether it is `permanent` |
| A pad is something else until an option byte frees it (the reset pin) | `config` on the pad. It counts for the whole pin, whatever other pads are joined to it there |

A design says what the board does to a signal then (`holds`: a level, or nothing), what the board needs (`needs`: a gate that must stay low), and which of the chip's settings it relies on (`config`). Lines that idle high on nearly every board, such as I2C and a CAN transceiver's RX, are known. From that:

- The chip would not start: the pin is not offered, and the reason is there if nothing else fits.
- It starts, but something is different, or nobody has said what the board does: the pin is one to avoid, with the reason.
- The board holds the right level, or the chip's own pull makes it: the pin is as good as any.

## Checking a module

Compare it with the maker's datasheet, both ways, and not with memory or with another tool's data: ST's own pin data has the STM32G431's `PVD_IN` on the wrong pin. `scripts/datasheet-tables.py` reads the tables out of the PDFs into `test/datasheets/`, and `test/datasheet.test.ts`, `test/sam.test.ts`, `test/avr.test.ts`, `test/avr-classic.test.ts`, and `test/ch32.test.ts` compare them. Lattice publishes its pinouts as files, which `scripts/lattice-pinouts.py` reads and `test/lattice.test.ts` compares.

An ESP32 after the first one is a table in the datasheet's own names (`modules/esp32c3.ts`), and `modules/espressif.ts` makes the module of it. `modules/nordic.ts` does the same for Nordic's: on an nRF52 a peripheral's signal goes to any GPIO, and on an nRF54L each peripheral has one port, with its clock on some pins only.

```bash
cd chips && bun install && bun run typecheck && bun run test
```

### STM32

`modules/stm32/` comes from [ST's open pin data](https://github.com/STMicroelectronics/STM32_open_pin_data) (BSD-3-Clause, [license](licenses/STM32_open_pin_data.txt)). A newer version of it may bring new chips:

```bash
node chips/scripts/stm32-table.ts <STM32_open_pin_data>/mcu <its commit>   # writes modules/stm32/
node chips/scripts/kicad-symbols.ts <symlib>/libs                          # every STM32, RP2040, RP2350, ESP32, nRF, SAM, AVR, CH32, iCE40, and ECP5 symbol of KiCad's against the modules
```

A die has one table, and each product line (STM32F030) says what it lacks of that. What the data doesn't say is in `modules/stm32.ts`, from the datasheets listed there: how BOOT0 is read, the pulls after reset, weak pins, and which peripherals share hardware. So are its mistakes: compare a new die's alternate functions with its datasheet, both ways, and put what differs in `CORRECTIONS`. KiCad's symbols come from older versions of the same data, so a difference there is a question for the datasheet, and agreement proves only that the pins and packages were read right.

### Microchip

The tables in `modules/sam/`, `modules/avr/`, and `modules/avr-classic/` come from [Microchip's device packs](https://packs.download.microchip.com/) (Apache-2.0, [license](licenses/Microchip_packs.txt)). Unpack each pack you want to read (a `.atpack` is a zip) into a folder named after it, such as `SAMD21_DFP`, then:

```bash
node chips/scripts/microchip-table.ts <folder with the packs>   # writes modules/sam/
node chips/scripts/avr-table.ts <folder with the packs>         # writes modules/avr/
node chips/scripts/avr-classic-table.ts <folder with the packs> # writes modules/avr-classic/
```

What the packs don't say is in `modules/sam.ts`, from the datasheets listed there: which pins can do I2C, what each pad of a SERCOM can be, and the state after reset. So are the places where pack and datasheet differ (`HAS`, `HAS_NOT`, and `NAMES`).

For the newer AVRs that is `modules/avr.ts`, and the packs' mistakes are in `CORRECTIONS` in `scripts/avr-table.ts`. A pack for a small chip often leaves out which PORTMUX setting a pin is for, so compare a new one with its datasheet before you trust it. What the scripts need to read a pack is in `scripts/atdf.ts`, and what writes the tables, for WCH's chips too, in `scripts/table.ts`.

The packs for the classic AVRs have too little about the functions, so those are from the datasheets' tables (`test/datasheets/`, as `scripts/datasheet-tables.py` reads them), with the mistakes in `CORRECTIONS` in `scripts/avr-classic-table.ts`. The packages and most pinouts are from the packs. Reset, JTAG, the bootloader's pin, and the crystals are in `CHIPS` in `modules/avr-classic.ts`.

### WCH

`modules/ch32/` comes from the [CH32 RISC-V User Group's device data](https://github.com/ch32-riscv-ug/ch32-device-data) (MIT, [license](licenses/ch32-device-data.txt)), which is WCH's datasheets and manuals as tables:

```bash
node chips/scripts/ch32-table.ts <folder with ch32-device-data>   # writes modules/ch32/
```

The data gives a part every peripheral of its pin table, and a small one has fewer: the script takes away what the datasheet's comparison of the parts doesn't give it, and corrects what the data has wrong or leaves out. How a chip starts, the reset pin's option byte, and the crystal's pins are in `modules/ch32.ts`.

### Lattice

`modules/ice40/` comes from [Project IceStorm](https://github.com/YosysHQ/icestorm) (ISC, [license](licenses/icestorm.txt)), and `modules/ecp5/` from [Project Trellis's database](https://github.com/YosysHQ/prjtrellis-db) (CC0-1.0):

```bash
node chips/scripts/fpga-table.ts <icestorm> <its commit> <prjtrellis-db> <its commit>   # writes modules/ice40/ and modules/ecp5/
```

Both know a pad by its place on the die, and the script works out Lattice's name for it. The UltraLite isn't in IceStorm, so its two packages are in the script, from Lattice's pinout file.

An FPGA's own logic goes on any pin, so `modules/fpga.ts` has the kinds for that (SPI, UART, and so on), each on `GPIO`. What only some pins can do is in `modules/ice40.ts` and `modules/ecp5.ts`: clocks, pairs, the flash the chip loads from, the pads a PLL takes the input of, a byte of DDR3, and the SerDes.
