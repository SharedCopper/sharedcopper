# KiCadWeb (working name)

A browser-native, real-time collaborative PCB/schematic editor that uses KiCad's own engines
(compiled to WebAssembly) so `.kicad_pcb` / `.kicad_sch` / `.kicad_pro` files stay 100%
compatible.

> "KiCadWeb" is an internal working name only. KiCad's trademark policy does not allow
> "KiCad X" product names; the public name will be "X for KiCad"-style.
> This project is not affiliated with or endorsed by the KiCad project.

## Status

Pre-prototype. See:

- [Feasibility report](docs/feasibility-report.md): architecture and recommendation.
- [Prototype plan](plans/prototype.md): current milestones.
- [Feasibility study plan](plans/kicad-web-feasibility.md): research log.

## Layout

| Path | What |
|---|---|
| `docs/` | Report and research notes |
| `plans/` | Living plans |
| `upstream/kicad` | Local clone of KiCad master (git-ignored; becomes our patched fork) |

## Licensing

New code in this repository is licensed under the [GNU AGPL-3.0-or-later](LICENSE). KiCad
source (and our patches to KiCad files) stays under KiCad's GPL-3.0-or-later; combining the two
is permitted by section 13 of both licenses. KiCad libraries are CC-BY-SA 4.0.
