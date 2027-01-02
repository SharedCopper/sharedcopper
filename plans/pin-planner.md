# Pin planner

Goal: pick what each pin of a chip does, for any chip, see conflicts and why, and let the router move what may move. What STM32CubeMX does for pins, for all chips.

Status (2027-01-02): all six steps are done.

## What Cameron asked for (2026-12-28)

- "I want to end up with something similar in functionality to STM32 CubeMX but that works for all chips. Some chips can map to any pin... some only every other... all the options. maybe each chip in the part library has it's own little code that helps codify this"
- "I want to keep compatibility with native KiCAD too. so ideally extra feautures/fields we have are backwards compatible or clearly marked extensions to the format"
- On permission to swap: "We might be able to set up the schematic ahead of time so that pre-tags the things that are swappable". A tag in the schematic is the yes: tagged pins move without asking, untagged ones never do, and at most are suggested in a list to accept.
- On step 3 (2027-01-01): "Yes. Well, we should also just publish a pin map file for a target PCB."
- "don't forget startup pins (that need to be in a certain state for startup but can change later, and maybe different levels. because for instance boot0 just can't be held low at startup, but some chips allow reconfiguring reset (permanently)"

## Decisions

- Step 6 now (Cameron, 2027-01-02: "step 6, dop it").
- Other people's modules run in the plugins' box in the browser, not in QuickJS on the server as first recommended here. The box (M18) didn't exist when that was written. It has no network, no page, and no origin, it is tested in three browsers, and the server never runs anyone's code.
- A project's modules are files in `chips/` of its repository, like its plugins in `plugins/`: everybody in the project plans with the same ones, and copies, pushes, and mirrors have them.
- A project's module goes before ours for the same part, and the panel says so before it is added. The pin map names the file it used.
- The pin map of every named version uses the modules as they are now, because a correction to a module is a correction for all of them. It gives nothing (409, with the reason) while a module in `chips/` can't be read: a header with a chip missing would compile.
- Another round of chips: SAM and AVR first, then CH32V, then the iCE40 and ECP5 FPGAs (Cameron, 2027-01-01: "Yes" to that list and order). A commit for each family.
- More chips, and functions of one's own on every chip (Cameron, 2027-01-01: "Add more chips for now. But we should allow custom functions too"). Read as: signals with names of their own on any pin, for what the planner has no kind for. Chips in this round: nRF52 and nRF54L, and the ESP32-S2, C5, H2, and P4.
- Step 4 now, the pin map on the mirrors' renders branch too, and step 6 left until someone wants it (Cameron, 2027-01-01: "yes" to the three recommendations).
- The format is right: go on to the panel (Cameron, 2026-12-28).
- A chosen function goes in the pin's own `alternate` where KiCad's symbol lists it, and otherwise in a symbol field, `SharedCopper Pins`. That field also has the uses and which signals may move; what isn't marked there stays. `Swap` stays as it is, for parts without a module (Cameron, 2026-12-28). Not chosen: adding the functions to the schematic's copy of the symbol, because KiCad then says it differs from its library, and Update Symbols from Library takes them out again.

## Steps

- [x] 1. The module format, proven on an STM32G4 (a table), an RP2040 (a regular rule), and an ESP32 (nearly any pin), each checked against the maker's datasheet
- [x] Cameron sees the format with these three before the panel (yes, 2026-12-28), and pins with a state at startup (asked for then)
- [x] 2. The panel: functions per pin or per peripheral, conflicts and why, locks
  - [x] The field `SharedCopper Pins` (`chips/field.ts`), and a plan from the sheet's pins to what Apply changes (`chips/plan.ts`), tested
  - [x] The core's half (`core-harness/src/sch_pins.*`): compiles on the build host (2026-12-30)
  - [x] The panel (`app/src/schematic/pin-planner-panel.ts`), its button, Plan Pins… in the properties, guide section: all 11 steps of `app/test/pin-planner.mjs` pass on a local run with the real core (2026-12-30)
  - [x] `scripts/pin-planner-test.sh` passes on the build host (core build first: `build-kicad-wasm.sh build kicad-web-core`), with KiCad 10.0.8's round trip, and so do `pin-swap` (it shares `sch_swap.cpp`), `sch-decoupling`, and the image's web stage (2026-12-30)
  - [x] Copy review by Gemini; layout checked in screenshots against a stand-in core
  - [x] Looked at the screenshots with the real core, at the dock's real width (236 px) and on a phone, and fixed what they showed
  - [x] Rebased onto `master` at `b8307430`; the branch to merge is `pin-planner-land` (`origin/pin-planner` holds the first two commits as they were before the rebase)
  - [x] Landed on `master` at `5a86b073` by the roadmap thread (2026-12-31), as Cameron agreed on 2026-12-30
- [x] 3. Back from a routed board (the choice in the schematic came with the panel): a moved pin's new function, marked as a firmware change
  - [x] A chip's plan follows the router's swaps, in the same undoable edit (`app/src/collab/swapped-plans.ts`)
  - [x] A pin map for each version of a board, as JSON and as a C header (`chips/pinmap.ts`, `server/src/pin-map.ts`)
  - [x] What changed for the firmware since the newest named version, in the panel
  - [x] Guide and README
  - [x] Copy review by Gemini (it also found that an unconnected pin in `problems` showed KiCad's `unconnected-(…)` name)
  - [x] `scripts/pin-planner-test.sh` (new: P12 and P13, with a stand-in router) and `scripts/pin-swap-test.sh` on the build host, with KiCad 10.0.8's round trip. P13's check wanted `41↔42` where the app says `42↔41`; with that put right, it holds on the run's recorded results
- [x] 4. The router gets the uses (`pins` in its constraints) from the design
  - [x] `forRouter()` (`chips/plan.ts`): signals marked May Move with every pin that can do the job, what stays taken up, and a `Swap` field on a planned chip limited to what the chip can do
  - [x] The core keeps free pads in the offer and leaves their `unconnected-(…)` nets out of the DSN (`autoroute_swap`, `project_swap`)
  - [x] The page sends them with the run (`app/src/collab/swapped-plans.ts`), the server writes `pins` (`server/src/router/sharedcopper.ts`), and the plan follows what moved
  - [x] Guide, README, and copy review by Gemini
  - [x] On the build host: `scripts/pin-planner-test.sh` (16 of 16, with a stand-in router and with `1442f0e`, and KiCad 10.0.8's round trip), `scripts/pin-swap-test.sh` with both, and `server/test/router-test.ts`
- [x] The pin map on the `sharedcopper/renders` branch of a project's mirror (`server/src/git-source.ts`, `RENDER_VERSION` 5; the 3D views and models are kept where their inputs are the same)
- [x] 5. More chips (Cameron, 2026-12-31: "keep going")
  - [x] Every STM32 from ST's data but those in `SKIP` and `UNCHECKED` (`chips/scripts/stm32-table.ts`): 80 dies, 238 product lines, the F1's remaps too
  - [x] Compared with the datasheets and with KiCad's symbols (see Findings), and `app/test/pin-planner.mjs` with an eight-pin STM32G030 beside the others: 12 of 12 on a local run with the core of `4c3b2f2e`'s image
  - [x] RP2350 (A, B, and the RP2354), ESP32-S3, C3, and C6, bare and as modules (Cameron, 2027-01-01: "do it"). Each compared with its datasheet, both ways, and with KiCad's symbols
  - Checked locally (the build host was booked): chip tests, app typecheck and unit tests, and the browser test (13 of 13 with an ESP32-S3R8V added). The core did not change, so the KiCad 10.0.8 round trip of the STM32 step still stands
  - [x] ESP32-S2, C5, H2, and P4, and nRF52840, nRF52832, nRF52810, and nRF54L05/L10/L15 (2027-01-01): each compared with its datasheet, both ways, and with KiCad's symbols
  - [x] SAM D, E5x, C, and L (2027-01-01): 18 tables, 55 lines, from Microchip's device packs
  - [x] The newer AVRs (2027-01-01): megaAVR 0, tinyAVR 0 to 2, and AVR DA, DB, DD, DU, EA, and EB; 12 tables, 43 lines, from Microchip's device packs
  - [x] The classic AVRs (2027-01-01: ATmega328P, ATmega32U4, ATmega2560, ATtiny85, and so on): 28 tables, 34 lines, functions from the datasheets and packages from the packs
  - [x] CH32V, CH32X0, and CH32L (2027-01-01): 10 tables, 48 lines, from the CH32 RISC-V User Group's device data
  - [x] iCE40 and ECP5 (2027-01-01): 9 tables, 29 lines, from Project IceStorm and Project Trellis
- [x] Functions of one's own: the kind `Custom` (`CUSTOM` in `chips/format.ts`)
  - [x] On every chip, in the field, the solver, the router's list, and the pin map, with tests
  - [x] In the panel, by use and pin by pin (P14 of `app/test/pin-planner.mjs`)
  - [x] Copy review by Gemini
  - Checked locally (the build host was booked): chip tests, app typecheck and unit tests, and the browser test (all 17 checks, with the core of `b4bef5d1`'s image). The core did not change, so the KiCad 10.0.8 round trip of step 4 still stands
- [x] 6. Modules from other people, sandboxed (Cameron, 2027-01-02: "step 6, dop it")
  - [x] The check of a module's data (`chips/check.ts`), wherever it is read: in the app, on the server, and for the mirror's renders
  - [x] The code runs once in the plugins' box (`app/src/chip-modules.ts`), and the project keeps the data as `chips/<name>.json`
  - [x] **Chip Modules** in the panel: add (it says what was read and for which chips, and asks), what is wrong with one, and remove
  - [x] The router's list, the plans that follow its swaps, the pin map, and the mirror's renders (`RENDER_VERSION` 6) use the project's modules
  - [x] Tests: `chips/test/check.test.ts`, P16 of `app/test/pin-planner.mjs`, X8 of `app/test/plugins.mjs` (Chromium, Firefox, and WebKit), and `server/test/git-overlay-test.ts`
  - [x] Copy review by Gemini, which also found that adding a chip could leave two modules for it, or write over another file

## The design

`chips/README.md` explains the format and `chips/format.ts` every field. In short:

- A module gives plain data and knows no design: packages with pins and pads, each pad's functions, the kinds of thing a design can ask for (SPI, UART, PWM, ...) in the same words for every chip, and what can be shared.
- `options.ts` turns what a design needs into choices for each signal: pins, function, what it takes up. `solve.ts`, the panel, and the router see only that list. `routerUses()` writes it as the router's `pins` constraint.
- The solver keeps what is where it is, stays off pins to avoid, and otherwise names the smallest set of signals that clash.

The panel, in short:

- A signal that is on the sheet stays on its pin unless it is marked May Move. A new one gets a free pin at once, a pin chosen by hand is fixed, and choosing a pin with a net makes the signal that net.
- A new use looks for its nets by name (`FLASH_SCK` for the SCK of `flash`), and all of its signals are found on one peripheral or none are.
- Apply is one edit: nets change pins by the pins trading places on the symbol (as the router's swaps do, `SchFollowSwaps`), so no wire or label changes; then KiCad's alternates and the field.
- Someone else's edit while a plan is being made keeps the plan and takes the sheet's new places. If the plan on the sheet changed, the panel says so.
- A chip on a sheet that is used more than once is refused, as for the router's swaps. A net can't move between units of a symbol, because it trades places with what is on the other pin. So a signal with a net is only offered pins of its own unit (the core says which unit each pin is on), and the router gets only those. A unit that isn't on the schematic has no pins to plan on.

A custom use, in short:

- Its signals have any names (no spaces, because the field separates by them), and nothing ties them to one peripheral. Each is a GPIO, or needs one function, which then is kept wherever the signal goes: a move only offers pins that have it.
- A function other than GPIO takes up its peripheral as in any other use, so a clash with an SPI or a timer shows.
- Nets that start with the use's name become its signals as long as it has none of its own.
- There is no list of allowed pins on a signal: `Swap` already limits which pins may trade.

The pin map, in short:

- `GET /api/projects/<id>/pin-map.h` and `/pin-map.json` give the design as it is now, `?version=<name>` a named version of the board, and `?version=latest` the newest named one. Access is the project's own: nothing for a public project, an API token otherwise.
- It is worked out from that version's schematic and board each time, so there is no file that can go stale, and nothing of ours is written into the KiCad project. A named version's map does change when a chip module is corrected, as it should.
- A named version takes the schematic as it was when the version was named, not at the board's last edit: planning pins changes only the schematic.
- Where the board's pads and the schematic's nets disagree, the JSON lists it under `problems` and the header has a `#warning`, because then the firmware would be for a board that doesn't exist.
- Names in the header start with the chip's reference (`U1_FLASH_SCK_PIN`), so two chips in one project can't clash.
- On a mirror's renders branch the map names the schematic's and board's version numbers and no time, because the same design must give the same files there.
- "Since Rev A" in the panel compares that version's map with the plan being made, not only with what is applied.

Changes from the first proposal, and why:

- **A module runs once per chip, not once per design.** The first idea was code that gets the functions a design uses and lists options. All the rules of these three chips fit in data that doesn't depend on the design, so the result can be kept and only a new or changed module ever needs the sandbox.
- **No `check` function.** Every rule met so far fits in `takes`: interrupt lines, I2S and SPI as one block, timer frequencies, ADC2 with Wi-Fi, state machines, and on paper STM32F1 remaps, AVR PORTMUX, SAMD pad sets, and FPGA banks. A `check` would also refuse plans only after the router has made them. What `takes` can't say is a limit on a sum (current per port). Add a declared limit when a chip needs one.
- **Pins to avoid** are new: strapping pins, the boot console, debug pins, weak outputs. Allowed, never chosen while anything else fits, with the reason shown. The router is not offered them unless the design is already there.
- **Startup states** (`startup`, `config`): what a pad does by itself from reset until the firmware runs, what each level read at reset does, the level it needs, and the option byte or fuse that turns that off. A design says what the board holds a signal at, and what the board needs. A pin that would stop the chip from starting is not offered, and the reason is shown. A lasting setting is never assumed: the design has to turn it on, since it has to be written into every chip, and a fuse can't be undone.

## Findings

- **Modules that somebody else wrote** (2027-01-02): a module may be hostile without running anything. Patterns such as `##1` took the regular expressions for ever (refused), a part pattern with many `*` too (`literal` is by hand now), `__proto__` and `constructor` as names were found where nobody had said them (refused, and looked up with `Object.hasOwn`), and a module at all the limits kept the solver busy for 85 s. The solver now stops after looking at 5 million options (`MOST_LOOKS`); ours need at most 184,033. Our 462 chips all pass the check; the largest is the ESP32-P4's, 984 KB as a file, under the limit of 1 MB.
- **A name of ours broke the field** (2027-01-02, found by that check): the iCE40's feature "PLL, both outputs" has a comma, where the field `SharedCopper Pins` splits, so a plan with it couldn't be read back. It is "PLL with both outputs" now.
- **CH32V, CH32X0, and CH32L** (2027-01-01): from the CH32 RISC-V User Group's `ch32-device-data` (MIT, commit `f6a7a8fc6e`), compared with WCH's 13 datasheets both ways (functions with their remap position or alternate function, and the pins of 80 parts), and with KiCad's 14 symbols (417 pins, no difference; of 2,084 functions 58 differ, and there KiCad has misspellings such as `USART2_CX`, two signals in one name, or a joined pin's functions under one pad). `PA8` was missing from the pin it shares with `PC9` on the CH32V305F and G, which KiCad's symbol showed and a note in the datasheet confirms. The data gives small parts every peripheral of their family, so the script takes away what the datasheets' comparison tables don't have. Ethernet or high-speed USB moves other peripherals' pins (the SD card's on a CH32V307), which the format now has a word for: `with`, a position that is to avoid unless another use brings what it depends on. WCH's table lines are thin filled shapes, which PyMuPDF skips unless they are given to it as lines. Left out: CH32H, CH32M, CH32F, CH32X3, and CH5xx.
- **iCE40 and ECP5** (2027-01-01): from Project IceStorm (ISC, commit `3e2956fe3b`) and Project Trellis's database (CC0-1.0, commit `68acbbb9db`), compared with Lattice's 25 pinout files both ways: pins, banks, pairs, clock inputs, and DQS groups, of every package. The one difference is the LP4K in the CM225, where Lattice's file lists 11 I/Os more than IceStorm and the data sheet have. IceStorm counts the clock networks and Lattice the buffers, so the script translates (the comparison showed it: no number was the same). Of KiCad's 22 symbols (4,718 pins) one differs: the ICE5LP1K-SG48 has `RGB0` and `RGB2` the other way round from Lattice's file and IceStorm. New in the format: a pad's `bank`, with one voltage for all of it (a use's setting), a function's default `voltage`, and a package's joined `banks`. A design with 40 signals on 200 pins takes about 40 ms, four bytes of DDR3 with an LCD on an 85F in 756 pins 310 ms, and one that can't fit under 400 ms. Left out: the iCE40LM (Lattice's older parts), the choice of a second configuration by pins (cold boot), the UltraLite's PLL pad (not in its documents), and high-current notes. An FPGA's symbol has a unit for each bank, which no chip in the tests had before: the browser test with an iCE40UP5K showed that the planner failed when a unit wasn't placed. Idea, not asked for: give an FPGA's pin map as a constraints file (`.pcf` and `.lpf`) instead of a C header.
- **The newer AVRs** (2027-01-01): from Microchip's packs, compared with 24 datasheets both ways (functions with and without PORTMUX, and the pins of every package), and with KiCad's 116 symbols (2,877 pins, no difference). The packs' mistakes are in `CORRECTIONS` in `chips/scripts/avr-table.ts` (the megaAVR 0's TWI0, the AVR EA's SPI0 ALT6, a 32 kHz crystal on the tinyAVR 0), and the datasheets' in `chips/test/avr.test.ts`. The eight-pin tinyAVRs route some signals differently from the rest of their series, so they have tables of their own. UPDI and reset are fuses, so a UPDI pin is offered only once the design says it is off. Left out: AVR LA and SD.
- **The classic AVRs** (2027-01-01): Microchip's packs leave out many of their functions, so those are read from 28 datasheets' tables of alternate functions, and the packs served as a check. Where the two differ, the datasheet's figure or registers decided (`CORRECTIONS` in `chips/scripts/avr-classic-table.ts`, and again by name in `chips/test/avr-classic.test.ts`). KiCad's 423 symbols for them agree on every pin, which also showed misprints in the pack's ATmega2560 ball grid. Left out: XMEGA, ATmega324PB, ATmega162/165/325/645/3250/3290/6450/6490/8515/8535/406, ATmega32C1/64C1, ATtiny11/12/15/26/28/43U, AT90PWM, and the automotive, radio, and high-voltage ones.
- **SAM D, E5x, C, and L** (2027-01-01): from Microchip's packs, compared with the ten datasheets both ways (functions, pins, and the D5x's sets of pins), and with KiCad's 114 symbols (4,199 pins, no difference). The packs are wrong in a few places (`HAS`, `HAS_NOT`, and `NAMES` in `modules/sam.ts`): a touch controller on the D09, external wake pins on the C20 and C21, and no `ADC_VREFA` on PA03. So are the datasheets (named in `test/sam.test.ts`): the C20's tables are copies of the C21's, with an ADC and DAC it lacks. Left out: the SAM E70, S70, and V7x, G, 4, and 3 series, and the PIC32C.
- **ESP32-S2, C5, H2, and P4** (2027-01-01): agree with the datasheets, both ways, but for what the tests name. The P4's datasheet is a preliminary one (v0.7), so check its module again when the final one is out. An input-only pad (the S2's GPIO46) is offered only for signals that are inputs.
- **Nordic** (2027-01-01): agree with the datasheets and KiCad's symbols. Left out: nRF52805, 52811, 52820, 52833, nRF5340, and the nRF91 (Nordic's site refuses scripted downloads of their datasheets), the nRF52832's WLCSP, radio modules such as the MDBT50Q and E73, analog comparators, and the nRF54L's tamper shield and antenna switching.

- **KiCad's DSN gives every unconnected pad a net of its own** (2027-01-01): `unconnected-(U1-PA4-Pad14)`. The router takes a pin with a net in no use as not free, so no signal could have moved to a free pin. The export leaves those nets out for the pins that are on offer.
- A planned signal in a `Swap` group never went to a pin to avoid that the group names (PB4, JTAG's reset), so LED and BUTTON in the browser test could not trade. Who lists a pin there has chosen it, so now it is offered.
- The router (`1442f0e`) needed no change for step 4: it already took `pins`.
- **A routed swap left the plan behind** (2027-01-01): the core moved the nets on the schematic, but the symbol's field and KiCad's alternates still named the old pins. Now the plan follows with them.
- A swap that the plan can't follow (the new pin lacks the function) stands, and the user is told. Since step 4 the router is not offered one on a planned chip.
- **RP2350, ESP32-S3, C3, and C6** (2027-01-01): every pin, wired function, matrix signal, pull, and glitch agrees with the datasheets, both ways, but for what the modules name as left out. KiCad's 18 symbols for the RP2 and ESP32 chips we know (596 pins) show no difference.
- **JTAG on an ESP32 could never be planned**: its signals were called `MTCK`, `MTMS`, and so on, so each was an instance of its own, and all signals of a use must be on one. They are `JTAG_MTCK` now. An STM32F373 offered a Motor PWM with low sides that no timer of its has. A test now places every kind on some package, and a sweep did so for all 238 STM32 lines.
- **A row of pins took up only what its first pin takes.** On an RP2350B a PIO block reaches GPIO0 to 31 or 16 to 47, so a row has to agree with itself: `options.ts` now joins what all its pins take.
- What the memory in a package changes is on the package (`taken`, `avoid`, `config`): an ESP32-S3 with R8 loses GPIO33 to 37, one with R8V or R16V has GPIO47 and 48 at 1.8 V and its flash supply set by fuses, so GPIO45 no longer matters. A module's name without its memory (KiCad's `ESP32-S3-WROOM-1`) has the PSRAM's pins as ones to avoid.
- Some ESP32-S3 and C3 pads move for 5 ns to 60 µs as the chip gets power (`glitch`). It counts only for a signal that must be at the other level.
- Not in a table we could read, so taken from the datasheet by eye: which pins an ESP32-C3FH4X and FH4AZ leave unconnected, and what each ESP32-S3 variant's memory takes.
- **All STM32s against their datasheets** (2027-01-01): all 80 dies, both ways. Of 32,808 alternate functions, 31,688 agree by name and number; the rest are other spellings, or on pads that weren't read (below). What ST's data had wrong is in `CORRECTIONS` (`chips/modules/stm32.ts`): break inputs with the comparator's number (L4+, WB, and WL), an F100's CEC that moves with a remap, three numbers missing on the F04x, two functions on the U535, and ULPI pins on an F723 that has none. ST also gives numbers to analog inputs that take none (F0, L1).
- Not read from the datasheets, so only as good as ST's data: ports C to F of the STM32F05x, F03x, F07x, and F09x in part, half of the H7R/S's pads, and everything but alternate functions (ADC inputs, wake-up pins) on all but the G431.
- Left out on purpose: `LPGPIO` (U5, U3) and the 10BASE-T1S pins (DIE47C), which ST's data doesn't list.
- **KiCad's 2189 symbols of these chips**: 158,686 pins, no difference. Of a million functions, 154 differ: ST's older spelling (`ETH_TXD0`, `JTRST`, `RCC_MCO2`), which `plan.ts` now reads and writes, and a few where the datasheets side with ST's newer data (FDCAN on the U5F, which ST took out of the datasheet later; PVD_IN on the G47x and G49x).
- A pin that joins several pads (STM32G030J6, PA9 in PA11's place) has KiCad alternates like `USART1_TX (PA9)`.
- PA15, PB3, and PB4 of an F1 do nothing else until the firmware turns JTAG off: the planner says so beside the function.
- A table is 2 to 41 KB in the app, and only those of chips on the sheet are fetched.
- The motor example (USB and CAN on an STM32G431 with 48 pins) had CAN RX on PB8, BOOT0. A transceiver holds RX high, so the chip would have started its loader. The planner now says so, and the design fits only with the option bit `nSWBOOT0` = 0. The datasheet calls that bit `nBOOT_SEL`; ST's headers have `nSWBOOT0`.
- Datasheet against ST's STM32_open_pin_data (`45c0459`), all 86 pads and 9 packages of the STM32G431: one real difference. ST's data has `PVD_IN` on PA10; DS12589 Rev 6 and KiCad have it on PB7. The module corrects it. So ST's data makes the tables, and the datasheet check stays for each die.
- Misprints in the datasheets, named in the test: DS12589's WLCSP49 ball "A43" for PB5 (A4), and the ESP32's matrix signal 92 "rmt_sig_out6" with no 93 (ESP-IDF's `gpio_sig_map.h`: 92 out5, 93 out6).
- ST lists a function per package and drops it where the rest of the peripheral isn't brought out (UART4 on the LQFP48). One table for the die is enough: the solver can't use half a UART anyway.
- All alternates of KiCad 10's 27 STM32G431 symbols are in the module but the ADC and DAC triggers (`ADC1_EXTI11`), which choose no function. Pin numbers agree for all three chips. (KiCad has a symbol for the ESP32-WROOM-32E but none for the bare chip.)
- **KiCad drops a pin's `alternate` without a word if the symbol doesn't list that function** (`kicad-cli` 10.0.9, `sch upgrade --force`). With the function added to the symbol's copy in the schematic, it stays. KiCad's RP2040 and ESP32 symbols list none.
- Sizes: the modules as JSON are 28, 17, and 202 KB (5, 1.5, and 5 KB gzipped). A design with 14 to 29 signals is planned in 6 to 26 ms, and its list for the router is 25 to 49 KB.
- **A pin's own `Connection()` is empty now**: KiCad keeps nets in `SCHEMATIC::Connectivity()` (`eeschema/connectivity/`), so a pin's net is `sch.Connectivity().Connection( pin->m_Uuid, path.PathRef() )`. `sch_pins.cpp` read the old one and saw no nets; `sch_decoupling.cpp` did too (its links said no net), fixed in its own commit.

## Open questions

None.

## With other threads

- The `Swap` field, the router's constraints, and carrying swaps back belong to the thread "SharedCopper Router as a second autorouter" (`plans/autoroute.md`, "Pin swaps"). Build on `swap_tags`, `sch_swap`, `autoroute_swap`, and `project_swap`.
- "SharedCopper: build out the rest of the roadmap" works in the same editors (`plans/roadmap-push.md`). Look before changing shared files. Step 1 touches none: it is all in `chips/`.
- Conflicts with the roadmap thread's branch (2026-12-30): both sides only add lines. In `drawing-bar.ts` its list of tools has no keys any more, so the entry becomes `["pinPlanner", "Pin Planner"]`; in `help.ts` keep its new `decoupling` target; in `tsconfig.json` keep both `paths` and `allowImportingTsExtensions`.
- Changes the router needs: none.

## Things not to do

- No token of our own in a KiCad file: KiCad refuses the whole file. Extras go in fields or embedded files whose names start with `SharedCopper`.
- No code from CubeMX or other pin planners. No KiCad symbol data in the modules (CC-BY-SA): compare only.
- No deploy, release, server change, or paid compute without Cameron's yes for that exact thing. No changes to the router from here.
