# SharedCopper

**SharedCopper** is a standalone, browser-based PCB and schematic editor with real-time collaboration, deployed as a
single container. It runs KiCad's C++ engines compiled to WebAssembly, so `.kicad_pcb`, `.kicad_sch`, and `.kicad_pro`
files stay 100% compatible, with no desktop install.

> SharedCopper is not affiliated with or endorsed by the KiCad project. "KiCad" is a trademark of its owner and is used
> here only to identify the file formats, the upstream source code, and the libraries.

## Features and status

SharedCopper is a working prototype: multiple browsers can edit a real board or schematic live through the server,
deployed as one container ([running it](docs/deploy.md)). See the [user guide](docs/guide/index.md) (also served at `/docs`
in the app), or press `?` in either editor for keyboard shortcuts.

### Collaboration and accounts

- **Accounts and organizations** ([plan](plans/accounts-phase2.md),
  [running it](docs/deploy.md#organizations-and-uploads)): Sign in with a passkey, GitHub, Google, or any OIDC provider
  configured on the server; there are no passwords. Sign-up is invite-only by default (the first account on a new
  server is its admin, created with the setup code the server logs). Every repo belongs to an organization (each user
  has a personal one) at `/<org>/<repo>`, with owners, editors, and viewers. A repo is public (readable signed out)
  only when the server, its org, and the repo all allow it. Git and scripts use API tokens (`/settings`).
- **Live sessions** (M2): Upload a board or project into a repo, edit it together with your organization, download it
  as a KiCad 10.0 file, and delete it from the board list or the editor's `⋯` menu (recoverable from the server's
  trash).
- **Per-user view state** (M6): Each user's view of a board (layers, display options, active layer, selection filter,
  viewport, and panels) is remembered for them alone.

### Board editing

- **Rendering** (M3, [results](docs/build/m3-results.md)): Boards render with KiCad's own GPU canvas on WebGPU by
  default, falling back to KiCad's software canvas (Cairo) where the browser has no WebGPU. A toolbar setting switches
  between them.
- **Selection** (M5, [results](docs/build/m5-results.md)): KiCad's own selection tool runs in the browser's core, so
  click, box, and drag selection, modifiers, the clarification menu, and the selection filter behave as in pcbnew.
- **Routing, zones, and footprints** (M4, in progress, [results](docs/build/m4-results.md)): Route with KiCad's
  push-and-shove router and draw zones with KiCad's filler (fills are shared as data); everyone sees routes and
  outlines as they are drawn. Place footprints from the project's own libraries, yours, and KiCad's official
  libraries (pinned release, fetched one library at a time).
- **Placement** (M6, [results](docs/build/m6-results.md)): pcbnew's Align/Distribute, Move Exactly, Position Relative
  To, and Create Array run KiCad's own code, with polar entry, the local origin, and polar coordinates in the status
  bar.
- **Drawing** (M11): pcbnew's drawing tools for lines, arcs (in all five arc modes), rectangles, circles, polygons,
  Bézier curves, ellipses, elliptical arcs, text, text boxes, and tables, with pcbnew's snapping, shortcuts, and Text,
  Text Box, and Table Properties dialogs. Selecting a shape or text box shows pcbnew's edit handles to reshape it, and
  each drawn item, dialog change, or handle drag is one undo step.
- **Properties and pads** (M11): KiCad's Properties panel edits one or more selected board items, including adding,
  renaming, and removing footprint fields and custom properties, each applied across the selection as one undo step.
  Edit Text and Graphics Properties updates text, fields, graphics, and dimensions across the board as one undo step.
  Pad Properties implements KiCad's Pad Properties dialog (padstacks, shapes, holes, layers, clearances, and
  teardrops), plus copying, pasting, and pushing properties to other pads.
- **Board Setup** (M11): KiCad's Board Editor Layers, Physical Stackup, Board Finish, Drill Chart, Defaults,
  Formatting, Text Variables, Constraints, Solder Mask/Paste, Net Classes, Pre-defined Sizes, Microvia Stacks, Zones,
  Teardrops, Length-tuning Patterns, Tuning Profiles, Component Classes, Custom Rules, Violation Severity, and Embedded
  Files pages. Edits save in KiCad's format (`.kicad_pro`, `.kicad_pcb`, and `.kicad_dru`) and keep net classes and
  text variables in sync with Schematic Setup.
- **Change Footprints**: Runs KiCad's own exchange code in the core via a Change Footprint dialog on the page, a
  request API, and a Node CLI (`scripts/exchange/`) that applies a list of changes to a live board as a collaborator.
- **Placement links** ([plan](plans/b10-placement-links.md)): Show which pin a part belongs next to: a bypass capacitor at
  its supply pin, a crystal at the oscillator, or a feedback divider at the regulator. Suggestions come from the schematic.
- **Autoroute** ([usage](docs/deploy.md#autoroute)): Runs SharedCopper Router (when configured) or Freerouting on
  the server through KiCad's Specctra export and session import. Everyone sees the progress, routes land as one
  undoable change, and a Node CLI routes a board file without a browser.

### Schematic editing

- **Schematic engine** (M7, [results](docs/build/m7-results.md)): The WebAssembly core runs KiCad's eeschema code to
  load and save `.kicad_sch` files, compute connectivity, run ERC, and export netlists, with identical results in
  WebAssembly and native builds and byte-identical saves and ERC reports against `kicad-cli` (netlists differ only
  where KiCad's unit and pin ordering were made deterministic).
- **Viewer and projects** (M8, [results](docs/build/m8-results.md)): Upload a KiCad project (folder or `.zip`) to view
  its schematic alongside the live board, drawn by KiCad's eeschema renderer on the same WebGPU or Cairo canvas. Browse
  the sheet hierarchy, and click a symbol, pin, or wire to inspect it and highlight its net.
- **Collaborative editing** (M9, [results](docs/build/m9-results.md), [parity plan](plans/parity.md)): A project's
  schematic is a live shared document that everyone with the project link edits together using KiCad's eeschema tools
  in the browser:
  - Select with a click, a box, or a long press (with KiCad's clarification menu and selection filter); move, drag with
    connected wires, rotate, mirror, and delete.
  - Draw wires, buses, and lines, and place labels, net class directives, junctions, no-connect flags, bus entries, and
    text using eeschema's hotkeys (junctions are added and wires break or merge automatically).
  - Place and auto-annotate symbols and power symbols from the project's, your own, and KiCad's official libraries with a
    symbol chooser (search, preview, every unit of a multi-unit part, and De Morgan bodies).
  - Edit item properties and symbol fields in the Properties panel; cut, copy, paste, and duplicate in KiCad's
    clipboard format (between sheets, projects, and KiCad itself).
  - Annotate with the Annotate dialog's options; add hierarchical sheets with a new or existing sheet file and sync
    sheet pins with hierarchical labels; rename and renumber sub-sheets from the schematic (M10).
  - Run KiCad's ERC in the browser or on the server, with markers on the sheets and exclusions shared with everyone
    (saved in the project, as in KiCad).
  - Undo and redo your own edits, and see everyone else's cursors, selections, and moves as they happen. Downloads
    include the live schematic files in KiCad 10.0 format by default.
- **Fields, BOM, symbols, variants, setup, and exports** (M10, [results](docs/build/m10-results.md)):
  - **Symbol Fields Table and BOM**: Edit any field across individual symbols or grouped rows, add or remove fields,
    toggle DNP or Exclude from BOM, and apply all changes as a single edit. Export a BOM with KiCad's View presets and
    Format presets (or save your own presets to the project for everyone), matching `kicad-cli sch export bom` output.
  - **Symbol edits and variants**: Update Symbols from Library and Change Symbols work like KiCad's, each applied as a
    single edit with KiCad's report. Swap selected symbols, pins, and pin or unit labels; set pins to an alternate
    function; and toggle Do not Populate (DNP) and exclude flags. Design variants belong to the project, and each
    person chooses which variant to view and edit.
  - **Schematic Setup**: Edit schematic and project settings (Formatting, Annotation, Field Name Templates, Violation
    Severity, Compare Symbol with Library, Pin Conflicts Map, Net Classes, Bus Alias Definitions, Net Chains, Text
    Variables, and Embedded Files). Applying a page makes a single edit, concurrent edits to different settings on the
    same page merge, and net classes and text variables apply to the board too.
  - **Search, nets, plots, and netlists**: Find and Replace matches KiCad's search options (Replace and Replace All
    each apply as one undo step). The Net Navigator lists every net with its pins, labels, and sheet pins by sheet. The
    server exports schematic plots (PDF, SVG, DXF, Postscript, and PNG) and netlists in all KiCad formats using KiCad's
    exporters and `kicad-cli`'s options.
- **Pin Planner** ([plan](plans/pin-planner.md)): Assign the pins of a microcontroller or an FPGA by use (SPI, motor
  PWM, or your own named signals) or pin by pin, see which choices conflict and why, and apply the plan to the schematic
  as one edit. It knows most STM32 chips; the ESP32 family; the RP2040 and RP2350; Nordic's nRF52840, nRF52832,
  nRF52810, and nRF54L series; Microchip's SAM D, E5x, C, and L, and most of its AVRs; WCH's CH32V, CH32X0, and CH32L;
  and Lattice's iCE40 and ECP5 FPGAs. For any other chip, add a [chip module](chips/README.md#modules-for-one-project) to the
  project: its JavaScript runs once, in a sandbox, and the project keeps only the checked data. Mark signals that may move, and SharedCopper Router moves them to other pins that
  can do the same job where that makes the board easier to route. Get a pin map (a C header or JSON) for each named
  version of a board, or from the project's Git mirror, and see what to change in the firmware when pins move.

### Schematic and board sync

- **Cross-probing** (M8): Select a symbol on the schematic to select its footprint on the board, or highlight a net on
  either side to highlight it on both.
- **Forward and back annotation** (M10, [results](docs/build/m10-results.md)): Update PCB from Schematic (F8) and
  Update Schematic from PCB run KiCad's own update code with KiCad's dialog options, preview changes in KiCad's report,
  and apply each update as a single edit that everyone sees and can undo in one step. Board history records which
  schematic revision each PCB update came from.
- **Assign Footprints** (M10): Works like KiCad's CvPcb: filter official and project footprint libraries by symbol
  footprint filters, pin count, library, or search text; preview footprints; and apply all assignments as a single
  edit.
- **Library tables** (M12): Manage Symbol Libraries and Manage Footprint Libraries work like KiCad's, for the project's
  tables and for your own, which apply to every project you open. Upload a library to a project and everyone in it has
  it right away, in the project's download and Git repository too.
- **Placement links on the schematic** (M10): Placement links appear on the schematic too; link a part by
  clicking it, then the pin it belongs next to.

### History

- **Versions and checkpoints** (B1, [results](docs/build/b1-results.md)): The History panel lists every version of a
  board, newest first, with who changed what and when. Open any version read-only (only you see it) while everyone
  keeps editing, name it, or restore it for everyone as a new version that can be undone with Ctrl+Z. The server keeps
  a permanent checkpoint every 200 edits, or sooner once replaying changes takes about a second, so rebuilding an old
  version takes at most about a second longer than loading the board.
- **Partial restore, revert, replay, and diff** (B1b, [results](docs/build/b1b-results.md)): Restore only a
  box-selected area or the selected items to a version, revert one version's changes (items changed later are skipped
  and listed), replay changes from chosen versions (for each conflict, keep the live item or apply the replay), and
  compare any version with the live board. Each operation previews its changes on the canvas first in KiCad's diff
  colours with removed items as ghosts, then runs DRC to show what it left unconnected or dangling.

### Git and mirrors

- **Update Files** (B3a, [results](docs/build/b3a-results.md)): Import files edited in desktop KiCad into a live project
  from the project page's `⋯` menu or [the HTTP API](docs/deploy.md#importing-files-into-a-project-b3a). An imported
  schematic sheet adds one version to schematic history, and a `.kicad_pcb` adds one to board history. Libraries and
  settings replace the project's copies (every older copy is kept), and `.kicad_pro` design rules and net classes apply
  to the board as a recorded, restorable edit. A Node CLI (`scripts/project/update-pcb.ts`) joins as a collaborator to
  run Update PCB from Schematic, Update Footprints, and DRC.
- **Git remote** (B3b, [results](docs/build/b3b-results.md)): `git clone https://<host>/<org>/<repo>.git` (using an API
  token as the password) checks out the project in KiCad 10.0 format. `git pull` fetches live edits as commits (one per
  named version, import, and stretch of edits, plus the live state at fetch time), and `git push` imports your commits
  as live edits. Pushes must build on the latest live state; otherwise, SharedCopper refuses them and asks you to pull
  first. Named versions become git tags.
- **Mirrors** (B3c, [usage](docs/deploy.md#mirrors-github-or-another-git-host-b3c)): A project can sync both ways with a
  GitHub repository (through SharedCopper's GitHub App) or another git host; sync runs daily and after each named
  version.

### MCAD sync

- **ProSTEP IDX exchange** (in progress, [plan](plans/mcad-sync.md),
  [usage](docs/deploy.md#mcad-sync-solidworks-and-other-idx-tools)): The server exchanges ProSTEP IDX messages with MCAD
  tools, sending the board's outline, holes, placements, copper, and keepouts. It takes their placement, outline,
  copper area, and keepout changes back, each accepted or rejected in the board page's MCAD panel as one undoable
  change.
- **SolidWorks add-in** (in progress, [mcad/solidworks](mcad/solidworks/README.md)): Imports a board into SolidWorks
  and sends placement, outline, copper area, and keepout edits back as IDX proposals, from files or over a board's
  link code.

### Fabrication outputs

- **Server-side exports** (M11, [results](docs/build/m11-results.md)): Gerbers, drill files, component placement, BOM,
  IPC-2581, ODB++, IPC-D-356, plots, GenCAD, HyperLynx, board statistics, and stackup are generated on the server from
  the live board using KiCad's own exporters and `kicad-cli` options.

### Import from other tools

- **Board importers**: Boards from Altium, Eagle, PADS, Allegro, and other tools convert with KiCad's importers, either
  in your browser or on the server.

### Architecture and planning

- [Feasibility report](docs/feasibility-report.md): architecture and recommendation.
- [Prototype plan](plans/prototype.md): current milestones.
- [Feasibility study plan](plans/kicad-web-feasibility.md): research log.

## Layout

| Path | What |
|---|---|
| `docs/` | The user guide (`docs/guide/`, also served by the app at `/docs`), report, research notes, build docs and results, and designs (`docs/design/`) |
| `plans/` | Living plans |
| `kicad.lock`, `patches/kicad/` | Pinned upstream KiCad commit and our patch series on it |
| `docker/`, `scripts/` | Pinned build images and the build scripts ([how to build](docs/build/README.md)) |
| `core-harness/` | Headless core program and its Embind API (board I/O, DRC, zone fill, board viewer; schematic I/O, connectivity, ERC, netlists, schematic viewer) |
| `app/` | Web app: board viewer on KiCad's rendering, core in a Web Worker ([results](docs/build/m1-results.md)), Cairo or WebGPU ([results](docs/build/m3-results.md)); live collaborative editing in `app/src/collab/` ([results](docs/build/m2-results.md)) |
| `server/` | Document server: one session per open document on the same wasm core (opened on use, closed when idle), sequenced ops, presence, server-side DRC and export jobs, and the board and project store on a SQLite metadata database and blobs ([protocol](docs/design/collab-protocol.md), [seams](docs/design/seams.md)) |
| `Dockerfile`, `.github/workflows/build.yml` | Service image (`ghcr.io/sharedcopper/sharedcopper`) and its CI ([running it](docs/deploy.md)) |
| `web/` | Platform layer for the WebAssembly core (Find modules, stubs, kiplatform, and fonts) |
| `upstream/kicad` | Local clone of KiCad master (git-ignored), where the patch series is edited |

## Run it

```bash
docker run -d -p 127.0.0.1:9083:8080 -v sharedcopper_data:/data \
  -e ALLOWED_HOSTS=sharedcopper.example.com -e PUBLIC_URL=https://sharedcopper.example.com \
  -e PUBLIC_REPOS=deny -e QUOTAS=off ghcr.io/sharedcopper/sharedcopper:latest
```

Run the container behind a TLS reverse proxy that passes WebSockets. The first account (created with a passkey; GitHub,
Google, and OIDC require their environment settings) becomes the server's admin: open the setup link the server prints
in its log while it has no users, then sign up.

See [docs/deploy.md](docs/deploy.md) for settings, sign-in providers, storage, backups, and health checks. A data
volume from before accounts and repos is refused; keep it as a backup and start a new one
([Storage](docs/deploy.md#data-dirs-from-before-the-repo-model)). For building from source, see
[docs/build/README.md](docs/build/README.md).

## Licensing

New code in this repository is licensed under the [GNU AGPL-3.0-or-later](LICENSE). KiCad source (and our patches to
KiCad files) stays under KiCad's GPL-3.0-or-later; section 13 of both licenses permits combining them, and the combined
application is governed by AGPL-3.0-or-later. KiCad's footprint libraries are CC-BY-SA 4.0 with the KiCad libraries
exception: the container image serves an unmodified release (`fplib.lock`) with its `LICENSE.md` (at
`/fplib/LICENSE.md`), and the footprint chooser credits and links both. The autorouter is the stock Freerouting release
(GPL-3.0-or-later, `freerouting.lock`), run unmodified as a separate program on Eclipse Temurin (GPL-2.0 with the
Classpath Exception); both ship in the container image as published. The pin tables of STM32 chips
(`chips/modules/`) are made from ST's STM32_open_pin_data (BSD-3-Clause), those of Microchip's chips from its device packs
(Apache-2.0), those of WCH's chips from the CH32 RISC-V User Group's ch32-device-data (MIT), and those of Lattice's FPGAs
from Project IceStorm (ISC) and Project Trellis (CC0-1.0); the licenses are in `chips/licenses/`.

Every page links to `/source`, which redirects to the exact commit the server was built from (`SHAREDCOPPER_SOURCE` and
`SHAREDCOPPER_REVISION`, from the image's `SOURCE_URL` and `GIT_SHA` build args, which CI sets). That commit contains
our code, the build scripts, our KiCad patches, and the pinned upstream KiCad commit (`kicad.lock`). If you run a
modified version for network users, build it with `SOURCE_URL` pointing at your own repository: AGPL-3.0 section 13
requires you to offer them its corresponding source.
