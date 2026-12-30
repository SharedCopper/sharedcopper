# B10: placement links

Status (2026-12-30): **built and reviewed; its gate on the build host is to come.** From [parity.md](parity.md), "B track": "Design intent beyond decoupling links: more suggesters filled from the schematic, shown on the board ([decoupling-links.md](decoupling-links.md) is the pattern)".

## Goal

A schematic says more about placement than which chip a bypass capacitor belongs to: the crystal goes next to the oscillator pins, its load capacitors next to the crystal, a termination resistor at the driver, a feedback divider at the FB pin, an ESD diode at the connector. Whoever places the board shouldn't have to look each of them up.

## Decisions

- **The same pattern as decoupling links**: a field is the source of truth, a suggester fills it and the person confirms, and both canvases draw a dashed line. One seam (`DECOUPLING_SOURCE`) answers "which part does this one belong to?" for both kinds.
- **A field of its own, `Near`** (`U1` or `U1:7`), for every part that isn't a bypass capacitor. `Decouples` stays what it is: it also says something electrical (the pin must be on the capacitor's supply net), and boards have it already. A part with both fields shows its `Decouples` link.
- **`Near` asks nothing of the nets.** A temperature sensor may go near a part it shares no net with. Only a part or a pin that isn't there is a problem.
- **One name in the interface: placement links.** One switch in **Layers**, one panel on the schematic, one dialog. Decoupling links are amber, the others blue.
- **The suggester reads the netlist, not the drawing**: which pins share a net, and what the symbol calls them (`FB`, `XTAL1`, `BOOT`; output, tri-state). Those names came from the schematic with **Update PCB**. The drawing still decides between candidates for a bypass capacitor.
- **Suggested only when the reason can be said in a few words** ("feedback of U3", "at J1, ahead of U1"). Guesses start unticked. Parts without a clear reason aren't listed.
- **On a project page the schematic is read by itself.** Files are chosen by hand only for a board on its own.

## What is suggested

| Kind | Part | Next to |
| --- | --- | --- |
| Crystal | crystal or resonator (`Y`, `X`) | the part on its two signal nets, directly or through one resistor |
| Load capacitor | capacitor between ground and a crystal's net | the crystal's pin |
| Pin's own part | resistor, capacitor, or inductor on a small net with one IC pin called feedback, compensation, reference, bootstrap, timing, soft start, or current setting | that pin |
| Switching node | inductor on an IC's `SW`, `LX`, or `PH` pin | that pin |
| Gate resistor | resistor on a transistor's gate | the gate |
| Protection | diode or suppressor between ground and a connector's net | the connector's pin |
| Series termination | resistor up to 120 Ω between one output and the rest of the net | the output |

## Steps

- [x] The core: the second field, its links on both canvases, the parts and pins for the suggester
- [x] The suggester (`app/src/collab/near.ts`) and its unit tests
- [x] The dialog, the Inspector, the schematic's panel and pick tool
- [x] Browser tests on both canvases
- [x] The guide, copy review
- [ ] The gate: `decoupling`, `sch-decoupling`, `sch-decoupling-smoke`, `viewstate`, `project-sync`

## Not to do

- No rule check for distance: how near is near depends on the board. The line shows it.
