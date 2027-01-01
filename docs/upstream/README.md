# Upstream candidates

A living list of what SharedCopper could give back, sorted by who it helps. **Nothing here is
being sent yet** (Cameron, 2026-11-25: no direct contributions for a while), except entries that
link a filed issue. When that changes,
every issue or merge request needs Cameron's yes on the exact text first, and KiCad wants a
lead-team-accepted issue before a merge request (prior-art §4.3).

Keep it current: a new patch in `patches/kicad/` gets a line here in the same commit; a patch that
upstream makes unnecessary moves to "Fixed upstream". Numbers are patch numbers in `patches/kicad/`
as of KiCad commit `4cf93977` (`kicad.lock`).

## 1. Applies directly to desktop KiCad

Bugs a desktop user can hit, fixable on their own with no web code.

- **0022** IPC API: a text's angle and a zone's lock state are lost through Serialize/Deserialize.
- **0024** KiCad 10 writer swaps a footprint rectangle's corners in footprints rotated by 90/180/270°.
- **0032** GAL_MODERN draws pads at non-90° angles mirrored (shader turns the wrong way).
- **0033** `VIEW::Clear()` leaves items' cached group numbers, so a later view frees the wrong groups.
- **0095** An auto constraint from the drawing tools can bind a graphic of a footprint (a board line ending on a
  silkscreen outline); the board parser drops a member in another footprint's scope, so a re-save loses it.
- **0062** Update PCB from Schematic clears a kept footprint's symbol link outside the commit: undo
  doesn't restore it.
- **0111** Update PCB from Schematic's preview lists "Add <ref> 'Do not place' fabrication attribute." for a plain
  footprint swap (no variants), which the update doesn't do: the variant pass judges the base footprint by its board
  ID, which a dry run hasn't changed yet. An update that keeps the footprint (replacement off, or locked) did mark it
  Do not place. Still in master as of `d38a98fc` (2026-12-13). Filed with Cameron's yes as
  [kicad#26297](https://gitlab.com/kicad/code/kicad/-/work_items/26297).
- Not yet a patch: pressing `E` (Properties) while drawing a dimension opens Dimension Properties on it, then the
  loop's `break` ends the tool and deletes the dimension (`DrawDimension()`, the `PCB_ACTIONS::properties` branch;
  the `break` looks meant for a `switch`). SharedCopper's drawing doesn't offer `E` mid-dimension (plans/parity.md,
  increment c4).
- Not yet a patch: a component placement file as CSV doesn't double a `"` in a value or a reference (`1%"` is written
  `"1%""`), so a spreadsheet or a board house reads that row wrong (`PLACE_FILE_EXPORTER::GenPositionData()`). The BOM
  export does double them. SharedCopper reads the rows by their shape for its own orders (`server/src/order-board.ts`).
- **0130** A dimension's text angle is lost through Serialize/Deserialize (0022's bug for board text, in
  `PCB_DIMENSION_BASE::Deserialize()`): a dimension whose text isn't kept aligned comes back at 0°.
- **0197** `kicad-cli` says only "Failed to load schematic" for a file with a syntax error, without the file, the line, or
  the reason; and a subsheet that can't be read becomes an empty sheet without a word, so an ERC, a netlist, or a plot
  is of part of the design. `EESCHEMA_HELPERS::LoadSchematic()` reports both.
- **0198** A DipTrace schematic loses most of its connections: pins that DipTrace joins by the net's name alone stay
  apart, pins point the wrong way, so that they miss their wires, and the reading stops at the first gap in the net
  numbers, which a deleted net leaves. Files in format 31, from before UTF-16 names, come in without pins or wires at
  all. The patch connects every pin as the file's net records have it, puts each part on its own sheet, and centers a
  drawing without a page on one that it fits. (With the nets of the four QA files.)
- **0199** A DipTrace board loses parts: those whose records have numbers where most have -1 or 0, such as `J501` of the
  QA file `z80_board.dip`, and those with an outline of their own, such as `J3` of `logic_probe.dip`. (With a check in
  `test_diptrace_benchmarks.cpp`.)
- **0139** Picking the points of a Coincident, Midpoint, or other point constraint shows no marker on the point the
  click would take unless a badge is showing: `CONSTRAINT_BADGE_ITEM::ViewDraw()` returns early without badges, and
  badges show only on hover by default.
- **0177** A zone drawn in the 90° mode has no area after its first corners: the lines from the pointer back to the first
  point have the same corner as those to the pointer, so they lead back over the sides already drawn
  (`POLYGON_GEOM_MANAGER::updateTemporaryLines()`). With it, eeschema's rule areas could offer the 90° mode too; now they
  draw at 45° when it is set.
- **0180** Alignment guides do nothing for a moved footprint unless the magnetic option for graphics is on too, and then
  only for the footprints on the active layer.
- Not yet a patch: with the 45° or 90° mode of a move on, the line of a shown alignment guide is a point to snap to
  itself (`applySnapResultGuides()` sets the snap line's origin), and holds the item there over nearer alignments.
- **0066** Assign Footprints hides an empty Footprint field before staging: undo doesn't show it again.
- **0117** A via's and a pad's `operator=` leave out their zone layer overrides (conditional flashing, saved as
  `zone_layer_connections`): `CopyFrom()` and undo's `swapData()` keep the item's old flashing, and a pad's copy has
  none.
- **0182** IPC API: updating a barcode changes nothing but its knockout and lock. `PCB_BARCODE` has no `CopyFrom()` of its
  own, so the base class copies only what every item has.
- **0183** Lines drawn while automatic constraints are on get a horizontal or vertical constraint whenever an angle mode is
  set, which reads the mode as a choice made for these lines. The patch leaves that out for a program without a frame,
  whose default may be 45°. KiCad's own lines are as before.
- **0184** Geographical Reannotate rounds a position between half a grid step and one step left of or above the origin to
  the other side of it, so a part there is numbered as if it were one row or column further on. The patch also makes its
  sort stable and commits only the footprints whose reference changes.
- **0190** Update Linked Layouts, after a layout was repeated from a sheet's parts, puts what it copied into a new group
  for each channel, without the linked rule area. The channel's parts then no longer lead to their area, so neither
  Update Linked Layouts nor Unlink Layout is offered for them. (With a check in `test_multichannel.cpp`.)
- **0188** `kicad-cli pcb export idf --origin user` reads its origin as internal units instead of the export's:
  `--user-origin-x 100` moves the board by 0.0001 mm. The dialog's own origin comes out wrong in mils, and is a million
  times too far once it has been saved in the project.
- **0191** The date in the headers of IDF files is a month early (January is month 0).
- **0202** A design rule's `A.Width == 1.001mm` is never true: the literal comes out as 1000999.9999999999 internal units.
  About 3 in 100 lengths in whole micrometers are off like this. The patch rounds lengths and delays to whole units.
  (With a check in `test_libeval_compiler.cpp`.) Beside it, not in the patch: the expressions that Find by Properties
  makes of its own list say `A.Locked == true`, which the evaluator refuses (`Unrecognized item 'true'`).
- **0203** A netlist file that was cut off hangs Import Netlist when it ends inside a section: the parser's loops only stop
  at a closing parenthesis. Cut off between sections, part of a netlist is taken for all of it. The patch makes the end of
  the file inside a section an error. (With a check in `test_netlist_group_instances.cpp`.)
- **0204** A microvia stack's API message loses its via size and hole on reading, and has no position at all: a stack read
  back has vias of no size at 0, 0, which shows as soon as something rebuilds it. (With a check in
  `test_via_stack_saveload.cpp`.)
- **0207** The microwave polygon tool makes an empty footprint: the shape's points are set after it is in the footprint,
  with `SetPolyPoints()`, which leaves the copy that a move uses empty (`PCB_SHAPE`'s `m_libPoly`; `SetPolyShape()` keeps
  both, so other callers of `SetPolyPoints()` are worth a look). The Size fields of its dialog do nothing. An arc stub
  whose angle isn't a multiple of 5° stops short of it (20° for 22°). An inductor and a polygon join two pads with copper
  but aren't net ties, so DRC reports a short between their nets. (With `test_microwave_shapes.cpp`; needs 0206.)
- **0208** Opening a board with net chains and saving it loses the pads at their ends (`terminal_pad`): loading keeps their
  UUIDs, but `buildListOfNets()` clears the pointers that saving goes by. The pointers also outlive the pads of a
  footprint that is deleted or updated. (With checks in `test_net_chain_terminal_pads.cpp`.)
- **0209** `PCB_GRID_ITEM` and `PCB_TARGET` have no `CopyFrom()`, so the base's copies only the board item's part: a
  sub-grid's or a target's change is lost wherever one item takes over another's state. (Found beside it, with no patch: a
  sub-grid's **Affects Routing** property does nothing. `PCB_GRID_ROLE::ROUTING` is never asked for, and the router snaps
  to every grid that affects the cursor.)
- **0210** IPC API: reading and writing back a footprint at an angle that isn't a multiple of 90° makes polygons of its
  rectangles, and moves its shapes by up to a nanometer: they are sent in board coordinates, which are rounded. The patch
  adds a proto field with the footprint's own geometry. (The rest of what 0105 does for quarter turns.)
- **0212** IPC API: the same for the footprint's pads and texts, which come back up to 2 nm from where they were.
- **0213** IPC API: a footprint that is read and written back loses the component classes it has from its symbol, so
  rules that ask for them don't match it any more.
- **0214** A polygon whose file repeats its first point at the end loses that point over the API, and in a turned
  footprint: the chain is closed after its points are in.
- **0215** The text of a dimension in a footprint moves by the footprint's position each time the board is saved and
  opened: the file has it in board coordinates, and the parser takes it as a position in the footprint. (Seen in the
  RoyalBlue54L-NFC-Antenna demo.)
- **0220** The symbol library's fields table lets you set **Exclude From BOM** and the other attributes on a derived symbol.
  Library files store them only for its root, so what was set is gone once the library is read again. The patch shows the
  root's there, read-only, as the table already does for the two power attributes.
- Not yet a patch: the Interactive Delete Tool passes over the pins in the symbol editor, because
  `SCH_COLLECTOR::DeletableItems` has no `SCH_PIN_T` (it still has `LIB_SYMBOL_T`). Seen in our tests of the same code.
- Not yet a patch: a field added in the symbol library's fields table shows on every symbol's drawing, at its origin. In
  Symbol Properties a new field starts hidden.
- **0219** A field added to a turned footprint (by the fields table, a property or a netlist update) has another angle over
  the IPC API than in the file: it lies along the footprint, but its attributes, which `Serialize()` sends, say 0.
- **0216** Spread Tracks: finishing where a track finds no way deletes that track. The patch leaves everything as it was.
- **0218** `VIEW::Add()` gives an item without layers a pointer to the view but doesn't list it, so `VIEW::Clear()` leaves
  that pointer. The item then reaches freed memory once the view is gone. (A sheet-specific ERC marker, while another
  instance of its sheet is shown. A frame keeps its view, so desktop KiCad doesn't crash.)
- **0222** Show relative skew of diff pair tracks: a click could take another net's track, or a via, which gives "Phase skew
  initial selection failed". Tracks that don't start exactly at the middle of a pad were read backwards, so parallel parts
  counted as unknown, and the coupled track's parts were looked up by the other track's segment numbers.
- **0223** A net's length stops short of a pad that has a via in it and a short track from its middle to the via: the end of
  that track counts as an open one. Tune Length and the skew tool then have no pad at that end.
- **0192** `VisibilityLayerFromRenderLayer()`, `VisibilityLayerToString()` and `RenderLayerFromVisbilityString()`, the names
  of a layer preset's objects, aren't exported from kicommon, so only code inside it can call them.
- **0193** How near an item has to be to a click, 5 pixels, is a constant in four places, and counts the screen's own
  pixels, so it's less than 2 mm on a tablet and half of that on a dense display. `SetPointerReach()` sets it, for a
  finger. An item's handles are drawn at the display's density, and of several within reach, the nearest one is taken.
- **0194** Size: the 7,900 rows of the simulator's parameter tables are 7 MB of code in a WebAssembly build of 58 MB, as
  each combination of string lengths instantiates `emplace_back()` again. A method that takes plain strings ends that,
  with the tables unchanged. `BuildBitmapInfo()`, the list of icons, has the same pattern (1.4 MB).
- **0186** Performance: `BOARD::ResolveItem()` looks through the whole board for every ID that its index lacks. A caller
  that asks for thousands of new ones spends nearly all its time there (21 of 24 s for 2,100 changes on a board of
  9,000 items). `BOARD::ITEM_LOOKUP_SCOPE` indexes everything once for as long as it lives.
- **0118** A zone fill recomputes every via's and pad's conditional flashing outside its commit: undoing the fill
  leaves the flashing it set, and the commit's consumers never see the change.
- **0124** `kicad-cli pcb export stats --format json` under `LC_ALL=C` (a container's default) writes every area as
  `""`: the report's `nlohmann::ordered_json` converts wxStrings through the C locale, which drops the "²" of
  "mm²" (`json_conversions.h`'s UTF-8 `to_json` covers `nlohmann::json` only).
- **0125** Clearance Resolution between two through-hole pads offers all 32 copper layers in its layer chooser on any
  board (In1.Cu to In30.Cu on a two-layer board, each with the same report): the pads' layer sets are intersected
  with `LSET::AllCuMask()`, not the board's enabled layers. (The patch is on 0123's split; the fix is one line in
  `BOARD_INSPECTION_TOOL::reportClearance()` upstream.)
- **0127** The Measure tool's ruler comes out black on GAL_MODERN: RULER_ITEM draws its drop shadows and lines at the
  same depth and puts the shadows on LAYER_GP_OVERLAY on any GAL but Cairo, assuming OpenGL's keep-the-first order;
  GAL_MODERN draws in painter's order, so the shadows cover the lines. The shadows go on LAYER_SELECT_OVERLAY (as the
  other preview items') one depth step behind the lines.
- **0042, 0043, 0044, 0051** Output that depends on the C++ standard library (`std::sort` ties):
  netlist pins, a package's units, a unit's pins by position, schematic clean-up line order.
  Linux, macOS, and Windows builds can write different netlists for the same schematic.
- **0134** Zone priorities depend on the platform: `AutoAssignZonePriorities()` sorts the zones by their assigned
  priority alone, so zones of equal priority come out in whatever order the standard library's `std::sort` leaves
  ties, and the same board can get different priorities on Linux and Windows. The patch orders ties by UUID.
- **0137** IPC API: a zone's hatch smoothing level (its holes come back square and it fills differently) and a linked
  placement rule area's link set and repeat options (it comes back unlinked) are lost through Serialize/Deserialize.
- **0138** The board caches zone bounding boxes by address until its timestamp moves, so a zone made where a freed
  one was (a detached copy, say) reads the freed zone's box. Which address comes back depends on the allocator, so
  two builds disagree on which zones an edit touched.
- Not yet a patch: Duplicate Zone onto Layer gives the copy the original zone's UUID
  (`BOARD_EDITOR_CONTROL::ZoneDuplicate()` uses `make_unique<ZONE>( *oldZone )`, which copies `m_Uuid`), so the saved
  board has two items with one id. Found by reading; `Duplicate()` gives a new one.
- Not yet a patch: the Zone Manager's Auto-Assign never settles. `assignPrioritiesFromGraph()` takes the zones nothing
  ranks in ascending order of their present priority and numbers them from the highest down, so zones that don't overlap
  swap places on every run (the multichannel mixer demo with a zone added on B.Cu; `scripts/zones/steps.json`).
- **0061** Exchange Footprint breaks similarity ties by memory address: new UUIDs differ run to run.
- **0141** The geometric constraint solver gives different answers on different builds: Eigen's SIMD paths (SSE2 on
  every x86-64 build) sum in another order than its scalar path, and planegcs's iterations turn the last-bit
  differences into solutions micrometres apart (a Parallel on two free lines: about 4 µm between an x86-64 build and a
  build without SIMD). The patch keeps the vendored Eigen on its scalar path everywhere (`EIGEN_DONT_VECTORIZE`).
- **0122** The router commits a route's new tracks in memory address order (NODE::GetUpdatedItems() walks two
  address-hashed sets), and they take their UUIDs in that order: the same route gives its tracks different UUIDs
  from run to run. A tuning pattern's commit adds and removes them in address order too, and a via stitch area's
  edit removes the vias it retires in address order. Now in a geometric order (kind, layers, ends, width) and UUID
  order.
- **0120** The IPC API serializes a group's or a generator's (tuning pattern, via stack, via stitch) members in
  memory address order: the same board serializes differently from run to run. Now in UUID order, as the file
  format writes them.
- **0115** Cleanup Tracks & Vias picks which of two co-linear segments survives a merge by memory address
  (and removes items in address order), and the track-to-track teardrops sort a net's tracks by width with
  `std::sort`: the same board keeps different segment UUIDs from run to run, and gets its teardrops in a
  different order on different standard libraries. Both now order by UUID.
- **0069** The Symbol Fields Table (and `kicad-cli sch export bom`) leaves rows whose values compare
  equal but are written differently ("4.7K", "4K7") in the standard library's sort order: a BOM sorted
  by value lists them differently on different platforms.
- **0100** STEP export writes the time of writing into the header, so the same board exports to a different
  file each time; it honours `SOURCE_DATE_EPOCH` now (reproducible-builds.org), for exports kept in version
  control or compared.
- **0101** STL export writes ASCII (OCCT's default): a board with its copper, silkscreen and mask is 17.7 MB where
  binary STL is about 3.5 MB, which every viewer and slicer reads too.
- **0102** `SHAPE_POLY_SET::Fracture()` and `Unfracture()` drop arcs: every filled graphic polygon with holes is
  fractured (a `gr_poly` holds one outline), so one drawn or imported with arcs saves with corners instead.
- **0103, 0167** 3D export's mesh formats (GLB, PLY, STL; 0167: U3D and PDF) tessellate at a fixed 0.14 mm and 30°
  ("We could make this a tunable parameter"); `--mesh-deflection` and `--mesh-angle` make a file smaller when it must
  fit a limit.
- **0166** `kicad-cli pcb export stpz` without `--output` fails with "Unknown export format": the switch that names the
  default file after the board has no case for it.
- **0170** Importing another tool's project: the board's footprints aren't linked to their symbols, so the first Update
  PCB from Schematic adds every part again (`LinkImportedFootprints()`; `kicad-cli import` calls it, and the project
  manager's import could, in `PCB_EDIT_FRAME::KiwayMailIn()`); `kicad-cli import` doesn't do the rest of what the
  project manager does (source libraries, names, and fields from the schematic); an EasyEDA Pro schematic of several
  sheets saved to another folder names its sheets in the source's folder, so they open empty; and a gEDA block whose
  schematic is missing is saved naming a file nothing writes.
- **0104** `PACKED_RTREE`'s Hilbert bulk load sorts with `std::sort` and no tie-break, so items with equal Hilbert
  values are visited in an order that depends on the standard library: DRC places a marker on a different
  colliding piece on Linux (libstdc++) than with libc++ (macOS, wasm).
- **0105, 0106, 0107** IPC API: footprint details lost through Serialize/Deserialize (an API client that moves
  a footprint rewrites them in the file): a rotated footprint's rectangle corners swap (as 0024 fixed in the
  writer), the footprint's groups, constraints and dimensions are dropped, a net-tie group's text is respaced
  (`"1,2"` becomes `"1, 2"`), and a rule area's copper settings (such as its thermal gap) are lost. 0107 adds
  two proto fields.
- **0108** IPC API: a tuning pattern comes back without its base lines (the track it was drawn on, so it can't
  be regenerated or edited), the width, gap and net of its last regeneration, the targets of its other modes
  (the file keeps them all), and its name; an unconstrained target length (1 km) overflows `MinOptMax`'s 32
  bits and comes back negative. Adds seven `TuningPattern` fields.
- **0160** IPC API: a schematic group's design block link is lost through Serialize/Deserialize; a board group's is kept.
- **0109** (its `generator_tool.cpp` part) `GENERATOR_TOOL`'s property listeners stage on the managed commit
  without checking there is one: a property set outside the properties panel (the merge applier) on a generated
  item's Locked dereferences null. They now need a managed commit, and act only on their own tool's board.
- **0110** Router (a master regression since the diff pair rework of 2026-09-08; 10.0 is fine): a pair
  assembled from existing tracks has no gap constraint, so `DIFF_PAIR::CoupledSegmentPairs()` counts only
  segments within 10 µm of touching as coupled. Tune Length of a Differential Pair never meanders (too short,
  the length unchanged) and `CoupledLength()` is 0. The pair's own gap is the constraint's opt again.
- **0151** Symbol editor: Paste does nothing with plain text. Its comment says what isn't a symbol is pasted as text, but
  `ParseLibSymbols()` gives no symbols, rather than an error, for text that doesn't start with a parenthesis.
- **0152** Symbol editor: Draw Polygons closes the outline only in memory. The file has just its points, so the last edge is
  gone when the library is read again. The first point is now repeated at the end, as in KiCad's own libraries.
- **0023** Board files list tracks by net code, but a reload renumbers nets, so saves churn in git
  after edits (ours is opt-in; upstream could make it the default).
- **0001** CMake replaces `CMAKE_MODULE_PATH` instead of appending, so cross builds can't add Find
  modules. Small, harmless for desktop.
- **No patch.** Import Graphics with Place at and a scale other than 1 puts the graphics in the wrong place: both dialogs
  (`DIALOG_IMPORT_GRAPHICS` and `DIALOG_IMPORT_GFX`) divide the position by the scale, but `MapCoordinate()` adds the
  offset after scaling. X = 50 mm at scale 2 lands at 25 mm. Our `import_graphics.cpp` leaves the division out.
- **No patch.** Import Specctra Session gives a via the wrong hole when its padstack has the Default class's drill and its
  net's class has another: `SPECCTRA_DB::makeVIA()` stores such a drill as undefined, and the via then has its own class's.
  A 0.7 mm via with a 0.4 mm hole comes back with the 0.6 mm hole of its class. Our `autoroute.cpp` writes the drill.
- **No patch.** Footprint editor: Duplicate and Increment of several pads gives them all the same number.
  `GetNextPadNumber()` asks the footprint, and the copies aren't in it yet. (Ours counts the numbers it has given.)

## 2. Applies indirectly (ideas desktop KiCad could adopt)

Features we built on KiCad's engine that a desktop KiCad could have too; these would be feature
requests or new code upstream, not our patches.

- **Hover a hidden layer to preview it faintly** ([layer-hover-preview.md](../../plans/layer-hover-preview.md)).
- **0112** Expand a selection along its copper a layer at a time (Altium's Tab): the selection's connected tracks
  on its own layers, then across vias. `selectAllConnectedTracks()` takes the layers it keeps to; pcbnew could bind
  `ExpandConnectionByLayer()` to an action of its own ([tab-select-connected.md](../../plans/tab-select-connected.md)).
- **Placement links**: which part and pin each bypass capacitor serves, from a "Decouples" field a
  suggester fills from the schematic ([decoupling-links.md](../../plans/decoupling-links.md)), and what any other
  part goes next to, from a "Near" field ([b10-placement-links.md](../../plans/b10-placement-links.md)).
- **Frameless tools** (the "without an edit frame" patches in §3) would let `kicad-cli` and the IPC
  API run KiCad's own selection, placement, exchange, annotate, and update-from-schematic code
  headless. Pitch as testability and scripting, not as a web port.

## 3. Applies only to web or collaborative versions

Needed by any browser build or any multi-user KiCad (PCBJam, ZiroEDA, us), not by desktop.

- **Portability for wx/OS without features:** 0002 (`UNIX` true on Emscripten), 0008 (libcontext
  backend), 0009 (kiway lib path, GLAD vs GLES2), 0010 and 0040 (thread priority/name where the pool
  can't), 0011 (no GLX/EGL), 0012 (no wxWebView), 0013 and 0039 (no wxFileSystemWatcher), 0016 and
  0041 (duplicate symbols against static wx), 0038 (eeschema and pcbnew names that collide in one
  program).
- **WebGPU renderer:** 0025 (render loop one step at a time), 0026 (shaders to WGSL), 0027 (WebGPU
  RHI device). Upstream's new RHI is the natural home if KiCad ever wants a web target.
- **Deterministic results across peers:** 0050 (drag item sets in KIID order), 0063 (write teardrop
  zones' UUIDs so every load names them alike), 0078 (a schematic plot's items of one type and layer in
  KIID order, not R-tree order), 0079 (DXF block handles in one evaluation order, PDF bookmarks with a
  stable sort), 0080 (a SPICE model port's name from its first hierarchical label in KIID order), 0098 (the
  raytracer's random numbers per thread, seeded by block and SSAO row: the same `pcb render` image every time).
- **Frameless tools and headless hosts:** 0021, 0045 (layer order outside the canvas), 0028
  (router), 0029, 0030, 0047, 0049 (selection), 0031 (exchange), 0034 (align), 0035 (placement),
  0048, 0052, 0053, 0056 (schematic edit, wire, place, sheet tools), 0054 (annotate), 0055
  (clipboard), 0057, 0059, 0060 (Update PCB from Schematic), 0058 (back-annotation), 0037, 0064,
  0065 (CvPcb services and assignment), 0046 (schematic downgrade job), 0067 (BOM export jobs),
  0068 (the Symbol Fields Table's reference helpers next to its model), 0070 (Change / Update Symbols'
  logic out of the dialog: `CHANGE_SYMBOLS`), 0071 (Swap, Swap Pins, Swap Pin Labels, Swap Unit Labels and
  the attribute toggles without a frame, on the caller's commit), 0076 (the net navigator's item text as
  a function of its own, for a headless navigator), 0077 (the schematic plot and netlist jobs out of the
  jobs handler, so a host runs them without `kicad-cli`), 0081 (the board export jobs, BOM to ODB++, out of
  the jobs handler as `PCB_EXPORT_JOBS`, on whatever board the host names, so a host runs `kicad-cli`'s own
  `pcb export` commands against a board it has), 0097 (`pcb render`'s 3D render job joins them in
  `PCB_EXPORT_JOBS`, so a host renders a board it has with KiCad's raytracer), 0169 (`kicad-cli sch import`'s job out of
  the jobs handler as `RunSchImportJob()`, as `RunPcbImportJob()` is), 0171 (Convert to Outlines' tracing of a placed
  image out of the board's and the schematic's tools, which each had a copy, as `TraceReferenceImage()`), 0172 (the
  schematic's graphic tool and point editor ask the host for the commits they push), 0173 (a table's two clicks and an
  image's placement as host steps of the schematic's drawing tools), 0174 (which of a shape's points the graphic tools
  wait for, so that a host's hint can name it), 0175 (align, justify, change type, lock, the table commands, sheet pin
  clean-up, Break and Slice, and what Repeat Last Item keeps, without a frame), 0176 (rule areas, placing one sheet pin,
  Unfold Bus, and the lasso as host steps of the schematic's drawing and selection tools), 0178 (Shape Modification,
  Create from Selection, Swap, and Mirror as functions on items and a commit, out of the edit and conversion tools), 0179
  (the board selection tool's Select Connection, net, sheet, unconnected footprints, and Unroute actions as host steps, on
  the host's commit), 0181 (Trim Shape and Extend Line or Arc as host steps, their hover and preview in a class that
  KiCad's own loop uses too), 0184 (Geographical Reannotate's numbering as a class with its own options, out of its
  dialog, which keeps the controls and the report), 0185 (Repeat Layout, Update Linked Layouts, and Unlink Layout as a
  class on a board and a commit, `REPEAT_CHANNELS`, out of the multichannel tool, which keeps the dialogs and the
  preview), 0187 (the IDF export job joins `PCB_EXPORT_JOBS`), 0189 (the STEP and IGES loader's helpers are local to their
  file, so a program can link it beside the STEP exporter), 0099 (the 3D model export job,
  STEP, STL, GLB and the others, joins them too, in a file beside the STEP exporter, so a build without
  OpenCASCADE leaves all of it out), 0109 (the length tuning tools' loop as begin / event / end steps, as the
  drawing tools', so a host drives Tune Length, Diff Pair Length and Skew one event at a time; their info bar
  warnings, settings dialog values and preview items without a frame), 0094 (the drawing tool's shapes one event
  at a time: lines, arcs, rectangles, circles, ellipses, Béziers and graphic polygons as "runs" that the tool's
  own loop and a host drive alike), 0096 (the point editor's steps one event at a time), 0113 (texts, text boxes
  and tables as runs too: where pcbnew opens the new item's properties dialog the run waits for the host's), 0129
  (dimensions and leaders as runs: aligned, orthogonal, center and radial dimensions and leaders one event at a time,
  a double click's height at once, and a new leader's properties dialog the host's after its commit; the point
  editor without a frame takes dimensions), 0131 (Place Reference Images as a run: the file dialog a click opens
  is the host's without a frame, the image follows the pointer until the next click, and the point editor without
  a frame takes reference images), 0132 (Import Graphics' placement as a run: the dialog's items, or without a
  frame the host's, grouped and joined if asked, placed at once or following the pointer until a click), 0114
  (Switch Track Width to Next / Previous and Increase / Decrease Via Size on a selection, the next or previous size
  of the board's lists, and the track width a segment gets from the design rules, as functions on a commit and the
  design settings in `tools/track_via_size_ops.cpp`: `BOARD_EDITOR_CONTROL` and
  `PCB_EDIT_FRAME::SetTrackSegmentWidth` call them, and a host without the frame or `edit_track_width.cpp` does
  too), 0116 (Place Vias: `DrawVia()`'s via placer out of the function, taking the drawing tool rather than the
  frame, and the shared via placement helpers taking the board and view; a host runs it one event at a time, and
  where pcbnew pops its "Select Net:" menu the run waits for the host's choice), 0119 (Draw Via Stitch area: without
  a frame the closed outline's stitch waits for the host's properties dialog and is created through the tool's
  commit; VIA_STITCH_TOOL's Exclude From Stitching and Clear Via Stitching Exclusions as static functions on a
  caller's commit, regenerating in UUID order rather than by address), 0121 (the point editor without a frame takes
  generators too: a tuning pattern's and a via stitch area's handles go through their own edit behaviors, and the
  generator's EditStart(), Update(), EditFinish() and EditCancel() are called directly rather than through
  GENERATOR_TOOL's actions, which a host's tool manager never dispatches), 0126 (the Measure tool's loop as a
  run with a step per event, which the tool's own loop and a host drive alike: the host gives the units, the
  board editor's magnetic settings without a frame, and reads the ruler's origin, end and figures), 0128 (Place
  Vias' blind and micro vias without a frame span the layer pair the host sets, where the frame's screen's
  `m_Route_Layer_TOP` / `m_Route_Layer_BOTTOM` is the pair with one), 0140 (the geometric constraint tool: its pick
  loop as a run with a step per event, which the tool's own loop and a host drive alike; the value dialog's answer, the
  info bar's messages and the constraint panel are the host's without a frame, and its commits come from a factory the
  host may set), 0205 (Place Microvia Stack as a run like the other drawing tools', with `HostItems()` for what follows the
  pointer; without a frame and without presets it waits for the host's dialog, and what that dialog changes on a stack is a
  function on the caller's commit), 0206 (the microwave shapes' footprints from their sizes and a board, in
  `microwave/microwave_shapes.cpp`, which the tool and its dialogs call, and `NewDefaultFootprint()`, the frame's new
  footprint with the default texts from the design settings), 0211 (Place Sub-Grid as a run like the others, and
  `SetPcbGridSources()`, which gives a canvas the board's sub-grids without the draw panel), 0217 (Auto-Place Footprints
  without an overlay to draw the free areas on).
- **Inspection reports without the frame:** 0123 (Clearance Resolution, Constraints Resolution and the DRC
  dialog's Inspect for a violation as functions in `tools/board_inspection_reports.cpp` taking the board, a units
  provider and the active layer, and adding the report's pages through a callback; `BOARD_INSPECTION_TOOL` keeps
  the picking, info bar messages and dialogs, and builds its layer chooser from the per-layer reports).
- **The skew tool without the frame:** 0221 (`DIFF_PHASE_SKEW_TOOL`'s calculation apart from its drawing, with its errors
  and the choice of the source pads in virtual functions; the settings dialog isn't in our build).
- **Library tables without the grid:** 0142 (the checks the library table dialogs make before they save, as
  `LIBRARY_TABLE::Verify()`: which row is wrong and why; `LIB_TABLE_GRID_TRICKS::VerifyTable()` calls it and keeps the
  message box. It also fixes a small desktop bug: a duplicate nickname's error put the cursor in the Enable column, not
  the nickname's).
- **Symbol libraries without a file:** 0143 (the library writer's formatting as `SCH_IO_KICAD_SEXPR_LIB_CACHE::FormatLibrary()`,
  which both kinds of library now use, and `SaveSymbolItem()` for one field, pin, or graphic; nothing written changes).
- **Footprints without a file:** 0153 (`PCB_IO_KICAD_SEXPR::FormatField()`: one field of a footprint, as the footprint
  writer's loop writes it; every other item already has `Format()`. Nothing written changes).
- **The footprint editor's tools without the frame:** 0154 (the selection tool takes the editor from the board when there
  is no frame: a footprint holder is the footprint editor's), 0155 (Add Pad's placer apart from the frame, and Place
  Vias' run without a frame for any placer, with rotate and flip), 0156 (the pad table's values, import, and export as
  functions in `pad_table.cpp`, which the dialog now calls; nothing changes on the desktop), 0157 (a pad's handles in the
  point editor without a frame), 0158 (the drawing tools put what they draw in the footprint, and Place Footprint Anchor
  runs one event at a time), 0159 (Edit Pad as Graphic Shapes without a frame: the pad edited is the host's to say).
- **The symbol editor's tools without the frame:** 0144 (the selection tool in a library symbol, with a host in place of
  `SYMBOL_EDIT_FRAME`), 0145 (the move, edit, and pin tools and `SCH_COMMIT` on that host, a move going one pointer event
  at a time), 0146 (the pin table's rows, values, numbers, and CSV as functions in `pin_table.cpp`, which the dialog now
  calls. It also fixes a small desktop bug: a pin added by typing another number into a grouped row went to every body
  style, not the row's), 0148 (the schematic and symbol editors' point editor on that host, one event at a time), 0149
  (the graphic tool's loops as runs that take one event at a time, on the tool's event loop or from a host), 0150 (Copy,
  Paste, and Duplicate in a symbol apart from the clipboard and the move that follows).
- **Schematic groups without the frame:** 0161 (a commit with a group entered takes the group's screen, not the missing
  frame's; an item added to another screen no longer joins the group; and `SKIP_ENTERED_GROUP`, as `BOARD_COMMIT` has, for
  changes that aren't the user's own).
- **Zones without the frame:** 0133 (the point editor on zones for a host without a frame, 0096's split, and Create,
  Remove and Chamfer Corner under the conditions the context menu offers them), 0135 (the Zone
  Priority moves, Merge Zones' checks and merge, and the first unused priority as functions in `zone_edits.cpp` taking
  the board and a commit, messages through a callback), 0136 (Generate Placement Rule Areas' search and generation as
  functions in `tools/placement_area_generator.cpp`; the Multichannel tool keeps its dialogs. A new area is on the
  board's copper layers, not all 32: the file keeps only the board's, so the area read back had another layer set,
  which the next save sorted elsewhere).
- **Repeat Layout without the tool:** 0162 (matching two areas by what connects them, and copying one's layout onto the
  other, as functions in `tools/repeat_layout.cpp` taking the board and a commit, with Apply Design Block Layout's part
  that gives a group a block's layout; the Multichannel tool and `PCB_CONTROL` keep their dialogs. It also fixes a small
  desktop bug: a design block's layout applied after Repeat Layout was used was matched with that tool's idea of the
  global nets).
- **The 3D viewer's layers on the thread pool:** 0163 (`BOARD_ADAPTER::CreateLayers()` started detached threads for the
  zones and the copper layers and looked every 10 ms whether they had finished; it hands the same work to KiCad's thread
  pool, which keeps to `MaximumThreads`. A host with few threads could not start them beside the pool's), 0164 (the
  raytracer's shading, blur, and quick preview, and `IMAGE::EfxFilter()`, likewise).
- **The raytracer without the 3D cache:** 0165 (`BOARD_ADAPTER::m_ModelSource`: a program that has the models already,
  as a browser's 3D view does, gives them to the raytracer, which otherwise reads them through the cache manager and the
  loader plugins).
- **Specctra without the frame:** 0073 (the frame's Export Specctra DSN / Import Specctra Session
  wrappers move to `files.cpp`, so the converter needs no frame, dialog or tool headers; also lets
  `kicad-cli` and the API handler take it without the editor), 0074 (DSN text and session text in
  memory: `FormatPCB()`, `LoadSESSION( LINE_READER& )`, no temporary files or file-path design
  names; and `SetImportPlacement( false )`, routes only: a router's rounded placement no longer
  nudges every footprint).
- **0195** A browser build has no OpenGL canvas, so `OPENGL_GAL` and its loader aren't linked (half a megabyte).
- **0200** Every start of a browser build logs three errors: `InitPgm()` reads the plugin schema, which only plugins
  need, and runs `which` twice to find a Python. The schema is read when plugins are loaded, and Emscripten looks for
  no Python.
- **0201** Over the IPC API, `kicad-python`'s `Board.get_project().get_text_variables()` fails with "the requested project
  is not open at path …": a board's `DocumentSpecifier` has the project's path without the last separator, and the check
  wants one. Boards and footprints name it with `PackProject()` now, as schematics do.
- **0224** The headless loader merges overlapping wires in every schematic it reads, so a copy that loads the save of a
  document other people have open loses wires that they still have. Files of the current format are loaded as they are.

## 4. Applies only to SharedCopper

- **Our build target:** 0003, 0014, 0015, 0017, 0018 (the 3D model math, `S3D_CACHE` and the 3D viewer
  settings in; its model loaders stay out), 0036, 0075 (`KICAD_WEB_CORE` source sets and archives), 0147
  (the symbol editor's tools without their dialogs), 0004 (our wasm wx port detection), 0005 (fonts from our web layer), 0006, 0007 (drop
  EMF/WMF and database libraries from our core), 0168 (other tools' schematic importers in an object library that only
  a program that imports links), 0196 (the board's and the schematic's API handlers in, for plugins).
- **Our test tooling:** 0019 (zone-fill fingerprint trace for native vs. wasm comparisons).

## Other projects

| Project | Fix | Status |
|---|---|---|
| Clipper2 | `ProcessIntersectList()` sorts coincident intersections with `std::sort`; results differ by standard library ([draft](clipper2-stable-sort-intersections.md), our 0020) | **Fixed upstream** in [PolyClipping/Clipper2 f774daf](https://github.com/PolyClipping/Clipper2/commit/f774daf12) (2026-11-09). KiCad master still vendors the old code (`std::sort` at `thirdparty/clipper2/.../clipper.engine.cpp:2630`, checked at KiCad `75499699`, 2026-11-25). Item for KiCad: bump the vendored Clipper2; then drop 0020. |
| naga (wgpu) | SPIR-V → WGSL fails on combined image samplers (`uniform sampler2D`, `invalid id`) in naga 30.0.2 ([webgpu-rhi.md](../design/webgpu-rhi.md)); we split samplers in the shader source instead | Check naga's issues for an existing report before drafting anything. |
| ngspice | `resume` runs every analysis of the circuit again, from the first, instead of going on with the one that was paused (`CKTdoJob()`; `patches/ngspice/0001`, on ngspice 47) | Ours only. Useful to anybody who pauses a circuit with two analyses; check its tracker before drafting anything. |
| ngspice | A model's unknown parameter that isn't a number ends the program where `strtod()` sets `EINVAL` (musl), instead of a warning (`INPgetMod()`; `patches/ngspice/0002`, on ngspice 47) | Ours only. A one-line fix; check its tracker before drafting anything. |

## Fixed upstream

- 0020 (Clipper2): see the table; drop once KiCad vendors a Clipper2 with f774daf.
