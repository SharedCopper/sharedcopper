# SharedCopper

**SharedCopper** is a standalone, browser-based PCB and schematic editor with real-time
collaboration. It runs KiCad's C++ engines compiled to WebAssembly, so `.kicad_pcb`, `.kicad_sch`,
and `.kicad_pro` files stay 100% compatible, with no desktop install.

> SharedCopper is not affiliated with or endorsed by the KiCad project. "KiCad" is a trademark
> of its owner and is used here only to identify the file formats, the upstream source code, and the libraries.
> (The local checkout folder may still be called `KiCadWeb`, the project's early working name.)

## Status

Accounts ([plan](plans/accounts-phase2.md), [running it](docs/deploy.md#organizations-and-uploads)): sign in with a
passkey, GitHub, Google, or any OIDC provider the server is set up with; there are no passwords. Sign-up is
invite-only by default (the first account on a new server is its admin, made with the setup code the server logs). Every repo belongs to an organization
(each user has a personal one), at `/<org>/<repo>`; an org's members are owners, editors, or viewers. A repo is
public (readable signed out) only when the server, its org, and the repo all allow it. Git and scripts use API
tokens (`/settings`).

Prototype: two browsers can edit one real board live through the server (M2), deployable as one
container ([running it](docs/deploy.md)): upload a board into a repo, edit it together with your organization, download
it as a KiCad 10.0 file, and delete it from the board list or the editor's ⋯ menu (recoverable from the server's trash). Boards from Altium, Eagle, PADS, Allegro, and other tools
convert with KiCad's importers, in your browser or on the server. Boards draw with KiCad's own GPU canvas on WebGPU by default (M3,
[results](docs/build/m3-results.md)), which falls back to KiCad's software canvas (Cairo) where the
browser has no WebGPU; a toolbar setting picks either. Layout tools (M4, in progress): routing
with KiCad's own push-and-shove router and zones (KiCad's filler, fills shared as data), everyone
sees routes and outlines as they are drawn; footprints from KiCad's official libraries (pinned
release, fetched one library at a time)
([results](docs/build/m4-results.md)). Selection is KiCad's own selection tool running in the
browser's core: what a click, a box or a drag takes, the modifiers, the clarification menu and the
selection filter behave as in pcbnew (M5, [results](docs/build/m5-results.md)). Change Footprints
runs KiCad's own exchange code in the core (request API and a Node CLI that applies a list of
changes to a live board as a collaborator, `scripts/exchange/`; the page has a Change Footprint
dialog). Autoroute runs the stock Freerouting on the server through KiCad's own Specctra export and
session import: everyone sees the progress, the routes land as one undoable change, and a Node CLI
routes a board file without a browser ([docs/deploy.md](docs/deploy.md#autoroute)). MCAD sync (in progress, [plan](plans/mcad-sync.md)): the server exchanges ProSTEP IDX messages with MCAD tools, sending the board's outline, holes, placements, copper, and keepouts. It takes their placement, outline, copper area, and keepout changes back, each one accepted or rejected in the board page's MCAD panel, as one undoable change ([docs/deploy.md](docs/deploy.md#mcad-sync-solidworks-and-other-idx-tools)). Fabrication outputs (M11, [results](docs/build/m11-results.md)): Gerbers, drill files, component placement, BOM, IPC-2581, ODB++, IPC-D-356, plots, GenCAD, HyperLynx, board statistics, and stackup are generated on the server from the live board using KiCad's own exporters and `kicad-cli` options. Drawing (M11): pcbnew's drawing tools for lines, arcs (in all five of its arc modes), rectangles, circles, polygons, Bézier curves, ellipses, and elliptical arcs, with pcbnew's snapping and shortcuts; selecting a shape shows pcbnew's edit handles to reshape it, and each drawn shape or handle drag is one undo step. Properties (M11): KiCad's Properties panel for one or more selected board items, including adding, renaming, and removing footprint fields and custom properties; each edit applies across the selection as one undo step. Edit Text and Graphics Properties (M11) edits text, fields, graphics, and dimensions across the board as one undo step. Pad Properties (M11): KiCad's Pad Properties dialog (padstacks, shapes, holes, layers, clearances, and teardrops), plus copying, pasting, and pushing properties to other pads. Board Setup (M11): KiCad's Board Editor Layers, Physical Stackup, Board Finish, Drill Chart, Defaults, Formatting, Text Variables, Constraints, Solder Mask/Paste, Net Classes, Pre-defined Sizes, Microvia Stacks, Zones, Teardrops, Length-tuning Patterns, Tuning Profiles, Component Classes, Custom Rules, Violation Severity, and Embedded Files pages. Edits save in KiCad's format (`.kicad_pro`, `.kicad_pcb`, and `.kicad_dru`) and keep net classes and text variables in sync with Schematic Setup. Placement (M6, [results](docs/build/m6-results.md)): pcbnew's Align/Distribute, Move
Exactly, Position Relative To and Create Array run KiCad's own code, with polar entry, the local
origin and polar coordinates in the status bar; each user's view of a board (layers, display options,
active layer, selection filter, viewport, panels) is remembered for them alone. Decoupling links
draw which part (and pin) each bypass capacitor belongs to, from a "Decouples" field that a
suggester fills in from the project's schematics ([plan](plans/decoupling-links.md)). Schematic
engine (M7, [results](docs/build/m7-results.md)): the WebAssembly core now runs KiCad's own eeschema
code to load and save `.kicad_sch` files, compute connectivity, run ERC, and export netlists, with
identical results in WebAssembly and native builds and byte-identical saves and ERC reports against
`kicad-cli` (netlists differ only where we made KiCad's unit and pin ordering deterministic).
Schematic viewer and projects (M8, [results](docs/build/m8-results.md)): upload a KiCad project (folder
or `.zip`) to view its schematic alongside the live board, drawn by KiCad's own eeschema renderer on the
same WebGPU or Cairo canvas. Browse the sheet hierarchy, click a symbol, pin, or wire to inspect it and
highlight its net, and cross-probe between schematic and board as in KiCad: select a symbol to select
its footprint on the board, or highlight a net on either side to highlight it on both. Collaborative
schematic editing (M9, [results](docs/build/m9-results.md)): a project's schematic is a
live shared document that everyone with the project link edits together, using KiCad's own eeschema
tools in the browser. Select with a click, a box, or a long press (with KiCad's clarification menu and
selection filter); move, drag with connected wires, rotate, mirror, and delete; draw wires, buses, and
lines, and place labels, net class directives, junctions, no-connect flags, bus entries, and text using
eeschema's hotkeys (junctions are added and wires break or merge automatically); place and
auto-annotate symbols and power symbols from KiCad's official libraries with a symbol chooser (search,
preview, every unit of a multi-unit part, and De Morgan bodies); edit item properties and symbol fields in the
Properties panel; cut, copy, paste, and duplicate in KiCad's clipboard format (between sheets, projects,
and KiCad itself); annotate with the Annotate dialog's options; add hierarchical sheets with a new or
existing sheet file and sync sheet pins with hierarchical labels; run KiCad's ERC in the browser or on
the server, with markers on the sheets and exclusions shared with everyone (saved in the project, as in
KiCad); undo and redo your own edits; and see everyone else's cursors, selections, and moves as
they happen. Downloads include the live schematic files, in KiCad 10.0 format by default
([parity plan](plans/parity.md)). Schematic and board in sync (M10,
[results](docs/build/m10-results.md)): Update PCB from Schematic (F8) and Update Schematic from PCB
run KiCad's own update code with KiCad's dialog options, preview changes in KiCad's report, and apply
each update as a single edit that everyone sees and can undo in one step. Board history records which
schematic revision each PCB update came from. Assign Footprints works like KiCad's CvPcb: filter official
and project footprint libraries by symbol footprint filters, pin count, library, or search text; preview
footprints; and apply all assignments as a single edit. The Symbol Fields Table works like KiCad's: edit any field
across individual symbols or grouped rows, add or remove fields, toggle DNP or Exclude from BOM, and apply all
changes as a single edit. Export a BOM with KiCad's View presets and Format presets (or save your own presets to
the project for everyone), matching `kicad-cli sch export bom` output. Decoupling links appear on the schematic too;
link a capacitor by clicking it, then the pin it decouples. Update Symbols from Library and Change Symbols
work like KiCad's, each applied as a single edit with KiCad's report. Selected symbols, pins, and pin or unit labels
can be swapped, pins set to an alternate function, and Do not Populate (DNP) and exclude flags toggled. Design variants belong to the
project, and each person chooses which variant to view and edit. Schematic Setup edits schematic and project settings
(Formatting, Annotation, Field Name Templates, Violation Severity, Compare Symbol with Library, Pin Conflicts
Map, Net Classes, Bus Alias Definitions, Net Chains, Text Variables, and Embedded Files); applying a page makes a
single edit, and changes two people make to different settings on the same page are merged. Net classes and text
variables apply to the board too. Find and Replace works like KiCad's, with the same search options; Replace and
Replace All each apply as one undo step. The Net Navigator lists every net with its pins, labels, and sheet pins by
sheet. The server exports schematic plots (PDF, SVG, DXF, Postscript, and PNG) and netlists in all KiCad formats
using KiCad's own exporters and `kicad-cli`'s options. Sub-sheets can be renamed and renumbered from the schematic. Board history (B1,
[results](docs/build/b1-results.md)): the History panel lists every version of a board, newest first,
with who changed what and when. Open any version read-only (only you see it) while everyone keeps
editing, name it, or restore it for everyone as a new version that can be undone with Ctrl+Z. The
server keeps a permanent checkpoint every 200 edits, or sooner once replaying changes takes about a second, so
rebuilding an old version takes at most about a second longer than loading the board. You can also restore only a box-selected area or the selected items to a version, revert one
version's changes (items changed later are skipped and listed), replay changes from chosen versions
(for each conflict, keep the live item or apply the replay), and compare any version with the live
board ([results](docs/build/b1b-results.md)). Each one previews its changes on the canvas first, in
KiCad's diff colours with removed items as ghosts, then runs DRC to show what it left unconnected or
dangling. Update Files (B3a, [results](docs/build/b3a-results.md)): import files edited in desktop KiCad
into a live project from the project page's `⋯` menu or [the HTTP API](docs/deploy.md). An imported
schematic sheet adds one version to schematic history, and a `.kicad_pcb` adds one to board history.
Libraries and settings replace the project's copies (every older copy is kept), and `.kicad_pro` design
rules and net classes apply to the board as a recorded, restorable edit. A Node CLI
(`scripts/project/update-pcb.ts`) joins as a collaborator to run Update PCB from Schematic, Update
Footprints, and DRC. Git (B3b, [results](docs/build/b3b-results.md)): `git clone https://<host>/<org>/<repo>.git`
(an API token as the password) checks out the project in KiCad 10.0 format, `git pull` fetches live edits as commits (one per named version,
import, and stretch of edits, plus the live state at fetch time), and `git push` imports your commits as live
edits. Pushes must build on the latest live state; otherwise, SharedCopper refuses them and asks you to pull first.
Named versions become git tags. A project can also sync both ways with a GitHub repository (through SharedCopper's
GitHub App) or another git host; sync runs daily and after each named version (B3c,
[usage](docs/deploy.md#mirrors-github-or-another-git-host-b3c)).
See:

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
| `core-harness/` | The headless core program and its Embind API (board I/O, DRC, zone fill, board viewer; schematic I/O, connectivity, ERC, netlists, schematic viewer) |
| `app/` | The web app: board viewer on KiCad's own rendering, core in a Web Worker ([results](docs/build/m1-results.md)), Cairo or WebGPU ([results](docs/build/m3-results.md)); live collaborative editing in `app/src/collab/` ([results](docs/build/m2-results.md)) |
| `server/` | The document server: one session per open document on the same wasm core (opened on use, closed when idle), sequenced ops, presence, server-side DRC and export jobs, the board and project store on a SQLite metadata database and blobs ([protocol](docs/design/collab-protocol.md), [seams](docs/design/seams.md)) |
| `Dockerfile`, `.github/workflows/build.yml` | The service image (`ghcr.io/sharedcopper/sharedcopper`) and its CI ([running it](docs/deploy.md)) |
| `web/` | Platform layer for the WebAssembly core (Find modules, stubs, kiplatform, fonts) |
| `upstream/kicad` | Local clone of KiCad master (git-ignored), where the patch series is edited |

## Run it

```bash
docker run -d -p 127.0.0.1:9083:8080 -v sharedcopper_data:/data \
  -e ALLOWED_HOSTS=sharedcopper.example.com -e PUBLIC_URL=https://sharedcopper.example.com \
  -e PUBLIC_REPOS=deny ghcr.io/sharedcopper/sharedcopper:latest
```

Behind a TLS reverse proxy that passes WebSockets. The first account (with a passkey; GitHub, Google and OIDC need
their settings) is the server's admin: open the setup link the server prints in its log while it has no users,
then sign up. Settings, sign-in providers, storage, backups and health check:
[docs/deploy.md](docs/deploy.md) (a data volume from before accounts and repos is refused: keep it as a backup
and start a new one, [Storage](docs/deploy.md#data-dirs-from-before-the-repo-model)). Building from source: [docs/build/README.md](docs/build/README.md).

## Licensing

New code in this repository is licensed under the [GNU AGPL-3.0-or-later](LICENSE). KiCad
source (and our patches to KiCad files) stays under KiCad's GPL-3.0-or-later; section 13 of both
licenses permits combining them, and the combined application is governed by AGPL-3.0-or-later.
KiCad's footprint libraries are CC-BY-SA 4.0 with the KiCad libraries exception: the container image
serves an unmodified release (`fplib.lock`) with its `LICENSE.md` (at `/fplib/LICENSE.md`), and
the footprint chooser credits and links both. The autorouter is the stock Freerouting release
(GPL-3.0-or-later, `freerouting.lock`), run unmodified as a separate program on Eclipse Temurin
(GPL-2.0 with the Classpath Exception); both ship in the container image as published.

Every page links to `/source`, which redirects to the exact commit the server was built from
(`SHAREDCOPPER_SOURCE` and `SHAREDCOPPER_REVISION`, from the image's `SOURCE_URL` and `GIT_SHA`
build args, which CI sets). That commit contains our code, the build scripts, our KiCad patches, and
the pinned upstream KiCad commit (`kicad.lock`). If you run a modified version for network users,
build it with `SOURCE_URL` pointing at your own repository: AGPL-3.0 section 13 requires you to
offer them its corresponding source.
