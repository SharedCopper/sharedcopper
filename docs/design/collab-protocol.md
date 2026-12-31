# Collaboration protocol (M2)

How two or more browsers edit one board live through the document server. Implemented in
`core-harness/src/collab.{h,cpp}` (the core side), `server/` (the server) and `app/src/collab/`
(the client). Wire types: `app/src/collab/protocol.ts`. Results: [m2-results.md](../build/m2-results.md).
Background: feasibility report §3.4–3.4b.

## Model

- **Server-authoritative.** One session per document on the server holds the canonical board in
  the same wasm core the browsers run (identical code, so applying the same op gives the same
  board everywhere). It sequences, validates, journals and broadcasts.
- **Optimistic clients.** A local edit is a commit in the client's own core first (0 ms); the
  server's answer arrives later and is reconciled.
- **Ops are item states.** KiCad's model is state-based (a commit says "item X now looks like
  this"), so an op carries the item's state, not a delta like "moved by (dx, dy)".

## Ops

Captured from a local commit by `CAPTURE_COMMIT` (a `BOARD_COMMIT` subclass): one op per
top-level board item (a footprint, track, via, arc, drawing, zone, ...). A pad or field edit is an
edit of its footprint (as KiCad's own undo stack treats it).

```ts
{ kind: "add" | "modify" | "remove", kiid, type,
  before?: state, after?: state,      // base64 of KiCad's protobuf (BOARD_ITEM::Serialize, an Any)
  props?: string[],                   // modify: KiCad property names that changed
  complete?: boolean }                // setting `props` on `before` reproduces `after` exactly
```

- **Payload**: the item's KiCad IPC-API protobuf (the `SERIALIZABLE` path). It round-trips
  52,125 of 52,136 items of the 10-board corpus byte-identically in KiCad's own file format
  after KiCad patches 0022 and 0105–0107; the other 11 are board-level groups, which the
  prototype refuses (`ISSUES.md`).
- **Property list**: `KICAD_DIFF::DiffItemProperties` (KiCad's merge engine) between the commit's
  pre-edit copy and the item after. A move gives `["Position X", "Position Y"]`, a reference
  edit `["Reference"]`. `complete` is checked, not assumed: the core applies the properties to a
  copy of the old item and compares KiCad's s-expression of the result with the new item.
- **Applying** (`CollabApply`): all ops are validated first, then applied in one `BOARD_COMMIT`
  the way the IPC API's CreateItems/UpdateItems/DeleteItems handlers do: footprints are replaced
  (remove + add), other items `CopyFrom`; a `props` op sets only the named properties (KiCad's
  merge applier). Flags `SKIP_UNDO | SKIP_TEARDROPS`; there is no frame, so no automatic zone
  refill. Remote ops never enter a local undo stack and never trigger local side effects. (A
  local edit's own side effects, e.g. teardrops, are captured with it and travel as ops.)
- Markers (DRC results) and nets are never ops: markers are job results, nets are by name.

## Sequencing and validation (server)

- Each accepted **op group** (one local commit) gets the next `seq`. Groups are all-or-nothing.
- Validation: an `add` needs an unused KIID (its children's too); a `modify`/`remove` needs a live
  top-level item, so an edit of something deleted meanwhile is **rejected**; the state must be of
  the same item and type.
- **Concurrency rule.** A group carries `baseSeq`, the last seq its client had applied. A
  `modify` of an item that *another* client changed after `baseSeq` is merged **per property**:
  only the op's `props` are applied, taking their values from its `after` (last writer wins per
  property). If the property list is not `complete`, the whole item is replaced (last writer wins
  per item). Otherwise (no concurrent change) the item is replaced by `after`.
- The broadcast carries the **canonical result**: each item as the server holds it after the
  apply. Every client sets its copy to that state, so all converge on the server's board.
- **Journal**: one JSON line per accepted group (seq, gid, clientId, author, baseSeq, at, the ops as
  applied, source, summary) in `<journal>/<doc>.jsonl`; `--resume` replays it onto the loaded board at
  start-up. The session reads it on demand (History, below).
- **Groups computed from another document** (M10: Update PCB from Schematic) carry `source: {doc,
  seq, what}`, e.g. `{"doc": "sch:<project>", "seq": 42, "what": "Update PCB from Schematic"}`: the
  board group was computed from the project's schematic exactly as the server held it at seq 42 (the
  page sends it only once its own schematic edits are acknowledged, and takes the netlist inside the
  schematic session's queue). The server rejects a source seq that document has not reached, journals
  `source` with the group and broadcasts it; replay and undo treat the group as any other.
- **Assign Footprints** (M10 b) keeps the footprints a user picks in the page until Apply, as CvPcb
  keeps them until it hands them to eeschema; Apply is one schematic op group (every symbol whose
  Footprint field changes, all instances of a reused sheet's symbol), so it undoes in one step. The
  footprint list is read-only data (`/fplib/fp-info.json` and the project's libraries): nothing about it
  travels as ops.
- **Placement links on the schematic** (M10 h, B10) are derived, never sent: each page works them out from
  its own copies of the schematic and the board (the symbol's `Decouples` or `Near` field, else the
  footprint's, ended where the board's link ends). The only edit is the field itself: the pick tool sets
  the symbol's field as one schematic op group, as the Properties panel would; the board takes
  it with Update PCB ("Update footprint fields from symbols"), so the footprint field stays the board's
  source. Copies that hold the same documents list the same links (the smoke checks it).
- **Saves are canonical**: every copy saves with `CTL_TRACKS_IN_RELOAD_ORDER` (KiCad patch 0023):
  tracks are written in the order a reload would number their nets, not by in-memory net code,
  so copies loaded at different times (and `kicad-cli` re-saving the file) write the same bytes.

## Client reconciliation (rebase)

The client keeps its **pending** groups (sent, not yet echoed) and, for each item they touch, the
last **server-confirmed** state.

- **Server group from someone else**, item untouched by pending ops: apply the canonical state.
- **Item with pending ops** (or our own echo): set the item to the server's state, then re-apply
  the pending ops on it in order (per property when `complete`, else whole state). An op on an
  item the server has deleted is skipped; the server will reject it.
- **Own echo**: the group leaves the pending list; if the server's state equals ours (the usual
  case) nothing is applied.
- **Reject**: the group leaves the pending list and the undo stack; its items go back to the
  confirmed state, then the remaining pending ops are re-applied. If someone else deleted one of its items
  before the server had it, the group is **made again** without that item (see "Connection loss and resume"),
  sent, and keeps its place on the undo stack. Edits of a board remake the teardrops they touch, so without
  this two people's edits at one moment could lose one of them. What our later pending groups set stays theirs.
  A sheet's wires are different: an edit that broke a wire has its pieces as items of their own, and if the wire is
  gone they mean nothing, so such a group is refused whole.
- **During a drag** incoming groups are held and applied right after the drag's own commit, so
  the dragged items don't jump under the pointer. All core work (local edits, server groups,
  undo) goes through one queue.

## Geometric constraints and locks

- **The solver runs once, in the client that edits** (`core-harness/src/constraint_solve.h`): KiCad's constraint
  solver (planegcs) moves what a constraint ties to the edited items inside the edit's own commit, where pcbnew
  solves (a move as it goes, rotate, flip, Move Exactly, property edits). Those moves are ordinary `modify` ops of
  the same group, so every copy takes them as states and one undo puts all of them back.
- **Nobody else solves**: the server, other clients, undo, redo, and the journal's replay only set states. The
  result never depends on two solvers agreeing.
- **Two clients in one cluster** merge per property like any other items. The result can leave a constraint
  unsatisfied, the same on every copy; the cluster's next edit solves it again.
- A constraint (`PCB_CONSTRAINT`) is a board item of its own, so adding, changing, and removing one are ordinary ops.
- An edit that leaves one of its items' constraints unsatisfied stands, and its answer carries `notice` (pcbnew's
  warning) for the status bar. While constraints hold a drag short of the pointer, the presence box shows where the
  items are, not where the pointer is.
- **Toggle Lock** (`editLock`, pcbnew's `modifyLockSelected`) is one group for all the items it changes.

## Connection loss and resume

A page left open must never need a manual refresh (`plans/collab-reconnect.md`).

- **Keepalive**: the server pings every socket (WebSocket protocol ping) every 30 s, which keeps
  proxies from closing idle connections (Cloudflare: 100 s), and terminates a socket that missed
  the previous ping. Browsers answer these pings themselves, even in throttled background tabs.
- **Heartbeat**: the client sends `ping` every 15 s; if the previous one is unanswered after 10 s
  the socket is dead (sleep, network change, half-open proxy). Judged by the outstanding ping, not
  by idle time, so timer throttling in a background tab is not mistaken for a dead link.
- **Reconnect**: backoff from 0.5 s doubling to 10 s (jittered); at once when the tab becomes
  visible again or the browser comes back online. Edits made while down stay pending, nothing is
  sent until the resume is applied (so groups reach the server in order), and the status bar shows
  `Reconnecting (why) · n waiting to sync`.
- **Resume**: the hello carries `resume {seq, gid, pending}`: the last seq applied, that group's
  gid and the gids of the unacknowledged groups. If the server's group at `seq` has that gid, the
  welcome carries `resume {accepted, items}` instead of the board: the pending gids it had already
  sequenced (their echo was lost), and the current state of every item changed after `seq`. The
  client forgets the accepted groups and resends the rest: as they are when nothing changed, or else
  made again. The server applies a gid at most once. A new connection with the same `clientId`
  replaces a stale one.
- **Made again** (`CollabSession.remake`): once others have changed something, the client's copy becomes the
  server's, and each waiting group is applied to that as a new edit, under its own gid: the properties it
  changed, without the items that are gone. On a board that is `collabRedo()` in the core, which leaves out
  what only followed from the edit, its teardrops and zone fills, and makes them anew. (Resent as they were,
  a group that replaced a teardrop someone else had replaced too was refused whole, and a fill came from a
  board that was no more.) A group with nothing left is refused, and the page says so.
- **Closed or crashed meanwhile** (`app/src/collab/unsent.ts`): groups the server hasn't answered for are kept in
  the browser's IndexedDB (at once when offline, after 1.5 s otherwise), per account and document. A page holds
  a Web Lock while it lives; the next page on the document takes the groups whose lock is free, asks the server
  with `known {rid, groups: [{gid, baseSeq, baseGid}]}` which it has and which are of another history, and
  makes the rest again. The home page lists documents with waiting edits. Without Web Locks (an insecure
  origin), leaving with waiting edits asks first.
- **Idle close** (hosting phase 1, `server/src/doc-host.ts`): a document with no client, request or running job
  for `DOC_IDLE_S` (10 minutes) is closed on the server, its snapshot written first, and reopens on its next
  use (a hello, a request, a git fetch) from that snapshot and its journal. A resume works across it as across
  a restart: the journal answers which gids were sequenced and what changed since `seq`. Its last DRC and ERC
  reports are not kept (a reconnecting page keeps its own).
- **Reload**: if the resume point is not in the server's history (its data was reset), or the
  server's `revision` (its build) differs from the one the page started with (a deploy), the
  page reloads itself; after a deploy only once its pending edits are on the server. The view
  (viewport, layers, panels) comes back from this browser's view-state store.

## Deleted documents

`DELETE /api/boards/<id>` or `/api/projects/<id>` (a project takes its board and schematic with it; the
app sends it from the board list's Delete or the editor's Delete board… / Delete project…)
moves the files to the trash (`server/src/trash.ts`) and unloads the open documents. Each client gets
`deleted {doc, what: {kind, id, name, title}}` (`what`: the board, or the project that took it), then
its socket closes with code **4410** (`document deleted`). The client stops for good: no reconnect, and
the page says "This board was deleted. An admin can restore it." (or project) with a link back to the list. Either signal alone ends the
session. A hello naming a document in the trash (a page that was offline at the time, or opened later)
gets the same `deleted` and close, never "no document", so a page left open cannot loop on reconnects.
Edits pending at that moment are dropped with the document.

## Undo (per user)

Each client undoes **only its own** groups, as new ops against the current state:

| Undone op | Inverse | If the item changed since |
|---|---|---|
| add | remove | skipped if someone already deleted it |
| remove | add the `before` state | skipped if the KIID is back |
| modify | set **only the op's `props`** back to their `before` values (`complete`), else the whole `before` | skipped if deleted |

So undoing a move after a collaborator renamed the same footprint moves it back and keeps the new
name; undoing a move after a collaborator moved it again writes the old position back (the undo
is the newest write of those properties). Redo is the inverse of the undo, the same way. The
inverse goes through the server like any edit (it can be rejected or merged).

## Presence (ephemeral)

`{ cursor: {x, y} nm, selection: kiids, boxes: [x, y, w, h][], drag: { kiids, bbox, dx, dy } | null,
route: { net, layerName, tracks: [{layer, width, pts}], vias: [{x, y, d}] } | null }`,
relayed to the other clients, never journaled, sent at most every 30 ms. A remote drag shows as a
dashed box where the items will land (the items themselves move only on commit). A route in progress
(M4: KiCad's router in the sender's core) sends the router's preview, the head and every track it
shoved, which the others draw in the sender's colour until the route is committed. Joiners get the
current presence in `welcome`.

Someone's reserved area (`area: {sheet?, box} | null`) is presence too, so it lasts as long as their
page. Only the pages act on it (`app/src/collab/areas.ts`, `CollabSession.guard`): a change to what
is selected in it, or to what someone is dragging, is taken back with its inverse ops before it is
committed, and made again if the user says so. The server applies any edit it is sent.

## Interactive tools (M4)

Routing and router drags run in the sender's core like a drag: the client holds incoming server
groups while the route is in progress (so the router's world doesn't change under it) and applies
them after the route's commit. The router commits once per route (KiCad's `ROUTER::CommitRouting`),
through a capturing commit, so a route is one op group: adds of the new tracks and vias, and
removes/modifies of what it shoved or replaced. A drag 45° re-creates the dragged segments (new KIIDs),
as pcbnew does. The router's world is resynced from the board before the next route whenever anything
else changed the board (a board listener). Undo of a route is the inverse group, as for any edit.

Zone fills are derived data but travel as data: a fill is a commit that modifies the zones, and a
zone's protobuf state carries its filled polygons, so applying the op gives every copy the same fill
bytes (no copy refills on its own). A client fills locally (B) and sends the zones' new states like
any edit, or asks for a **fill job** (`job {kind: "fill"}`): the job worker fills a snapshot at the
current seq; if the session is still at that seq the zones' states are applied as a group from
`clientId: "server"` (journaled and broadcast like any group), otherwise the job runs again on the
newer snapshot. The job's `job` messages carry `fill: {seq, zones, changed, ms}`. A zone drawn in
progress goes out as presence `polygon: {points, leader}`.

The zones that an edit leaves stale are normally filled by the client that made it, in the edit's own group. Where
that would take longer than 250 ms (going by what they took before, or the size of their fills), the group goes out
without them and `fillLater {zones}` follows (`plans/b9-remote-compute.md`). The server gathers these until no edit
has left any for 400 ms, 3 s at the most, and fills them as a job on a snapshot. Fills are applied as a group
`fill-auto-…` by the author of the edit they follow, and history marks its version as following (`follows`). A zone
that was itself edited meanwhile is filled again instead. The `job` messages have `auto: true`. The client
that made the edit adds the fill to the edit's entry on its undo stack, so one undo takes back both exactly, if
nothing else changed the board in between; otherwise an undo leaves the zones stale as an edit does. Automatic checks
wait until nothing is left to fill. A client that is offline fills them itself.

A footprint placed from a library is an `add` op whose state is the whole footprint (pads,
graphics, fields, its `LIB_ID`), so collaborators never need the library; "update from library" is
a `modify` (or remove + add) of the footprint like any edit. A footprint being placed shows to the
others as a drag box (presence) until the click.

Change Footprints (pcbnew's exchange code, `edit.v1.ExchangeFootprints`) and Update Footprint run
the same way: KiCad keeps the footprint's KIID (and those of the pads, fields and graphics it
matches), so each exchanged footprint is one `modify` of the footprint with its whole new state, and
a change of many footprints is one commit, one op group, one undo step. The server needs nothing
special for it: it validates and applies the group like any edit. Zone fills are not redone (as in
pcbnew); a fill (B, or the server job) follows when wanted.

The placement tools (M6: Align/Distribute, Move Exactly, Position Relative To, Create Array) are KiCad's
own code on a capturing commit too, so each action is one op group: modifies of what moved, adds of
array copies (with their new KIIDs and, in the board editor, unique references), and whatever KiCad's
commit adds itself (e.g. vias whose net a moved footprint changed). An item KiCad stages but leaves as it
was (the target of an align) is not an op: sent with no property list, it would replace the whole item
over a collaborator's concurrent edit. Each user's view (layers shown, display options, active layer,
selection filter, viewport) stays in their browser and never goes over `/collab`.

## Schematics (M9)

A project's schematic is one more document, `sch:<project id>`: the **whole sheet hierarchy** with one
sequence, journal and snapshots, because eeschema's edits span sheets (annotation, a hierarchical
label and its sheet pin, a sheet file shared by several sheets) and connectivity and ERC are the
hierarchy's. The server's session is the board's (`DocSession`) over a `DocModel`
(`server/src/model.ts`: load a canonical save, save, apply, free); its save is every sheet file as
KiCad writes it, `{"<path in the project>": text}`, loaded with the project's other files as uploaded.
The core side is `core-harness/src/sch_collab.{h,cpp}`.

- **Ops** are the board's, plus `parent`: the item's sheet file, where an `add` goes. An op names a
  top-level item of a sheet file (a symbol, sheet, wire, junction, label, text, ...); a symbol's field
  or pin, a sheet's pin or a label's field is an edit of its parent (as `SCH_COMMIT`'s undo level).
- **States**: the IPC-API protobuf (`SCH_ITEM::Serialize`), except symbols and sheet symbols, which use
  KiCad's s-expression item format (the clipboard's: the symbol with its library definition and
  every placement). The protobuf describes one placement of a symbol or sheet; a shared sheet file's
  item has several (fidelity numbers: [m9-results.md](../build/m9-results.md)). A state's first byte
  tells them apart (`(` or a protobuf Any's `0x0a`).
- **Capture**: a capturing `SCH_COMMIT`. eeschema's connection clean-up (wires merged and broken,
  junctions added and removed) stages into the same commit during its push, so it is captured with
  the edit and travels as ops of the same group. Ops are listed in KIID order (the clean-up stages in
  R-tree order, which differs between builds). Each KIID's op comes from whether an item with it was
  there before the edit and is there after, not from the order of the commit's entries: eeschema
  replaces a merged wire by a copy with the same KIID, staging the copy's add before the old one's
  removal.
- **Edits** are eeschema's own tools in the editing client's core (selection, move/drag, rotate,
  mirror, delete: `core-harness/src/sch_selection.h`) pushing that commit; only their result travels.
  A drag's result does not depend on addresses or on the standard library (KiCad patches 0050, 0051),
  so the native and wasm cores make the same ops. The drawing tools (wires, buses, labels, junctions,
  no-connect flags, bus entries, text: `core-harness/src/sch_drawing.h`, KiCad patch 0052) are the same:
  a wire chain is one commit with eeschema's junctions and broken or merged wires, pushed when the chain
  ends, so it is one op group; a label is an `add` when the click places it. While a chain or a label is
  in progress the client holds back incoming groups (as during a drag): what is being drawn is not in the
  sheet yet. Nothing in progress travels; collaborators see the pointer.
- **Symbols from the libraries** (KiCad patch 0053, `core-harness/src/sch_symbols.h`): a placed symbol
  is an `add` whose state is the symbol with its library definition (the s-expression state), so
  collaborators need no library; eeschema's annotation, trimmed wires and added junctions travel in the
  same group. With several units placed in turn, each click is its own group: it is sent at once, and
  incoming groups are held again until the next click or Esc.
- **Properties** (the Properties panel, `core-harness/src/sch_properties.h`): a property set by KiCad's
  name, or a field's text, visibility or a new field, is a `modify` of the top-level item (a symbol or
  sheet for their fields), one group per change, merged per property on the server as any modify.
- **Clipboard, annotation, sheets** (increment 5: KiCad patches 0054–0056,
  `core-harness/src/sch_clipboard.h`, `sch_hierarchy.h`): a paste or duplicate is one group made by
  eeschema's paste code (new KIIDs, annotation, pasted sheets linked to their files) and the move that
  follows the pointer until the click; the session holds incoming groups meanwhile, as for a move. What a
  paste changes in sheet files the schematic already has (a shared sheet's new instances, pruned ones) is
  in the group. Annotate and Clear Annotation are one group each; a new sheet (with eeschema's
  annotation) is one; each Sync Sheet Pins action is one.
- **Sheet files** travel with sheet ops: a sheet's `add` (captured, planned, broadcast, inverted) carries
  `files`, `{"<path in the project>": base64 of the file as KiCad saves it}`, for every file under the
  sheet that the hierarchy did not have before the edit; its `remove` carries the files that leave with it
  (so the inverse `add` brings them back). Ops of items inside carried files are left out of the group:
  the files hold them. A copy that gets a sheet whose file it already has keeps its own; else it parses
  the carried file (sub-sheets the same way), else makes an empty file. A sheet's StateOf carries its
  whole subtree, for a reconnecting client's catch-up.
- **ERC exclusions** (increment 6, `core-harness/src/sch_erc.h`) are the one piece of the `.kicad_pro`
  in the document: a pseudo item with KIID `erc-exclusions`, type `ERC_EXCLUSIONS`, parent
  `<name>.kicad_pro`, whose state is the base64 of the project file's `erc.erc_exclusions` JSON as KiCad
  stores it. Excluding or restoring a violation is a `modify` of it (undo, redo, merge as any modify).
  The schematic's save includes the `.kicad_pro` (written by KiCad's `PROJECT_FILE`). ERC markers are
  never ops.
- **Project items** (M10 c, `core-harness/src/sch_project_items.h`): the ERC exclusions are one of the
  `.kicad_pro`'s pieces that are document items, each a pseudo item named by its KIID with KiCad's JSON for
  it as its state, modified as a whole. The second is the project's own BOM presets (`bom-presets`, type
  `BOM_PRESETS`: base64 of `{"bom_presets", "bom_fmt_presets"}` as `SCHEMATIC_SETTINGS` stores them):
  saving or deleting a preset in the Symbol Fields Table is one `modify`. The view a page shows (its last
  preset and changes) is that browser's, not an op. M10 g adds two: the design variants (`variants`, type
  `VARIANTS`: base64 of `SCHEMATIC_SETTINGS`' `variants` array, `[{"name", "description"?}]`, every variant
  of the schematic) and the annotation's reused-sheet numbering (`annotation`, type `ANNOTATION`:
  `{"reused_sheet_suffixes"}`, a setting every copy draws references with). Adding, removing, renaming,
  copying or describing a variant is one group: the `variants` modify plus the symbols KiCad's
  `SCHEMATIC` calls changed (a symbol's per-variant values are in its own state). Annotate with a changed
  Reused Sheets choice puts the `annotation` modify in the annotation's group.
- **Schematic Setup** (M10 d, `core-harness/src/sch_setup.h`): every page of eeschema's Schematic Setup is a
  project item whose state is base64 of KiCad's own JSON for the page's parameters, nested as the settings
  object that owns them stores them: `sch-formatting` (`SCHEMATIC_FORMATTING`: `schematic.drawing.*` and
  `connection_grid_size`), `annotation` (g's item, now Setup's Annotation page: unit notation, order,
  numbering and its first number, reference reuse, reused and pasted sheets; a state with only g's
  `{"reused_sheet_suffixes"}` still applies), `field-templates` (`TEMPLATE_FIELDNAMES`: the project file's
  `schematic.drawing.field_names`), `erc-severities` (`ERC_SEVERITIES`: `erc.rule_severities`),
  `symbol-parity` (`SYMBOL_PARITY`: `schematic.compare_symbols.*`) and `erc-pin-map` (`ERC_PIN_MAP`:
  `erc.pin_map`). `simulation` (`SIMULATION`: `schematic.ngspice.*`) works the same, but the simulator sets it. Values are read and set through KiCad's own `PARAM` objects (Store / Load), so a state is
  what KiCad writes. A page's Apply is one `modify` with **`props`: the JSON pointers of the values that
  changed** (objects descended into; arrays and values whole, e.g. `/rule_severities/pin_not_connected`,
  `/pin_map`) and `complete`. So the server's per-property merge and undo work on settings as on items:
  two people applying different values of one page both keep theirs, and undo puts back only the op's
  values. A `props` op on a project item takes those pointers from its state and keeps the rest as the
  item is. Every copy redraws with the new drawing settings (`ApplyProjectFileSettings()`); a change of
  the inter-sheet reference settings shows or hides the references on every sheet (KiCad does the
  current sheet), so every copy ends the same. The save writes these keys as KiCad does (each the file
  has, or one not at KiCad's default). Shared or per person: everything on these pages is the
  project's (eeschema keeps it in the `.kicad_pro`); Annotate's order, numbering and first number are
  Setup's Annotation values too and join the annotation's group when Annotate changes them, as
  `~DIALOG_ANNOTATE()` stores them. What stays each browser's: Annotate's scope, recursion, regrouping and
  reset choices (eeschema's own settings), the page a panel shows and its unapplied changes.
- **Setup's Project and Schematic Data pages** (M10 d2): `net-settings` (`NET_SETTINGS`: the net classes,
  **keyed by name** in the state so classes merge one by one, their `netclass_patterns` and the
  `net_chain_classes`), `bus-aliases` (`BUS_ALIASES`: `schematic.bus_aliases`), `text-variables`
  (`TEXT_VARIABLES`: `text_variables`), and two pieces of the root sheet file: `net-chains` (`NET_CHAINS`: the
  committed chains, `{name: {from, to, net_class?, color?, nets?}}` as `(net_chain ...)` stores them; a set
  deletes the chains that went, puts terminals, classes and colours where the file's parser puts them and lets
  a connectivity rebuild recreate the new ones) and `embedded-files` (`EMBEDDED_FILES`: `{embedded_fonts,
  files: {name: {type, checksum, data}}}`, the data as KiCad stores it). Inside a parameter, a change of a key
  to null removes it (a class, a variable, an alias, a file, a chain). **The net settings and text variables
  are the board's too** (`core-harness/src/project_pieces.h`): the board's document has the same two pseudo
  items, applied after a whole `project-file` op (then `SynchronizeNetsAndNetClasses()`), and the page sends
  the same change to the board's session; the server keeps the board's project file after such a group.
- **Design variants**: which variant a page shows and edits is that browser's own (eeschema keeps it per
  window), never an op; edits made while a variant is shown carry that variant's values in the symbols'
  states like any other edit. A copy whose shown variant is removed or renamed by someone else falls back
  to the default.
- **Symbol Fields Table** (M10 c, `core-harness/src/sch_fields_table.h`): edits stay in the page core's
  table (KiCad's model) until Apply, which is one group (`ApplyData()` into one capturing commit). While a
  table is open it follows every applied group (the model listens to the schematic, as KiCad's dialog
  does), so remote edits show in it and its pending edits survive them.
- **Presence** on a schematic carries `sheet` (the sheet path shown): cursors, selection boxes and
  moves in progress are drawn only for collaborators on the same sheet.
- **Apply** (remote groups, undo, redo): as the IPC API's schematic handlers (adds appended, modifies
  `SwapItemData`, removes removed), with `SKIP_UNDO | SKIP_CONNECTIVITY` and then connectivity
  recalculated **without** clean-up: no copy cleans up someone else's ops (its new junctions would get
  KIIDs of its own); the sender's clean-up is in the group. A symbol takes its library definition from
  its sheet file's cache when the file has it, as loading the file links it.
- **A document starts** from the upload loaded, duplicate KIIDs replaced (eeschema's
  `ReplaceDuplicateTimeStamps`), saved, loaded and saved again: KiCad's save of some files is not a
  fixed point, and every copy loads a save.
- Undo and redo are the board's (per user, inverse ops against the current state; an `add` inverse
  carries the item's sheet file).

## Libraries

A symbol library of a project is one more document, `lib:<project id>/<path>` (M12 b, `plans/symbol-editor.md`): the
path of its `.kicad_sym` file or `.kicad_symdir` folder in the project. It is made the first time someone opens it, and
its access is the project's repo's. A footprint library (M12 c, `plans/footprint-editor.md`) is one too, at the path of
its `.pretty` folder. What is said of symbols below goes for footprints but where it says otherwise.

- **Items**: a symbol (type `LIB_SYMBOL`: its name, parent, flags, units, body styles, keywords, filters, and embedded
  files), and each of its fields, pins, shapes, texts, and text boxes, with the symbol as the op's `parent`. An item's
  state is a `(symbol ...)` holding only that item, written by KiCad's library writer, so it carries its unit and body
  style. A symbol's add and remove carry its items in `files`.
- **A footprint library's items** (`core-harness/src/fp_library.h`): a footprint (type `FOOTPRINT`: its name, texts,
  attributes, clearances, 3D models, and embedded files), and each of its fields, pads, shapes, texts, tables, zones,
  groups, and so on, with the footprint as `parent`. An item's state is a `(footprint ...)` holding only that item. The
  save's files have the items' UUIDs; beside them are the footprints' own, and the fields' ordinals.
- **Ids**: a library file has no UUIDs, so the document's save is JSON: the files' text, and each symbol's KIID with its
  items' KIIDs by the hash of their state. Every copy loads the same ids from it.
- **The project's file follows the document** (`server/src/library-docs.ts`): an import with the source `Library edits`,
  20 s after the last edit and at least every 5 minutes, and before a download, a git fetch or push, a mirror sync, or
  an import of library files. It is written for KiCad 10 unless that would lose something. A `.pretty` folder's file whose
  footprint nobody changed keeps its bytes. `library.json` beside the
  journal records which seq the file holds, so a crash between the two is told apart from someone else's change.
- **An import, push, or Manage Symbol Libraries save** of a library that has a document comes into it as one group,
  computed as an import of the sheets is: symbols matched by name, items by state, then fields by name and pins by unit,
  body style, and number (a footprint's by UUID, then by state, then pads by number and fields by name). A library removed from the project closes its document (`deleted`, kind `library`).
- **Presence** carries the shown symbol's KIID as `sheet`, and its unit and body style as `drawing` (`2/1`): cursors,
  selection boxes, and drags show only to people looking at the same drawing.
- **History**: `/api/projects/<id>/library/history?path=<path>`, as the schematic's.
- **A library that isn't a project's** (`server/src/owned-library-docs.ts`): a user's own is `ulib:<user id>/<path>`,
  open to that user alone; an organization's is `olib:<organization id>/<path>`, open to everyone with a role in the
  organization or one of its folders, and changed by its editors and owners. Its file is among its owner's
  (`/api/me/libraries`, `/api/orgs/<org>/libraries`), written as a project's is, and before they are listed or saved.
  There is no import log. Its history is at `<those>/history?path=<path>`.
- **`libraries`** (server to page): the library files of the organization that the document is in changed. The page reads
  what changed (`app/src/libraries.ts`) and puts it into its core.

## Drawing sheets

A project's drawing sheet (`.kicad_wks`) is one more document of this kind, `lib:<project id>/<path>` (M16 g,
`plans/roadmap-push.md`): the same session, history, and project file as a library's. Its items are not KiCad's text.

- **Items** (`core-harness/src/wks_document.h`): lines, rectangles, texts, imported shapes, and images, without a
  parent, and one more that is always there, `sheet-setup` (class `DS_SETUP`): the margins and the defaults.
- **State**: JSON (base64 in ops) with its keys sorted, and every key there, so equal states are equal bytes. Each key is
  a property of its own in the rebase: one person can change an item's text while another moves it. Lengths are
  millimeters. `order` is the item's place in the file, which is what is drawn over what.
- **The save** is the states, as JSON, since the file has no KIIDs. The project's file is KiCad's, written from them.
- **A file changed somewhere else** (an import, a push) keeps the KIIDs of the items that are the same: of equal state,
  then of the same type, in the file's order.
- **Open boards and schematics** get the new file as they get a changed library, without a reload, and draw it.
- **Presence**: cursors, selection boxes, and drags, in nanometers of the page. There is no `sheet` or `drawing`: everyone
  sees the same page, whatever paper they try it on.

## Project settings (B3a)

The `.kicad_pro` is a pseudo item of **both** documents, KIID `project-file`, type `PROJECT_FILE`
(`core-harness/src/project_file.h`): its state is the base64 of the whole project file as KiCad's
`PROJECT_FILE` writes it (on a board, its design settings and net classes stored into it first; on a
schematic, its ERC settings, as the save does). It is only ever modified. Applying it is what opening
the project does: the text becomes the project's file in the core's file system and
`PROJECT_FILE::LoadFromFile()` reads it with every settings object nested in it (the board's
`BOARD_DESIGN_SETTINGS` and `NET_SETTINGS`, then `SynchronizeNetsAndNetClasses()` as pcbnew does after
loading; the schematic's settings and ERC settings, then connectivity as for any remote group). So design
rules and net classes are sequenced, journaled, broadcast, undone and restored like any edit.

- A schematic's save already holds the `.kicad_pro`, so its history needs nothing more. A board's save is
  its `.kicad_pcb`, which holds no rules: the session keeps the board's project file after each group that
  changed it (`ProjectFileStore`, `project-files/<seq>.kicad_pro`; one SQLite table, `project_files`, in the
  hosted design), loads a rebuild's checkpoint with the project file of that seq, and runs DRC, fills,
  exports and joiners' welcomes (`pro`) with the current one. An entry is written when the group is recorded
  and again when the journal is replayed past it; entries after the journal's end (a crash between the two
  writes) are dropped at open.
- The project's ERC exclusions are inside the project file too: a group with both items applies the
  project file first, then the exclusions.
- The two documents each hold a copy. An import sets both; the project download takes the schematic's.
  A future Board Setup that edits the board's alone must merge the board's `board` section into the
  download.

## Imports (B3a)

`POST /api/projects/<id>/files` (`server/src/projects.ts` `importFiles`, `server/src/import.ts`; the API in
[deploy.md](../deploy.md)) turns files changed in desktop KiCad into edits: the server loads the imported
files with the document's current ones as every copy would (loaded, duplicate KIIDs replaced, saved, loaded
again), diffs it against the document by KIID, and applies the difference as **one** server group per
document (`clientId: "server"`, the request's `author`, `source: {doc: "import:<project>", seq: <import>,
what: "Update files (<source>)"}`), checked first on a copy: it must apply as one commit and save exactly
as the imported files do (else the answer says where not). Libraries and other files replace the project's
(its file list: each path's version, a blob by SHA-256), every version kept, with the import log (the metadata
database since hosting phase 1; `imports.jsonl` before), and every open page gets
`files {import, files, by}`. When every file in it is a library or a library table, the page puts the files as they are
now into its core (`app/src/libraries.ts`, M12 a); otherwise it reloads once its edits are on the server (its core read
them at open). Library tables are project files, not ops: a save of one is an import with `expect` (the table's SHA-256
when it was read), refused with 409 when someone changed it since.

- **Same item**: compared by `fp` (KiCad's s-expression of the item), not by the state: a board item's
  protobuf state also names the board it was loaded into, a new id on every load. Junctions, wires and
  no-connect flags that a file leaves without a UUID get new ones on every load; one of those only the
  document has and one only the import has, at the same place, are the same item (the import takes the
  document's id), so importing the same files twice changes nothing.
- **Sheets** first: a sheet's add carries its files (and so the items in them), a remove takes them; the
  rest is diffed after.
- **A modify may change the item's type** (a file whose writer reuses a UUID for another kind of item, as a
  generator deriving UUIDs from names does): the core replaces the item (a footprint always is). A `props`
  merge still needs the same type; a type-changing modify has no property list.
- **Ids in a sheet file**: no two items (or pins) of one sheet file may share an id once a group is in.
  eeschema's connectivity throws on such a screen after the commit, with the items already in; the core now
  checks the group's end state first and refuses it. C++ exceptions in an apply come back as a refused group
  (`the core failed applying the group: ...`) instead of unwinding into the session.
- **Files made from an older version**: `base` names the seqs (and the import) they were made from. The diff is then
  between that version and the files, and what it changes goes in as a copy's changes do (`merge.ts`
  `mergeImport()`, `planHistory()` in mode `merge`): what both sides changed is a conflict, unless they changed
  different properties of the item. The project file merges by its JSON (`project-json.ts`), the other files as whole
  files. An import with conflicts is a `409` that lists them, until its caller says which to `take`; `force` imports
  the files over whatever is there.

## Git remote (B3b)

`/<org>/<repo>.git` is the repo's project as a git repository over git's smart HTTP protocol (Overleaf's
git-bridge model; `server/src/git.ts`, `git-plan.ts`, `git-source.ts`; usage in [deploy.md](../deploy.md)).
The documents stay the truth: commits are made from their history, and a push is an import (B3a).

- **A commit is a state**: (schematic seq, board seq, imports applied). Its tree is the project's files at
  that state, as the project download lays them out for KiCad 10.0: the sheets and `.kicad_pro` from the
  schematic document (`schExportOlder` on a rebuild of that seq), the `.kicad_pcb` from the board's (the
  export job), libraries and settings as of that import (`ProjectStore.filesAt`: the files now with later
  imports undone from `blobs/`). A version KiCad 10.0 can't hold without loss fails the fetch with the
  export's report rather than make a lossy copy (pushed back, it would import the loss).
- **Which commits** (`git-plan.ts`): the schematic's and the board's versions merged by time, each import
  where it happened (after the seqs it was computed from). An import is a commit of its own (its author,
  `Update files (<source>)`); a named version ends a commit and names it; 30 minutes without an edit
  starts a new one; the live tip at fetch time ends the last. A commit's author is its most frequent
  author, the others `Co-authored-by` trailers; the committer is `SharedCopper`; author and commit times
  are the last version's, in UTC; emails are empty until accounts. The message lists every version, says
  `[skip ci]` (so a mirror's CI never runs for SharedCopper's pushes), and ends with
  `SharedCopper-Schematic`, `SharedCopper-PCB` and `SharedCopper-Imports` trailers (the state). No clock or
  random input: the same history makes the same commits.
- **Other files** (B3d, [repo-model.md](../../plans/repo-model.md)): every path `isProjectPath` says no to
  (README, `docs/`, `firmware/`, `.github/`, ...) lives only in `repo.git`. A commit is an overlay of its
  parent (`fast-import` `from <parent>`, then `M` for the state's project files, `D` for project paths it
  no longer has), so those files ride along untouched; they never enter `BlobStore` or `import_files`.
  The tip commit also carries SharedCopper's section of `README.md` (between `<!-- sharedcopper:start -->`
  and `<!-- sharedcopper:end -->`; a README without them is never touched; `git-readme.ts`), which embeds the
  renders (front and back PCB, 3D views, root sheet, and the board's STEP and STL, drawn by the core as jobs)
  from branch `sharedcopper/renders`: one commit with no parent, replaced when they change, made at a mirror
  sync and pushed there, hidden on SharedCopper's own server.
- **The mapping** (`GitCommitStore`; the metadata database since hosting phase 1, `commits.jsonl` before): each commit's SHA and state, appended once, the
  truth about the branch. Before every fetch's ref advertisement the server makes the commits from the
  mapping's newest up to the live state (`git fast-import` to a hidden ref, then the mapping, then
  `master`), so fetches and restarts see the same SHAs. A push's advertisement makes none (only the upload's
  commit for a new repository), so live edits don't turn a push that changes only other files into a
  non-fast-forward; they follow in the next fetch's commits. A name given after its version was fetched doesn't change that
  commit.
- **A push** runs git's own `receive-pack`, whose `pre-receive` hook asks the server (a private socket,
  a per-push token) while the pushed objects are still in quarantine. Taken only if: it updates `master`
  alone; it is a fast-forward; and, when it changes any project path,
  every changed project file is one B3a keeps at that path (not a link or a submodule; not a sheet no
  sheet uses; not a second board; not a deleted file the project still needs). A push that changes only
  other files is taken without an import, live edits or not; its state is its parent's. Then it is imported through B3a (`importFiles`, `base` = the commit's seqs,
  `source: "git push <sha>"`, author = the pushed commit's author) as one version per document, the last
  checks running in `importFiles`'s `accept` right before anything changes, in the import's own synchronous
  call, so no live edit can land between them; one that lands
  after it is simply newer than the pushed commit. When the hook says yes, receive-pack moves `master` to
  the pushed commit and the mapping takes it for the new state, so the pusher's clone is clean and the next
  live edit's commit has the pushed one as its parent.
  When the project has changed since the pushed commit's parent, the import merges (Imports, above): the same item
  changed on both sides refuses the push, naming it; otherwise the server commits the edits made since, on
  the parent, and a merge of that with the pushed commit (`FileGitBridge.land`), which `master` and the mapping take. The pusher's next
  `git pull` fast-forwards to it. A push that changes no file is taken without an
  import; one whose files B3a refuses (KiCad can't read them, an item moved to another sheet file) is
  refused with B3a's reason.
- **Races**: one lock per project around syncs and receive-packs. A live edit any time after the pusher's
  fetch (before the push, or between its advertisement and the hook) merges as above; git itself refuses ("fetch first") once a fetch has made
  that edit a commit. Crash safety: the mapping is written
  before `master` moves, and `master` is reset to the mapping's newest commit when they differ; a push
  imported before receive-pack moved `master` is kept in `push-pending.json` until it settles. If `master`
  ever moves without the hook taking the push (a hook git could not run), the server moves it back; it
  refuses to start if the hook is not executable.

## Jobs

Heavy work runs as a job **pinned to a seq** (report §3.4b): the session snapshots the board (the
canonical save) at the current seq and a job worker (a worker thread with its own copy of the
core) runs it; the session keeps sequencing meanwhile. Results are broadcast to every client,
tagged with that seq; a client shows them as **stale** once its seq has moved on. A board has full
DRC (`pcbDrcRun`, as a page's own run: the report has each marker's protobuf, and the board is compared
with its project's schematic, whose seq is the result's `schematic`) and zone fill; a
schematic has ERC (`erc`: eeschema's `ERC_TESTER` with the project's settings on the live save at that
seq; the report lists each violation with its marker's protobuf, which clients turn back into
eeschema's markers on their sheets). The last DRC or ERC is kept for joiners (`lastDrc`, `lastErc`).

The server also runs both by itself while somebody who may edit is there (`server/src/checks.ts`,
`plans/b6-continuous-checks.md`): once a document has been quiet for 1.5 s, and at the latest 15 s after the
first change that isn't checked. Those `job` messages and their results carry `auto: true`, `by: "server"`.
They run one at a time on a job worker of their own, at the lowest priority, and a document rests four times
as long as its check took. A page shows an automatic result only where results are looked at (the panel is
open, or its markers are drawn), never over what it found itself at the same seq or later, and not while an
exclusion's comment is being written.

Exports a caller downloads run the same way but answer only that request: `GET
/api/projects/<id>/export/bom` (kicad-cli's `sch export bom`, its options as query parameters) and
`/export/bom-xml` (`sch export python-bom`), `/export/plot?format=pdf|svg|dxf|ps|png` (`sch export <format>`: one
file, or a zip of one per sheet) and `/export/netlist?format=…` (`sch export netlist`; Allegro's comes as a zip with
its device files) on the schematic at the current seq (`X-SharedCopper-Seq`). A
native compute worker can take the same job messages later.

## History (B1)

Every accepted group is a version of the document: its seq, when, who (the peer's display name at
the time, `author`; "Automatic" for a fill job's group; groups journaled before B1 have none
and the list shows their clientId) and what it did (`summary`, from the client's captured ops: KiCad's
class names and changed properties, e.g. "Moved 3 footprints, routed 2 tracks, and 1 other edit"; groups from before B1
get one from their journaled ops). The ops broadcast carries `author`, `at` and `summary`, so open
History panels add versions as they happen.

- **Storage seam** (`server/src/journal.ts`): `JournalStore` (append, get, range; each group's cost, B1c), `CheckpointStore`
  (permanent saves by seq, seq 0 the base, plus the start-up snapshot) and `VersionNameStore`. The
  backend today is files in the document's directory (`journal.jsonl` unchanged, `journal.idx` with
  each line's offset, `journal.cost`, `checkpoints/<seq>.<ext>.gz`; names in the metadata database since
  hosting phase 1, `names.json` before; layout in `docs/deploy.md`, seams in `docs/design/seams.md`); the methods
  are one indexed statement each on the planned Durable Object's SQLite tables (`journal`,
  `checkpoints`, `names`; `plans/accounts-hosting-parts.md`). Nothing holds a document's history in
  memory: the session keeps the newest 2048 groups (who changed which items, their gids) for the
  concurrency rule, resent groups and resumes, and reads older ones from the journal when a client's
  `baseSeq` or resume point is older.
- **Checkpoints**: a permanent canonical save (gzipped) at most `CHECKPOINT_EVERY` (200) groups after the
  last one, and sooner, as soon as the groups since the last one cost `CHECKPOINT_REPLAY_MS` (1000) to
  replay (B1c). A group's cost is the time its ops took to apply, measured when it is accepted, or for a
  group from before B1c the first time a rebuild replays it, and kept with the journal
  (`JournalStore.cost`/`setCost`/`costOf`: an `apply_ms` column in the hosted design). Any seq is rebuilt
  from the nearest checkpoint (or the start-up snapshot) at or below it, so a rebuild replays fewer than
  200 groups and about a second at most. The rule runs live (after each group; the save is then also the
  start-up point, so no snapshot follows it) and in every replay, so documents from before B1 or B1c get
  their checkpoints the first time a rebuild passes there. A rebuild equals replay from the base byte for
  byte (tested). The same costs, with the measured time to load and save the document, choose how a
  plan gets a version or a copy of now: walking a rebuilt version forward, a rebuild from the nearest
  save, or a save loaded, whichever is cheapest.
- **Named versions**: any user can name, rename or unname any seq (`PUT`/`DELETE
  .../history/names/<seq>`); everyone with the document open gets the new list (`names`).
- **Preview** is the client's alone: it loads the canonical save at that seq
  (`/api/boards/<id>/download?format=native&seq=N`) as a second board in its core and draws it instead
  of the live board, read-only (tools, editing keys and the inspector off). The live board keeps
  applying everyone's groups underneath, this client's unacknowledged groups stay pending, and nothing
  goes over `/collab`.
- **Restore** is an edit like any other. The server answers `GET .../history/<seq>/restore` with the
  ops that set every item changed after that seq (the journal says which) back to its state then,
  checked to apply to the document as one commit, and the seq they were computed at. The client
  applies them in **one** commit (KiCad's commit gives tracks the net of the pads they end up on, so
  one op at a time could leave a track on a net it never had), captures the group and sends it with
  `source: {doc: <itself>, seq: N, what: "Restore"}`; if the document moved on meanwhile (or its own
  edits are still pending) it asks again. The server checks the source seq exists, sequences,
  journals and broadcasts the group as any other, and lists it as "Restored version N" (with N's name, if it has one). Nothing is
  rewritten, and one Ctrl+Z (the client's undo of its own group) takes it back. What comes back
  differs from version N only where items round-trip imperfectly through ops anyway (ISSUES.md:
  rectangle corners in rotated footprints) and in the order items sit in KiCad's lists.

### Selective restore, revert, replay, compare (B1b)

One engine on the server (`DocSession.planHistory`, `server/src/session.ts`) answers every history
operation with a **plan**: the ops (one group, applied by the client in one commit, sequenced, broadcast and
undone by one Ctrl+Z like any edit), the diff against the live board, what it skips or conflicts with, and
the nets KiCad's commit sets. The restore above is its whole-document case.

- **Item states** at the seqs an operation needs come from one rebuild (the nearest checkpoint, then the
  journal) walked forward; the version a plan rebuilt is kept two minutes for the next plan (a restore after
  its comparison, a replay planned again after Skip or Take, a plan made again because the document moved on).
  Only items the journal says changed can differ, and "the same" is KiCad's s-expression of the item, hashed
  (`collabFingerprint`), not its protobuf state (separate loads give some footprint sub-items new UUIDs).
- **Restore an area or a selection to version N** (`restore` with `area` [x, y, w, h] nm or `kiids`): the items
  changed since N whose KiCad bounding box (`GetBoundingBox()`, the core's `itemInfo`) at N **or** now meets the
  area, or that are among the KIIDs, go back to their state at N: a part moved out of the area comes back,
  items only at N are recreated, items created since inside the area are deleted. Everything else stays live.
  Source `{what: "Restore area" | "Restore selection", seq: N}`; listed as "Restored an area to version N".
- **Revert version k**: the items k touched go back to their state just before k, unless the item now differs
  from its state right after k (a later version changed or deleted it): then it is **skipped and reported** with
  the newest version that touched it (seq, author, time). Items already as they were before k need nothing. This
  is the undo table's "skipped if" rule, made stricter for changes: live undo would write the undone properties
  over a later edit; an old version never overwrites newer work silently. Source `{what: "Revert", seq: k}`.
- **Replay versions S** (cherry-pick, e.g. after a restore): each item a chosen version touched gets its state
  after the newest chosen version that touched it. It is a **conflict** if an unchosen version between the
  chosen ones touched it (its state would bring that version's change too), or the live item differs from its
  state just before the oldest chosen version that touched it (the live board changed it since, e.g. a
  restore). Conflicts are skipped unless the request names them in `take`. Items already as the replay would
  make them need nothing. Source `{what: "Replay", seq: max(S), seqs: S}`.
- **Compare** version N with now: the diff only, no ops.
- **Merge** a copy's changes into the project it was made from, or the original's into the copy (`server/src/merge.ts`).
  Items keep their KIIDs in a copy, so both documents are compared at the newest version they both had: where they
  parted (`repos.copied_from`; a copy's documents begin at 0), or the last merge between them, whichever way it went.
  The other document's saves are read under this project's name (`copiedFiles()`). Of the items the other one's journal
  touched since: the same as then, or the same on both sides, needs nothing; unchanged here takes theirs; changed on
  both sides in different properties gets a `props` op with theirs; anything else is a **conflict**, kept as it is here
  unless `take` names it. A zone that was only filled again isn't a change. What an earlier merge brought is offered
  again only where it was taken back here. Source `{doc: <the other document>, seq: <its version>, what: "Merge from
  <its repository's name>"}`.
- **The plan is checked** by applying its ops to a copy of the document now in one capturing commit (the copy
  is the rebuilt version walked forward when it is at most 50 groups back, else the live save loaded). What
  that commit makes is the plan's result: its diff (added, removed, changed, KiCad's bounding box and net on
  each side; items KiCad's commit changes beyond the ops, such as a track taking the net of the pads it ends up
  on, are in it marked `side`), its **net changes** (a restored item whose net is not the one it had at the
  version, or a side item whose net changed), and the board the page shows (`GET .../plans/<id>/board`, kept
  ten minutes). The page applies a plan only at the seq it was computed at, with nothing of its own pending;
  otherwise it plans again, and asks again if the diff changed.
- **The visual diff** is KiCad's own diff renderer (`KICAD_DIFF::RenderSceneToOverlay` with
  `DIFF_COLOR_THEME`'s colours as KiCad's diff canvas draws them: green added, red removed, amber changed,
  magenta conflict; the panel's swatches use `ForText`'s brightened ones on a dark page) on a `VIEW_OVERLAY` of the board viewer (core `ViewerShowDiff`, request
  `sharedcopper.viewer.v1.ShowDiff`). The canvas shows the board after (the plan's result, read-only; comparing:
  the live board); items only in the board before are drawn from it as ghosts (their KiCad shapes,
  `TransformShapeToPolygon`, a footprint's pads and graphics), and a changed item's old shape is outlined.
  Footprints are boxes, as in KiCad's diff viewer; tracks, vias, zones and graphics their shapes.
- **DRC after**: once the operation's group is sequenced the page starts the DRC job (everyone gets the result,
  as any DRC), then reports the violations and unconnected items (kicad-cli's `unconnected_items`, now in the
  job's result as `unconnectedItems`) that involve an item the operation changed or lie inside one (its box
  before or after: a deleted track counts where it was), sorted into dangling tracks and vias, unconnected
  items and the rest, with the plan's net changes; the canvas rings those markers.

HTTP (a project's schematic: the same under `/api/projects/<id>/schematic/history`):
`GET /api/boards/<id>/history?before=<seq>&limit=<n>` (a page of versions, newest first, `next` for the
older page, every named version; the last page ends with seq 0, the upload; with `item=<kiid>`, up to 50 times, only the
versions that touched those items, each `summary` saying what it did to them, and `items: {kiids, label?}`);
`GET /api/boards/<id>/history/<seq>/document` (the document as it was at a version: a board's file, a schematic's sheet
files as JSON); `GET /api/boards/<id>/history/<seq>/project` (`{doc, seq, at, name?, schematic, board}`: the version each of
the project's documents had when that one was made, which `POST /api/projects` with `{copy, at: {doc, seq}}` copies);
`GET /api/boards/<id>/history/<seq>/restore` (`{seq, target, ops}`);
`PUT /api/boards/<id>/history/names/<seq>` (JSON `{name, by}`), `DELETE` the same path;
`POST /api/boards/<id>/history/plan` (JSON `PlanRequest` `{mode: "restore" | "revert" | "replay" | "compare" | "merge",
seq?, seqs?, area?, kiids?, take?, repo?}`; `repo`: a merge's other repository, by its path: a `HistoryPlan` `{id, seq, ops, diff, counts, conflicts, netChanges, bbox,
source, ms, phases}`; an area is for boards); `GET /api/boards/<id>/history/plans/<id>/board` (its result board).

## Wire messages (JSON over one WebSocket, `/collab`)

`doc` is a board's id or `sch:<project id>`; `welcome.kind` says which (`board` carries the
document's save either way: the `.kicad_pcb`, or the schematic's sheet files as JSON).
The upgrade carries the session cookie (accounts): it decides who the connection is and what it may do in the
document's repo. Signed out (a public repo) or as the repo's viewer it only watches: `welcome.readOnly`, its
`ops` are rejected and its `job`s refused. A repo the connection can't read is closed as if it didn't exist.
Access that changes while connected (a role or membership, a sign-out or revoked session, a ban, the repo's
visibility or org, the org's public-repo setting) is checked again at once for the connections it covers
(`DocHost.recheck`, from better-auth's hooks and the repo routes): one that may now only watch gets
`access {readOnly: true}` (and `access {readOnly: false}` when it may edit again), and the page shows "View only" with
its tools off, without a reload; one that may no longer read gets `revoked {reason}` and its socket closes with
**4403**: the client stops for good and the page shows the reason with a link back. A zone fill commits only if
whoever ran it may still edit then; a git push is checked again just before it is imported.
Client → server: `hello {doc, clientId, name, color, resume?}` (`name`: the account's, signed in; "Guest" signed out;
the hello's only on a server without a data dir, the `--doc` documents), `ops {gid, baseSeq, ops, sentAt}`,
`presence {...}`, `job {jid, kind: "drc" | "fill" | "erc"}`, `save {rid}`, `known {rid, groups}`, `ping`.
Server → client: `welcome {seq, gid, revision, board | resume, pro, you, readOnly?, peers, presence, lastDrc | lastErc}`
(peers carry `userId` when signed in)
(the board as the server holds it, canonical save; or, resuming, what changed since), `ops {seq, gid, clientId, baseSeq, ops: [{kind, kiid, state}], sentAt,
applyMs, merged, source, author, at, summary}`, `names {names}` (B1), `files {import, files, by}` (B3a), `reject {gid, error}`, `presence`, `peer {join|leave}`,
`job {jid, kind, status, seq, result, erc?}`, `saved {rid, seq, data}`, `known {rid, accepted, foreign}`, `deleted {doc, what}` (then close 4410),
`access {readOnly}`, `revoked {reason}` (then close 4403).

## Runtime: Node, not Bun

The server is TypeScript run by Node 22+ (type stripping; no build step), with Bun as the package
manager (`server/bun.lock`). Bun 1.4.4 hangs instantiating the core: Emscripten's pthread pool
uses `worker_threads` and never gets its workers loaded under Bun (no error, no output), and
letting the glue use Bun's Web Worker instead fails with `worker.on is not a function`. Node runs
the same module as it does for the M0 tests.

## Not covered yet

Board Setup's dialog (the project settings travel as the `project-file` item since B3a; nothing edits
them in the page yet but an import); groups and generators as ops; net creation and renames; opening a document offline (one that is open can be edited, and its
edits outlive the tab); the git remote
for a board uploaded alone; zone refill as a server job.
