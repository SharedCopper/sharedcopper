# Board editor

This page covers navigating, selecting, routing, drawing, editing properties, configuring rules, running DRC and
autorouting, exporting fabrication files, and collaborating in the SharedCopper PCB editor.

## Layout and rendering

A standalone board opens directly in the board editor at `/<org>/<repo>`. Switch between **Board**, **Schematic** (in a
project that has one), **3D**, and **Split** in the top toolbar. **Split** is available on screens wider than 900 px. It
shows the board beside the schematic or the [3D view](#3d-view), whichever you used last.
The left sidebar holds the **Inspector**, **Routing & Grid**, and **Copper Zones** cards; the right dock holds
**Layers**, **Display**, **Selection Filter**, **History**, and (once an MCAD tool is linked) **MCAD**. Click any panel
heading to collapse or expand it.

Boards render using KiCad's GPU canvas on **WebGPU (GPU)** by default, falling back automatically to KiCad's software
canvas (**Cairo (software)**) when the browser does not support WebGPU. To switch renderers or check frame timings,
click the gear (**Settings**) button in the top-right toolbar and choose **Renderer** under **Display**.

### Colors

Boards open on a dark canvas and schematics on a light one. To change that, click the gear (**Settings**) and choose
**Dark**, **Light**, or **System** for each under **Appearance**. **Sync both to system** makes both canvases follow your
computer's light or dark mode.

**Color Themes…**, below that, opens every theme you can choose: SharedCopper's own and the ones in KiCad's catalog. They
are in your account settings too. A theme shows a small board, a small schematic, or both: click one, and that canvas
changes at once. You can use one theme for boards and another for schematics.

To use a color theme from desktop KiCad, drop its `.json` file on the dialog, or click **Choose files…**. KiCad keeps the
themes you made in the `colors` folder of its settings. A `.zip` package with color themes works too.

Your choice is saved in your account, only you see it, and it also applies to the symbol and footprint editors and the
[Gerber viewer](gerber-viewer.md). Exports and plots keep their own colors.

### Pointers

On the canvas of the board, schematic, symbol, and footprint editors, the pointer shows the active tool. While you hold
`Shift` or `Ctrl` (`Cmd` in place of `Ctrl` on macOS), it also shows whether a click adds items to the selection,
removes them, or toggles them. To use your system's pointers instead, turn off **Tool pointers** under **Appearance**
in **Settings** (or in your account settings). Phones, tablets, and browsers that don't support tool pointers always
use the system's pointers.

To line things up by eye, choose a **Crosshair** in the same place: lines through the pointer across the whole canvas,
either horizontal and vertical (**Full**) or diagonal (**45°**). It's on every canvas, the Gerber viewer's too.

## Navigating the canvas

- **Zoom**: scroll the mouse wheel (zooms around the pointer), or press `Home` (or click **Zoom to fit**) to fit the
  board.
- **Pan**: middle-drag or right-drag on the canvas, or hold `Shift` while scrolling the wheel to pan horizontally. With
  nothing selected, the arrow keys pan too (hold `Shift` for bigger steps).
- **Previous view**: press `Alt+Z` to go back to the zoom and position you had before, and `Alt+Shift+Z` to go forward
  again.
- **Local origin and coordinates**: press `Space` to set the local coordinate origin at the pointer (snapped to the
  active grid in live sessions). The status bar shows X/Y and dx/dy/dist from the local origin; click **r·θ** in the
  status bar to add polar coordinates (θ measured counterclockwise).
- **Drill/place and grid origins**: choose **Draw** > **Origins** > **Set Drill/Place Origin** or **Set Grid Origin**,
  then click the point. Drill, position, and Gerber files can start at the drill/place origin
  (**Use drill/place file origin** in **Fabrication Outputs…**), and the grid lines up with the grid origin. Both are
  saved with the board and shown on it: red for drill/place, blue for the grid. The same menu resets them.
- **Layers**: in the **Layers** panel (right dock), check or uncheck layers under **Copper**, **Technical**, **User**,
  and **Objects**, or click **All**, **Front**, or **Back**. **Back** also turns the view over. Click the `▸` button on
  any copper layer row to make it the active routing layer (or the active drawing layer while a drawing tool is open).
  Hovering over a hidden layer or over a hidden **Tracks**, **Vias**, **Pads**, **Zones**, or **Ratsnest** toggle
  previews it faintly without making it selectable.
- **Flip the view**: click **Flip View** in the **Layers** panel to see the board as if you had turned it over.
  The status bar then shows **Flipped view**; click that to turn it back. Tools work as you see the board: `R` still
  rotates counterclockwise on your screen, and **Align to Left** goes by the left of your screen.
- **Outlines**: in the **Display** panel, choose what to **Draw as outlines**: tracks, vias, pads, graphics, or text. It
  helps when filled shapes cover each other. Press `K` to turn it on or off for tracks. **Zones** shows
  copper zones **Filled** or as **Outlines** only.
- **Labels on copper**: in the **Display** panel, choose what is written on the copper: **Pad numbers**, **Nets on pads**,
  and **Nets on tracks**. The names on tracks appear as you zoom in.

### Grids

**Grid** in the **Routing & Grid** card sets what you draw and move on. `N` and `Shift+N` go through the sizes, and
`Alt+4` switches between the last two you used. Choose **Custom…** for a size of your own, which can differ across and
down. This browser keeps your sizes in the list, for boards and for the footprint editor. To take one out, choose
**Custom…** again and click it under **Remove from the list**.

The grid is hidden at first. To see it, set **Grid** in the **Display** panel to **Dots**, **Lines**, or **Crosses**. Zoomed
far out, only every few grid lines are drawn.

The grid starts at the grid origin (**Draw** > **Origins** > **Set Grid Origin**). For a turned or round grid on part of
the board, place a [sub-grid](#sub-grids-and-points).

### Item grids

Each kind of item can have its own grid: footprints and pads, tracks, vias, text, and graphics. For example, keep
footprints on 1 mm while you route on 0.1 mm. Click **Edit…** beside **Item grids** in the **Routing & Grid** card and
choose a grid for each kind that needs one. The others stay on the board's grid. If you move different kinds together,
they use the largest of their grids.

**Item grids** (`Alt+N`) turns them on or off. They apply only to you: other people keep their own.

### Presets and viewports

A layer preset is a set of shown layers and objects, together with the side you see the board from. Click **Presets** in
the **Layers** panel to choose one. KiCad's own presets, such as **All Copper Layers** and **Front Assembly View**, come
first, and then the project's. A check mark shows the one that matches your view. If a preset hides the active copper
layer, a visible one becomes active.

To save what you see now, choose **Save Preset…** and enter a name. If the project already has a preset with that name,
the button says **Replace**. KiCad's own presets can't be replaced or deleted.

A viewport is a named area of the board. Pan and zoom to the area, click **Viewports**, and choose **Save Viewport…**.
Choose its name from the same menu to go back to it. **Delete Preset** and **Delete Viewport** are in the same menus.

Presets and viewports are saved in the project, so everyone who works on it can use them, and so can desktop KiCad.
Saving, replacing, or deleting one can be undone. Choosing one changes only your own view.

## 3D view

Click **3D** in the top toolbar, or press `Alt+3`, to see the board with its parts, solder mask, silkscreen, and holes.
The colors come from the board's stackup. The view updates as anyone edits the board.

- **Move around**: drag to turn the board, right-drag to move it, and scroll to zoom toward the pointer. Drag the cube
  in the corner to turn the board, or click one of its faces to look from that side. The buttons under it bring back the
  default view and turn the board over. Double-click a part to zoom to it, or double-click beside the board to see all
  of it. The [keys](shortcuts.md#3d-view) are the ones KiCad's 3D viewer uses.
- **Select parts**: click a part to select it. Hold `Shift` or `Ctrl` to add parts to the selection or remove them from
  it. It's the same selection as on the board, so the **Inspector** shows the part's properties, and in **Split** you
  can find a part from either side.
- **See your collaborators**: their pointers, their selections, and what they're moving or routing appear in 3D in their
  colors, and they see your pointer in both views. A pointer on the other side of the board is faint.
- **Choose what's shown**: the **3D View** panel in the right dock switches between **Perspective** and
  **Orthographic**. It also shows or hides parts by how they're mounted, parts marked **Do not populate**, the board
  body, solder mask, silkscreen, and solder paste, and draws a grid under the board. **Clip silkscreen at mask
  openings** leaves out the silkscreen that a board house would remove from pads.

Parts use the models their footprints name: from KiCad's 3D model library, from a library in
[KiCad's catalog](libraries.md#add-a-library), from the project's own files, or embedded in
the footprint or the board. [A part's 3D models](#a-parts-3d-models) can be changed here. To add a model of your own to
a project, upload it with the project or with **Update Files…**, in the folder where the footprint looks for it, such as
`${KIPRJMOD}/3d/`. STEP, IGES, VRML, and X3D files up to 50 MB work.

If a model can't be shown, a see-through block stands where the part is, and **Models not shown** in the panel gives the
file, the reason, and the parts that use it. Click the file to zoom to those parts. Turn off **Blocks for missing models**
to hide the blocks, and turn on **Model bounding boxes** to draw a box around each model. Your view and settings are saved
for you alone.

### A part's 3D models

Select a footprint and click **3D Models…** in the **Inspector**, or right-click it and choose **3D Models…**, to change
the models of that part on this board. Its library stays as it is. The 3D preview updates as you edit.

- **Add from Library…** opens KiCad's 3D model library and the project's own model files. It starts with models named
  like the footprint. Pick one to see it on the footprint. **Choose…** beside a model picks another file for it, with
  the same offset, scale, and rotation.
- **Embed Model File…** keeps a file of yours inside the footprint, so it goes wherever the footprint goes.
- **Add by Path** adds an empty row, for a path you type. `${KIPRJMOD}` is the project's folder.
- **Offset**, **Scale**, and **Rotation** put the model in place. The up and down arrow keys change a value in steps of
  0.5 mm, 0.1, or 90°. With `Shift`, the steps are 0.1 mm, 0.02, or 1°. **Opacity** makes a model see-through, and
  **Show** hides it without removing it.
- **Extrude a body from the footprint** makes a simple body from the footprint's outline, for a part without a model.

If a file can't be shown, the reason is below its path. **OK** saves everything as one change. To change the footprint
in its library instead, use the **3D Models** page of [Footprint Properties](libraries.md#footprint-properties) in the
footprint editor.

### Embed every 3D model

A board file only names its 3D models, so on a computer without the same libraries its parts are missing in 3D. To send a
board that shows all of them, open the `⋯` (**More actions**) menu and click **Embed 3D Models…**. The dialog gets the
files and says how many there are, how large they are, and which ones it can't find. **Embed 3D Models** then keeps a copy
of each in the board file, as one undo step. **Embedded Files** in [Board Setup](#board-setup) lists them.

A model that several parts use is kept once. The board doesn't follow later changes to a library's models, and it takes
longer to open with many large ones.

### Images of the board

The image button under the view cube makes a picture of the board as you see it, or a [3D file](#export-3d):

- **Copy Image** and **Save Image** take the 3D view as it is, with a transparent background.
- **Render Image…** uses KiCad's raytracer, which adds shadows and reflections. The picture has the 3D view's angle, and
  the parts and layers it shows. Choose a **Size** (**Current** is the size of the 3D view), a **Background**, and a
  **Look** (shadows, reflections, surface texture, and a floor), then **Save Image** as a PNG or JPEG file, or **Copy
  Image**. The preview follows the settings. A narrower image still shows everything from the view's left edge to its
  right.

Images are rendered in your browser. A large one can take a minute or more, depending on your computer. An image can be
from 64 to 8192 pixels on each side and up to 24 megapixels.

### Export 3D

**Export 3D…**, in the **⋯** menu and under the 3D view's image button, saves the board as a file for other software.
Most often that's **STEP** for mechanical CAD, **GLB** for the web and other 3D software, or **STL** for 3D printing:

| Format | What's in it | For |
|---|---|---|
| **STEP** | Exact shapes with colors | Mechanical CAD, such as SolidWorks, Fusion, or FreeCAD |
| **GLB** | A mesh with colors | Web pages, Blender, and other 3D software |
| **STL** | A mesh without colors | 3D printing and simple viewers |
| **3D PDF** | A page with the board to turn and zoom | People without 3D software; other PDF viewers than Adobe Acrobat Reader show an empty page |
| **PLY** | A mesh with colors | 3D scanning and mesh software |
| **U3D** | A mesh with colors | Placing in a PDF document with Adobe Acrobat |
| **BREP** | Exact shapes without colors | OpenCASCADE-based software |
| **XAO** | Exact shapes with the names of nets and parts | Simulation in Gmsh or SALOME |
| **VRML** | A mesh of the whole board with colors | Older 3D software |
| **IDF** | The board's outline and holes, and each part as a block of its height | Mechanical CAD that reads IDF 3.0 |

- **Board**: STEP, BREP, and XAO start with just the board body. The mesh formats also start with the copper,
  silkscreen, and solder mask. Each group remembers its own choice. Copper in a STEP file makes it much larger.
- **Parts**: all of them, the ones you selected, some **By name** (`U1, J*, R1?`), or none.
- **Origin**: what is at 0, 0, 0 in the file: the board's center, the drill/place file origin, the grid origin, or a
  point you enter, measured from the top left corner of the drawing sheet.
- **Units**, for VRML and IDF: VRML files don't include a unit, so choose the one the other software expects.
- **Heights from 3D models**, for IDF: uses the 3D model's height for a part whose footprint doesn't set one. A part with
  neither is left out.
- **Part number from**, for IDF: the footprint field to take part numbers from. A part without it uses its value.
- **More options**: only some nets' copper, how the copper is made, a compressed STEP file (`.stpz`), how fine a mesh
  is, and how large a gap in the board outline is closed.

KiCad's own exporter makes the file in your browser. The first export downloads the exporter, so it takes longer. If a
part's model can't be in the file, Export 3D says which one and why. STEP, BREP, and XAO files can't hold VRML models;
if the project has a STEP file of the same name beside the VRML one, they use that. The mesh formats take both. A VRML
file always has every layer, and IDF comes as a zip file with the board (`.emn`) and its library of parts (`.emp`).

## Selection, clarification, and basic edits

KiCad's own pcbnew selection tool runs in your browser:

- **Click** selects what pcbnew would select (empty space clears). `Shift+click` adds to the selection, `Ctrl+click`
  toggles, and `Ctrl+Shift+click` removes (`Cmd` in place of `Ctrl` on macOS).
- **Clarification menu**: when items overlap ambiguously, hold the left mouse button for half a second (long press),
  press `Alt+click` (on macOS and Linux, not Windows), or right-click and choose **Select Other (N)…** (or **Select
  Other…** from a selection's menu). Pick an item with the pointer or keys `1`–`9`, press `A` for **Select All**, `M`
  for **Show More Choices…**, or `Esc` to cancel.
- **Selection box**: left-drag from empty space. Dragging left to right selects items fully inside the box; dragging
  right to left selects items the box touches (`Shift` adds, `Ctrl+Shift` removes).
- **Lasso Select**: click it in the toolbar, then drag around the items. Draw the outline clockwise to select only what
  is completely inside it, or counterclockwise to select everything it touches. Press `Esc` or click **Select** to go
  back to boxes.
- **Connected tracks**: with a track, via, or pad selected, press `Tab` to add the connected tracks on the same copper
  layer, stopping at pads (vias are passed through, not selected). Press `Tab` again to include vias and connected
  tracks on other layers, still stopping at pads. A through via or through-hole pad is on every copper layer, so with
  one selected the first `Tab` already selects across all layers, vias included. While a page control has keyboard
  focus, `Tab` moves between controls instead.
- **Selection Filter** and **Left drag**: in the right dock's **Selection Filter** panel, toggle **All items** or
  individual categories (**Locked items**, **Footprints**, **Text**, **Tracks**, **Vias**, **Pads**, **Graphics**,
  **Zones**, **Rule Areas**, **Dimensions**, **Points**, **Other items**). Right-click any category chip for **Only
  …**. If a click hits only filtered-out items, the excluding chips flash. Under **Left drag**, choose **Select**,
  **Drag selected** (default), or **Drag any**.
- **Move, rotate, and flip**: drag a selected footprint to move it (its ratsnest redraws live and its
  nets highlight until dropped); press `R` / `Shift+R` to rotate or `F` to flip either in place or while dragging.
  [Move](#move) has the other ways to move, and what a move snaps to. While you move, drag, route, draw, or place,
  holding the pointer near the canvas's edge pans the view that way (pcbnew's auto-pan), faster the nearer the edge.
- **Rotation angle**: what `R` and `Shift+R` (and the rotate commands in menus and the inspector) turn by, 90° unless
  you pick 45°, 15°, 5°, or 1° under **Rotation angle** in the **Selection Filter** panel (pcbnew's Editing Options
  setting). This browser remembers it.
- **Lock and delete**: press `L` to lock the selection, or the item under the pointer; if anything selected is already
  locked, `L` unlocks all of it (locked items cannot be moved, rotated, or flipped). Press `Delete` or `Backspace` to delete (deleting a selected pad promotes the selection
  to its footprint first; press `Delete` again to delete the footprint).
- **Delete Items**: click the eraser in the toolbar, then click each item to delete. What a click would delete lights up
  under the pointer. Footprints and groups are deleted as a whole, and locked items are skipped. `Ctrl+Z` brings the last
  one back, and `Esc` or **Done** ends the tool. The other editors have it too.
- **Clipboard**: `Ctrl+C`, `Ctrl+V`, and `Ctrl+D` copy, paste at the pointer, and duplicate in KiCad's clipboard
  format, compatible with desktop pcbnew. As in pcbnew, the pasted copy follows the pointer until you click (press
  `R` / `F` on the way to turn or flip it); `Esc` takes it away. Collaborators see it once it lands, as one undoable
  change.
- **Groups**: select two or more items and press `Ctrl+G` to group them. Clicking one then selects the whole
  group, and it moves and copies as one. `Ctrl+Shift+G` ungroups. To change one item, double-click the group to enter it, then click the item; `Esc` or
  **Leave Group** goes back out. Items you draw or paste while inside a group join it. **Grouping** in the right-click
  menu also has **Add to Group** (select the group and the items) and **Remove from Group** (enter the group and select
  the items first). To name a group, select it and open **Properties** in the **Inspector**.
- **Net highlight**: press `` ` `` (or right-click an item and choose **Highlight Net “…”**) to highlight the net under
  the pointer (press `` ` `` again to clear, or press `Esc` once to clear the selection and again to clear the net
  highlight).
- **Undo and redo**: `Ctrl+Z` undoes your last edit and `Ctrl+Shift+Z` (or `Ctrl+Y`) redoes it. Each collaborator has
  their own undo stack.

### Net chains

[Net chains](schematic-editor.md#net-chains) come from the schematic with **Update PCB from Schematic**. To highlight
all the nets of one, press `` ` `` twice on one of its tracks or pads, or right-click it and choose **Net Chain** >
**Highlight Net Chain**. To measure the chain from another pad, right-click the pad and choose **Net Chain** > **Start
at This Pad** or **End at This Pad**. The next update from the schematic sets the ends again.

### Select more from what is selected

Right-click an item and open **Select**:

- **Connection** (`U`): the tracks and vias from there to the next junction or pad. Press `U` again to go on to the pads, and
  again to go past them.
- **All Tracks in Net** and **All Tracks in Net Chain**: every track on the item's net, or on all the nets of its net
  chain if it is in one.
- **Unconnected Footprints** (`O`): the nearest footprints with unrouted connections to the selected ones. Press `O` again
  to go one step further.
- **Items on the Same Schematic Sheet**: with one footprint selected, all footprints of its schematic sheet and the tracks
  between them.
- **Items with the Same Properties…**: opens [Find](#by-properties) to find other items like the selected ones.

### Move

Press `M` to move the selection, or the item under the pointer, without holding the mouse button. It follows the pointer
until you click to place it. `Esc` puts it back. An item is held by its point nearest to the pointer, such as a pad, a
corner, or its center, and that point lands on the grid.

The arrow keys move the selection by one grid step, or by 10 if you hold `Shift`. Presses in quick
succession are one change to undo, and `Esc` right after them puts the selection back. After a short pause, press
`Ctrl+Z` instead.

While you draw, route, or move something, the arrow keys move the pointer instead, and `Enter` clicks there. A small
cross shows where it is until you move the mouse.

While a footprint moves, courtyards that overlap are filled in, and so is a rule area that keeps footprints out. You can
still place it there; DRC reports it.

The other ways to move are under **Move** in the right-click menu. In each, the items follow the pointer until you click:

- **Move with Reference…**: click a reference point first to hold the selection by.
- **Move Individually**: places the selected items one after another, in the order you selected them. `Tab` skips an item.
  `Esc` stops: the item you were moving goes back, and those already placed stay.
- **Pack and Move Footprints** (`P`): puts the selected footprints close together and moves them as one.
- **Grab Nearest Unconnected Footprints** (`Shift+O`): takes the nearest footprints with unrouted connections to the
  selected ones, and moves them one after another.

**Get and Move Footprint…** (`T`) picks up a footprint by its reference, wherever it is on the board. It's also in the
menu when you right-click empty space.

**Snap to**, in the **Selection Filter** panel, sets what a move can snap to besides the grid:

- **Pads**, **Tracks**, and **Graphics**: the points of these items on the active layer, or on every layer with **All
  layers**.
- **Alignment guides**: lines a footprint up with the edges, centers, and pads of others on its side of the board, or
  puts the same gap between them. A line shows what it is aligned with. This can place it off the grid.

This browser remembers your **Snap to** choices. While you move, hold `Shift` to snap only to the grid, or `Ctrl` to move
off the grid.

To copy items by a point you choose, right-click them and choose **Copy with Reference…**. When you paste, that point
lands at the pointer.

### Change what is selected

These commands are in the right-click menu when they fit what is selected. Each is one undoable change.

- **Mirror Horizontally** and **Mirror Vertically**: around the center of the selection. Footprints can't be mirrored on
  a board: flip them with `F`.
- **Mirror About a Line…**: click two points of the line. Hold `Ctrl` to keep it at a multiple of 45°.
- **Swap Positions** (`Alt+S`): two items change places. With more, each goes to the next one's place.
- **Increase Number** and **Decrease Number**: the last number in a selected graphic text goes up or down by one,
  so `TP9` becomes `TP10`. Reference designators don't change this way.
- **Copy as Text**: copies what the selected texts, dimensions, and tables say, to paste into another program.

#### Match properties

To copy an item's properties to others, right-click it and choose **Match Properties…**. Then click each item that should
take them, or drag over several. Each click or drag is one undoable change. Press `Esc` when you're done.

What is copied depends on the kind of item. By default, a track copies its width and solder mask settings, and a text its
font, size, and layer. Click **Choose Properties…** to turn each property on or off; your browser remembers your choices
for each kind of item. A property only goes to items that have it. For example, a track's width also becomes the line width of a graphic line.

#### Modify shapes

**Modify Shapes** changes graphic shapes (**Simplify Polygons…** and **Edit Corners** also work on zones and rule areas):

| Command | What it does |
|---|---|
| **Fillet Lines…** | Rounds the corners where lines meet, with the radius you enter |
| **Chamfer Lines…** | Cuts the corners off, starting at the distance you enter |
| **Dogbone Corners…** | Adds room in inside corners for a round milling cutter, so that a square part fits |
| **Extend Lines to Meet** | Lengthens two lines to the point where they cross |
| **Heal Shapes…** | Closes the small gaps between the ends of lines and arcs |
| **Simplify Polygons…** | Removes corners that hardly change the outline |
| **Edit Corners** | Opens a table of a polygon's or a zone's corners, to type exact positions |
| **Trim Shape** | Starts a tool: click the part of a shape to remove, up to where other shapes cross it |
| **Extend Line or Arc** | Starts a tool: click near the end of a line or an arc to extend it to the next shape |
| **Merge Polygons**, **Intersect Polygons** | Makes one polygon of them all, or of the area they share |
| **Subtract Polygons** | Cuts the others out of the one you selected last |

The corners table is at the end of the **Properties** section in the **Inspector**. The corner whose row you're in is
circled on the canvas. Press `Enter` to apply a value and go to the next corner.

**Trim Shape** and **Extend Line or Arc** are also in the **Draw** menu. Point at a shape to see what a click will change.
They stay on, so you can click one shape after another. Press `Esc` when you're done. Only shapes on the same layer count.

**Create from Selection** makes something new from what is selected:

- **Polygon…**, **Zone…**, and **Rule Area…** need an outline. **Along the lines** follows lines and arcs that form a
  closed shape. For a polygon, **Along the lines, same width** also keeps the lines' width. **Around the items** goes
  around everything selected, with the gap you enter, and works for text, tracks, and shapes that aren't closed.
- **Lines…** and **Tracks…** take a polygon, a zone, or a rectangle apart into its sides. **Tracks…** also turns lines and
  arcs into tracks on the layer you choose.
- **Arc** adds an arc between the ends of a line or a track, and keeps the original. Drag its middle point to bend it.
- **Outsets…** draws a shape around each item at the distance you enter, for example a courtyard.

Turn on **Delete the originals** to remove the items you started from. Locked items always stay.

## Routing tracks

Interactive routing, zones, and library footprint placement are actively developed (in progress) and run KiCad's
push-and-shove router (PNS) directly in your browser.

1. Click **Route** in the toolbar or press `X`.
2. In the **Routing & Grid** card, set **Grid**, **Layer**, **Width** (`Net class width` or pre-defined sizes), **Via**,
   and **Mode** (**Walk around**, **Shove**, or **Highlight collisions**). [Track and via sizes](#track-and-via-sizes)
   covers the other ways to pick sizes.
3. Click a pad or existing track to start routing. Move the pointer to route and click to fix segments.
4. While routing, use these keys (the right-click menu offers **Finish Route**, **Undo Last Segment**, **Route From
   Other End**, **Attempt Finish**, **Place Through Via**, **Flip Track Posture**, **Switch Layer**, and **Cancel
   Route**):
   - `V`: place a through via (when not routing, switches between the top and bottom layers of the active pair).
   - `Ctrl+V`: place a microvia; `Alt+Shift+V`: place a blind/buried via; `Ctrl+Shift+V`: place a
     [microvia stack](#microvia-stacks).
   - `/`: flip track posture.
   - `W` / `Shift+W`: next or previous track width (in diff pair mode, the pair's size); `'` / `\`: next or previous
     via size; `Q`: open **Custom Track & Via Size**.
   - `+` (or `=`) / `-`: next or previous copper layer; `PageUp` switches to `F.Cu`, `PageDown` to `B.Cu`.
   - `Backspace`: undo the last routed segment.
   - `F`: Attempt Finish: the router routes on to the net's nearest unrouted end and finishes there (if it can't get
     there, the route stays as far as it got).
   - `Ctrl+E`: Route From Other End: what you have placed (click first to fix it) stays, and the route goes on from
     the net's nearest unrouted end back to the pointer. Click there to finish; it is all one undoable change.
   - Double-click or press `End`: finish the route; `Esc`: cancel.

**Route Selected**: select pads, footprints, tracks, or vias and press `Shift+X` (pcbnew's Route Selected). The route
tool starts on each of their unrouted connections in turn: route it as usual, and when it ends the next one starts.
`Shift+E` starts each from the connection's other end; `Shift+F` (Attempt Finish Selected) has the router finish each by
itself, leaving to you only the ones it can't. **Cancel Current Item** in the right-click menu skips one; `Esc` stops.
Routes the router finishes in a row are one undoable change; each of yours is its own. Then the Select tool is back.

**Differential pairs**: press `6` (or pick **Diff pair** in **Routing & Grid**) and start on a pad or track of one net
of a pair. KiCad pairs nets by their names' endings (`+`/`-`, `P`/`N`, `_P`/`_N`, as in `USB_DP` and `USB_DN`) and the
router lays both tracks together at the pair's width and gap: the net class's (Board Setup > Net Classes), or a preset
chosen under **Pair**. Vias, posture, layer switches, and finishing work as for a single track. `X` goes back to single
tracks.

Dragging a selected track or via in the **Select** tool drags it with KiCad's 45° router drag. Everyone connected sees
your route preview as you draw, and finishing commits the route as one undoable edit.

**Change or remove tracks**: right-click a track and open **Routing**:

- **Break Track** cuts it in two where you clicked.
- **Fillet Tracks…** rounds the corners between the selected tracks.
- **Move to Layer** puts the selected tracks on another copper layer. It adds no vias.
- **Optimize Tracks** (**Optimize Selected Track(s)** in desktop KiCad) redraws the selected tracks, from end to end,
  with fewer corners, wherever that breaks no rule. Locked tracks, differential pairs, and tracks with arcs stay as they
  are.
- **Spread Tracks** moves the selected tracks away from the track next to them. See
  [Spread tracks apart](#spread-tracks-apart).
- **Unroute Segment** (`Backspace`) deletes the track and selects the next one, so you can press it again to remove a
  route piece by piece.
- **Unroute Selected** deletes the selected items' tracks as far as the next pads.

To remove the whole connection, choose **Delete Full Track** (`Shift+Delete`), next to **Delete** in the same menu.

Press `D` (pcbnew's Drag) on a selected track, via, or footprint, or with the pointer over one, to drag it with the router
without holding the button: tracks and vias drag 45°, and a footprint moves with the tracks on its pads following
(pushing others aside in shove mode). Click to drop it, or press `Esc` to put it back. `D` on anything else moves it as
`M` does. Hold `Ctrl` while clicking to commit a drag that breaks the rules.

### Spread tracks apart

To give tracks that run close together more room:

1. Select the tracks to move, right-click one, and choose **Routing > Spread Tracks**.
2. Click the track they should move away from. That one stays where it is.
3. Move the pointer along it: the selected tracks move away as far as you go. Set **Gap** in the card over the canvas, or
   press `]` and `[` to change it by a grid step.
4. Click, or press `End`, where the spreading ends. It is one undoable change. `Esc` cancels it.

Where there isn't room for the whole gap, the tracks move as far as they can. If there is no room at all where the
pointer is, move it back or make **Gap** smaller, and then click. Other tracks don't move out of the way, so select
those too, or start with the outer ones.

### Router settings

**Router Settings…** in the **Routing & Grid** card, or `Ctrl+<`, sets how the router behaves. Desktop KiCad's
Interactive Router Settings has the same ones. They apply to every board you open in this browser, and to nobody else.

- **Routing**:
  - **Remove redundant tracks**: a new route replaces the old one between the same places.
  - **Optimize pad connections**: tracks leave pads without sharp corners.
  - **Follow the pointer's path for the track posture**: a track sets off straight or at an angle, as you move the pointer.
    Off, only `/` changes it.
  - **Fix all segments on click**: a click fixes the track up to the pointer. Off, its last segment still follows the
    pointer.
- **Dragging tracks**:
  - **Smooth dragged segments**: joins short segments into longer ones as you drag.
  - **Optimize the whole track**: also redraws the parts of the track you can see but didn't drag.
  - **Avoid sharp angles**: keeps a drag from making corners of 90° or sharper, in most places.
  - **Keep differential pairs coupled**: dragging one track of a pair takes the other along.
- **Shove mode**:
  - **Shove vias**: pushes vias aside too, not only tracks.
  - **Jump over obstacles**: a pushed track may go to the other side of something that can't move.
- **Highlight collisions mode**:
  - **Free angle**: tracks at any angle.
  - **Allow DRC violations**: places a track even where it breaks a rule.

### Track and via sizes

New tracks and vias take their sizes from one of these, as in KiCad:

- **Net class** (`Net class width`, `Net class via`): the sizes of the net's class in **Board Setup > Net Classes**.
- **Pre-defined sizes**: the track widths and via sizes in **Board Setup > Pre-defined Sizes**, picked under **Width**
  and **Via**, or stepped with `W` / `Shift+W` and `'` / `\` (in the **Route** tool, or in **Select** with no tracks or
  vias selected).
- **Auto width** (pcbnew's Automatically Select Track Width; **Use Starting Track Width** in the right-click menu): a
  route that starts on a track takes that track's width. `W` or `Shift+W` overrides it for the current route and steps
  to the next or previous width.
- **Custom** (**Custom…** in **Routing & Grid**, or `Q` in the **Route** tool): a track width, via diameter, and
  via hole of your own, at least 0.01 mm each, with the hole smaller than the via diameter. They stay in use until you
  pick a pre-defined size, the net class, or **Auto width**.

In the **Route** tool, the right-click menu's **Select Track/Via Width** offers the same choices: **Use Starting Track
Width**, **Use Net Class Values**, **Use Custom Values…**, and each pre-defined track width and via size.

With tracks or vias selected in the **Select** tool, `W` / `Shift+W` step the selected tracks to the next or previous
pre-defined width, and `'` / `\` step the selected vias to the next or previous pre-defined size, as one undoable edit.
Vias with a per-layer padstack keep their size.

### Layer pairs

The layer pair is the two copper layers a via goes between while you route: press `V` while routing to place a via
and continue on the pair's other layer; with the **Route** tool idle, `V` switches to the other layer. It starts as
`F.Cu` and `B.Cu`.

**Layer pair** in **Routing & Grid** shows your current pair. Click it, or right-click in the **Route** tool and choose
**Set Layer Pair…**, to open **Set Layer Pair**:

- **Top/Front layer** and **Bottom/Back layer** set your current pair.
- **Copper Layer Pair Presets** lists the project's presets. **Add current pair** adds the chosen layers (each pair can
  be a preset only once, in either order). You can name a preset, turn **Enabled** off to skip it in `Shift+V`, or
  delete it. Click a preset's layers to select them in the lists above. **OK** applies it all.

Press `Shift+V` (pcbnew's Cycle Layer Pair Presets) in any tool to step your layer pair through the enabled presets;
the status bar names the new pair. Cycling needs two or more enabled presets.

Your layer pair is yours alone and is kept for the next time you open the board. The presets belong to the project:
they are saved in its `.kicad_pro`, shared live with everyone on the board, and each **OK** that changes them is one
undoable change. Watching only, you can still set your own pair, but not the presets.

### Length tuning

KiCad's tuning patterns (meanders) lengthen a track to a target: press `7` for **Tune Length of a Single Track**, `8`
for **Tune Length of a Differential Pair**, or `9` for **Tune Skew of a Differential Pair** (or pick them near the end
of the **Draw** menu).

1. Point at a track: the hint card at the bottom of the canvas names its net.
2. Click where the pattern starts, then move the pointer along the track: the meanders follow it, on the side of the
   track the pointer is on. The card shows the length (or the pair's skew) against the target, and whether it is too
   short, too long, or tuned.
3. Click where the pattern ends. The tool stays on for the next pattern; `Esc` cancels a pattern, then the tool.

While placing, `1` / `2` widen or narrow the meanders' spacing and `3` / `4` raise or lower their amplitude (also on the
card and in the right-click menu). The target comes from the board's length and skew rules; `Ctrl+L` (or **Settings…**
on the card) opens **Length Tuning Settings**: the target's minimum, optimum, and maximum (or no target, for as many
meanders as fit), the spacing, the amplitudes, rounded or chamfered corners, single-sided meanders, and **Override
custom rules** to use these targets over the rules'. They apply to the pattern being placed and the next ones.

Selecting a placed pattern shows four handles. Drag the start or end handle along the track to move that end. Near the
start, drag the handle off the track to change the amplitude (or across the track to flip sides), and the handle
beside it, along the track, to change the spacing. The meanders update as you drag; press `Esc` to cancel. Each drag
is one undo step.

A placed pattern is one item: select it to see its properties in the Inspector, where changing its target length,
spacing, or amplitude lays it out again. Deleting it deletes its meanders. Everyone connected sees the pattern as you
place it, and each pattern is one undoable change.

### Track skew

See where two tracks drift apart in length, and where they catch up again. Choose **Track Skew** in the **⋯** menu and
click either track of a differential pair, or any two tracks, one after the other. For a pair, you can also right-click a
track and choose **Routing > Show Skew**.

- Both tracks are tinted by how much longer or shorter each is than the other, up to that point: blue is longer, red is
  shorter, white is even. Where the two don't run side by side, they are gray: there is nothing to compare.
- Point at a track to read the value there.
- The card says which end the signal starts from, and how much longer one track is at the other end. **Swap Ends**
  measures from the other end. If a pad's **Simulation electrical type** (in Pad Properties) is **Source**, the signal
  starts there.
- It stays on, and follows edits: keep it open while you tune the tracks. **Pick Tracks…** chooses others. Close the
  card to end it.

When both nets have a tuning profile based on delay, the values are in ps instead of mm. Only you see it, and nothing on
the board changes, so it works with view-only access too. It has no key at first; you can give it one under
[Keyboard shortcuts](shortcuts.md).

### Placing vias

**Place Vias** (`Ctrl+Shift+X`, or near the bottom of the **Draw** menu) places free-standing through vias, outside a route.
A via in the current size follows the pointer, and the hint card at the bottom of the canvas shows its diameter and
drill; `'` / `\` step through the pre-defined via sizes. Each click places one via and readies the next.

- The via snaps to the grid and to nearby tracks, pads, and copper shapes, as **Magnetic items** in KiCad. Hold
  `Shift` to skip the item snapping, or `Ctrl` to move off the grid.
- It takes the net of the track, pad, or copper shape it snaps to; in empty space it has no net. A via snapped to a
  track splits the track there.
- On a zone fill and nothing else, it takes the zone's net. Over overlapping fills of different nets, the
  **Select Net** menu asks which (click one, or press `1`-`9`); `Esc` closes the menu without placing the via.
- If the via would violate DRC (clearance to another net's copper, for example), it is not placed, and the status
  bar says so.

`Esc` ends the tool. Each via is one undoable change.

### Via stitching

**Draw Via Stitch Area** (at the bottom of the **Draw** menu, below **Place Vias**) fills an area with vias, or runs a via fence along a net,
as one item that keeps its vias up to date. Click the area's corners; double-click, click the first corner, or use
**Close Outline** on the card to close it. **Via Stitching Properties** opens before any via is placed:

- **Stitch net** is the vias' net. Vias are placed only where the whole via lands on that net's copper on at least
  two layers inside the area and passes the clearance rules.
- **Mode**: **Stitch** fills the area in a **Pattern** (**Normal grid**, **Staggered grid**, or **Poisson**, whose
  irregular spread **Seed** varies). **Guard** places a via fence along the **Guard net**'s copper inside the area.
- **Pitch** sets the spacing between vias in both modes (0 uses the default: 2 mm or twice the via diameter,
  whichever is larger).
- **Position** moves the area; **Vias** sets their diameter and hole.

The preview shows a sample of the pattern in **Stitch** mode, or a sample via fence in **Guard** mode. **OK** creates
the area and places its vias as one undoable change; **Cancel** places nothing. Either way, the tool ends.

To change a placed area, select it or one of its vias and press `E`, or right-click and choose **Properties…**.
Right-click a stitched via and choose **Exclude From Stitching** to remove it and keep it out. Select the area,
right-click, and choose **Clear Via Stitching Exclusions** to restore the excluded vias; changing the pattern or mode
also clears exclusions. Selecting an area shows handles at each corner and edge midpoint: drag a corner handle to move
that corner, or an edge midpoint handle to move that edge. The vias regenerate for the new outline; press `Esc` to
cancel. Each drag is one undo step.

### Microvia stacks

A microvia joins two neighboring copper layers. **Place Microvia Stacks** (below **Place Vias** in the **Draw** menu)
places the microvias that join layers further apart, as one item: on top of each other (**Stacked**), or side by side
with short tracks between them (**Staggered**).

Make presets in **Board Setup** > **Microvia Stacks** first: each has a name, its layers, its type, and its vias. The
card's **Preset** button chooses among them; a preset whose layers this board doesn't have can't be chosen. On a board
without presets, **Microvia Stack Properties** asks for the settings when the tool starts.

- **Stacked**: each click places a stack.
- **Staggered**: each click places the next via, one **Pitch** from the last, at the angles the card allows (hold `Ctrl`
  for any angle). `Backspace` or **Remove Last Via** takes one back; `Esc` drops an unfinished stack. The stack is done
  when it reaches its end layer.

A stack takes the net of the track, pad, or zone it starts on. If it would violate DRC, it is not placed, and the status
bar says so. `Esc` ends the tool. Each stack is one undoable change.

To change layers with a stack while you route a track, press `Ctrl+Shift+V`, or right-click and choose **Place Microvia
Stack** to pick a preset. The board needs a preset for that: add one in **Board Setup** > **Microvia Stacks**. The track
must be on the preset's start or end layer. A stacked preset goes in with your next click; a staggered one starts at the
end of the track, and you click to place its other vias. You then go on routing on the other layer.

To change a placed stack, select it and press `E`, or right-click and choose **Properties…**. This changes that stack
only, not its preset. To make one item of microvias you already have, select them, with the tracks between them,
right-click, and choose **Create Microvia Stack**.

### Rebuild patterns and stitching

Tuning patterns, via stitching areas, and microvia stacks are made from their settings when you place or change them.
They don't follow what changes around them later, such as a design rule, a net class, or a track you moved. To make them
again for the board as it is now:

- **One or more:** select them, right-click, and choose **Rebuild**.
- **All tuning patterns:** right-click a tuning pattern and choose **Routing** > **Update All Tuning Patterns**. Each is
  tuned to its target again, within its bounds.
- **Everything:** open the `⋯` (**More actions**) menu and click **Rebuild Patterns and Stitching**.

On a large board with many patterns this takes a while: the status bar counts them, and you can keep looking around. It is
one undo step.

## Copper zones

1. Click **Zone** in the toolbar or press `Z`.
2. In the **Copper Zones** card (left sidebar), **New zone settings** opens. Set **Net**, **Layers** (one or more copper
   layers), **Priority** (leave it blank for the lowest unused priority), **Clearance**, **Min width**, **Pads**,
   **Relief gap**, **Spoke width**, **Fill** (**Solid** or **Hatched**), and **Name**, or click **All settings…** for
   the full dialog (see [Zone properties](#zone-properties)).
3. Click each corner of the outline (`Backspace` removes the last one). Double-click, press `End`, or click the first
   corner to close and fill the zone.

The hint card at the bottom of the canvas says what the next click does. On it, choose the angles the sides can have:
**45°**, **90°**, or **Any** (`/` or `Shift+Space` goes to the next one). [Lines and
polygons](#drawing-graphic-shapes-and-editing-handles) use the same setting.

**Rule areas**: press `Ctrl+Shift+K` (pcbnew's Draw Rule Area), or pick **Rule area** under **Kind** in the zone
settings, and draw the outline the same way. A rule area has no net and isn't filled; under **Keep out**, choose what
it keeps out (**Tracks**, **Vias**, **Pads**, **Zone fills**, **Footprints**), which DRC and the zone filler respect.

**Copper thieving**: pick **Thieving** under **Kind** to fill an empty part of one layer with small copper shapes that
even out plating (pcbnew's Draw Copper Thieving Zone). A thieving zone has no net. In **All settings…** or
**Properties…** (`E`), choose **Dots**, **Squares**, or **Hatch** under **Thieving Pattern**. Dots and squares have an
**Element size** and can **Stagger rows**, a hatch has a **Line width**, and all have a **Gap** and an **Orientation**.
Boards with thieving zones can't be downloaded in **KiCad 10** format; choose **Nightly**.

**Zone cutouts**: select a zone and press `Shift+C` (or right-click it and choose **Zones** > **Add a Zone Cutout**), then draw the
area to take out of it. A cutout inside the zone leaves a hole; one across it leaves two zones. The zone is refilled,
and you can draw more cutouts until you press `Esc`.

Selecting an existing zone opens **Selected zone settings** in the **Copper Zones** card; changing any field updates
and refills the zone immediately.

**Corners, edges, and holes**: a selected zone shows handles on its outline and on its holes. Drag a corner handle to
move the corner, or an edge's middle handle to move the edge. Others see the outline move as you drag; `Esc` puts it
back. With the pointer on an edge, press `Insert` (`F1` on macOS) or right-click and choose **Create Corner** to add a
corner there. Right-click a corner for **Remove Corner** and **Chamfer Corner**, or hover it and press `Delete` to
remove it. Removing a corner of a three-cornered hole removes the hole.

**More zones from one**: right-click a zone and open **Zones**:

- **Duplicate Zone onto Layer…** opens the zone's properties for the copy: choose its layers and click **OK**. With
  **Refill zones after edits** on, the copy fills at once; otherwise it stays unfilled until you fill it. A copy on the
  same layers is offset by 1 mm.
- **Add a Similar Zone** starts the zone tool with this zone's settings.
- **Merge Zones** (with two or more zones selected) joins overlapping zones that match the first one's net,
  layers, and kind.

Zones refill automatically: after any edit of yours that touches a pour (a route, a moved footprint or track, a
deleted zone), the zones it touched are refilled in the same change, so collaborators get the new fills with it and
one undo takes back both. The **Refill zones after edits** switch in **Copper Zones** turns this off in your browser
(KiCad's "Automatically refill zones" option); fills are then only explicit.

On a board with large zones, refilling can take seconds. The server handles slow refills, so you can keep working: your
edit shows for everyone at once, and the new fills follow a moment later. One undo still takes back both.

Use the buttons in **Copper Zones** (or the right-click menu) to refill by hand:

- **Fill all** (`B`): fills all zones, for everyone. If that would take more than about a second, the server does it.
- **Unfill** (`Ctrl+B`): unfills all zones.
- **Server fill**: always fills all zones on the server, for everyone.

To fill or unfill only some zones, select them, right-click, and choose **Zones** > **Fill Selected Zones** or
**Unfill Selected Zones**.

### Zone properties

Select a zone and press `E`, or right-click it and choose **Properties…**, to open **Copper Zone Properties**: net,
name, **Locked**, layers, clearance, minimum width, pad connections and thermal reliefs, corner smoothing (**Chamfer**
or **Fillet**), island removal, hatched fill (width, gap, orientation, smoothing, and an offset per layer), and outline
display. **OK** applies the changes in one undo step and refills the zone. A name another zone already has gets a number
added. For a rule area, **Rule Area Properties** has its name, **Locked**, layers, what it keeps out, its
[placement](#placement-rule-areas), and outline display.

### Placement rule areas

A rule area can also say which footprints belong in it: those of a schematic sheet, a component class, or a named
group. [**Repeat Layout**](#repeating-a-layout) copies a layout between such areas. Open the rule area's
**Properties…** (`E`) and choose the source under **Placement**, or **No placement**.

To generate these areas around footprints already on the board, open the `⋯` (**More actions**) menu in the toolbar and
choose **Generate Placement Rule Areas…**. Select sheets, component classes, or named groups, and click **Generate**.
Items that already have an area are skipped unless **Replace existing placement rule areas** is on. For sheets and
component classes, **Group footprints with their placement rule areas** puts each area in a group with its footprints,
so they move together. Generating areas is one undo step.

### Repeating a layout

When a board has the same circuit several times, such as the channels of an amplifier, lay it out once and copy the
layout to the others:

1. Select the finished circuit's footprints. To find them from one footprint, right-click it and choose **Select** >
   **Whole Repeating Circuit**, or **Repeating Neighbors** to add only the ones next to it.
2. Right-click the selection and choose **Repeat Layout…** (also in the `⋯` (**More actions**) menu).
3. The dialog lists the circuits with the same footprints and connections, and the board shows a preview. You can pan
   and zoom the board while the dialog is open. Point at a circuit to see where it is, and turn off the ones to leave
   as they are.
4. Click **Repeat Layout**. All copies are one undo step. Collaborators see nothing until then, and **Cancel** leaves
   the board as it was.

**What to copy** chooses footprint placement, tracks and vias (all of them, or only those connected to the footprints),
and zones, shapes, and text. Each copy is placed so that the footprint under **Align copies by** stays where it is in its
own circuit. To leave locked footprints and tracks as they are, turn off **Change locked items**. **Include circuits
missing a footprint** also lists circuits that lack one, and says which.

Every circuit gets a [placement rule area](#placement-rule-areas) around it. To repeat the layout of an area you
already have, select the area instead of the footprints.

**Linked layouts**: with **Keep layouts linked to update together** on, you can change one of the circuits later, right-click it, and
choose **Update Linked Layouts** to copy the change to the others. **Unlink Layout** takes a circuit out, so it no
longer changes with the others.

### Zone Manager

Where zones of different nets overlap, the higher-priority zone fills first and the others keep clear of it. Open the
**Zone Manager** from the **Copper Zones** card, the `⋯` (**More actions**) menu, or a zone's right-click menu
(**Zones** > **Zone Manager**) to see every zone with its net and layers, highest priority first. Rule areas are listed below, under **No priority**.

- Filter the list by zone name, net, or layer. Click a row to select its zone on the board, or double-click it to open
  its properties. A zone you select on the board is selected in the list.
- The arrow buttons move the zone up, down, to the top, or to the bottom of the rows shown. **Auto-assign** sets
  priorities from the pads and vias inside each overlap (the smaller zone first when tied), as in KiCad.
- **Properties…** and **Delete** act on the selected row.

Each action changes the board at once, refills the zones it affects, and is one undo step. In KiCad, the Zone Manager
is a dialog that applies your changes on **OK**.

To move a zone above or below only the zones it overlaps, right-click it and choose **Zone Priority** > **Move to Top**,
**Raise**, **Lower**, or **Move to Bottom**.

## Placing and exchanging footprints

### Adding footprints from libraries

Click **Add part** in the toolbar or press `A` to open the **Add Footprint** dialog over the project's own footprint
libraries (marked **project** in the list), yours (marked **yours**), and KiCad's official ones (bundled at a pinned
release and fetched one library at a time on demand). See [Libraries and design blocks](libraries.md) to add
libraries. Search by library, name, description, or keywords, preview the footprint, and click **Place** (or
double-click a result). **Open in Footprint Editor** opens it in its library, in a new tab. Move the footprint with the pointer (`R` / `Shift+R` rotates, `F` flips to the back side), then click to place it.

To place a saved piece of layout, or to arrange parts as in one, see [Design blocks](libraries.md#design-blocks).

### Microwave shapes

**Microwave Shapes** in the **Draw** menu makes footprints whose copper is drawn from a few sizes. The dialog shows the
shape as you type, with the board's current track width to start with. Click **Place**, move the shape with the pointer
(`R` rotates it, `F` flips it, `Esc` cancels), and click to place it. An inductor goes straight between its two points.

- **Gap**: two pads with a gap between them.
- **Stub**: a pad on the track, with a stub of the length you give.
- **Arc Stub**: a stub in the shape of a fan, with a radius and an angle of up to 180°.
- **Polygon**: an outline from a text file. **Outline** draws it on one side of the track (**Normal**), on both
  (**Symmetrical**), or on the other (**Mirrored**).
- **Inductor**: a winding track between two points. Click where it starts and where it ends first, then give the
  **Track length** and a **Value**. It is placed between those points.

The file of a polygon lists the outline from one end of the track to the other. **Size X** and **Size Y** start with the
file's own scale, and each point is a fraction of them:

```
Unit=MM
XScale=20
YScale=2
$COORD
0      0.5
0.25   1
0.75   1
1      0.5
$ENDCOORD
```

The pads get their nets like any others. To change a shape's sizes later, place a new one.

### Adding another board

Choose **Append Board…** in the **Draw** menu to add everything from another board to this one, for example to build a
panel or reuse a circuit. Pick one of **Your Boards**, or choose **Local File**: a KiCad board, or one from another tool,
which is converted first. The dialog shows the board and what it brings. Click **Place**, move the board with the pointer
(`R` rotates it, `F` flips it, `Esc` cancels), and click to place it.

- **Place as**: a **Group**, which you can move as one, or **Separate Items**.
- If the other board uses layers this one doesn't have, they are added. This board's own settings, title, and page stay.
- Nets with the same name, such as `GND`, become one net. KiCad's automatic names, such as `Net-(R1-Pad1)`, stay apart.
- Parts keep their references, so you may end up with duplicates. To renumber them, see
  [Numbering parts by position](#numbering-parts-by-position).
- The parts aren't on this board's schematic. If the project has one, add their symbols there too.

Appending is one undo step, including any added layers.

### Updating and changing footprints

- **Update**: select a footprint and click **Update** under **Library Footprint** in the **Inspector** (or right-click
  and choose **Update from Library**) to refresh it from its library (the project's own, yours, or KiCad's official one).
- **Compare with Library**: right-click a footprint and choose **Compare with Library…** to see it next to its library's
  version at the same scale, with a list of what differs. The footprint is shown unrotated and from the front, as in its
  library. **Side by side**, **On the board**, and **In the library** choose what to show, and `/` switches between the
  two in the same place. **Update from Library** takes the library's version. The dialog stays open if something still
  differs, which the placed footprint keeps. A DRC violation about a footprint that doesn't match its library has the
  same command in its `⋯` menu.
- **Change Footprint**: select one or more footprints and click **Change…** (or **Change footprints…** for a
  multi-selection, or right-click and choose **Change Footprint…**). In the **Change Footprint** dialog, choose the
  footprints to change at the top (only this one, all with the same library footprint, or all with the same value),
  search for the replacement (from the project's libraries, yours, or the official ones), and click **Change**. The
  current footprint is listed first, then the others in its library. **Keep text layers, sizes, and positions** and
  **Line up with the old pads** are on unless you turn them off. The change is one undoable edit.
- **Open in Footprint Editor**: select a footprint and click the link under **Library Footprint**, right-click it, or
  press `Ctrl+Shift+E`. Its library opens in a new tab with the footprint selected.

### Importing a netlist

If the schematic is in this project, use [Update PCB from Schematic](sync.md#update-pcb-from-schematic) instead. To
import a netlist from another schematic, open the `⋯` (**More actions**) menu, click **Import Netlist…**, and choose the
file. It can be a KiCad netlist (`.net`, in the current format or an older one) or an OrCAD PCB2 netlist.

The dialog lists what will change before you import anything:

- **Match parts by**: **Unique ID** follows a part whose reference changed. **Reference** suits a netlist from another
  program, which doesn't know the IDs on your board. It is chosen for you when no IDs match but references do.
- **Replace footprints with those in the netlist** (on by default).
- **Delete footprints that aren't in the netlist**, **Group footprints according to the netlist**, and **Allow replacing
  or deleting locked footprints** (off by default).

Click **Import** to apply the changes as one undoable edit. New footprints are selected, ready to move into place.

## Placement tools

Open placement tools from the toolbar's **Arrange** menu or by right-clicking a selection:

- **Align/Distribute** (two or more items for align; three or more unlocked items for distribute): **Align to Left**,
  **Align to Horizontal Center**, **Align to Right**, **Align to Top**, **Align to Vertical Center**, **Align to
  Bottom**, **Distribute Horizontally by Centers**, **Distribute Horizontally with Even Gaps**, **Distribute
  Vertically by Centers**, and **Distribute Vertically with Even Gaps**. Align targets a locked item first, then the
  item under the cursor when right-clicked, then the outermost item.
- **Position ▸ Move Exactly…** (`Shift+M` or `Ctrl+M`): move by **Move X** / **Move Y** (or switch on **Use polar
  coordinates** for **Distance** and **Angle**) and optionally **Rotate** around **Item anchor** (or **Selection
  center**), **Local origin**, or **Drill/place origin**. Lengths default to mm; units such as `100 mil` or `0.1 in`
  are accepted.
- **Position ▸ Position Relative To…** (`Shift+P`): position the selection's anchor relative to an **Item** or
  **Point** picked on the board (**Select Item…** / **Select Point…**), the **Local origin**, or the **Grid origin**,
  plus a Cartesian or polar offset.
- **Position ▸ Set Offset Between Points…**: click a point on the selection, then the point to measure from. The dialog
  shows how far apart they are. Enter the offset you want, and the selection moves to match.
- **Create Array…** (`Ctrl+T` or `Alt+T` when the browser reserves `Ctrl+T`): create a **Grid Array** (counts,
  spacing, offsets, stagger, **Source items remain in place** or **Centre on source items**) or **Circular Array**
  (center typed or picked, count, angle or **Full circle**, **Clockwise** or **Anti-clockwise**, **Rotate items**).
  Choose **Duplicate selection** or **Arrange selection**, and choose **Keep existing reference designators** or
  **Assign unique reference designators**.
- **Auto-Place Selected Footprints** and **Auto-Place Off-Board Footprints** (in the **Arrange** menu only): find a
  place on the board for each footprint, with short connections to the ones already there. The board needs an outline on
  `Edge.Cuts`. Locked footprints stay where they are. Treat the result as a starting point: it keeps footprints apart,
  but doesn't know your design. One undo takes it back.

### Numbering parts by position

Choose **Reannotate by Position…** in the **⋯** menu to number the parts by where they are, so that R1, R2, and R3 are easy
to find on the finished board. Each kind of part (R, C, U) is numbered on its own. The dialog lists every change as you
adjust the options, and nothing changes until you click **Renumber**.

- **Parts**: all of them, one side, or only the ones you selected first. A part that isn't included keeps its reference,
  and no other part gets it.
- **Number along** rows or columns, **Start at** any corner (as seen from each side), and **Sort by** the part's position
  or its reference text's.
- **Round positions to**: parts whose positions round to the same line count as one row or column. Enter a larger length
  if parts in one row are split up, and a smaller one if separate rows are mixed.
- **Front starts at** and **Back starts at** set the first number on each side. Leave **Back starts at** blank to continue
  after the front.
- **Front prefix** and **Back prefix** put text such as `F_` before each reference on that side. Turn on **Remove this
  prefix** to take it off the references that have it.
- **Leave alone**: enter kinds of parts (`J, TP`) or patterns (`R1*`) in **References**, or turn on **Locked parts**.
  These parts keep their references, and no other part gets them.

**Update the schematic too** gives the symbols the same references in the same step, and one undo reverts both. Nets
without a label are named after a part's pin (`Net-(D10-K)`), so their names change along with the references. A
reference that only the schematic uses, for a part that isn't on the board, is never given out. If you turn this off, run
**Update Schematic from PCB** afterward.

### Sub-grids and points

A sub-grid is a second grid on part of the board, with its own spacing and angle: for parts on a turned connector, or
LEDs around a circle. Choose **Place Sub-Grid** in the **Draw** menu, click its center, and then a corner. The corner's
direction from the center turns the grid. It is selected then, with its settings under **Properties** in the
**Inspector**:

- **Grid Type**: **Cartesian** has rows and columns, set by **Spacing X** and **Spacing Y**. **Polar** has rings and
  spokes around its center.
- **Priority**: where two sub-grids overlap, the one with the higher number is used.
- **Affects Cursor Snap**: what you draw, route, move, and place snaps to its points.
- **Affects Placement**: a footprint turns to line up with the grid when you move or place it there, and turns back when
  you take it off again.
- **Affects Routing**: kept in the file, but it changes nothing yet, in desktop KiCad either. Tracks follow **Affects
  Cursor Snap**.

While it is selected, drag its handles to change its size, or drag inside it to move it. Hold `Ctrl` to ignore it, as you
would the board's grid. To hide sub-grids, turn off **Sub-grids** under **Objects** in the **Layers** panel: drawing then
uses the board's own grid there. They are never fabricated. KiCad 10 doesn't have them, so an export for it leaves them
out.

**Place Point**, in the same menu, puts a point on the board for other items to snap to.

## Drawing graphic shapes and editing handles

Click **Draw** in the toolbar to choose **Draw Lines** (`Ctrl+Shift+L`), **Draw Arcs** (`Ctrl+Shift+A`), **Draw
Rectangles**, **Draw Circles** (`Ctrl+Shift+C`), **Draw Polygons** (`Ctrl+Shift+P`), **Draw Bezier Curve**
(`Ctrl+Shift+B`), **Draw Ellipse**, **Draw Elliptical Arcs**, **Draw Text** (`Ctrl+Shift+T`, or `Alt+Shift+T` when
the browser reserves `Ctrl+Shift+T`), **Draw Text Boxes**, **Draw Tables**, **Draw Aligned Dimensions**, **Draw
Orthogonal Dimensions** (`Ctrl+Shift+H`, or `Alt+Shift+H`), **Draw Center Dimensions**, **Draw Radial Dimensions**, or
**Draw Leaders**. Pressing a shortcut starts the tool with its first point at the pointer. The menu also has **Place
Reference Images**, **Import Graphics…** (`Ctrl+Shift+F`), [**Add Barcode**](#barcodes), and
[**Board Information**](#board-information-and-drill-charts): tables and hole marks for the fabrication drawing.

While a drawing tool is active, a hint card at the bottom of the canvas shows the active **Layer**, line width (`−` /
`+`, or `Ctrl+-` / `Ctrl++`), arc **Mode** (**Center, Start, End**, **Start, End, Midpoint**, **Start, End, Center**,
**Tangent**, or **Start, Direction, End**; press `Alt+/` to cycle modes and `/` to switch arc direction), and, while a
shape is in progress, **Delete Last Point** (`Backspace`), **Close Outline** (polygons), and **Finish** (`End`; arcs,
elliptical arcs, and Bézier curves), plus **Cancel** (`Esc`; reads **Done** when nothing is in progress).

Lines and the sides of polygons are drawn at multiples of **45°** or **90°**, or at **Any** angle: choose it on the hint
card, or press `/` or `Shift+Space` for the next one. Zones and rule areas use the same setting, and your browser
remembers it.

Shapes snap to the grid and to other items' points. Hold `Shift` to disable snapping to other items' points. Hold `Ctrl`
to move off the grid and to any angle (for rectangles, circles, ellipses, and elliptical arcs, which are free by default,
holding `Ctrl` constrains to 45°).

Selecting any drawn shape shows pcbnew's edit handles on the canvas. Drag a handle to reshape it (joined shapes with
geometric constraints move along); press `Esc` during a drag to cancel. Each shape or handle drag is one undo step.

### Text, text boxes, and tables

**Draw Text** opens KiCad's **Text Properties** dialog at once, for a text at the pointer. After **OK**, the text
follows the pointer and a click places it (it is placed immediately if you changed its position in the dialog). With
**Draw Text Boxes**, click two opposite corners, then **Text Box Properties** opens. With **Draw Tables**, click a
corner, move the pointer to size the table in whole cells, and click again to open **Table Properties**, where you fill
in the cells and choose borders and separators. **Cancel** in any of these dialogs discards the new item.

To edit one later, right-click board text, a text box, a table, or a footprint's text or field (such as its reference
or value) and choose **Properties…** (or select it and press `E`). **Text Properties** and **Text Box Properties** set
the text, layer, font, size, thickness, style, justification, and orientation, plus the position of a text and the
border of a text box. **Table Properties** sets the layer, cell contents, borders, and separators. Each placed item or
dialog change is one undo step. A text box shows edit handles like a rectangle.

### Dimensions and leaders

With **Draw Aligned Dimensions** or **Draw Orthogonal Dimensions**, click the start and end points, move the pointer to
offset the dimension line, and click to place it (or double-click the second point to place the line there). An
orthogonal dimension measures horizontally or vertically depending on where you place its line. With **Draw Center
Dimensions**, click the center, then click to set the mark's size. With **Draw Radial Dimensions**, click the center
of an arc or circle, then click the point on its edge where the arrow attaches. While placing an aligned, orthogonal,
or radial dimension, click **Switch Arrows** on the hint card (or choose **Switch Dimension Arrows** from the
right-click menu) to flip its arrows inward or outward. Endpoints snap to points on other items and stay bound, so the
dimension follows when those items move.

With **Draw Leaders**, click where the arrow points, then click to place the text. **Dimension Properties** opens for
the text and frame; **Cancel** keeps the leader with its default text.

To edit a dimension later, right-click it and choose **Properties…** (or select it and press `E`). **Dimension
Properties** sets the value (measured, fixed text, or, when both ends are bound, a driving length that moves the far
end's items to match), units, precision, prefix and suffix, and layer, with a live preview of the text. It also sets
the text's font, size, position, and orientation, and the line's thickness, arrow length, and arrow direction. A
selected dimension shows pcbnew's edit handles. Each placed dimension, dialog change, or handle drag is one undo step.

### Reference images

Use **Place Reference Images** to trace a mechanical drawing or a photo of an existing board. Click the board, choose
a PNG, JPEG, or BMP file, position the image, and click to place it. The image is saved inside the board file so
collaborators see it. It never appears in fabrication outputs.

To edit an image, right-click it and choose **Properties…** (or select it and press `E`). In **Reference Image
Properties**, set its position, layer, size (width, height, or scale), rotation, opacity, and lock state. **Convert to
Greyscale**, **Invert Colors**, and **Remove Background** (which makes a chosen color transparent) are queued and
applied when you click **OK**. Drag a selected image's corner handles to scale it. Placing an image, applying changes in
**Reference Image Properties**, or dragging a handle is one undo step.

To turn an image into shapes, right-click it and choose **Convert to Outlines…**. The image is reduced to black and
white, as the preview shows, and its black areas become filled polygons where the image was, in one group on the
**Layer** you choose. Move **Threshold** to choose what counts as black, or turn on **Invert colors** to
trace the light areas instead. The shapes replace the image; undo brings it back. To trace an image that isn't on the
board, use [Import Graphics](#importing-graphics).

### Barcodes

**Add Barcode** in the **Draw** menu puts a QR code or another barcode on the board, for example with a web address or a
part number. Click where its center goes, enter the text, and click **Add Barcode**. The preview shows what will be
drawn.

- **Type**: **QR Code**, **Micro QR Code** (smaller, for short texts), **Data Matrix**, **Code 128**, or **Code 39**
  (uppercase letters, digits, and a few symbols).
- **Error correction** (QR codes): a higher level can still be read when more of the code is damaged, but needs smaller
  squares.
- **Show text below** prints the encoded text under the barcode.
- **Knockout** draws a filled box with the barcode cut out of it, for a light barcode on a dark board.

Text variables such as `${REVISION}` work, and the barcode changes with them. To change a barcode, double-click it, or
select it and press `E`. Before you order boards, scan the barcode in a [render](#images-of-the-board) or a print at full
size: squares narrower than the manufacturer's smallest silkscreen line may not come out.

### Board information and drill charts

**Board Information** in the **Draw** menu adds the tables and hole marks a manufacturer's drawing often has. For a table,
move the pointer and click to place it (`R` rotates it, `Esc` cancels). **Drill Map** is added right away, as it marks the
holes where they are:

- **Board Characteristics**: a table with the board's size, thickness, layer count, smallest track and hole, finish, and
  more. It is filled in once, when you add it, and you can edit its text like any [table](#text-text-boxes-and-tables).
- **Stackup Table**: the layers from **Physical Stackup** in [Board Setup](#board-setup), with their materials and
  thicknesses.
- **Drill Chart**: each kind of hole with its symbol, size, plating, and count.
- **Drill Map**: marks each hole on the board with its symbol. A layer has at most one.

Stackup tables, drill charts, and drill maps update as the board changes. All four go on the active layer if it is one for
drawings or comments, and otherwise on the first such layer, such as **User.Drawings**. Plot that layer to include them.

To change a stackup table or a drill chart, right-click it and choose **Properties…**, or select it and press `E`:

- **Layer**, **Units**, and **Decimal places** set where the table is and how lengths are written.
- **Holes** (drill charts): choose which kinds of holes to count, and whether to show the totals row.
- **Columns**: turn columns on or off, reorder them with the arrows, and change their headings and alignment. A column is
  as wide as its text unless you enter a **Min width**. **Reset Columns** restores the defaults.
- **Borders and separators**: choose which lines to draw, and how wide they are.

A selected drill map has its **Symbol Size**, **Hole Span**, and other settings under **Properties** in the **Inspector**.

### Drill symbols

Drill charts and drill maps mark holes of the same kind with the same symbol. To choose the symbols, open **Draw ▸ Board
Information ▸ Drill Symbols…**, right-click a drill chart or a drill map and choose **Drill Symbols…**, or use the button in
**Drill Chart Properties**.

Select a kind of hole in the list, and mark it with a **Shape**, with a **Letter** (up to three characters), or with its
**Hole size**. A **Description** shows in the drill chart once you turn on the **Description** column in **Drill Chart
Properties**. A note warns you when two kinds of holes look the same. **Select Holes** saves your changes, closes the
dialog, and selects those holes on the board.

**Keep these symbols when holes change** is on for new boards, so a drawing you already sent out stays right: new kinds of
holes get symbols that aren't in use yet. Editing a symbol turns it on too. If you turn it off, all symbols are assigned
again whenever the holes change, and the ones you chose are no longer used.

**Group Holes By…** opens **Drill Chart** in [Board Setup](#board-setup), where you choose what makes two holes different,
such as their size, plating, or layers.

### Importing graphics

Use **Import Graphics…** to bring a drawing, such as an enclosure outline or a logo, onto the board as lines, arcs,
circles, and polygons. It reads DXF and SVG drawings, and PNG, JPEG, BMP, and GIF images. Choose a file, or drop one on
the dialog. Your browser reads it; the file is not uploaded or stored, and only the imported shapes are added to the
board.

- **Image**: an image is reduced to black and white, and its black areas become filled polygons, as the preview shows.
  Move **Threshold** to choose what counts as black, or turn on **Invert colors** to trace the light areas instead.
- **Size**: set **Import scale**, or **Imported width** or **Imported height**, which keep the aspect ratio. To stretch an
  image, turn off **Keep aspect ratio**. A DXF file also has **DXF default line width** and **DXF default units**.
- **Layers**: choose the **Current layer**, a **Single layer**, or, for a DXF file, **Map layers** to assign each of its
  layers to a board layer (set a layer to **Not imported** to skip it).
- **Options**: **Group imported items** puts the graphics in one group, and, for a drawing, **Fix discontinuities** joins
  endpoints closer than **Tolerance**.

After **OK**, the graphics follow the pointer; click to place them (press `Esc` to cancel). Turn on **Place at** to
place them at once at **X** and **Y** from the **Page origin**, the **Drill/place file origin**, or the **Grid
origin**. Placing them is one undo step.

Import Graphics works the same way in the [footprint editor](libraries.md#draw-in-a-footprint), and, without the
layers, on [schematics](schematic-editor.md#drawing-shapes-text-boxes-tables-and-images). In the
[symbol editor](libraries.md#draw-and-edit-graphics) and the [drawing sheet editor](drawing-sheets.md) it has no
**Options** either.

### Board outline from a courtyard

To match the board outline to a footprint (such as a carrier board for a module, or a board-shaped footprint),
right-click the footprint and choose **Copy Courtyard to Edge.Cuts**. Its courtyard shapes are copied onto Edge.Cuts
with the Edge.Cuts line width from **Board Setup > Defaults**, and the footprint is left as it is. With several
footprints selected, **Copy Courtyards to Edge.Cuts** copies each footprint's courtyard shapes. The new shapes are one
undo step. Desktop KiCad has no such command.

## Geometric constraints

A geometric constraint is a rule that drawn shapes keep: two lines stay parallel, two ends stay joined, a circle keeps
its radius. When you move, rotate, flip, or edit a constrained shape, KiCad's solver moves the shapes tied to it. The
edit and everything the solver moved are one undo step.

To add a constraint, select the shapes, right-click, and open **Constraints**. The menu lists what the selection can
make: **Parallel**, **Perpendicular**, **Equal Length**, **Collinear**, **Angular Dimension**, **Tangent**,
**Horizontal**, **Vertical**, **Fixed Length**, **Concentric**, **Equal Radius**, **Fixed Radius**, or **Arc Angle**.
**Coincident…**, **Point on Line…**, **Midpoint…**, **Symmetric…**, and **Fix in Place…** use points (ends, corners, or
centers), so you click those on the board; a card says what to click next, and `Esc` stops. **Draw > Geometric
Constraints** has every type and lets you click the shapes if nothing suitable is selected (for **Horizontal** and
**Vertical**, a line or two points).

**Fixed Length**, **Fixed Radius**, **Angular Dimension**, and **Arc Angle** ask for a value. Turn off **Driving (locks
the geometry)** to keep the constraint as a reference: it shows the measured value and leaves the shape free.

Each constraint has a badge on the board. Badges appear when you point at a constrained shape; choose **Always Show
Geometric Constraints** from the **Constraints** menu to keep them all visible, and **Show Geometric Constraints on
Hover Only** to go back. Click a badge to select its constraint, then press `Delete` to remove it, or `E` (or
double-click the badge) to change its value if it has one. **Remove Geometric Constraints** removes all constraints
from the selected shapes.

**Automatic Constraints** (in the same menu, on by default) adds constraints as you draw, such as joining a line to the
end it starts from. This setting and which badges show are yours alone.

To see every constraint, open the `⋯` (**More actions**) menu and click **Geometric Constraints**. The list shows each
constraint's items, its type and value, and its state: **OK**, **Redundant** (other constraints already ensure it),
**Over-constrained** (it conflicts with other constraints), or **Error (missing item)** (a shape it used was deleted).
Click an item to select it on the board, or the rest of the row to select all of the constraint's items. Double-click
a row to change its value, or use its buttons to edit or delete it.

If two people edit the same constrained shapes at the same moment, both edits are kept, which can leave a constraint
unsatisfied. The next edit of those shapes solves it again.

## Properties, Pad Properties, and bulk text edits

### Inspector and Properties panel

Selecting an item populates the **Inspector** card (press `E` or double-click an item to focus it). Quick controls
appear at the top (reference, value, coordinates, rotation, side, track width, via diameter/drill, and lock toggle),
followed by KiCad's collapsible **Properties** section.

With several kinds of items selected, the **Inspector** counts each kind. Click a count, such as **2 tracks**, to keep only those
selected, or its **×** to deselect them. The same works for locked items.

With multiple items selected, **Properties** shows their shared properties, displays `Mixed` where values differ, and
applies edits across the entire selection as one undo step. Clear an override entry to remove the override. To add a
footprint field or custom property, enter a name at the bottom of the **Fields** or **Custom Properties** group and
click **Add Field** or **Add Custom Property**; use the `⋯` button on a row to rename or remove it.

### Pad Properties

Right-click a pad and choose **Properties…** (or select a single pad and press `E`) to open **Pad Properties**. It
exposes KiCad's **General**, **Connections**, **Clearance Overrides**, and **Teardrops** pages: pad type, number,
net, position, angle, padstack mode (Normal, Front/Inner/Back, or Custom), per-layer shape and size, hole and
backdrilling, copper and technical layers, thermal reliefs, clearances, and teardrops. KiCad's live validation runs
as you edit; errors disable **OK**, while warnings allow saving. Custom pad shape primitives are preserved untouched.

A pad's right-click menu also offers **Copy Pad Properties to Default**, **Paste Default Pad Properties to Selected**
(works across multiple selected pads), and **Push Pad Properties to Other Pads…** (opens **Push Pad Properties** with
matching filters and **Change Pads on Current Footprint** or **Change Pads on Identical Footprints**).

### Edit Text and Graphics Properties

Open the `⋯` (**More actions**) menu in the toolbar and click **Edit Text and Graphics Properties…** to bulk-edit
reference designators, values, other footprint fields, and footprint or PCB text, graphics, and dimensions. Filter by
layer, parent reference, parent footprint, or current selection, then apply specific values (leaving any field blank
or `Unchanged` keeps current values) or reset to Board Setup defaults. Click **Apply and Close** to commit as one
undo step.

### Edit Track and Via Properties

Open the `⋯` (**More actions**) menu and click **Edit Track & Via Properties…** to edit many tracks and vias at once:

1. **Scope**: tracks, all vias, or each kind of via (through, micro, blind, and buried).
2. **Filter Items** (optional): by net, net class, layer, track width, via diameter, or **Selected items only**.
3. **Action**:
   - **Set to specified values**: set the track width and via size from **Board Setup > Pre-defined Sizes**, change the
     vias' annular rings and IPC-4761 protection features, or move the tracks to another copper layer. Anything left
     `Unchanged` keeps its current value.
   - **Set to net class / custom rule values**: give each track and via its net class's sizes, or those of a custom
     rule that applies to it.

Click **Apply and Close** to commit every change as one undo step.

### Edit Teardrops

Open the `⋯` (**More actions**) menu and click **Edit Teardrops…** to add, change, or remove teardrops across pads,
vias, and track-to-track junctions at once:

1. **Scope**: PTH pads, SMD pads, vias, and track-to-track junctions. These choices are saved as the board's teardrop
   settings.
2. **Filter Items** (optional): by net, net class, layer, **Round pads only**, **Existing teardrops only**, or
   **Selected items only**. Filters are off when **Track to track** is on.
3. **Action**:
   - **Remove matching teardrops** from the filtered items, or **Remove all teardrops** from the board (only
     **Selected items only** still applies).
   - **Add teardrops with default values**: use the defaults from **Board Setup > Teardrops**.
   - **Add teardrops with specified values**: set zone preference, two-segment spans, curved edges, track width
     limit, and best and maximum length and width. Blank or `Unchanged` fields keep their current values. This
     option is off when **Track to track** is on, as track-to-track teardrops always use the board's defaults.

With **Existing teardrops only** on, the add actions become **Set teardrops to…**: they change existing teardrops
without adding new ones. Click **Apply and Close** to commit every change as one undo step.

### Cleanup Tracks and Vias

Open the `⋯` (**More actions**) menu and click **Cleanup Tracks & Vias…** to clean up routing debris: delete tracks
connecting different nets, redundant vias, vias connected on only one layer, tracks unconnected at one end, or tracks
fully inside pads, and merge co-linear tracks. Filter by net, net class, layer, or **Selected items only**.

Click **Build Changes** to preview the cleanup, and click any entry to select its items on the board. Click **Update
PCB** to apply the changes as one undo step (with **Refill zones after cleanup** on, all zones refill afterward).
Changing any cleanup action or filter clears the list.

### Unused pads, swapped layers, and global deletions

These are in the `⋯` (**More actions**) menu too. Each dialog says how many items it will change, and is one undo step.

- **Remove Unused Pads…** removes the copper rings of plated holes and vias on layers where nothing connects to them,
  which leaves more room for tracks and zones. **Keep pads on the outer layers** leaves the rings that you solder to.
  **Restore All Pads** brings the rings back on every layer.
- **Swap Layers…** moves what is on one copper layer to another: tracks, zones, graphics, text, blind and buried vias,
  and microvias. Choose where each layer's items go; the other layer's items come back in return. To put both on one
  layer, set the second layer back to itself. Footprints and through vias stay as they are.
- **Global Deletions…** deletes every item of the kinds you choose (tracks, vias, zones, teardrops, footprints,
  graphics, the board outline, or text), or everything on the board. Choose a layer to delete only what is on it; items
  that are also on other layers, such as through vias and zones on several layers, are deleted as a whole. Locked items
  stay unless you turn on **Locked items too**, and graphics on copper layers stay unless you delete everything.

## Board Setup

Open the `⋯` (**More actions**) menu and click **Board Setup…** to edit board and project settings. The **Board
Setup** panel's page buttons, grouped here as in KiCad:

- Board Stackup: **Board Editor Layers**, **Physical Stackup**, **Board Finish**, and **Drill Chart**. Removing copper
  layers or disabling a layer with items prompts before deleting board items (footprint items on disabled layers are
  hidden rather than deleted).
- Text & Graphics: **Defaults**, **Formatting**, and **Text Variables**.
- Design Rules: **Constraints**, **Solder Mask/Paste**, **Net Classes**, **Pre-defined Sizes**, **Microvia Stacks**,
  **Zones**, **Teardrops**, **Length-tuning Patterns**, **Tuning Profiles**, **Component Classes**, **Custom Rules**
  (edits `.kicad_dru` with KiCad's **Check Rule Syntax**), and **Violation Severity**.
- Board Data: **Embedded Files** (added files save immediately; removals and **Embed fonts** apply on **Apply**).

Click **Apply** to save the current page for everyone as one undo step (**Revert** discards unapplied edits; **Reset
to Defaults** loads KiCad's defaults for that page). Changes take effect immediately in server DRC, and in a project
**Net Classes** and **Text Variables** also update the schematic.

### Settings from another board

Click **Import from Another Board…** at the top of the **Board Setup** panel to copy settings from another board to this
one. Pick one of **Your Boards**, or choose **Local Files**. KiCad keeps layers, stackup, finish, and solder mask and paste
in the `.kicad_pcb` file, custom rules in the `.kicad_dru` file, and the rest in the `.kicad_pro` file, so choose them
together. Boards from other tools are converted first.

The list shows each group of settings and how much of it differs from this board. Turn on what you want, or click
**Select All**, then click **Import**. Everything is applied as one undo step. In a project, **Net classes** also updates
the schematic.

- Imported groups replace this board's settings instead of merging with them. That includes lists such as **Net classes**,
  **Track and via sizes**, and **Custom rules**.
- **Layers, stackup, and finish** are imported together. If the other board doesn't have a layer used here, the dialog
  lists the items that would be deleted, and the button says **Delete Items and Import**. What footprints have on such a
  layer is hidden, not deleted.
- Text variables, page settings, and individual net colors stay as they are.

## Page Settings

Open the `⋯` (**More actions**) menu and click **Page Settings…** to set the paper, title block, and drawing sheet that
frame the board on screen and in plots. The preview shows the page as you change it: click the preview to look closer,
and click again to go back.

- **Paper**: pick a standard size and **Landscape** or **Portrait**, or **Custom Size** to enter the width and height.
- **Drawing sheet**: the border and title block around the design. Point at one in the menu to see it on your page before
  you choose it. The menu has **Default** (KiCad's own), **None**, the drawing sheets (`.kicad_wks`) in your project,
  **KiCad's Drawing Sheets** (ISO 7200 title blocks in English, German, and Greek, and GOST), and **From This
  Computer…**. A drawing sheet made for one paper size sets the paper to match.
  In a project, **Edit** opens one of the project's own in the [drawing sheet editor](drawing-sheets.md), and **Save a
  Copy** first makes any other a file of the project.
- **Title block**: title, date (**Today** fills it in), revision, company, and nine comments. KiCad's default drawing sheet
  shows the first four comments.

Click **OK** to save everything for everyone as one undo step. A drawing sheet from KiCad or from your computer is saved
inside the board file, so it stays with the board when you download or share it. To delete one you no longer use, open
**Board Setup…** and go to **Embedded Files**.

A drawing sheet your project already uses in desktop KiCad works here too, in the editors, plots, and DRC. When you
replace that file with **Update Files…**, open pages show the new version right away. Edits in the drawing sheet editor
show about 20 seconds after the last one.

## Placement links

A placement link is a dashed line from a part to the pin it should sit next to, such as from a crystal to an oscillator
pin. It comes from a field of the part that names the other part, or one of its pins (`U1` or `U1:7`):

- **Decouples** (amber): the part a bypass capacitor belongs to. The line ends at a pin on the capacitor's supply net.
- **Near** (blue): what any other part goes next to. The line ends at the pin you name, or else at the nearest pin on a
  net the two parts share. Parts that share no net can be linked too: the line then ends at the part.

A line brightens when either end is selected, and turns red if the part or pin doesn't exist or a capacitor isn't on that
pin's supply net. Show or hide the lines in the **Layers** panel under **Objects ▸ Placement links**.

To let SharedCopper suggest links, click **Arrange ▸ Placement Links…**. Check the ones you want, then click **Apply
Links**. That is one undo step. It suggests:

- crystals and their load capacitors
- the parts at a chip's feedback, compensation, bootstrap, timing, soft-start, current-setting, or reference pin
- the inductor at a switching regulator
- gate resistors, series termination resistors, and parts that protect a connector, such as TVS diodes and varistors
- bypass capacitors, matched to the part they are drawn with on the schematic

Suggestions other than bypass capacitors use the pin names that came with **Update PCB from Schematic**. Bypass capacitors
need the schematic itself: in a project it is read automatically, and for a standalone board you choose its `.kicad_sch`
files, which stay in your browser.

You can also set either field in the **Inspector**, or set it on the schematic (see [Schematic and board
sync](sync.md#placement-links-across-schematic-and-board)).

## Design Rule Check (DRC)

Click **DRC** in the top toolbar to open the **Design Rules Checker** panel. It checks the board against its
`.kicad_pro` settings and `.kicad_dru` custom rules using KiCad's DRC:

- You don't need to run it yourself: while anyone who can edit has the board open, the server checks it shortly after each
  change. The **DRC** button shows the number of violations, and the panel shows the latest result. Its status line says
  whether the result is up to date. Owners can turn this off for a repository in **Repository settings > Automatic
  checks**.
- Click **Run DRC** to check the board in your browser with the options below, or **Run on Server** to run a server check
  now. Server checks, automatic or not, never refill zones, compare the board with the project's schematic if there is one,
  and show their results to everyone viewing the board.
- Before clicking **Run DRC**, choose **Refill all zones before DRC**, **Report all errors for each track**, and **Test for parity
  between PCB and schematic** (on a project page with the schematic open).
- Results are listed under **Violations**, **Unconnected Items**, **Schematic Parity**, and **Ignored Tests**, with
  markers on the board. Filter them with the **Errors**, **Warnings**, and **Exclusions** chips. Click a violation to
  center on its marker and select its items.
- Press `F4` to go to the next violation in the list, and `Shift+F4` for the previous one.
- When a violation has a fix, the first item in its `⋯` menu offers it: **Update PCB from Schematic…** for a part that
  doesn't match the schematic, **Cleanup Tracks & Vias…** for a dangling track, or **Edit Properties…** for text that is
  too small.
- Open a violation's `⋯` menu to exclude it (with an optional comment), edit its comment, or remove its exclusion,
  or to exclude (or include again) every violation of a custom rule. Exclusions are saved in the `.kicad_pro`, as in
  desktop KiCad.
- The same menu changes a check's severity to **Error** or **Warning**, ignores it, or opens **Board Setup > Violation
  Severity**. An ignored check's `⋯` menu under **Ignored Tests** sets it back. Exclusions and severity changes are
  shared with everyone and can be undone.
- For clearance, width, size, and custom rule violations, the same menu has **Clearance Resolution** or
  **Constraints Resolution**: it opens the **Violation Report**, which shows how the design rules resolved for the
  violation's items (see [Clearance and constraints resolution](#clearance-and-constraints-resolution)).
- **Save Report…** downloads KiCad's text (`.rpt`) or JSON (`.json`) report. **Delete All Markers** clears the
  markers in your browser only.

If the board changes after a check, the panel marks the results as outdated until the next check finishes, or, if automatic
checks are off, until you run DRC again.

## Find

Press `Ctrl+F`, or open the `⋯` (**More actions**) menu in the toolbar and click **Find…**, to open the **Find**
panel. Its three tabs are **Text**, **Properties**, and **Expression**. **Text** searches the board as KiCad's Find dialog
does. Pressing `Ctrl+F` with one footprint or board text selected fills **Search for** with its reference or text.

- **Find Next** and **Find Previous** step through the hits in KiCad's order: footprints, board text, zones, DRC
  markers, and nets. Press `Enter` in **Search for** for **Find Next**, or `F3` and `Shift+F3` on the board; when the
  panel is closed, `F3` opens it. The status shows which hit you're on, such as `Hit(s): 2 / 7`. With **Wrap** on,
  the search continues from the other end. **Restart Search** starts again from the first hit.
- The view centers on each hit and selects it, zooming out if it doesn't fit. A net hit selects all of its items.
- The options match KiCad's: **Match case**, **Whole words only**, **Wildcards**, which item types to search, and
  **Include hidden fields**. Your browser remembers them.

Find only selects items in your browser, so collaborators don't see your search.

### By properties

**Properties** finds items like the ones you selected. Select a part, a track, or anything else, and the panel lists its
properties. Next to each one, click **=** if other items must have the same value, or **≠** if they must have a different
one. The **Select** button shows how many items match as you go; click it to select them. For example, click **=** beside
**Value** to find every part with the same value.

- **Add to selection** keeps what is already selected.
- **Zoom to matches** fits all of the matching items in the view.
- **Edit as Expression** turns the search into an expression, to refine it. Some properties aren't supported in
  expressions; the panel lists the ones it leaves out.

### By expression

**Expression** finds the items that match a condition, written as in KiCad's custom design rules. `A` is the item:

| Expression | Finds |
|---|---|
| `A.Type == 'Track' && A.Width < 0.2mm` | Tracks narrower than 0.2 mm |
| `A.Type == 'Footprint' && A.Reference == 'C*' && A.Layer == 'B.Cu'` | Capacitors on the back |
| `A.Type == 'Via' && A.NetName == 'GND'` | Vias on GND |

Type `A.` to see the property names. A part's own fields work too: `A.MPN` is its `MPN` field. Press `Enter` to select the items,
or `Shift+Enter` for a new line. Your browser remembers the last ten expressions.

## Net Inspector

Open the `⋯` (**More actions**) menu in the toolbar and click **Net Inspector** to list the board's nets with KiCad's
figures (lengths in mm): net class, total length, via count, via length, track length, die length, pad count, and
unrouted length. The list updates as anyone edits the board.

- Click a column heading to sort. Type in **Filter** to match net names and net classes.
- As in KiCad, nets with no pads and `unconnected-(...)` nets are hidden until you turn on **Show zero pad nets** or
  **Show unconnected nets**. Turn on **Group by net class** to group the list. Your browser remembers these switches.
- Click a net to highlight it on the board (in your browser only), and click it again to clear the highlight.
- Open a net's `⋯` menu to **Select All Items on Net** (which also centers the view on them), **Rename Net…**, or
  **Delete Net**. A rename keeps the net's hierarchical path, and a name that's already in use is refused. Deleting
  a net leaves its items with no net and asks first if the net has pads. Renames and deletions are shared with
  everyone and can be undone.

### Net colors and the ratsnest

The Net Inspector also does the work of KiCad's Appearance panel **Nets** tab:

- To see only the ratsnest of what's selected, set **Ratsnest** in the **Display** panel to **Selected** (`Y` steps
  through the choices). It shows where the pads, tracks, vias, and zones you select still need to go, and nothing else.
- Each net's eye button shows or hides its ratsnest lines. With **Group by net class** on, each net class has an eye
  button too; hiding a class hides every net in it. A net's `⋯` menu also offers **Hide Net in Ratsnest** (or **Show
  Net in Ratsnest**), **Hide Other Nets in Ratsnest**, and **Show All Nets in Ratsnest**. Ratsnest visibility is
  yours alone; the **Display** panel lists hidden nets and classes as chips you can click to show them again.
- Choose **Set Net Color…** from a net's `⋯` menu to pick a color from KiCad's palette or type one (`#rrggbb`,
  `rgb(r, g, b)`, or `rgba(r, g, b, a)`), and **Clear Net Color** to remove it. With **Group by net class** on, a net
  class's palette button sets or clears the class's color (the same as **PCB Color** in **Board Setup > Net
  Classes**). Colored nets and classes show a swatch before their name. Colors belong to the project: they are saved
  in its `.kicad_pro`, shared live with everyone on the board, and each change can be undone. Watching only, you can't
  change them.
- **Net colors** in the **Display** panel controls where those colors appear: **All** (copper and the ratsnest),
  **Ratsnest** (the ratsnest only, KiCad's default), or **None**. This setting is yours alone.

## Design Variants

A design variant is one version of a product: some parts are left out or have other values, on the same board. Open the
`⋯` (**More actions**) menu and click **Design Variants**:

- **Showing**: the variant you see and edit, on the board and in 3D. The choice is yours alone, your browser remembers
  it, and the status bar names the variant (click the name to choose another). While a variant is shown, changes to a
  footprint's fields, **Do not Populate**, and its exclusions apply only to that variant, as the **Inspector** says.
  Everything else, such as moving a part, applies to all variants.
- **Variants**: **Add Variant…**, **Rename…**, **Copy…**, **Edit Description…**, and **Delete…**. Each is one edit,
  shared with everyone, that can be undone.

In a project, manage variants in the [schematic](schematic-editor.md#design-variants), and run
[Update PCB from Schematic](sync.md#update-pcb-from-schematic) to bring them to the board. Both editors then show the
same variant. A board that doesn't have it yet shows `<Default>` until the update.

[Fabrication Outputs](#fabrication-outputs) and [Export 3D](#export-3d) have a **Design Variant** choice, which starts
with the variant you're looking at. Files that are the same for every variant, such as drill files, don't have it.

## Footprint Fields Table

To see and edit the fields of many footprints at once, open the `⋯` (**More actions**) menu and click **Footprint Fields
Table**. It works like the schematic's [Symbol Fields Table](schematic-editor.md#symbol-fields-table-and-bom-export), with
the same filtering, grouping, and BOM export. Here's what is different on a board:

- **Scope** can be **Entire Board** or **Selection**, which follows what you select on the board. In a project, you can
  also choose **Current Sheet Only** or **Current Sheet and Down**.
- Click a row to select its footprints on the board (unless the scope is **Selection**).
- While you're showing a [design variant](#design-variants), the table shows and changes that variant's values.
- Presets are stored with the board, separate from the schematic's, and shared with everyone who works on it.

Your changes wait in the table until you click **Apply**, which makes them one undoable edit for everyone. If someone
else edits the board while your changes wait, the table shows their updates and keeps yours.

In a project, fields you change here belong to the board. To bring them to the schematic, run
[Update Schematic from PCB](sync.md#update-schematic-from-pcb).

## Board Statistics

Open the `⋯` (**More actions**) menu in the toolbar and click **Board Statistics** to see KiCad's board statistics:
components by side and type, pads, vias, and the board's dimensions, areas, densities, stackup thickness, and minimum
track clearance, track width, and drill diameter. Lengths are in mm and areas in mm². The figures update as anyone
edits the board.

- **Drill Holes** lists every drill size on the board; click a column heading to sort.
- **Exclude footprints with no pads**, **Subtract holes from board area**, and **Subtract holes from copper areas**
  work as in KiCad. Your browser remembers them.
- **Generate Report File…** downloads KiCad's text report (`<board>_report.txt`).

## Clearance and constraints resolution

KiCad's inspection reports show which design rules apply to items and what each resolves to.

- Select two items, then open the `⋯` (**More actions**) menu and click **Clearance Resolution** for the
  **Clearance Report**. Otherwise, the panel asks you to pick the items on the board (**Cancel** or Esc stops).
- Select one item and click **Constraints Resolution** in the same menu for the **Constraints Report**: one tab per
  constraint (track width, via diameter, hole size, and so on). With nothing selected, the panel asks you to pick an
  item.
- If the items share several copper layers, choose one under **Layer** in the **Clearance Report**.
- If the custom rules don't compile, the report says so; **Show design rules.** opens **Board Setup > Custom Rules**.

Reports are shown only in your browser and don't change the board.

## Measure Tool

Press `Ctrl+Shift+M` (or `Alt+Shift+M`, if your browser keeps `Ctrl+Shift+M`), or open the `⋯` (**More actions**)
menu in the toolbar and click **Measure Tool**, to measure distances in mm as in KiCad.

- Click a start point and an end point, or drag between them. KiCad's ruler shows the distance (`r`), the `x` and
  `y` offsets, and the angle (`θ`), and the status bar shows the same figures.
- Endpoints snap to the grid and to items as in KiCad. Hold `Shift` to keep to 45° steps without snapping to items;
  hold `Ctrl` to measure off the grid.
- Press `Ctrl+C` while measuring to copy the figures.
- Press `Esc` while measuring to clear the ruler. Press `Esc` when you're not measuring to return to the **Select**
  tool.
- If you can only view the board, you can still measure.

Only you see the ruler, and it doesn't change the board.

## Autoroute

Click **Autoroute** in the toolbar when it is enabled on the server. If the server has both routers, choose
**SharedCopper Router** (the default) or **Freerouting** at the top of the menu first. Your browser remembers the
choice. Then click **Route All Nets**, or click **Route Selected Nets** to route only the nets of selected tracks, vias, pads, and
footprints. Existing tracks are left untouched.

Autorouting runs on the server through KiCad's Specctra DSN export and session import, using the board's design rules.
Every connected browser sees live progress on the **Autoroute** button badge and
in the **Inspector** (when nothing is selected); anyone can click the toolbar button (it reads **Routing…**, **Waiting…**, or
**Paused…** during a run) and choose **Cancel Autoroute** to stop a run. Completed routes arrive as a single undoable change by the person
who started the run (`Autoroute: …` in History), with the zones its routes touch refilled (unless **Refill zones after
edits** is off).

A run may wait or pause, and the **Inspector** says why: another autoroute has priority, or the server is low on memory. A
paused run resumes on its own, or starts over if it was paused too long; nothing you drew is lost. Your organization's
**Usage** card (`/<organization>#usage`) shows its server job minutes. Once they are used up, autoroutes and other server
jobs still run in the background, after everyone else's, and an autoroute may pause for someone else's.

**SharedCopper Router** can also swap pins you mark as interchangeable on the schematic, and updates the schematic to
match: see [Swap pins while routing](sync.md#swap-pins-while-routing).

### Using another autorouter

You can also route the board in an external autorouter that supports Specctra files:

1. Open the `⋯` (**More actions**) menu, click **Fabrication Outputs…**, choose **Specctra DSN**, and click
   **Generate**.
2. Open the `.dsn` file in the autorouter, route the board, and save the result as a session (`.ses`) file.
3. Back in the `⋯` menu, click **Import Specctra Session…** and choose the file.

The session's tracks and vias replace the ones on the board that aren't locked, and footprints move to their positions in
the session. The import is one undoable edit.

## Fabrication Outputs

Open the `⋯` (**More actions**) menu and click **Fabrication Outputs…** to generate manufacturing files on the server
using KiCad's exporters (`kicad-cli pcb export`) against the live board:

- **Gerbers**, **Drill Files** (Excellon or Gerber X2, with optional drill map and drill report), **Component
  Placement** (ASCII, CSV, or Gerber), **BOM**, **IPC-2581**, **ODB++**, **IPC-D-356**, **Plot** (PDF, SVG, DXF,
  PostScript, or PNG), **GenCAD**, **HyperLynx**, **Specctra DSN** (for [another
  autorouter](#using-another-autorouter)), **Board Statistics**, **Stackup**, **Footprint Report** (position,
  attributes, and pads), and **Footprint Associations** (`.cmp`, for [Assign Footprints](sync.md#assign-footprints)).

Adjust options and click **Generate**. Multi-file outputs download as a `.zip`. Your dialog options are remembered in
your browser.

**Subtract solder mask from silkscreen** leaves out silkscreen wherever the solder mask is open, so none is printed on
pads. It's under **Plot**, and under **Gerbers** when **Use board plot settings** is off.

Color plots can use KiCad Default, KiCad Classic, SharedCopper Light, or one of your own [color themes](#colors): choose
one under **Color theme**.

In a project, click **Add to Jobset** to make these files again with one click, along with a BOM or a PDF of the
schematic. See [Jobsets](projects.md#jobsets).

To check the files before you send them out, click **Open in Gerber Viewer** under **Gerbers** or **Drill Files**. See
[Gerber viewer](gerber-viewer.md).

## Ordering boards

Open the `⋯` (**More actions**) menu and click **Order Boards…** to go from your board to a board house's order page.
SharedCopper makes the files the way that board house wants them, whatever the board's plot settings are. You order and
pay on the board house's own site.

1. Choose the **Board House**. A board with [design variants](#design-variants) also has **Design Variant**.
2. Check the board's size, its copper layers, and its number of parts. Anything to look at before you order is listed
   below, such as errors that DRC found.
3. Send or download the files:
   - For **PCBWay** or **AISLER**, click **Send to PCBWay** or **Send to AISLER**. SharedCopper uploads the files and
     opens the order page in a new tab.
   - For **JLCPCB**, click **Download Files and Open JLCPCB**. SharedCopper downloads the files to your computer and
     opens JLCPCB's page in a new tab. Upload the Gerber zip (`-gerbers.zip`) there. If you choose assembly, JLCPCB
     asks for the BOM (`-bom.csv`) and the placement file (`-positions.csv`) after that.

Nothing leaves SharedCopper until you click **Send to PCBWay** or **Send to AISLER**, and nothing is ordered until you
check out on the board house's site. If you can view a board but not change it, you can download the files and upload
them yourself.

For assembly, a board house looks up each part by its number:

- **JLCPCB** uses the LCSC number. Put it in a field named `LCSC` (`LCSC Part #` and `JLCPCB Part #` work too).
- **PCBWay** and **AISLER** use the manufacturer's part number. Put it in a field named `MPN`.

Parts marked **Do not Populate** aren't placed.

JLCPCB expects some parts rotated differently from KiCad, so SharedCopper adjusts common packages. Check each part in
JLCPCB's preview before you order. To adjust a part yourself, add one of these fields to it. They work as in the KiCad
plugin Fabrication Toolkit:

- `FT Rotation Offset`: degrees to turn it counterclockwise, such as `90`.
- `FT Position Offset`: how far to move it in millimeters, as `x,y` along the part's own axes (y up, seen from the
  part's side), such as `0.5,-1`.
- `FT Origin`: `Anchor` or `Center`. Without it, surface-mount parts are placed by their anchor and other parts by the
  middle of their pads.
- `FT Layer Override`: `top` or `bottom`.

## MCAD sync

MCAD ProSTEP IDX exchange is in progress. It links a board with SolidWorks (via SharedCopper's IDX 4.5 add-in) or
IDX 3.0 file tools (such as CircuitWorks) to exchange board outlines, holes, stackup, component placements, copper
areas, and keepouts.

1. Open the `⋯` (**More actions**) menu and click **Link MCAD tool…** to open the **MCAD** panel in the right dock.
2. Enter a **Name**, choose **SolidWorks** or **IDX 3.0 file** under **Format**, and click **Link**.
   - For **SolidWorks**, copy the **Link** and one-time **Code** into the add-in.
   - For **IDX 3.0 file**, use **Download baseline (.idx)**, **Download changes (.idx)**, and **Upload proposal or
     answer (.idx)** directly in the peer's row.
3. When an MCAD tool sends proposals, a toolbar **MCAD** badge appears for every viewer. Open the **MCAD** panel to
   review merged changes with their coordinate deltas, check or uncheck individual changes, hover or click a change to
   ring or zoom to it on the board, click **Preview** to inspect the diff with [History's visual
   diff](history.md#visual-diff-preview-drc-and-erc), and click **Apply N** (or **Apply N · reject M**) or **Reject
   all**.

Accepted MCAD changes commit as one undoable edit (`MCAD changes (<peer>)` in History) and automatically run DRC. Use
a peer's `⋯` menu for **Rename…**, **Sync log and IDX files…**, or **Unlink…**.

## Per-user view state and collaborator presence

Your visual setup is private to you and never alters what teammates see:

- **Per-user view state**: layer visibility, **Flip View**, the **Display** panel (**Inactive layers**: **Normal**,
  **Dim**, or **Hide**; what is drawn as outlines; **Ratsnest**: **All layers**, **Visible layers**, or **Selected**, plus the nets
  and net classes hidden in the ratsnest with right-click **Hide Net in Ratsnest** or the Net Inspector, shown again
  with their `✕` chips; **Net colors**: **All**, **Ratsnest**, or **None**; and **Opacity** sliders for **Tracks**, **Vias**, **Pads**, **Zones**,
  **Images**, and **Filled shapes**), active copper layer, [layer pair](#layer-pairs), **Selection Filter**,
  **Renderer**, collapsed panels, [**Grid**](#grids), **r·θ** polar display, viewport position and zoom, and the
  [3D view](#3d-view)'s direction and settings. These are saved on the server per account and board (or in your browser
  when signed out).
- **Presence**: the toolbar shows a connection indicator and collaborator avatars; opening the **Settings** popover
  lists everyone connected under **Session**. On the canvas, each collaborator gets a distinct color for their named
  cursor, selection boxes, drag previews, routes in progress, zone outlines, and shapes being drawn. Users with the
  **Viewer** role see a **View only** badge in the status bar and cannot edit.
