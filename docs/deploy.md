# Running SharedCopper as a service

One container is the whole service: the document server (Node), the web app, and KiCad's core
compiled to WebAssembly. CI ([`.github/workflows/build.yml`](../.github/workflows/build.yml))
builds the [`Dockerfile`](../Dockerfile) on every push to `master` and publishes
`ghcr.io/sharedcopper/sharedcopper:<commit>` (and `:latest`), labelled with
`org.opencontainers.image.revision`. Deployments pin an image by digest (for the LAN instance:
the `cinderblock/ops` repo); this repo never deploys anything.

## Container

| | |
|---|---|
| Port | `8080` (HTTP + WebSocket at `/collab`). Put it behind a TLS reverse proxy; publish it on loopback only, e.g. `127.0.0.1:9083:8080` |
| Volume | `/data`: the metadata database (`sharedcopper.db`), uploaded projects and boards, op journals, snapshots, the trash of deleted ones ([Storage](#storage-and-restarts); a data dir from before accounts and repos is refused: [start a new one](#data-dirs-from-before-the-repo-model)). Owned by the image's `node` user (uid 1000) |
| Health | `GET /health` → `200 {"status":"ok","core":"10.99.0-unknown","revision":"<commit>","uptimeS":…,"boards":…,"projects":…,"open":…,"autoroute":…,"convert":true}` (`open`: documents open now; `convert`: whether server-side board conversion is available); the image's `HEALTHCHECK` polls it every 30 s |
| User | `node` (non-root) |
| Stop | `SIGTERM` writes a snapshot of every changed board, then exits (allow ~10 s) |

Environment (all optional; the image sets the paths):

| Variable | Default | |
|---|---|---|
| `ALLOWED_HOSTS` | (any) | Comma-separated host names the server answers, e.g. `sharedcopper.tomsawyerlabs.com`. Other `Host` headers get `421`; WebSocket upgrades must also come from a page on the same host. Loopback names always pass (health checks) |
| `PORT`, `HOST` | `8080`, `0.0.0.0` | Listen address inside the container |
| `DATA_DIR` | `/data` | The data: database, boards, projects, trash ([Storage](#storage-and-restarts)) |
| `SNAPSHOT_EVERY` | `50` | Snapshot a board after this many edits... |
| `SNAPSHOT_INTERVAL_S` | `60` | ...or this long after its last snapshot, if it changed |
| `CHECKPOINT_EVERY` | `200` | Keep a permanent save of each board and schematic at most this many edits after the last one: the history panel rebuilds an old version from the nearest one at or below it. A whole number, at least 1; anything else stops the server at startup |
| `CHECKPOINT_REPLAY_MS` | `1000` | ...and as soon as the edits since the last one take this many milliseconds to replay (each edit's apply time is measured and kept in `journal.cost`), so rebuilding an old version of a big board replays at most about this long after loading a save. Saves are gzipped: about 0.15 MB each for a 600 KB board (one every 200 edits), [about 23 MB each for 70 MB vme-wren](build/b1b-results.md#b1c-cost-based-checkpoints) (one every ~50 edits there: about 0.47 MB of disk per edit, against 0.35 MB for the plain saves every 200 edits before). `0` keeps them by count only; a negative or non-numeric value stops the server at startup |
| `DOC_IDLE_S` | `600` | Close a document (a board, or a project's schematic) once no page, request or job has used it for this many seconds, its snapshot written first; it reopens on its next use (pages reconnect as after a restart; from its snapshot about 0.1 s for the ESP-XB2 head, 1.5 s for 70 MB vme-wren: [results](build/hosting-phase1-results.md)). Keeps the memory to the documents in use. `0`: never; a negative or non-numeric value stops the server at startup |
| `MAX_UPLOAD_MB` | `100` | Largest board or project upload (a project zip also unpacked) |
| `PUBLIC_URL` | (none) | The server's public origin, e.g. `https://sharedcopper.tomsawyerlabs.com` (no path): the README section SharedCopper keeps in each project's repository links to the project's page, `<PUBLIC_URL>/<org>/<repo>` ([Git](#git-clone-pull-and-push-a-project-b3b)); accounts' OAuth callbacks and passkeys need it too. Unset: no link, and no sign-in with GitHub, Google or passkeys. Anything but an http(s) origin stops the server at startup |
| `BETTER_AUTH_SECRET` | a random one, generated once into `/data/auth-secret` | Signs and encrypts accounts' sessions and tokens (`server/src/auth.ts`). At least 32 characters (`openssl rand -base64 32`). Keep it with the data: changing it signs everyone out |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | (none) | Sign in with GitHub: an OAuth app whose callback URL is `<PUBLIC_URL>/api/auth/callback/github`. Both or neither; needs `PUBLIC_URL`. For GitHub mirrors ([Mirrors](#mirrors-github-or-another-git-host-b3c)) use the GitHub App's own client ID and secret (its settings page, "Client secrets"; callback URL the same), so a sign-in shows which repositories the user can reach through the App |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | (none) | Sign in with Google: an OAuth client whose redirect URI is `<PUBLIC_URL>/api/auth/callback/google`. Both or neither; needs `PUBLIC_URL` |
| `OIDC_PROVIDERS` | (none) | Sign in with OIDC providers (Authentik, Keycloak, Entra ID, Okta...): `<id>[,<id>...]`, lowercase letters, digits and hyphens. For each, `OIDC_<ID>_NAME` (the button's label), `OIDC_<ID>_DISCOVERY_URL` (its `/.well-known/openid-configuration`), `OIDC_<ID>_CLIENT_ID` and `OIDC_<ID>_CLIENT_SECRET`, all required (`<ID>`: the id in capitals, hyphens as underscores). Register the redirect URI `<PUBLIC_URL>/api/auth/callback/<id>`. Scopes `openid email profile`, PKCE. Needs `PUBLIC_URL` |
| `SIGNUP` | `invite` | `invite`: a new account needs an invite: a server admin makes one (`node server/src/admin.ts --data /data invite create`, or `POST /api/invites`) and the person opens its link, `<PUBLIC_URL>/join/<code>`, before signing up. The first account on a server with none needs no invite but the one-time setup code from the server's log (below), and is its admin. `open`: anyone may sign up (the first account still needs the setup code). Anything else stops the server at startup. There are no passwords: accounts sign in with a passkey, GitHub, Google or an OIDC provider |
| `PUBLIC_REPOS` | required with `DATA_DIR` | `allow` or `deny`: whether this server has public repos at all, readable by anyone signed out ([Access](#access-and-visibility)). Required (a server with a data dir stops at startup without it) |
| `CACHE_PURGE` | required when `PUBLIC_REPOS=allow` | `cloudflare` or `none`: how a change of who may read a repo signed out reaches the edge cache, which keeps public repos' answers for up to a minute ([Caching](#caching)). `none`: there is no shared cache in front of the server (or you accept a minute of stale public answers) |
| `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN` | (none; required with `CACHE_PURGE=cloudflare`) | The zone the server's hostname is in (its 32-character ID, the zone's overview page) and an account API token with the permission Zone › Cache Purge on that zone only: the server purges by Cache-Tag. `CLOUDFLARE_API_URL` (default `https://api.cloudflare.com/client/v4`) is for the tests |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE`, `GITHUB_API_URL`, `GITHUB_URL`, `MIRROR_KEY_FILE`, `GIT_MIRROR_EVERY_H` | (none) | Projects' mirrors on GitHub or another git host: [Mirrors](#mirrors-github-or-another-git-host-b3c) |
| `CORE_THREADS` | `8` | KiCad's worker threads in the server's core (DRC, zone fill) |
| `FREEROUTING_JAR`, `JAVA` | `/app/freerouting/freerouting-<version>.jar`, `/opt/java/openjdk/bin/java` (the image's) | The autorouter: [Autoroute](#autoroute). Unset `FREEROUTING_JAR`: autorouting is off (`/health` says `"autoroute": null`). With it, `JAVA` is required, and the jar must be named `freerouting-<version>.jar` |
| `AUTOROUTE_SLOTS`, `AUTOROUTE_THREADS`, `AUTOROUTE_HEAP` | `1`, cores − 1, `4g` | Autoroute runs at a time on this server (more wait in a queue), Freerouting's thread ceiling per run, and its Java heap (`-Xmx`) |
| `MODELS_LOCK` | `/app/models.lock` | KiCad's 3D model library for the git renders' 3D views ([Git](#git-clone-pull-and-push-a-project-b3b)): kicad-packages3D at the lock's commit, fetched from `gitlab.com` over HTTPS one model at a time as boards name them (the server needs outbound HTTPS to `gitlab.com`) and kept in `/data/models3d` |
| `FPLIB_DIR` | `/app/fplib` | KiCad's official footprint libraries, bundled at image build (`fplib.lock`: kicad-footprints 10.0.8), served at `/fplib/` |
| `SYMLIB_DIR` | `/app/symlib` | KiCad's official symbol libraries, bundled at image build (`symlib.lock`: kicad-symbols 10.0.8), served at `/symlib/` |
| `SHAREDCOPPER_SOURCE`, `SHAREDCOPPER_REVISION` | build args `SOURCE_URL`, `GIT_SHA` (CI sets both) | The source offer: `GET /source` redirects to `<SOURCE>/tree/<REVISION>`, and every page links to it. Without both it answers `503` and the server logs a warning at startup |

The reverse proxy must pass WebSocket upgrades on `/collab` and must not strip the
`Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` / `Cross-Origin-Resource-Policy`
headers: the browser runs KiCad's threads on `SharedArrayBuffer`, which needs them. The server
sends the core (43 MB, 8.6 MB brotli) precompressed with ETags, and the board converter (20 MB,
4.6 MB brotli) only when a browser converts a file itself. The footprint libraries (155
libraries, 15,468 footprints, 190 MB of `.kicad_mod`) are one JSON bundle per library, also
precompressed; a browser fetches a library only when a footprint from it is previewed or placed.

## Using it

- `/login`: sign in (a passkey, GitHub, Google or an OIDC provider; there are no passwords) or, with an
  invite (`/join/<code>`), make an account. `/settings`: your passkeys, linked sign-ins, tokens and, for
  server admins, invite links. `/<org>`: an organization's repos, members and settings.
- `/`: your repos (signed out: the public ones), and the upload. Upload a KiCad project (drop its folder or its `.zip`, or
  "Choose folder…"), or a `.kicad_pcb` alone (with its `.kicad_pro`, for the design rules). The
  server loads the schematic (and the board) in the core first and refuses files KiCad can't read.
  A project keeps what KiCad opens: the `.kicad_pro`, every `.kicad_sch` of the hierarchy, the
  board of the same name, the project's own symbol and footprint libraries and library tables,
  settings and drawing sheets (backups and outputs are left out). Each project lists its sheet
  hierarchy, every sheet a link into the project.
- **Other board formats**: choose a file on `/` and pick where to convert it: **In this browser**
  (the original file is not uploaded, only the converted board; first use downloads the converter, and
  a font only if the board's text uses it) or **On the server** (converted in memory; only the converted board is kept). Both
  run KiCad's own importers, as `kicad-cli pcb import` does, and save the result as a KiCad board with
  the net classes and custom rules the importer reads. Any KiCad warnings are listed before the board
  opens. Formats: Altium (`.PcbDoc`, `.CSPcbDoc`, and `.CMPcbDoc`), SolidWorks (`.SWPcbDoc`), Eagle
  (`.brd`, XML and binary), PADS (`.asc` and `.pcb`), Allegro (`.brd`), CADSTAR (`.cpa`), EasyEDA
  (`.json`, `.epro`, and `.epro2`), KiCad legacy (`.brd`), P-CAD, gEDA, Protel Autotrax, Sprint
  Layout, DipTrace, Fabmaster, TARGET 3001!, and Easy-PC. A `.zip` is always treated as a KiCad
  project, not another tool's export.
- `/<org>/<repo>`: a repo's page, the project in it: its schematic next to its live board (a repo with
  several projects has one page each, `/<org>/<repo>/<project path>`; the board alone is at
  `/<org>/<repo>/-/board[/<project path>]`, and shows the schematic too). A renamed or moved repo's old
  address redirects to the new one. A repo's files as git has them: `/<org>/<repo>/-/raw/<branch, tag or
  commit>/<path>`. Board / Schematic / Split in the toolbar (Split from 900 px wide). The schematic is
  eeschema's own drawing, and everyone on the project's link edits the same one live, each with
  their own undo. eeschema's own tools do the work: a click selects (Shift adds, Ctrl toggles, Ctrl+Shift removes), a
  drag from empty paper draws a selection box, a long press (or a click eeschema can't decide)
  opens its clarification menu, and the Selection Filter chips leave kinds of items out. A drag on
  an item drags it with its wires following; M moves and G drags the selection (or what is under
  the pointer, asking with the clarification menu where items overlap) with the pointer until a click; R rotates (Shift+R the other way), X and Y mirror,
  Delete deletes, Ctrl+Z / Ctrl+Y undo and redo your own edits, Esc cancels a move or clears the
  selection; R, X and Y also turn items while they move. Drawing, from the toolbar over the sheet or
  with eeschema's keys where the pointer is: W wires, B buses, I graphic lines (each click a corner, a
  double click or End finishes, a pin, wire or label ends the wire there with eeschema's junction;
  Backspace takes back a segment, / flips the corner, Shift+Space cycles free, 90° and 45°), L labels,
  Ctrl+L global labels, H hierarchical labels, net class directives and T text (a small dialog first,
  then it follows the pointer: R turns it, X and Y mirror it, a click places it), Q no-connect flags (Q
  again removes one), J junctions, Z wire-to-bus entries. A click on a free pin or wire end starts a
  wire there. Esc drops what is in progress, then the tool. On a phone the hint line under the toolbar
  has Finish, Undo Segment and Cancel. Symbols: A (or the Symbol tool) opens eeschema's chooser over
  KiCad's official symbol libraries (served at `/symlib/`, pinned in `symlib.lock`): search, a preview,
  the unit, the body style (De Morgan's Standard or Alternate), Keep Symbol and Place All Units; the symbol follows the pointer (R, X and Y turn it) and a
  click places it, annotated; P is the same for power symbols. With one item selected, the Properties
  panel (right dock) shows its properties and fields: edit a value and press Enter, switch yes/no
  settings, pick a choice, change or hide a field, add a field. Ctrl+C / Ctrl+X copy or cut the
  selection (or what is under the pointer) to the system clipboard in KiCad's own format, Ctrl+V pastes
  it (from another sheet, another project or desktop KiCad) and Ctrl+D duplicates: what is pasted
  follows the pointer until a click drops it (Esc drops the paste); the edit actions after the drawing
  tools do the same on a phone. Annotate Schematic (the same row) opens a panel with KiCad's options
  (scope, order, numbering, keep or reset) and its messages. S (or the Hierarchical Sheet tool) draws a
  sheet: two clicks, then the sheet's name and file (a new file, or one of the project's, linked after a
  confirmation); Sync Sheet Pins lists each sheet's pins and its file's hierarchical labels and makes
  them match. Electrical Rules Checker (the same row) opens the ERC panel. Run ERC checks locally in
  the browser; Run on Server checks the shared document as a job (its result reaches everyone). The
  panel lists violations by severity (chips filter them); clicking one jumps to its marker on the
  sheet, and Exclude… (with a comment) or Remove Exclusion updates the project's exclusions for
  everyone, saved in the `.kicad_pro` as in KiCad. The panel notes when the schematic has changed
  since the last run.
  Update PCB from Schematic (F8, or the same row) opens a panel with KiCad's options and previews the
  pending changes in KiCad's report, filtered by severity. Clicking Update PCB applies those changes to
  the board as a single edit (one undo step) for everyone; newly added footprints are spread out below
  the board and selected. Board history records which schematic revision each update came from. Update
  Schematic from PCB (the same row) brings reference designators, values, footprint assignments, net
  names, attributes, and other fields changed on the board back into the schematic the same way.
  Assign Footprints (the same row) works like KiCad's CvPcb, listing each symbol with its current
  footprint alongside every footprint in the official and project libraries. Filter footprints by the
  symbol's footprint filters or pin count, by library, or by search text; select a footprint to preview
  it. Assign Footprint (or a double-click) stages the assignment, and Apply writes all pending changes
  to the schematic as a single edit (one undo step) for everyone.
  Symbol Fields Table (the same row) works like KiCad's: it opens with the project's saved view and lists
  every symbol's fields, grouped the same way. Pick a view preset, choose which fields to show or group
  symbols by, filter, sort by clicking a column header, or limit the scope to the current sheet (and its
  subsheets). Add, rename, or remove fields, or double-click or double-tap a cell to edit it; editing a
  grouped row changes every symbol in the group, and clicking a DNP or Exclude from BOM cell toggles it.
  Pending edits stay marked in the table until Apply writes them to the schematic as a single edit (one
  undo step) for everyone; Discard Changes drops them. Save Preset… stores the current view (or format, on
  the Export tab) in the project for everyone. The Export tab previews the BOM with KiCad's Format presets
  (CSV, TSV, Semicolons) or your own delimiters; Download BOM saves it, and Download XML for BOM Scripts
  saves the XML netlist that KiCad's legacy BOM generator scripts read. You can also fetch the same
  exports from the server: `GET /api/projects/<id>/export/bom` accepts `kicad-cli sch export bom` options
  as query parameters (for example, `?preset=Grouped%20By%20Value&format-preset=CSV`), and
  `/export/bom-xml` returns the XML.
  Decoupling Links (the same row) lists every link and draws the board's amber dashed lines on the
  schematic too, from each bypass capacitor to the pin it decouples. Links across different sheets
  are listed but not drawn; clicking a row jumps to its capacitor, and Show on schematic toggles the
  lines. To link a capacitor, click Link Capacitor, click the capacitor, and then click the pin it
  decouples (or the target symbol, for its nearest supply pin); press Esc to cancel. This sets the
  capacitor's Decouples field as a single edit, and Update PCB from Schematic copies it to the
  board. If the field names no pin (for example, U1), the link ends at the pin matched on the board,
  or, before the footprint is on the board, at the symbol's nearest pin on the capacitor's supply net.
  Update Symbols from Library (the same row) works like KiCad's dialog: choose which symbols to target
  (all, selected, or matching a reference, value, or library identifier, with `*` and `?` wildcards),
  which fields to update, and KiCad's update options. Update applies the change as a single edit for
  everyone and displays KiCad's report. Switch the panel to Change Symbols to replace symbols with a
  different library symbol: enter `library:symbol` or use Choose…. The project's own libraries are
  searched first, then KiCad's official libraries. When symbols are selected, the Properties panel also
  offers Change Symbol… and Update Symbol… (plural when several symbols are selected), Swap (or Alt+S)
  to swap the selected items' positions, Swap Unit Labels when two or more units of the same
  multi-unit symbol are selected, and the Attributes switches (Do not Populate, Exclude from
  Simulation, Exclude from Bill of Materials, Exclude from Board, and Exclude from Position Files); each
  toggle applies as a single edit. For selected pins, it offers Swap Pin Labels and Swap Pins (once you
  turn on KiCad's "Allow unconstrained pin swaps", a setting saved only in your browser). A selected pin
  with alternate functions lists them under Pin Function.
  Design Variants (the same row) lists the project's design variants: add, rename, copy, describe, or
  delete a variant as a single edit for everyone. Showing picks the variant you view and edit; this
  choice is yours alone and is saved in your browser. Do not Populate (DNP), exclude flags, and field
  values set while a variant is shown apply only to that variant. The BOM export accepts a `variant`
  option, as `kicad-cli sch export bom --variant` does. Annotate's Reused Sheets option is a project
  setting: running Annotate saves the selected choice for everyone.
  Schematic Setup (the same row) holds the project's schematic settings on KiCad's pages: Formatting,
  Annotation, Field Name Templates, Violation Severity, Compare Symbol with Library, and Pin Conflicts
  Map. Changes stay in the panel until you select Apply, which saves that page as a single edit for
  everyone; only the settings you changed are sent, so two people editing different settings on the
  same page both keep their changes. Revert discards your unapplied changes on the current page, and
  Reset to Defaults loads KiCad's defaults for that page without saving them. KiCad's validation rules
  are enforced (such as a connection grid of at least 25 mils, and no field name template matching a
  mandatory field name). Annotate shares the project's Annotation settings: running it saves its sort
  order and numbering for everyone. The settings are saved in the project file, so desktop KiCad and
  `kicad-cli` (for example, its ERC) read them.
  The Project pages work the same way. Net Classes lists each class's name, wire and bus thickness
  (mils), color, and line style in priority order (Move Up / Move Down), along with net class
  assignments (a pattern such as `/VCC*` and the class assigned to matching nets). Bus Alias
  Definitions names a group of nets or aliases (members separated by spaces). Net Chains lists the
  project's net chains (created in desktop KiCad) so you can rename or delete them, or set their
  chain class, net class, or color. Text Variables defines `${NAME}` substitutions. Net classes and
  text variables also apply to the board: applying them updates the board for everyone. Embedded
  Files keeps files inside the schematic: Add File… embeds files immediately, Download saves a copy,
  and Remove and Embed fonts take effect when you select Apply. Colors are entered as `#rrggbb` or
  `rgb(r, g, b)`; leave a color empty to use the default.
  Find and Replace (the same row, or Ctrl+F; F3 finds the next match) supports KiCad's search
  options: case matching, whole words, regular expressions, pin names and numbers, hidden fields,
  net names, and current-sheet or selection scope, plus replacing in reference designators. Find
  jumps to each match on its sheet and selects it, starting from the current sheet and wrapping
  around at the end. Replace updates the current match and moves to the next; Replace All updates
  every match. Each applies as a single live edit that everyone sees and one undo reverts. The
  search options are saved in your browser. The Net Navigator (the same row) lists every net; type
  to filter, using `*` and `?` as wildcards. Select a net to highlight it and list its pins,
  labels, and sheet pins by sheet; select an item to jump to it. Select a sheet symbol on the canvas
  to rename the sheet or change its page number in the item card.
  Plot (the same row) exports the schematic as PDF, SVG, DXF, Postscript, or PNG with KiCad's plot
  options (drawing sheet, color or black and white, background color, hop-overs, and the PDF and
  PNG options), for Plot All Pages or Plot Current Page. Export Netlist generates a netlist in any
  of KiCad's formats (KiCad, KiCad XML, OrcadPCB2, Allegro, PADS, CadStar, SPICE, SPICE Model). Both
  run KiCad's own exporters on the server against the live schematic (including your latest edits)
  and download the result; multi-file plots (one file per sheet) download as a zip. The same exports
  are available over the HTTP API: `GET /api/projects/<id>/export/plot?format=pdf` (`svg`, `dxf`,
  `ps`, or `png`) accepts `kicad-cli sch export <format>` options as query parameters (for example,
  `&pages=1&black-and-white`), and `GET /api/projects/<id>/export/netlist?format=kicadsexpr` accepts
  `kicad-cli sch export netlist` format names.
  Everyone's pointer, selection and moves in progress show on the sheet they are on.
  Browsing: the Sheets panel (click a sheet, or arrow keys and Enter), the breadcrumbs and ↑ (Leave
  Sheet, Alt+Backspace), a double click on a sheet symbol enters it, Page Up / Page Down go to the
  previous / next page, Alt+← / Alt+→ back and forward, Home fits, wheel zooms, a middle or right
  drag pans. A click also shows what is there in the item card (reference, value, symbol,
  footprint, pin, net) and highlights its net. Cross-probing as in KiCad: a symbol
  picked on the schematic selects its footprint on the board (centred and zoomed), a footprint
  selected on the board shows its symbol (its sheet, centred), and a net highlighted on either side
  is highlighted on the other. Which view, sheet and zoom you left come back next time (your account
  and this project; signed out, this browser).
- **Download a project** (the list page): a zip of the project's files, with the board and every sheet
  file as the live documents save them, for KiCad 10.0 (KiCad's own export of each) or in the
  nightly's format.
- A board uploaded alone is its repo's page, `/<org>/<repo>` (`/?doc=<id>` opens any board by its id): the
  live board. Everyone who can write to the repo edits the same copy, under their account's name (others
  who can read it watch). Selection is KiCad's own selection tool (pcbnew's defaults, each browser its own): a click
  takes what pcbnew would take (a pad, a footprint's text, or the footprint; empty space clears),
  Shift+click adds, Ctrl+Shift+click removes, Ctrl+click toggles (Cmd for Ctrl on a Mac); where
  items overlap so that KiCad can't tell, or on a long press (½ s), or Alt+click (not on Windows,
  as in KiCad), a menu lists them (pointer or 1–9, A selects all, M shows more, Esc cancels). A
  left drag from empty space draws a box: left to right takes what is inside, right to left what it
  touches (Shift adds, Ctrl+Shift removes). With the left drag set to "Drag selected" (pcbnew's
  default; the Selection panel offers Select / Drag selected / Drag any), drag what is selected to
  move it; a drag elsewhere draws a box. The Selection filter chips are pcbnew's (right click a chip
  for "Only …"; a click the filter took everything from flashes the chips that took it). Esc clears
  the selection, then the net highlight (` highlights the net under the pointer); a double click
  shows the properties. R, F, Delete, Ctrl+C and Ctrl+D act on what pcbnew's edit tools take (a
  pad's footprint; with nothing selected, the item under the pointer); locked items don't move.
  Tools: select, drag-move, delete, Reference/Value, per-user undo, DRC on the server; route
  (X) with KiCad's router: walk around / shove / highlight collisions, V via, / posture, W width,
  +/- or PgUp/PgDn layer, Backspace last segment, Esc cancel, double click or End to finish; dragging
  selected tracks or a via in the select tool drags them with the router (45°). The routing panel sets the
  active layer, width, via size, mode and grid, and shows the unrouted count. Zone (Z): click the
  corners (/ 45° or free, Backspace, double click or the first corner closes); the zone panel holds
  the settings (applied at once to a selected zone, whose corners drag in the select tool); Fill all
  (B), Unfill (Ctrl+B), or Fill on server (a job; the fills reach everyone). Footprint… (A): search
  KiCad's official libraries, preview, Place (R rotates, F back side, click places); a selected
  footprint's "Update from library" in the properties panel. Dragging a part redraws its ratsnest
  as it moves (pcbnew's move tool) and highlights its nets until it drops. Basics: R / Shift+R rotate, F flip,
  pan with the middle or right button, or the wheel, Ctrl+C / Ctrl+V / Ctrl+D copy, paste and
  duplicate (KiCad's clipboard format), the grid
  select sets the snap grid, the track panel sets a track's width or a via's diameter and drill.
  The layer list shows and hides layers; hovering a hidden layer (or the Tracks, Vias, Pads, Zones
  or Ratsnest toggle) draws it faintly until the pointer leaves, without making it selectable.
  The toolbar's renderer select switches between KiCad's GPU canvas on WebGPU (the default) and
  its software canvas (Cairo); WebGPU falls back to Cairo where the browser has none.
- **Placement** (pcbnew's own code, each action one undo step for everyone):
  - Align/Distribute: right-click a multi-selection, or the toolbar's **Arrange** menu (Tab to it,
    Enter or ↓ opens, → opens a submenu, ← or Esc goes back). Align to Left / Horizontal Center /
    Right / Top / Vertical Center / Bottom (two or more items) line up on a locked item, else the
    item under the cursor (where you right-clicked), else the outermost one; Distribute
    Horizontally/Vertically by Centers or with Even Gaps (three or more unlocked items).
  - **Shift+M** (or Ctrl+M) Move Exactly: X/Y, or a distance and angle with "Use polar
    coordinates", plus a rotation about the item's anchor (one item) or the selection's center,
    the local origin, or the drill/place origin. Entries are mm; a unit works too (`100 mil`, `0.1 in`).
  - **Shift+P** Position Relative To: the selection's anchor (top-left footprint) goes to a
    reference (an item or a point picked on the board with "Select Item…"/"Select Point…", the local
    origin or the grid origin) plus an offset, Cartesian or polar; the reset buttons fill in the
    current offset.
  - **Ctrl+T** (Alt+T where the browser keeps Ctrl+T for a new tab) Create Array: a grid (counts,
    spacing, offsets, stagger, in place or centred) or a circle (centre typed or picked, angle or
    full circle, direction, rotate items); copies of footprints get unique references unless
    "Keep existing reference designators"; "Arrange selection" moves the selected items onto the
    array instead. Copies that would stack ask first.
  - These are also in the right-click menu (Position ▸ Move Exactly…, Position Relative To…;
    Create Array…) and the Arrange menu.
  - **Space** puts the local origin at the cursor (on the grid); the status bar shows X/Y, and
    dx/dy/dist from the local origin; its **r·θ** button adds polar coordinates (θ counter-clockwise).
- **Decoupling links** draw an amber dashed line from each bypass capacitor to a pin, on the
  capacitor's supply net, of the part it decouples. A link brightens while either end is selected
  and turns red when its part, its pin, or a shared supply net is missing. The **Decoupling links**
  toggle in the layer list hides them.
  - Each link comes from the capacitor's **Decouples** field: `U1`, or `U1:7` for pin 7. Set it in
    the properties panel (shown for two-pad parts), as a field on the symbols in KiCad's schematic
    editor (Update PCB brings it over), or with Arrange ▸ **Decoupling Links from Schematic…**:
    choose the project's `.kicad_sch` files (read in your browser, not uploaded) and confirm the
    suggestions, applied as one undo step.
  - Suggestions match each capacitor to the part it is drawn with on the schematic: inside the same
    box, the only candidate on its sheet (integrated circuits first), or the nearest on the sheet.
    Capacitors drawn as a bank away from every part are left unchecked. Small capacitors (below
    1 µF) drawn at one supply pin get that pin.
  - Without a pin in the field, a part's small capacitors pair one to one with its supply pins by
    least total distance on the board as placed, and bulk capacitors point at the nearest supply pin.
- **Your view is yours**: what you show and hide, the Display panel (inactive layers normal / dim /
  hide, ratsnest on all or visible layers, nets hidden from the ratsnest with a pad's, track's or
  zone's right-click **Hide Net in Ratsnest** (listed there; a click shows one again), object
  opacities), the active layer, the selection
  filter, the renderer, collapsed panels (click a panel's title), the grid, the polar display and
  where you were looking come back when you open the board again. They are kept on the server for your
  account and this board (a re-uploaded board starts fresh), never shown to the others; signed out, in this
  browser (with storage blocked the page works and forgets).
- **Download**: KiCad 10.0 format by default, through KiCad's own "Export for Older KiCad
  Version" (the editor first shows anything the export would approximate or drop and asks), or
  the native format of the KiCad nightly the core is built from (`(version 20261031)`, which KiCad
  10 cannot open).
- **Fabrication Outputs** (from the editor's ⋯ menu): Gerbers, drill files (Excellon or Gerber X2,
  with an optional drill map and report), component placement (ASCII, CSV, or Gerber), BOM,
  IPC-2581, ODB++, IPC-D-356, plots (PDF, SVG, DXF, PostScript, or PNG of the layers you list),
  GenCAD, HyperLynx, board statistics, and stackup, with KiCad's main dialog options. **Generate**
  runs KiCad's own exporters on the server against the live board (including your latest edits),
  exactly as `kicad-cli pcb export` would, and downloads the result; multi-file outputs (such as
  per-layer Gerbers or plots) download as a ZIP. Over HTTP, call `GET /api/boards/<id>/export/<command>`
  (`gerbers`, `drill`, `pos`, `bom`, `ipc2581`, `odb`, `ipcd356`, `gencad`, `hyperlynx`, `svg`,
  `dxf`, `pdf`, `ps`, `png`, `stats`, `stackup`) with `kicad-cli pcb export <command>` options as
  query parameters: pass switches as `name=true`, values as `name=value`, repeatable options
  multiple times, and variables as `define-var=NAME=value` (for example,
  `/export/gerbers?board-plot-params=true` or `/export/drill?format=gerber&generate-map=true&map-format=pdf`).
  If `kicad-cli` rejects a request, the endpoint returns HTTP 422 with `kicad-cli`'s error message.
- **Draw** (the board editor's toolbar, or pcbnew's shortcuts: **Ctrl+Shift+L** lines, **Ctrl+Shift+A** arcs,
  **Ctrl+Shift+C** circles, **Ctrl+Shift+P** polygons, **Ctrl+Shift+B** Bézier curves; a shortcut starts the tool
  with the first point at the pointer): pcbnew's drawing tools for lines, arcs, rectangles, circles, polygons,
  Bézier curves, ellipses, and elliptical arcs, drawn on the layer chosen in the hint card at the bottom of the
  canvas. Lines chain from the previous endpoint. Arcs follow the mode chosen in the hint card ("Center, Start,
  End", "Start, End, Midpoint", "Start, End, Center", "Tangent", or "Start, Direction, End"; in Tangent mode, click
  the end of a line or arc to continue from it). Shapes snap as in pcbnew: to the grid, to other items' points, and
  (lines, arcs, polygons, and curves) to 45° angles. Hold **Shift** to turn off snapping to other items' points.
  Hold **Ctrl** to leave the grid and free the angle of lines, arcs, polygons, and curves; rectangles, circles,
  ellipses, and elliptical arcs are free by default, so for them **Ctrl** snaps to 45°. **Backspace** removes the
  last point (on a line chain, the last committed segment), **End** finishes an arc or curve, **/** switches an
  arc's direction, **Ctrl++** and **Ctrl+-** change the line width, and **Esc** cancels the shape, then the tool.
  Each shape is one undo step, and collaborators see it as you draw.
- **Edit points** (select a line, arc, rectangle, circle, ellipse, elliptical arc, polygon, or Bézier curve):
  pcbnew's edit handles appear on the shape; drag one to reshape it. Handles snap as when drawing (**Shift** turns
  off snapping to other items' points; **Ctrl** turns off grid snapping and the 45° angle constraint). Shapes
  joined to the dragged point by geometric constraints move along, and **Esc** during a drag restores the handle.
  Each drag is one undo step, and collaborators' edits wait until the drag ends.
- **Properties** (in the board editor's Inspector): KiCad's Properties panel for the selected footprints,
  pads, tracks, vias, zones, and drawings. With multiple items selected, it lists their shared properties, shows
  "Mixed" where they differ, and applies each change to all of them as one undo step. Clear an override field to
  remove the override. Changing a pad's position moves its footprint, as in pcbnew. To add a footprint field or
  custom property, enter a name at the end of the Fields or Custom Properties group, then Add Field (or Add
  Custom Property); use the ⋯ menu on a row to rename or remove it.
- **Pad Properties** (right-click a pad ▸ **Properties…**, or press **E** with one pad selected): KiCad's Pad
  Properties dialog. Set the pad type, number, net, position, and angle; the padstack mode (for through-hole pads:
  Normal, Front/Inner/Back, or Custom) and each layer's shape, size, offset, corners, and trapezoid delta; the hole,
  post-machining, and backdrilling; copper and technical layers; zone connections and thermal reliefs; clearance
  overrides; and teardrops. KiCad's pad checks run as you edit: errors block **OK**; warnings do not. Custom pad
  shape primitives are kept unchanged (edit them in KiCad's footprint editor). A pad's right-click menu also has
  **Copy Pad Properties to Default**, **Paste Default Pad Properties to Selected** (works on several selected
  pads), and **Push Pad Properties to Other Pads…**, which applies the pad's properties to matching pads on the
  current footprint or on every footprint with the same library link. Each change is one undo step.
- **Edit Text and Graphics Properties** (from the board editor's ⋯ menu): KiCad's dialog for editing text,
  fields, graphics, and dimensions in bulk. Choose a scope (reference designators, values, other footprint fields,
  and footprint or PCB text, graphics, and dimensions), optionally filter by layer, parent reference designator,
  parent footprint library link, or the current selection, then set new values or reset them to the layer and
  dimension defaults from Board Setup. Leave a value blank or "Unchanged" to keep existing values. Applies as one
  undo step.
- **Board Setup** (from the board editor's ⋯ menu) includes KiCad's setup pages, saved where KiCad stores
  them (`.kicad_pro`, `.kicad_pcb`, or `.kicad_dru`). **Apply** runs KiCad's validation checks and saves the
  page's edits for everyone as a single undo step; changes take effect immediately in the server's DRC.
  - **Board Stackup**: Board Editor Layers (layer names, copper layer types, and technical and user-defined
    layers), Physical Stackup (copper layer count, thicknesses, materials, colors, and dielectric
    properties), Board Finish (copper finish, edge card connectors, and via protection), and Drill Chart.
    Removing copper layers or disabling a layer with items on it asks first; deleted board items share the
    same undo step, while footprint items on disabled layers are kept, hidden.
  - **Text & Graphics**: Defaults (line widths, text sizes, and dimension settings), Formatting (dashed lines
    and board defaults for added footprints), and Text Variables.
  - **Design Rules**: Constraints (minimum clearances, widths, and holes), Solder Mask/Paste, Net Classes
    (clearance, track width, via and µvia sizes, differential pair width and gap, PCB color, tuning profile,
    and net assignment patterns), Pre-defined Sizes (track widths, via sizes, and differential pairs),
    Microvia Stacks (stacked and staggered microvia presets), Zones (defaults for new zones and hatched fill
    offsets), Teardrops, Length-tuning Patterns, Tuning Profiles (impedance and delay settings per layer,
    assigned to net classes), Component Classes (assignment rules), Custom Rules, and Violation Severity.
  - **Board Data**: Embedded Files (files and fonts stored in the board).
  - In a project, Net Classes and Text Variables also update the schematic, and downloading the project
    includes the board's settings. **Custom Rules** edits the board's `.kicad_dru` and validates it with
    KiCad's **Check Rule Syntax**; the server's DRC applies the rules, and downloads and git commits include
    the `.kicad_dru`.

For a standalone board uploaded with a `.kicad_pro`, the editor's ⋯ menu includes **Download
Project File**. It downloads the `.kicad_pro` (including Board Setup changes) in the format
selected beside **Export**, or a zip with the `.kicad_dru` when the board has custom rules. If
KiCad 10.0 cannot represent some settings, the page lists what would be changed or lost and asks
first.

HTTP API: `GET /api/boards`, `POST /api/boards` (multipart: `pcb`, `pro`, `dru`, `title`, `by`),
`POST /api/convert` (multipart: `file`, another tool's board, `title`, `by`: `201 {id, url, report}`, or
`422 {error, report, messages}` when KiCad can't import it; up to two conversions at once, 10 minutes each),
`GET /api/boards/<id>`, `GET /api/boards/<id>/compat?target=10.0`,
`GET /api/boards/<id>/download?format=kicad10|native[&force=1][&seq=N]`,
`GET /api/boards/<id>/project-file?format=kicad10|native[&force=1][&seq=N]` (the `.kicad_pro`);
`GET /api/projects`, `POST /api/projects` (multipart: `zip`, or `files` with `paths`, a JSON list of
each file's path in the folder; `title`, `by`), `GET /api/projects/<id>`,
`GET /api/projects/<id>/files/<path>` (as uploaded), `GET /api/projects/<id>/schematic[?seq=N]` (the
schematic document's sheet files now, or rebuilt at an earlier seq: `{seq, files}`),
`GET /api/projects/<id>/download?format=kicad10|native[&force=1]`. A project's schematic is the
collaborative document `sch:<id>` on `/collab`.

### Autoroute

The board editor's **Autoroute** button (beside DRC) routes the board on the server: *Route All
Nets*, or *Route Selected Nets* (the nets of the selected tracks, vias, pads and footprints).
Existing tracks stay as they are. Everyone on the board sees the progress in the Inspector; the
routes arrive as one change by whoever started the run, so one undo takes the whole run back, and
the history lists it as "Autoroute: …". Anyone can cancel a run from the same button. Refill the
zones after routing (the router leaves the fills as they were).

How it works ([plans/autoroute.md](../plans/autoroute.md)): KiCad's own Specctra export writes the
board as a DSN design (what `kicad-cli pcb export specctra` writes, plus the board's minimum
clearance and track width, which KiCad's DRC applies but its DSN leaves out); the stock
[Freerouting](https://github.com/freerouting/freerouting) release (`freerouting.lock`, GPL-3.0, run
unmodified as a separate process on the image's Temurin 25 JRE, analytics off, no network
listener) routes it with the board's `.kicad_pro` and `.kicad_pcb` for its rules; KiCad's own session
import brings the routes back onto the board as it is by then (tracks only, no footprint moves; a
track someone drew meanwhile stays). The router seam is `server/src/router/`: another router plugs in
behind the same interface.

Without a browser (the ESP-XB2 board generator's path):

```bash
# Through a server: nothing to install but Node 22.18+
node scripts/autoroute/route.ts board.kicad_pcb --out routed.kicad_pcb --server https://sharedcopper.example.com
# On this machine: the core (a kicad-web-core.mjs/.wasm build), the jar and a Java 25 runtime
node scripts/autoroute/route.ts board.kicad_pcb --out routed.kicad_pcb --local \
  --core build/wasm/kicad/extra/core-harness --jar freerouting-2.6.0.jar --java java
```

Options: `--passes N` (default 100), `--time-limit <seconds>` (default 900), `--nets A,B`,
`--reroute` (the existing tracks may be replaced), `--no-optimize`, `--result <json>`,
`--require-complete` (exit 3 if connections are left). The `.kicad_pro` next to the board is sent
along. The server's endpoint is `POST /api/autoroute` (multipart `pcb`, `pro`, `options` JSON),
answering NDJSON progress lines and then the routed board.

### MCAD sync (SolidWorks and other IDX tools)

A board can be linked to MCAD tools ("peers"), each of which holds a copy of the board's mechanical
model: outline, cutouts, holes, stackup, component placements and outlines, copper, and keepouts.
Either side proposes changes, and the other side accepts or rejects each one
([plans/mcad-sync.md](../plans/mcad-sync.md)). From the MCAD side, footprints can be moved, rotated,
and flipped; the board outline changed; and copper areas (zones, filled copper shapes) and keepouts
added, changed, or removed, on any net the board already has. Tracks, vias, pads, and holes go to MCAD
read-only. Accepted MCAD changes go into the board as one change by whoever accepted them, which the
history lists as "MCAD changes (<peer>)".

On the board page, the **MCAD** section of the right dock (under History; the board menu's **Link MCAD
tool…** opens it) lists the linked tools and their waiting proposals, merged per tool into one card: each
change with its numbers (`+2.40, −1.10 mm · +90°`), checked unless it changed on the board since; Preview
shows the checked changes with History's diff; **Apply** puts them in for everyone (one Ctrl+Z) and answers
the rest no, then runs DRC. A toolbar badge shows while a proposal waits, on every page of the board
([docs/design/mcad-panel.md](design/mcad-panel.md)).

Linking the SolidWorks add-in gives a **link code**, shown once on the page: the add-in sends it on each of
its calls as `Authorization: Bearer <code>` (no code: 401, a wrong one: 403); the server keeps only its
SHA-256. An IDX 3.0 file tool (CircuitWorks) has no code and no program of its own: people download its
files and upload its replies on the board page.

Messages are ProSTEP IDX (EDMD) files: `idx-4.5` for SharedCopper's SolidWorks add-in and other IDX
4.x tools, and `idx-3.0` for older ones such as CircuitWorks. The board side is
`core-harness/src/mcad.h`, the format seam is `server/src/mcad/format.ts`, and the IDX backend is
`server/src/mcad/idx.ts`. The API is under `/api/boards/<id>/mcad`
([server/src/mcad/api.ts](../server/src/mcad/api.ts)):

```text
GET    /mcad                              the board's peers
POST   /mcad                              {name, format?: "idx-4.5" | "idx-3.0", link?: "api" | "file", by?}:
                                          link a peer -> the peer, and an "api" peer's link code (`token`)
GET    /mcad/status                       each peer against the board now (what it doesn't have yet)
PATCH  /mcad/<peer>                       {name}: rename
DELETE /mcad/<peer>
GET    /mcad/<peer>/messages[/<n>]        every message both ways, or one as the format wrote it
GET    /mcad/<peer>/review                its waiting proposals, merged, checked against the board now
POST   /mcad/<peer>/review/plan           {accept: [keys], proposals: [n]}: a History plan of accepting them
POST   /mcad/<peer>/review/answer         {accept, proposals, by, gid?}: apply them as one change, answer the
                                          rest no (409: the proposals changed meanwhile)
POST   /mcad/<peer>/upload                a file peer's file from the page (its proposal or answer)
POST   /mcad/<peer>/proposals/<n>/answer  {accept: [change ids], by}: apply them as one change, answer the peer

The peer's own calls (an "api" peer sends Authorization: Bearer <link code>):
POST   /mcad/<peer>/baseline?by=          the whole board (the peer takes it as its model)
POST   /mcad/<peer>/pull?by=              what changed since the peer's model, as a proposal (204: nothing)
POST   /mcad/<peer>/answer                the peer's answer to our newest proposal (IDX response)
POST   /mcad/<peer>/proposals             the peer's proposal (IDX) -> {n, summary: per change, does it apply}
```

### Importing files into a project (B3a)

Files changed in desktop KiCad go into a live project as edits: `POST /api/projects/<id>/files`
(the project page's ⋯ > **Update Files…** sends the same request). What it does with each file:

- **Sheets** (`.kicad_sch`): the schematic becomes what KiCad loads from them, as **one** op group on
  the schematic document (one version in its history, labelled with the author and the source).
  Items are matched by their UUIDs; items a file has no id for (junctions, wires, no-connect flags
  KiCad gave new ones on load) are matched by kind and place. Sheets the hierarchy no longer uses are
  removed, new ones added with their files. Sheets the request leaves out stay as they are.
- **`.kicad_pro`**: the project file is an item of both documents (`project-file`), so it changes as
  an op on the schematic and on the board: the board's design rules and net classes take effect
  there (DRC, the router, everyone's pages), recorded and restorable like any edit.
- **`.kicad_pcb`**: one op group on the board, as for the sheets.
- **Libraries, library tables and settings** (`.kicad_sym`, `.pretty/*.kicad_mod`, `sym-lib-table`,
  `fp-lib-table`, `.kicad_dru`, ...): replace the project's files. Every version is kept
  (`blobs/<sha256>`) and the import log (`GET /api/projects/<id>/imports`) says which import put which
  version in, and the document versions it made: a version's libraries are those of the newest import
  at or below it. Open pages reload them (once their own edits are on the server).

Paths are relative to the `.kicad_pro`'s directory; a zip or folder with the project's directory on
top works as is, and a file sent by name alone is the project's one file of that name
(`ESP-XB2.kicad_sym` is `lib/ESP-XB2.kicad_sym`, with a warning saying so).

Multipart fields: the files (`zip`, or `files` with `paths`, a JSON list; without `paths` each file's
own name is its path), and

| Field | |
|---|---|
| `base` | JSON `{"schematic": <seq>, "board": <seq>}` (either optional): the versions the files were made from. If the schematic (or, for a board file, the board) changed since, the import is refused with `409` and the versions in between; for a `.kicad_pro`, only a change of the board's project settings since `base.board` counts. Without `base`, no check |
| `force` | `1`: import anyway, replacing what changed since `base` |
| `dryRun` | `1` (or `?dryRun=1`): compute and check everything, change nothing |
| `source` | What the files are, for the history: `Update files (ESP-XB2@9e93807)` |
| `author` (or `by`) | Who, for the history |
| `remove` | JSON list of library or settings paths to remove |

The answer (`200`; `409` and `422` carry the same body with `error`):

```json
{
  "dryRun": false, "import": 1, "source": "ESP-XB2@9e93807", "author": "ESP-XB2 thread",
  "documents": {
    "schematic": { "doc": "sch:<id>", "seq": 0, "base": 0, "version": 1, "conflict": null,
      "summary": "Edited 105 symbols, drew 96 wires, and 265 other edits", "ops": 466,
      "added": 120, "removed": 60, "modified": 286, "projectSettings": true,
      "named": { "added": ["C33", "C34", "C35", "C36", "D9", "R45", "U8"], "removed": [], "modified": ["U1", "..."] },
      "exact": true, "differs": [], "matched": 0, "changes": [{ "kind": "add", "kiid": "...", "class": "SCH_SYMBOL", "ref": "U8", "parent": "esp-xb2-head.kicad_sch" }] },
    "board": { "doc": "<board id>", "seq": 99, "version": 100, "summary": "Changed the project settings", "ops": 1, "...": "..." }
  },
  "files": [{ "path": "lib/ESP-XB2.kicad_sym", "kind": "library", "action": "replaced", "bytes": 23480, "previousBytes": 17689 }],
  "versions": { "schematic": 1, "board": 100 },
  "warnings": [], "conflicts": null
}
```

`exact`: the document after the import saves exactly as KiCad saves the imported files (else
`differs` names the files that don't, and a warning says so). `409`: `conflicts.<doc>` is `{base, seq,
versions: [{seq, author, at, summary}]}`. `422`: the files can't be expressed as edits (KiCad can't read
them, or an item moved to another sheet file). An import is one version per document, so it is undone
by restoring the version before it (the History panel, or `GET .../history/<seq>/restore` applied by a
page). A `git push` (below) is imported through the same code, with the pushed commit's parent as `base`.

```bash
# What would change (nothing is changed)
curl -sS https://host/api/projects/<id>/files -F dryRun=1 \
  -F base='{"schematic": 0, "board": 99}' -F source='ESP-XB2@9e93807' -F author='ESP-XB2 thread' \
  -F 'files=@hardware/pcb/head/esp-xb2-head.kicad_sch;filename=esp-xb2-head.kicad_sch' \
  -F 'files=@hardware/pcb/head/esp-xb2-head.kicad_pro;filename=esp-xb2-head.kicad_pro' \
  -F 'files=@hardware/pcb/lib/ESP-XB2.kicad_sym;filename=lib/ESP-XB2.kicad_sym'
# The same without dryRun=1 imports them
```

Then **Update PCB from Schematic** (and Update Footprints, and DRC) from a terminal, as a collaborator
(the app's collaboration code and the core hosted in Node; Node 22.15+; `--core` can be the server's
own `/core/` files or a build):

```bash
node scripts/project/update-pcb.ts --project https://host/<org>/<repo> --core <dir> --dry-run
node scripts/project/update-pcb.ts --project https://host/<org>/<repo> --core <dir> \
  [--options '{"relink": true}'] [--update-footprints J2] [--drc] [--expect-board-seq N] [--out <dir>]
```

It prints KiCad's report, applies the update as one board group naming the schematic's seq (as the
page does), updates the footprints named from their library (the project's own libraries first),
runs DRC on the server with the board's rules, and checks that every footprint that was on the board
kept its place and every track and via is unchanged. A board whose footprints are not linked to the
schematic's symbols (KiCad would add each again) is refused until `--options '{"relink": true}'`
(pcbnew's "Re-link footprints to schematic symbols based on their reference designators").

### Git: clone, pull and push a project (B3b)

Every project is a git repository at its repo's address plus `.git`, `https://host/<org>/<repo>.git` (git's
smart HTTP; a renamed repo's old address redirects, and git follows it):

```bash
git clone https://host/<org>/<repo>.git          # the project's files, as KiCad 10.0 opens them
git pull                                          # live edits since, as new commits
git push                                          # your commits, imported as edits (one version per document)
```

- **The files** are the project download's: the `.kicad_pro`, the sheets and the `.kicad_pcb` saved for
  KiCad 10.0, and the project's libraries, library tables and settings, at the paths KiCad uses. Any
  other file (a README, `docs/`, `firmware/`, `.github/`, ...) can be pushed too: the repository keeps it
  as pushed (mode, links and all), SharedCopper's own commits carry it forward untouched, and it never
  enters the project's files or downloads (B3d).
- **Renders and README**: SharedCopper's drawings of the board's front (`pcb-front.svg`), its back
  (`pcb-back.svg`, mirrored), its 3D views (`pcb-iso-front.png`, `pcb-iso-back.png`), the root sheet
  (`schematic.svg`), and the board's 3D model (`pcb.step` for mechanical CAD, `pcb.stl` with copper,
  silkscreen and mask for viewing) are on branch `sharedcopper/renders` of the project's mirror, with
  `index.json` (which state they show) and a `README.md` (the board's size and layers, missing 3D models,
  errors). The branch is one commit with no parent, replaced whenever the drawings change, so no clone
  carries their history; it's made at each mirror sync (a fetch from SharedCopper draws nothing, and
  SharedCopper's own repository hides the branch). An STL over GitHub's 100 MB limit is exported again with a
  coarser mesh (0.5 mm, 60°), then also without the copper, silkscreen and mask, until it fits; the branch's
  `README.md` says so. A file still over the limit goes to the server's
  store instead (`<data>/projects/<id>/renders/<sha256>`; R2 on the hosted service), and the branch's
  `README.md` links it at `<PUBLIC_URL>/api/projects/<id>/renders/<file>`. Each release tag keeps its own
  renders and 3D model on the server (`refs/sharedcopper/releases/<tag>`, never pushed), listed in the
  branch's `README.md` and served at `/api/projects/<id>/releases/<tag>/<file>`; a tag named for an older
  version has them drawn for that version. The ESP-XB2 head board makes 1.7 MB of STEP and 2.8 MB of STL in about 2 s (the job worker's core
  with OCCT, `kicad-web-core-mcad`). `README.md` on master:
  - none in the repository: SharedCopper writes one, the project's title and its section;
  - with `<!-- sharedcopper:start -->` and `<!-- sharedcopper:end -->` lines: only the text between them is
    SharedCopper's (the drawings and the 3D model's "View STL" and "Download STEP" links, by the branch's
    name, a link to the branch for the details, and, with `PUBLIC_URL` set, a link to the project's page);
    the rest is yours;
  - without them: yours alone, never touched. Add an empty pair of the markers to have the section filled
    in again.

  The section is the same text for every edit (it changes only when the project gets a PCB), so on the
  host it always shows the newest drawings. When a push or a mirror's commit changes it, SharedCopper puts
  it back in its next commit for live edits, or in a commit of its own ("Update README") at a mirror sync;
  never on a plain fetch, so your next push doesn't need a pull first. SharedCopper's commits also remove
  `.sharedcopper/renders/`, where the drawings were kept on master before (B3d-2). The server prunes
  replaced drawings (`git gc --prune=1.day.ago`, at most daily per project).
- **The commits** come from the history: the upload, then one commit per named version, one per import
  ("Update files (<source>)"), one per stretch of edits (a new one after 30 minutes without an edit), and
  one for the live state when you fetch. A commit's author is whoever made most of its versions (the
  others as `Co-authored-by`), its date the last version's; the committer is `SharedCopper`. The message
  lists the versions and ends with the state (`SharedCopper-Schematic: <seq>`, `SharedCopper-PCB: <seq>`,
  `SharedCopper-Imports: <n>`). Commits never change once fetched: the same history gives the same SHAs,
  across restarts. A name given to a version after it was fetched doesn't rename that commit.
- **Tags**: each named version is an annotated tag (B3c), its name the version's name with what git
  doesn't allow in a tag name made `-` (`Rev A` → `Rev-A`), on the first commit that has that version,
  tagged by `SharedCopper` at the time it was named (`SharedCopper-Version: schematic <seq>` in the
  message). Tags never move or disappear: renaming a version adds a tag for the new name, and a second
  version with a name already used gets `<name>-2`.
- **A push** is taken only on `master`, as a fast-forward. One that changes the KiCad project must build
  on the commit for the live state: SharedCopper imports the project's pushed files (as `POST .../files`
  does) as one version of the schematic and one of the PCB, by the pushed commit's author, labelled
  `Update files (git push <sha>)`, and `master` becomes your commit, so your clone is clean. Everyone
  editing live sees the change at once (pages reload for library changes). One that changes only other
  files is taken as it is, even while others edit live (their edits come in SharedCopper's next commit,
  on top of yours).
- **Refused pushes** say why in git's output (`remote: ...`):
  - it changes the project and SharedCopper has changes you don't have yet (an edit since your last
    pull, even one made while you pushed): `git pull` (or `git pull --rebase`), then push again;
  - not a fast-forward (`git push --force`): pull, then push without `--force`;
  - a symlink or submodule in the KiCad project's files, a schematic file no sheet references, a
    second board, a deleted file the project still needs, or files KiCad can't read or the import can't
    express as edits (B3a's 422): fix the files, commit, and push again (only the pushed commit's files
    are checked, so a follow-up commit is enough);
  - another branch or a tag: SharedCopper only accepts pushes to `master`.
- **Sign-in**: git signs in with a token ([Access](#access-and-visibility)) as the password (any user name):
  `git clone https://<user>:<token>@host/<org>/<repo>.git`, or a credential helper. Fetching needs read,
  pushing write (an editor or owner of the repo's org); signed out, git is asked for credentials (`401`
  with `WWW-Authenticate: Basic realm="SharedCopper"`) unless the repo is public (a fetch).
- **Limits**: pushes and fetch requests are limited to `MAX_UPLOAD_MB`. A version KiCad 10.0 can't hold without loss can't be fetched
  (the fetch fails with what would be lost); download it with **Zip (Nightly)** on the project list instead. Projects only (a board
  uploaded alone has no repository yet). A push can't add a board to a project without one, rename a sheet
  file, or be merged with live edits (pull first).
- **The server** needs git 2.38 or later (the image has it; `git merge-tree --write-tree` merges mirrors) and runs git's own `git http-backend`; it
  refuses to start without git or with a hook it can't execute (`server/git-hooks/pre-receive`).

### Mirrors: GitHub or another git host (B3c)

A project can keep its repository (above) on GitHub, through SharedCopper's GitHub App, or on any git host
over HTTPS with an access token (GitLab, Gitea, Forgejo/Codeberg, or GitHub with a fine-grained token).
One mirror per project, set by an owner of the project's org through the API (signed in: a token as a
Bearer header):

```bash
# GitHub, through the App (installed on that repository; you signed in with GitHub and can push there)
curl -X PUT https://host/api/projects/<id>/mirror -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"kind": "github-app", "repo": "owner/name"}'
# Another host: its HTTPS URL and a token allowed to push (username: the host's, any for GitLab)
curl -X PUT https://host/api/projects/<id>/mirror -H 'Content-Type: application/json' \
  -d '{"kind": "token", "url": "https://gitlab.com/owner/name.git", "token": "glpat-...", "username": "oauth2"}'
curl https://host/api/projects/<id>/mirror                  # where, when, and how the last sync went
curl -X POST https://host/api/projects/<id>/mirror/sync     # sync now; answers the outcome
curl -X DELETE https://host/api/projects/<id>/mirror        # stop (nothing on the mirror is touched)
```

`branch` (default `master`) is the mirror's branch that follows SharedCopper's `master`. A new mirror
syncs at once; then each one syncs when its last sync is `GIT_MIRROR_EVERY_H` (24) hours old, and about
5 seconds after a version is named. The token never comes back from the API; it is kept encrypted with
`MIRROR_KEY_FILE`.

**A sync** makes the commits and tags up to the live state, fetches the mirror's branches, then:

- the mirror's branch is behind SharedCopper's `master` (or missing): SharedCopper pushes `master` to it;
- it is ahead (someone committed on the mirror, on top of SharedCopper's commits): its new commits are
  taken as a `git push` to SharedCopper is (above): the KiCad project's files imported, labelled `Update
  files (mirror <host/owner/name> <sha>)`, by the commit's author, other files kept as they are, and
  SharedCopper's `master` becomes that commit. Live edits since, and the README section if the commits
  changed it, follow in SharedCopper's commits on top, pushed in the same sync;
- they have **diverged** (commits on both sides) and the mirror's new commits change only files outside
  the KiCad project (docs, firmware, the README): SharedCopper merges them with its own
  (`Merge <branch> of <host/owner/name>`) and pushes the merge, a fast-forward for the mirror. Where both
  sides changed the README, the mirror's text wins and SharedCopper's section is written again on top;
- they have diverged otherwise: SharedCopper never force-pushes. Its `master` goes to a branch
  `sharedcopper/<date>` (US Pacific date; `-2`, ... when that branch can't take it as a fast-forward), the
  mirror's branch is left alone, and the project list says so. Merge that branch into the mirror's branch
  there; the next sync imports the merge;
- the mirror is ahead with project files SharedCopper can't import (a second board, say): nothing moves;
  the project list shows the reason. Fix it on the mirror (one more commit is enough).

Then every tag is pushed; a tag the mirror already has on another commit is refused and left as it is
(`status.tags.refused`). When the mirror's branch ends at SharedCopper's `master` (not diverged or
stuck), the renders branch `sharedcopper/renders` is drawn for that state if it isn't already and pushed,
forced: SharedCopper's only forced push, of a branch only SharedCopper writes. A mirror without it yet
gets it in a second push, after `master`, so a new GitHub repository makes `master` its default branch.
A render that may work later (the 3D model library out of reach) syncs once more 10 minutes later. The
project list shows each mirror's last sync on the project's card.

- **Who**: setting or removing a mirror needs admin on the repo (an owner of its org). A mirror through the
  GitHub App also needs the owner's own GitHub account to be able to push to that repository through the
  App's installation: they sign in with GitHub (or link it), and SharedCopper asks GitHub with their token
  (`403 Sign in with GitHub first` without one; `400 ... can't push to owner/name` or `... can't reach
  owner/name through SharedCopper's GitHub App` otherwise). This needs `GITHUB_CLIENT_ID` and
  `GITHUB_CLIENT_SECRET` to be the App's own client.
- **Limits**: no webhooks yet (they need a public URL): commits made on the mirror come in
  at the next sync. A push from SharedCopper starts no CI (GitHub Actions, GitLab CI, Forgejo Actions):
  the mirror's workflows now pass through SharedCopper's commits, but every commit SharedCopper writes
  says `[skip ci]`, and these CIs skip a push whose newest commit says so. Your own commits run CI as
  usual.
- **Startup**: a server with a project mirrored through the App refuses to start without
  `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY_FILE`, and one with a token mirror without
  `MIRROR_KEY_FILE` (a changed key can't read the stored tokens: set those mirrors again).

| Variable | Default | |
|---|---|---|
| `GITHUB_APP_ID` | (none) | The GitHub App's App ID (its settings page). Both or neither with the next one |
| `GITHUB_APP_PRIVATE_KEY_FILE` | (none) | Path to the App's private key (`.pem`, as GitHub downloads it), e.g. a Docker secret at `/run/secrets/github-app.pem`, readable by uid 1000 |
| `GITHUB_API_URL`, `GITHUB_URL` | `https://api.github.com`, `https://github.com` | For GitHub Enterprise Server: its API (`https://<host>/api/v3`) and web origins |
| `MIRROR_KEY_FILE` | (none) | Path to a file with 32 random bytes, base64 (`openssl rand -base64 32`): encrypts the tokens of token mirrors. Needed only for those |
| `GIT_MIRROR_EVERY_H` | `24` | Hours between a mirror's syncs (more than 0) |

**Setting up the GitHub App** (once per server; github.com → Settings → Developer settings → GitHub
Apps → New GitHub App, or the organization's own settings for an org-owned App):

- **GitHub App name**: unique on GitHub, e.g. `SharedCopper Sync (<your server>)`; **Homepage URL**: the
  server's URL or `https://github.com/sharedcopper/sharedcopper`.
- **Callback URL**: none; **Request user authorization (OAuth) during installation**: off; **Webhook**:
  **Active** unchecked (no webhook yet).
- **Repository permissions**: **Contents: Read and write**; **Metadata: Read-only** (required). Nothing
  else: no account or organization permissions, no events.
- **Where can this GitHub App be installed?**: Only on this account.
- After **Create GitHub App**: note the **App ID**; under **Private keys**, **Generate a private key** and
  put the downloaded `.pem` on the server as a secret file (never in git); set `GITHUB_APP_ID` and
  `GITHUB_APP_PRIVATE_KEY_FILE`.
- **Install App** → the account → **Only select repositories**: the repositories projects mirror to.

Deleting: in the app, each row of the board list has Delete (a project's board goes with its project, so
it has none of its own), confirmed inline in the row; the editor has Delete board… or Delete project… in
its ⋯ menu, confirmed in a dialog. Deleting needs admin on the repo (an owner of its org). `DELETE /api/boards/<id>`
and `DELETE /api/projects/<id>` (the project's board and schematic go with it) answer
`200 {"deleted": [{"kind": "project"|"board", "id", "name", "title"}], "trash": "<folder>"}` (a project
first, then its board). A board that belongs to a project answers `409` naming the project; an unknown id
`404`. Pages open on it say "This board was deleted. An admin can restore it." (or project), with a link back to the list, and stop; the id then 404s everywhere and
leaves the lists and the `/health` counts.

## Storage and restarts

`/data` holds (the seams behind each: [design/seams.md](design/seams.md)):

- `sharedcopper.db` (with `sharedcopper.db-wal` and `-shm` while the server runs): the metadata database
  (SQLite): every board and project (name, title, who uploaded it and when, a project's sheet hierarchy and its
  board), each project's file list, its import log, the named versions, the git remote's commit mapping, and the
  trash's records. Its schema is migrated at start-up.
- `boards/<id>/`: the board's upload as sent (`upload.kicad_pcb`, `upload.kicad_pro`), its canonical save at
  seq 0 (`base.kicad_pcb`), the op journal (`journal.jsonl`, one line per accepted edit, the source of truth) and
  the newest snapshot.
- `projects/<id>/`: `blobs/<sha256>` (every version of the project's files, the upload's and each import's, by
  SHA-256; the file list says which version each path has now), `sch/` (the schematic as a document: `base.json`,
  every sheet file at seq 0 and the `.kicad_pro` for its ERC exclusions, `journal.jsonl` and the newest snapshot,
  as a board's; projects from before M9 get their `sch/` the first time they open) and `git/` (below). The
  project's board is a board like any other.
- `models3d/`: the git renders' 3D models (B3d-2): `packages3D/<commit>/` (KiCad's library models fetched so
  far, as the library lays them out) and `scenes/<build>/` (each model turned into KiCad's `.3dc` scene by this
  image's models module, by the model file's SHA-256). A cache: it can be deleted while the server is stopped, and
  is fetched and made again as needed.
- `trash/` (below).

A document (a board, or a project's schematic) opens on its first use from its snapshot plus the journal entries
after it, and closes again once no page, request or job has used it for `DOC_IDLE_S` (10 minutes; its snapshot is
written first), so the server's memory follows the documents in use. A clean stop (`SIGTERM`) snapshots
everything; after a crash (`SIGKILL`) the journal replays the edits since the last snapshot, and a torn last line
is cut off the file.

History (B1) adds, per board and per schematic (`sch/`): `journal.idx` (the byte offset of each journal line, so
the server reads old edits on demand instead of holding the whole journal in memory) and
`checkpoints/<seq>.kicad_pcb` (`.json` for a schematic: a permanent save every `CHECKPOINT_EVERY` edits). The
journal's format is unchanged: a data dir from before B1 opens as it is, `journal.idx` is built from the journal on
first open (rebuilt whenever it is missing or behind), and checkpoints are kept the first time a rebuild of an old
version passes their seq. Cost-based checkpoints (B1c) add `journal.cost` (each edit's apply time, 4 bytes,
measured when it is accepted, or for older edits the first time a rebuild replays them) and write checkpoints
gzipped, `checkpoints/<seq>.kicad_pcb.gz` (`.json.gz`); checkpoints written before stay as they are and still load.
`journal.idx`, `journal.cost` and `checkpoints/` can be deleted while the server is stopped (or left out of a
backup): they are rebuilt from the journal (the costs as edits are replayed). A board also gets
`project-files/<seq>.kicad_pro` (B3a): its project file after each edit that changed it (a board's save holds no
design rules), so an old version is rebuilt with the rules it had; keep it in backups.

The git remote (B3b) adds, per project, `git/repo.git/` (a bare repository: the commits SharedCopper made and the
ones pushed to it); the database maps each commit to the document versions it stands for (`master` follows its
newest). Keep both in backups: a pushed commit exists only there, files outside the KiCad project (a README,
firmware, docs) exist only there, and commits made again from the history would get new SHAs wherever a fetch had
ended a stretch of edits. Removing `git/` (server stopped) makes the commits again from the history at the next
fetch, with new SHAs where they differ, and loses those other files (a mirror keeps its own copy). The repository appears the first time someone clones
or fetches the project.

### Data dirs from before the repo model

Accounts and repos (plans/accounts-phase2.md) started the database over: there is no migration from an older data
dir. A server started on one stops at start-up (`... is from before the repo model ...`, or, for a data dir from
before hosting phase 1, `... has boards/ but no sharedcopper.db ...`). Keep the old data dir as a backup (take each
project out first: its git remote, or a download) and start with an empty `/data`.

### Organizations and uploads

Every project and board belongs to a repo, and every repo to an organization: an upload names the org it goes into
with an `org` field (its slug; `-F org=<slug>` with curl; without one, the uploader's personal org). Uploading
needs a sign-in and editor or owner in that org (an org they aren't in: 404, as one that doesn't exist). Each
user's personal org is named after them at sign-up.

**The first account**: while a server has no users, it prints a one-time setup code at start (kept in
`<data>/setup-code`, so a restart prints the same one):

```
accounts: no users yet; the first account needs the setup code <code>: https://app.example.com/setup/<code> (...)
```

Open that link (`docker logs sharedcopper`), then sign up on the page it leads to: that account is the server's
admin, and the code is deleted. A sign-up without it is refused, so whoever finds a new server first can't make
themselves its admin. `admin.ts user add --admin` (below) needs no code, and makes it unneeded. After that
(`SIGNUP=invite`), new accounts need an invite link an admin makes (`/settings`, or below). Beside the running
server, on the same data dir, an admin can also make users (and so their orgs), invites and memberships:

```bash
docker exec sharedcopper node server/src/admin.ts user add --email you@example.com --name "Your Name" --login you --admin
# {"user":"...","org":"you"}
docker exec sharedcopper node server/src/admin.ts invite create --uses 1 --days 7
# https://app.example.com/join/<code>   (the code alone without PUBLIC_URL)
docker exec sharedcopper node server/src/admin.ts member add --org you --email them@example.com --role editor
# {"org":"you","user":"...","role":"editor"}
```

Organization owners invite people who already have an account to their org by handle (the org's page); they
accept on their home page.

### Access and visibility

Every request is someone's: their session (the pages), or a token (scripts and git: an API key, `scp_...`,
made signed in with `POST /api/auth/api-key/create` `{"name": "..."}`; sent as `Authorization: Bearer <token>`,
or as git's password). What they may do in a repo comes from their role in its org:

- **viewer**: read (pages, files, downloads, history, exports, `git fetch`; on the WebSocket a read-only
  watcher whose edits and jobs are refused);
- **editor**: and write (edits, imports, uploads into the org, version names, `git push`);
- **owner**: and admin (the repo's settings, `PATCH /api/repos/<org>/<repo>` `{name, description,
  visibility}`; mirrors; deleting; the org's settings).

Server admins read everything. Per-repo collaborators are still to come. A repo someone can't read answers
`404`, as one that doesn't exist; a write they may not make, `403` (`401` signed out). Lists show what they can
read; `GET /api/repos/<org>/<repo>/access` says what they may do there. Each user's view of a document (zoom,
layers, grid) is kept on the server (`/api/viewstate/<key>`); signed out, in the browser.

A repo is **public** (readable signed out, and by everyone signed in) only when all three allow it: the server
(`PUBLIC_REPOS=allow`), its org (the org's setting `allowPublicRepos`, which its owners change, personal orgs
too; turning it off makes every public repo there private at once) and the repo (`visibility: "public"`).
`defaultVisibility` (an org setting) is what a new repo gets. The org settings change through better-auth's
organization update, `POST /api/auth/organization/update` `{"organizationId": "...", "data":
{"allowPublicRepos": false}}`.

The CLI scripts (`scripts/project/update-pcb.ts`, `scripts/exchange/exchange-footprints.ts`) sign in with a
token in `SHAREDCOPPER_TOKEN`.

### Caching

Each response says how caches may keep it (`server/src/http.ts`): the app's hashed files forever, the shell
and libraries revalidated, anyone's own or private data never (`private, no-store`). A public repo's data
(its info, files, raw files, imports) is the same for everyone: `public, max-age=0, s-maxage=60,
stale-while-revalidate=300` with `Cache-Tag: repo-<id>,org-<id>`, and no cookie, so a CDN in front of the
server (Cloudflare) can keep it for a minute; a file by its hash is `immutable`. Whatever is per user comes
from its own request (`/access`, `/api/auth/get-session`). When who may read a repo changes (its visibility,
or its org's settings), the server purges those tags (`CACHE_PURGE`); a purge that fails is reported (the
change stands: `502 saved, but the edge cache wasn't purged`). On Cloudflare, purge by tag works on every
plan (since 2025-04-01; Free: 5 purge requests a minute, 100 tags each), and caching `s-maxage` responses
needs a cache rule making those paths eligible.

The classes (`cacheHeaders`), from the browser through the edge to the server:

| Class | `Cache-Control` | What |
|---|---|---|
| immutable | `public, max-age=31536000, immutable` | The app's hashed files (`/assets/`), files by their hash |
| shared | `public, no-cache` | The core, libraries and fonts: the same for everyone, revalidated by ETag |
| shell | `no-cache` | The pages' HTML |
| public | `public, max-age=0, s-maxage=60, stale-while-revalidate=300` + `Cache-Tag` | A public repo's data |
| private | `private, no-store` | Everything per user or private: sessions, `/api/auth/*`, private repos, view state, git |

**The Cloudflare cache rule** (Caching › Cache Rules) for the server's hostname: when *Hostname equals
`<host>`*, **Eligible for cache**, Edge TTL **Use cache-control header if present, bypass cache if not**,
Browser TTL **Respect origin TTL**. Cloudflare then caches only what the server marks `public` (and never
`private`/`no-store` answers, whatever the path), and `CACHE_PURGE=cloudflare` purges by tag. Without the rule,
Cloudflare caches only static file extensions by its defaults, and public repo data isn't cached at the edge.

### Backups

Stop the container and copy `/data`, or, while it runs, copy the database with SQLite's `VACUUM INTO` (consistent
while the server writes) next to a copy of the rest:

```bash
docker exec sharedcopper node -e "new (require('node:sqlite').DatabaseSync)('/data/sharedcopper.db').exec(\"VACUUM INTO '/data/sharedcopper-backup.db'\")"
```

then copy `/data` without `sharedcopper.db*` and with `sharedcopper-backup.db` (restore it as `sharedcopper.db`).
A plain copy of `sharedcopper.db` while the server runs can miss what is still in `sharedcopper.db-wal`.

### The trash

A delete moves, never removes: `/data/trash/<UTC time>-<kind>-<id>/` (e.g.
`20261125T213045Z-project-0a1b2c3d4e`) holds the directories as they were, at their paths in `/data`
(`projects/<id>/`, `boards/<id>/`), and the database records the deletion. To restore one, stop the container, move
the directories back, remove the emptied folder, and start it again: at start-up the server finds the directories
back in place and lists them again (the log says `trash: board <id> (...) is back in boards/<id>: restored`):

```bash
t=/data/trash/20261125T213045Z-project-0a1b2c3d4e
for d in "$t"/projects/* "$t"/boards/*; do [ -e "$d" ] && mv "$d" "/data/${d#"$t"/}"; done
rm -f "$t/deleted.json" && rmdir "$t"/* "$t"
```

Nothing empties the trash; remove a folder from it by hand (server stopped) to free its space for good: the server
then forgets what it held.

## Verified (2026-11-21, on sentinel)

First published image: `ghcr.io/cinderblock/sharedcopper@sha256:d42d22a892ba8cc4cdfa20fa42cac6ae5a704adf46e51b702af46129d3c83416`
from commit `2cb9b9c` (cold CI build 36 min). `scripts/deploy-test.sh` (the image, a fresh volume,
two headless Chromium clients) passes on that image, on the
ESP-XB2 head board (KiCad 10.0, 65 footprints):

- upload through the list page; both browsers open it (~0.7 s) and render it
- Alice drags C14 with the mouse: at Bob 166 ms after mouse-up; Bob sets R41's Value in the
  properties panel: at Alice 86 ms after Enter; the browsers' and the server's saves are identical
- DRC on the server: 99 violations, 157 unconnected (184 ms). KiCad 10.0.8 on the downloaded
  file: 98 / 157. The difference is one check KiCad 10 doesn't have: master's
  `copper_outside_board` flags C31 pad 1 [VLED]. Every other check type matches count for count.
- download for KiCad 10.0 through the UI: `(version 20260206)`; KiCad 10.0.8's `kicad-cli` loads
  it, re-saves it and runs DRC without errors. Diffed against the original (both re-saved by
  KiCad 10.0.8), only the edits show: C14's `(at …)`, R41's Value, plus R41's `fp_rect` corner
  order (same geometry; the protobuf issue in `ISSUES.md`). An unedited board round-trips to
  exactly what KiCad 10.0.8 writes, except `generator_version` ("10.99").
- `docker restart`: healthy again in 7 s, same seq, same content, same download bytes; one more
  edit, then `docker kill -s KILL` and start: the journal brought it back (same seq and bytes)

The KiCad 10 check alone: `scripts/compare/v10-check.sh --original <board> <download>`
(official `kicad/kicad:10.0.8` image, by digest).
