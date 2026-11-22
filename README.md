# KiCadWeb (working name)

A browser-native, real-time collaborative PCB/schematic editor that uses KiCad's own engines
(compiled to WebAssembly) so `.kicad_pcb` / `.kicad_sch` / `.kicad_pro` files stay 100%
compatible.

> "KiCadWeb" is an internal working name only. KiCad's trademark policy does not allow
> "KiCad X" product names; the public name will be "X for KiCad"-style.
> This project is not affiliated with or endorsed by the KiCad project.

## Status

Prototype: two browsers can edit one real board live through the server (M2). See:

- [Feasibility report](docs/feasibility-report.md): architecture and recommendation.
- [Prototype plan](plans/prototype.md): current milestones.
- [Feasibility study plan](plans/kicad-web-feasibility.md): research log.

## Layout

| Path | What |
|---|---|
| `docs/` | Report, research notes, build docs and results, designs (`docs/design/`) |
| `plans/` | Living plans |
| `kicad.lock`, `patches/kicad/` | Pinned upstream KiCad commit and our patch series on it |
| `docker/`, `scripts/` | Pinned build images and the build scripts ([how to build](docs/build/README.md)) |
| `core-harness/` | The headless core program and its Embind API (board I/O, DRC, zone fill, board viewer) |
| `app/` | The web app: board viewer on KiCad's own rendering, core in a Web Worker ([results](docs/build/m1-results.md)); live collaborative editing in `app/src/collab/` ([results](docs/build/m2-results.md)) |
| `server/` | The document server: one session per board on the same wasm core, sequenced ops, presence, server-side DRC jobs ([protocol](docs/design/collab-protocol.md)) |
| `web/` | Platform layer for the WebAssembly core (Find modules, stubs, kiplatform, fonts) |
| `upstream/kicad` | Local clone of KiCad master (git-ignored), where the patch series is edited |

## Licensing

New code in this repository is licensed under the [GNU AGPL-3.0-or-later](LICENSE). KiCad
source (and our patches to KiCad files) stays under KiCad's GPL-3.0-or-later; combining the two
is permitted by section 13 of both licenses. KiCad libraries are CC-BY-SA 4.0.
