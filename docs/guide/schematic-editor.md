# Schematic editor

This page covers navigating sheets, collaborative schematic editing, placing symbols, running annotation and ERC,
planning a chip's pins, editing fields and BOMs, managing design variants and setup, searching nets, and exporting plots and netlists.

## Viewing, navigating, and inspecting sheets

A KiCad project opens at `/<org>/<repo>`. On a project with a board, use the **Board**, **Schematic**, **3D**, and
**Split** controls in the top toolbar to switch views (Split is available on screens wider than 900 px). A project
without a board opens the schematic, and **Board** is where you [add one](projects.md#adding-the-board-or-the-schematic-later). In Split view, keyboard shortcuts go to whichever canvas you last clicked.

- **Zoom and pan**: scroll the mouse wheel to zoom around the pointer, middle- or right-drag to pan, and press `Home`
  (or click **Zoom to fit**) to fit the sheet.
- **Sheet hierarchy**: browse sheets in the **Sheets** panel (right dock) by clicking a sheet or using arrow keys and
  `Enter`. You can also double-click a hierarchical sheet symbol on the canvas to enter it, click any breadcrumb above
  the sheet, click the up-arrow button (`Alt+Backspace`) to leave a sheet, press `PageUp` / `PageDown` for previous
  or next sheet in page order, and press `Alt+Left` / `Alt+Right` to move back and forward in sheet history.
- **Inspecting and net highlight**: click any symbol, pin, wire, label, or sheet to display its details (reference,
  value, symbol library ID, footprint, pin info, and net) in the item card under **Sheets** and highlight its net.
  Click **Clear Highlight** or press `Esc` to clear the highlight. On a project with a board, selecting a symbol or
  highlighting a net cross-probes automatically (see [Schematic and board sync](sync.md#cross-probing)).
- **What is shown**: click **View** in the schematic toolbar, or right-click empty paper and choose **View**. **Show
  Hidden Pins** and **Show Hidden Fields** draw them in gray. You can also hide net class directives (**Show Directive
  Labels**), the icons of pins with alternate functions, the marks on symbols excluded from simulation, and the ERC
  markers (errors, warnings, and exclusions separately; exclusions are hidden at first). This only affects your browser:
  what others see doesn't change.
- **Remembered view**: your active mode (**Board**, **Schematic**, **3D**, or **Split**), current sheet, and per-sheet zoom
  and pan are remembered per account and project (or in your browser when signed out).

## Collaborative editing basics

Every project schematic is a live collaborative document (`sch:<project id>`). Collaborators on the same sheet see
each other's cursors, selections, and in-progress moves. Users with **Viewer** access are read-only (**View only**).

### Selection, moving, dragging, and transforms

KiCad's eeschema selection and move tools run directly in the browser:

- **Select**: click an item (`Shift+click` adds, `Ctrl+click` toggles, `Ctrl+Shift+click` removes; `Cmd` in place of
  `Ctrl` on macOS), or drag from empty paper to draw a selection box. On overlapping items, click or long-press (½ s)
  to open eeschema's clarification menu (`1`–`9` picks an item, `A` selects all, `M` shows more choices, `Esc`
  cancels).
- **Lasso Select**: click it in the toolbar, then drag around the items. Draw the outline clockwise to select only what
  is completely inside it, or counterclockwise to select everything it touches. Press `Esc` or click **Select** to go
  back to boxes.
- **Selection Filter**: use the **Selection Filter** chips in the right dock (**All items**, **Rule Areas**,
  **Symbols**, **Pins**, **Wires**, **Labels**, **Graphics**, **Images**, **Text**, **Other items**, **Locked items**)
  to filter clicks and boxes. Chips flash when a click hits only filtered-out items.
- **Move and drag**: dragging a selected item with the mouse drags it with connected wires following. From the
  keyboard, press `M` to **Move** (detaching from wires) or `G` to **Drag** (keeping connected wires attached) the
  selection or the item under the pointer; click to drop or `Esc` to cancel.
- **Arrow keys**: move the selection by one grid step, or by 10 if you hold `Shift`, with connected wires following.
  Presses in quick succession are one change to undo, and `Esc` right after them puts the selection back. While you
  draw, place, or move something, they move the pointer, and `Enter` clicks there. With nothing selected, they pan.
- **Rotate, mirror, swap, and delete**: press `R` to rotate 90° counterclockwise (`Shift+R` clockwise), `X` to mirror
  horizontally, `Y` to mirror vertically, `Alt+S` to swap selected items' positions, and `Delete` to delete. `R`, `X`,
  `Y`, and `Alt+S` also work while a move is in progress.
- **Delete Items**: click the eraser in the toolbar, then click each item to delete. What a click would delete lights up
  under the pointer. `Esc` or **Done** ends the tool.
- **Clipboard**: use the toolbar buttons or `Ctrl+C` (**Copy**), `Ctrl+X` (**Cut**), `Ctrl+V` (**Paste**), and
  `Ctrl+D` (**Duplicate**). Clipboard data uses KiCad's native format, so you can copy and paste between sheets,
  between projects, and to or from desktop KiCad. Pasted or duplicated items follow the pointer until you click (`Esc`
  cancels).
- **Paste Special**: press `Ctrl+Shift+V`, or right-click and choose **Paste Special**. **New Designators** gives the
  pasted symbols the next free numbers, **Keep Designators** leaves them as they were copied, and **Clear Designator
  Numbers** leaves only the letters (`R?`).
- **Repeat Last Item** (`Insert`, or `F1` on macOS) places the last wire, label, or symbol again. A number at the end of
  a label goes up by one each time.
- **Copy as Text** (`Ctrl+Shift+C`) copies the text of labels, texts, and table cells.
- **Right-click menu**: right-click an item to select it and open its menu. Right-click empty paper to paste, select
  everything, or repeat the last item.

### Aligning, changing, and locking items

These are in the right-click menu when they apply to the selection:

- **Align** lines up the selected items by an edge or by their centers. A locked item stays where it is, and the others
  move to it. Without one, they move to the item you right-clicked, or to the outermost item when you use the buttons in
  the right dock. **Grid** moves each item to the grid. For a single item, the menu has **Align to Grid**.
- **Justify** sets a text's or label's alignment to **Left**, **Center**, or **Right**.
- **Change To** turns a label or text into another kind: **Label**, **Global Label**, **Hierarchical Label**,
  **Net Class Directive**, **Text**, or **Text Box**.
- **Increase Number** and **Decrease Number** change the last number in the selected labels or texts.
- **Autoplace Fields** (`O`) arranges a symbol's fields around it.
- **Lock** keeps an item where it is: moving, rotating, and mirroring skip it. To leave locked items out of a selection
  too, turn off **Locked items** in the **Selection Filter**.
- **Break** adds a corner to a wire, bus, or line at the pointer and keeps it connected. **Slice** cuts it in two there.
  Move the new corner or end, then click.
- **Select Connection** (`Ctrl+4`) selects the wires connected to the selection. Choose it again to select more of the
  connection.
- **Assign Net Class…** sets the net class of the nets you selected by their wires, buses, labels, or pins. The nets need
  names, so label them first. You can change a net's name to a pattern: `*` stands for any characters and `?` for a
  single one, so `/DATA*` matches `/DATA0` and `/DATA1`. **Schematic Setup** > **Net Classes** lists all assignments.
- **Open Datasheet** (`D`) opens a symbol's datasheet. **Open Link** opens the web address or embedded file that a text
  links to, and **Go to** shows a linked sheet.

To edit the reference, value, or footprint of the selected symbol, or of the one under the pointer, press `U`, `V`, or
`F`.

### Drawing wires, buses, and labels

Select a tool from the schematic toolbar above the sheet or press its eeschema hotkey to start at the pointer. The edit
actions (**Annotate Schematic**, **Electrical Rules Checker**, **Symbol Fields Table**, and so on) are icon buttons at
the right of the same toolbar; hover one to see its name.

- **Wire** (`W`), **Bus** (`B`), and **Lines** (`I`): click to place corners; double-click or press `End` to finish. A
  wire also finishes when you click a pin, wire, or label, and a bus when you click a bus. Press `Backspace` (or
  `Delete`) to undo the last segment, `/` to flip the corner posture, and `Shift+Space` to cycle **Free**, **90°**, and
  **45°** line modes. Clicking an unconnected pin or wire end in the **Select** tool also starts a wire automatically.
  Junctions are added and wires break or merge automatically as in eeschema.
- **Label** (`L`), **Global Label** (`Ctrl+L`), **Hierarchical Label** (`H`), **Net Class Directive**, and **Text**
  (`T`): a small dialog prompts for the text (and label shape where applicable), then the item follows the pointer
  (`R` rotates, `X` and `Y` mirror) until you click to place it. To place several net labels one after another, enter
  one per line (`Shift+Enter` starts a new line) or paste a list. Each click places the next one, and `Esc` cancels the rest.
- **No Connect** (`Q`): click a pin to place a no-connect flag (click again to remove).
- **Junction** (`J`) and **Bus Entry** (`Z`): click to place (`R`, `X`, and `Y` orient a bus entry before placing).
- **Unfold Bus**: right-click a bus, choose **Unfold Bus**, and pick the net to bring out. Click to place its label (`R`
  rotates), then draw its wire.
- **Rule Area**: click to place the corners. To finish, double-click, press `End`, or click the first corner. A
  **Net Class Directive** on the area's edge applies its net class to everything inside.

While a drawing tool is active, a hint bar at the bottom of the sheet shows instructions and a **Cancel** button
(**Done** when nothing is in progress). Line tools add **Free** / **90°** / **45°**, and while a line is in progress,
**Undo Segment** and **Finish**. Press `Esc` once to cancel what is in progress and again to return to **Select**.

### Bus names, markup, and variables

A bus gets its nets from its label:

| Label | Nets |
|---|---|
| `D[0..7]` | `D0` to `D7` |
| `{SCL SDA}` | `SCL` and `SDA` |
| `USB{DP DM}` | `USB.DP` and `USB.DM` |
| `MEM{A[0..15] D[0..7] CS}` | `MEM.A0` to `MEM.A15`, `MEM.D0` to `MEM.D7`, and `MEM.CS` |

To use a list of nets in several places, name it in **Schematic Setup > Bus Alias Definitions** and put the alias in the
braces: `{USB}`, or `PORT1{USB}`.

Labels, texts, fields, and the texts on a board can have markup and variables:

| You type | You get |
|---|---|
| `~{RESET}` | RESET with a line over it |
| `V_{DD}` | DD as a subscript |
| `10^{6}` | 6 as a superscript |
| `${REVISION}` | A value from **Page Settings**, or one of the project's **Text Variables** |
| `${R3:VALUE}` | Another symbol's field |
| `${U1:NET_NAME(5)}` | The net at a pin |
| `@{2 * 3.3}` | The result of a calculation |
| `@{if("${VARIANT}" == "Lite", "LITE", "FULL")}` | One text or another |
| `\${TEXT}` | The characters themselves: `${TEXT}` |

In a table, `${ROW}`, `${COL}`, and `${ADDR}` are the cell's row, column, and address, and `${CELL("A0")}` is what
another cell says.

### Drawing shapes, text boxes, tables, and images

Each of these is one undoable edit. The tool stays active, so you can draw another one.

**Graphics grid (mil)**, in the right dock, sets the grid for shapes, text boxes, tables, and images: 100, 50, 25, or
10 mil. `N` and `Shift+N` go through the sizes, and `Alt+4` switches between the last two you used. Symbols, wires, and
labels always stay on 50 mil, so that they connect, and plain text on 10 mil.

- **Shapes**: the button after **Lines** has the shape you used last. Click it to pick **Rectangle**, **Circle**,
  **Ellipse**, **Arc**, **Elliptical Arc**, **Bézier Curve**, or **Polygon**, and follow the hint bar. To finish a
  polygon, double-click, press `End`, or click **Finish**. The next Bézier curve starts where the last one ended; press
  `Esc` to start it elsewhere.
- **Arc modes**: choose what an arc's clicks set from **Mode** in the hint bar, or with `Alt+/`. Click **Switch
  Direction** or press `/` to draw the arc the other way around. Click **Delete Last Point** or press `Backspace` to
  take back the last point, also of an elliptical arc or a curve.
- **Text Box**: click two corners, then enter the text.
- **Table**: click two corners, then fill in the cells and set the borders and separators in **Table Properties**. To
  change them later, double-click the table, or select it and press `E` or click **Table Properties…** in the right
  dock.
- **Image**: click the sheet to choose a PNG, JPEG, or BMP file, then click where it goes. You can also drop an image
  file on the sheet, or copy an image anywhere and paste it with `Ctrl+V`.

Select a shape, text box, image, or sheet to see its points, and drag one to resize or reshape it. In a table, click a
cell and drag its points to change the column's width or the row's height. Press `Esc` while you drag to cancel. To add
a corner to a polygon, right-click its edge and choose **Create Corner**. To remove a corner, right-click it and choose
**Remove Corner**, or point at it and press `Delete`. Press `Ctrl+Space` to change what stays the same while you drag a
point of an arc: its center, its endpoints, or its radius.

To change a table's rows and columns, right-click a cell and choose **Table**: insert or delete them, select them, merge
or unmerge the selected cells, or download the table as a CSV file.

**Import Graphics** (`Ctrl+Shift+F`) adds a DXF or SVG drawing, or an image such as a logo traced to filled shapes. The
items follow the pointer until you click, or go straight to **X** and **Y** when **Place at** is on. **Group imported
items** keeps them together. [Importing graphics](board-editor.md#importing-graphics) explains the dialog's options.

**Convert to Outlines…**, in the right dock while an image is selected, traces an image that is on the sheet: a group of
filled shapes takes its place. See [Reference images](board-editor.md#reference-images).

### Symbols and power symbols

Press `A` (or click **Symbol**) to open **Add Symbol**, or press `P` (or click **Power Symbol**) to open **Add Power
Symbol** over the project's own symbol libraries (marked **project** in the list), yours (marked **yours**), and KiCad's
official ones (fetched one library at a time on demand). See [Libraries and design blocks](libraries.md) to add
libraries.

1. Search by library, name, description, or keywords, and use arrow keys or click to preview a symbol.
2. For multi-unit symbols, pick the unit under the preview; for symbols with alternate body styles (such as De Morgan),
   also pick the body style.
   **Open in Symbol Editor** opens the symbol in its library, in a new tab.
3. Optionally enable **Keep symbol** (places another copy immediately after clicking) or **Place all units**.
4. Click **Place**, orient the symbol with `R`, `X`, or `Y`, and click on the sheet to place it (automatically
   annotated).

### Properties and fields

When a single item is selected, its KiCad properties and fields appear in the right dock below the item card. Edit a
text or numeric field and press `Enter` (or click outside) to commit; press `Esc` to revert an unsubmitted entry.
(Rotation is read-only here; use `R`.) Toggle yes/no switches, pick choices from segmented controls or menus, toggle
field visibility, or add a new field. Each change commits as one undoable edit for everyone.

To pick a symbol's footprint, click the magnifying glass (**Choose Footprint**) in its **Footprint** field. The list has
the footprints that the symbol's footprint filters name and that have as many pads as the symbol has pins. Turn off
**Symbol's footprint filters** or the pad count to see the others.

**Open in Symbol Editor** (or `Ctrl+Shift+E`) opens the selected symbol in its library, in a new tab.

### Hierarchical sheets and Sync Sheet Pins

Press `S` (or click **Hierarchical Sheet**) to draw a sheet rectangle with two clicks. A **Sheet Properties** dialog
asks for the **Sheet name**, **File name** (a new file, or pick one of the project's sheet files), and **Page number**;
when you link an existing file, confirm with **Link to This File**.

- **Rename and renumber**: click a sheet symbol on the canvas and use **Rename…** or **Edit Page Number…** in the
  item card under **Sheets**.
- **Sync Sheet Pins**: click **Sync Sheet Pins** in the schematic toolbar to compare each sub-sheet's hierarchical
  labels with its sheet pins. Add missing sheet pins, rename or match shapes, remove unmatched pins or labels, or place
  a matching hierarchical label inside the sub-sheet.
- **Place sheet pins yourself**: right-click a sheet and choose **Place Sheet Pin**, then click along its edge for each
  missing pin. **Place All Missing Sheet Pins** adds them all at once, and **Remove Unmatched Sheet Pins** removes the
  ones without a hierarchical label.

To reuse part of a schematic, on a sheet of its own or not, see [Design blocks](libraries.md#design-blocks).

## Annotate Schematic

Click **Annotate Schematic** in the schematic toolbar to open the **Annotate Schematic** panel:

- Choose **Scope** (**Entire Schematic**, **Current Sheet**, or **Selection**, with **Include sub-sheets**), **Order**
  (**Sort by X** / **Sort by Y**), **Numbering** (**First Free**, with **First free after**, or **Sheet × 100** /
  **Sheet × 1000**), **Options** (**Keep Existing** or **Reset Existing**, with **Regroup units** when resetting), and
  **Reused Sheets**.
- Click **Annotate** to annotate as one undoable edit, or **Clear Annotation** to clear references.

The **Reused Sheets** choice is a project setting saved for everyone when you run **Annotate**.

**Increment References**, below, makes room for a number. Enter the first reference to change (that of the selected
symbol to start with), such as `R5`, and what to **Increase by**: `R5` and every higher `R` number go up by that much,
on **All Sheets** or only the **Current Sheet**. The panel says what will change, and which of the new references are
already in use: **Increment** would make those duplicates. A negative number closes a gap. Click **Increment** to apply
it as one undoable edit.

## Electrical Rules Checker (ERC) and exclusions

Click **Electrical Rules Checker** in the schematic toolbar to open the ERC panel:

- You don't need to run it yourself: while anyone who can edit has the schematic open, the server checks it shortly
  after each change. The button shows the number of violations, and the panel shows the latest result. Owners can turn this off for a repository in **Repository
  settings > Automatic checks**.
- Click **Run ERC** to run KiCad's ERC in your browser, or **Run on Server** to run a server check now. A server
  result appears for everyone viewing the schematic.
- ERC checks each symbol against its library and verifies that its footprint exists, searching the project's libraries,
  the organization's libraries, and KiCad's official libraries. **Run ERC** also searches your own libraries; the server
  check doesn't, because only you have them.
- Filter results by severity chips. Click any violation to jump to its sheet and center on its marker. Press `F4` for
  the next violation, and `Shift+F4` for the previous one.
- A violation with a direct fix has a button for it, such as **Annotate…**, **Edit Footprint…**, or **Update Symbol…**.
- Click **Exclude…** on a violation, enter an optional comment, and click **Exclude** (or click **Remove Exclusion**
  on an excluded item). Exclusions are saved in `.kicad_pro` and shared with everyone, matching desktop KiCad.

If the schematic changes after a check, the panel marks the results as outdated until the next check finishes, or, if
automatic checks are off, until you run ERC again.

## Symbol Fields Table and BOM export

Click **Symbol Fields Table** in the schematic toolbar to open the spreadsheet editor and BOM exporter:

### Editing fields in the Edit tab

1. Pick a saved view under **View presets**, or configure **Filter** (scoped to **References**, **Visible**, or
   **All**), **Scope** (**Entire Project**, **Current Sheet Only**, or **Current Sheet and Down**), **Group symbols**,
   **Exclude DNP**, and visible **Fields** (click **Add Field…** to add new fields).
2. Sort by clicking any column header. Click a cell and type to replace its text, or double-click it (or tap it twice) to
   edit the text. `Delete` empties it. Editing a grouped row updates every symbol in that group. Click a **DNP** or
   **Exclude from BOM** cell to toggle it.
3. Click **Apply** to commit all pending edits to the schematic as a single undoable edit for everyone, or click
   **Discard Changes** to drop them.
4. Click **Save Preset…** (or **Delete Preset**) to save your current view preset in the project for all
   collaborators.

### Exporting a BOM in the Export tab

Switch to the **Export** tab to preview and download a BOM matching `kicad-cli sch export bom`:

1. Pick one of KiCad's **Format presets** (such as CSV, TSV, or Semicolons) or adjust **Field delimiter**, **String
   delimiter**, **Reference delimiter**, **Range delimiter**, **Keep tabs**, **Keep line breaks**, and **Include byte
   order mark**. Click **Save Preset…** to store custom format presets in the project.
2. Click **Refresh Preview** to inspect the output.
3. Click **Download BOM** to save the BOM file, or **Download XML for BOM Scripts** to download KiCad's legacy XML
   netlist.

## Update Symbols from Library and Change Symbols

Click **Update Symbols from Library** in the schematic toolbar — or select symbols and click **Update Symbol…** or
**Change Symbol…** (**Update Symbols…** / **Change Symbols…** for several) in the **Selection** group of the right
dock — to open the **Update Symbols from Library** (or **Change Symbols**) panel:

1. Choose **Update from Library** or **Change Symbols** under **Action**. (For **Edit Library Links**, see
   [below](#editing-library-links).)
2. Under **Symbols**, choose which symbols to target: all symbols (Update mode only), selected symbols, or symbols
   matching a reference designator, value, or library identifier (supporting `*` and `?` wildcards).
3. In **Change Symbols** mode, enter the **New library identifier** (`library:symbol`) or click **Choose…** to pick one
   from the project's libraries, yours, or KiCad's official ones. An identifier you type is looked up in the project's
   own libraries first, then in [your library table](libraries.md), which includes KiCad's.
4. Choose which fields and update options to apply, then click **Update** or **Change**. The panel displays KiCad's
   report and applies the change as one undoable edit for everyone.

### Editing library links

Each symbol names the library symbol it came from, for example `Device:R`. If a library was renamed or a symbol moved,
those links no longer lead anywhere. To repair or change them for the whole schematic, choose **Edit Library Links**
under **Action**:

1. The panel lists every library symbol the schematic uses, with the references of the symbols that use it. The ones that
   can't be found come first.
2. If some can't be found, click **Find Missing Symbols** to look for symbols with the same names in the other libraries.
   It fills in the first match: the project's libraries come first, then the organization's, your own, and KiCad's. Other
   libraries that have one are listed under it, so you can pick another. Or enter a new link as `library:symbol`, or
   click **Choose…**.
3. Choose whether to turn on **Also reset fields (except Reference) from the new library symbols**. When it's off, the
   symbols keep their own fields, but a value that was the old symbol's name becomes the new one's.
4. Click **Apply**. The symbols take the new library symbol's drawing and pins, and always keep their references. It's
   one undoable edit.

A symbol whose new link can't be found, or doesn't have enough units, stays as it is, and the messages in the panel say
so.

### Comparing a symbol with its library

A placed symbol keeps the drawing its library had when you placed it. To see what has changed since, select the
symbol and click **Compare with Library…** in the **Inspector**. An ERC violation about a symbol that doesn't match its
library has the same button.

The dialog shows both drawings at the same scale, and lists what differs. **Side by side**, **In the schematic**, and **In
the library** choose what to show, and `/` switches between the two in the same place, so that small changes stand out.
Which differences count is set in **Schematic Setup** under **Compare Symbol with Library**.

Click **Update from Library** to take the library's version, for all units of the symbol. The dialog stays open if
something still differs, such as a field that the placed symbol keeps.

## Swaps, groups, pin functions, and symbol attributes

Select items on the canvas and use the controls in the **Selection** group of the right dock:

- **Swap** (`Alt+S`): swaps the positions of selected items.
- **Swap Unit Labels**: available when two or more units of the same multi-unit symbol are selected.
- **Swap Pin Labels** and **Swap Pins**: available when pins are selected. **Swap Pins** requires enabling **Allow
  unconstrained pin swaps** (a per-browser preference, off by default).
- **Group** (`Ctrl+G`): clicking one of the items then selects the whole group, and it moves and copies as one.
  **Ungroup** (`Ctrl+Shift+G`) takes the group apart. To change one item, double-click the group (or click **Enter Group**), then click the item; `Esc` or
  **Leave Group** goes back out. Items you draw or paste while inside a group join it. To change what a group holds,
  use **Add to Group** (select the group and the items) or **Remove from Group** (enter the group and select the items).
  The selected group's name is in the right dock.
- **Pin function**: when a single selected pin has alternate functions in its library symbol, pick the active one under
  **Pin 7** (that pin's number) → **Pin Function**.
- **Attributes**: with several symbols selected, toggle **Exclude from Simulation**, **Exclude from Bill of
  Materials**, **Exclude from Board**, **Exclude from Position Files**, and **Do not Populate** in the **Selection**
  group; with one symbol selected, use the same switches in its properties (labeled **Exclude From …**). Each toggle is
  one undoable edit.
- **Simulation model**: with one symbol selected, **Simulation Model…** in its properties sets what the part is in the
  [simulator](simulator.md).

## Pin Planner

The **Pin Planner** assigns functions to the pins of a microcontroller or an FPGA and shows which choices conflict and
why. Click **Pin Planner** in the schematic toolbar, or select a chip and click **Plan Pins…** in the **Selection**
group of the right dock. It knows:

- Most STM32 chips. Not yet supported: the MP1, MP2, N6, WB0, WBA, and WL3 series, and some U3 chips.
- The RP2040 and RP2350 (A and B, and the RP2354 with flash inside).
- The ESP32, ESP32-S2, ESP32-S3, ESP32-C3, ESP32-C5, ESP32-C6, ESP32-H2, and ESP32-P4, as bare chips and as Espressif's
  WROOM, MINI, and similar modules (of the original ESP32's modules, only the ESP32-WROOM-32E and ESP32-WROOM-32UE).
  Set the symbol's **Value** to the full part number, such as `ESP32-S3-WROOM-1-N16R8`, so the planner knows which pins
  the memory inside uses.
- Nordic's nRF52840, nRF52832, nRF52810, nRF54L15, nRF54L10, and nRF54L05, as bare chips.
- Microchip's SAM D09, D10, D11, D20, D21, DA1, D51, E51, E53, E54, C20, C21, L10, L11, L21, and L22.
- Microchip's newer AVRs: the ATmega808 to ATmega4809, the tinyAVR 0, 1, and 2 series (ATtiny202 to ATtiny3227), and the
  AVR DA, DB, DD, DU, EA, and EB.
- Microchip's classic AVRs:
  - ATmega8, 48, 88, 168, and 328; ATmega16, 32, 164, 324, 644, and 1284; ATmega64 and 128; ATmega640, 1280, 1281, 2560,
    and 2561; ATmega169, 329, and 649; and ATmega16M1, 32M1, and 64M1.
  - With USB: ATmega16U4 and 32U4, ATmega8U2, 16U2, and 32U2, and the AT90USB chips. With CAN: the AT90CAN chips.
  - ATtiny4, 5, 9, and 10; ATtiny13; ATtiny20 and 40; ATtiny24, 44, and 84; ATtiny25, 45, and 85; ATtiny48 and 88;
    ATtiny87 and 167; ATtiny102 and 104; ATtiny261, 461, and 861; ATtiny441 and 841; ATtiny828; ATtiny1634; and
    ATtiny2313 and 4313.

  Not yet supported: the XMEGAs, the ATmega162, 165, 325, 645, 8515, 8535, and 324PB, the 100-pin chips with an LCD
  (ATmega3290 and ATmega6490), and the ATtiny26, 28, and 43U.
- WCH's chips: the CH32V002 to CH32V007, CH32V103, CH32V203, CH32V205, CH32V208, CH32V303 to CH32V317, CH32V407,
  CH32V467, CH32L103, CH32X033, and CH32X035. Not yet supported: the CH32H, CH32M, CH32F, and CH5xx chips.
- Lattice's FPGAs: the iCE40 LP, HX, Ultra, UltraLite, and UltraPlus (not the iCE40LM), and the ECP5 and ECP5-5G.

For any other chip, [add a chip module](#add-a-chip-module) to the project.

1. Under **By Use**, click **Add Use…** and choose what the pins are for, such as **SPI** or **Motor PWM**, then name
   it. If nets on the chip match by name (`FLASH_SCK` for the SCK of `flash`), the planner starts from those pins.
   Other signals get free pins.
2. To put a signal on another pin, click its pin. The menu lists each pin that can do it, and **Taken by Others** lists
   the ones that clash with a signal that stays where it is.
3. Signals that are already on the schematic stay on their pins. Turn on **May Move** for a signal to let the planner
   move it when another signal needs its pin, and to let **SharedCopper Router** move it (see
   [Let the router choose pins](#let-the-router-choose-pins)).
4. Click **Apply**. Nets move to their new pins without changing your wires and labels, pin functions are set, and the
   plan is saved with the symbol, all as one undoable edit. Nothing changes on the schematic before that. If nets moved
   and the project has a board, run [Update PCB from Schematic](sync.md#update-pcb-from-schematic) next.

- **By Pin** lists the chip's pins, for choosing a function pin by pin.
- **Your own signals**: for anything the list doesn't have, such as a keypad matrix or a bus your firmware drives itself,
  choose **Custom** under **Add Use…**. Name the use, rename its first signal, and click **+** to add more. If nets on the
  chip start with the use's name (`KEYPAD_ROW1` for `keypad`), they become its signals (`ROW1`) instead. Each signal uses
  its pin as a GPIO. If it needs another function, such as an interrupt line or a timer output, choose it under
  **Function** in the signal's menu. Conflicts, **May Move**, and the pin map work as for any other use.
- **Conflicts**: when a plan doesn't fit, the planner lists the reasons, and **Apply** is off until it does.
- **Shared timers**: PWM signals can share a timer only at the same frequency. Give each use its **Frequency** (`20 kHz`).
  Uses can share a timer only if you type it exactly the same way for each.
- **FPGA banks**: every pin of a bank has the same I/O voltage. Give each use its **Voltage** (`3.3 V`), and the planner
  keeps different voltages in different banks. It doesn't check uses without a voltage, except that DDR3 data needs 1.5 V,
  and LVDS needs 2.5 V (on the ECP5, only LVDS outputs do).
- **Symbols with several units**, such as an FPGA's: place all units, because the planner only uses pins that are on the
  schematic. A net that is already on a pin can't move to a pin of another unit.
- **While the Chip Starts**: some pins are read at reset or pulled up or down until your firmware runs. The planner
  won't use a pin that would stop the chip from starting, and shows a warning on other pins to avoid. If your board
  holds a signal high or low, or needs it to stay at one level, set that in the signal's menu under **While the Chip
  Starts**.
- **Chip** settings: turn on what else the design uses, such as **Wi-Fi** or an FPGA's **PLL**, and settings you will write into the chip
  itself, such as **BOOT0 pin off**. The planner only relies on those you turn on.

The plan is in an ordinary symbol field named `SharedCopper Pins`, so the files open in KiCad as before, and KiCad keeps
it. Where KiCad's symbol lists a pin's functions, the function is set as KiCad's own pin function too. The planner
can't change a chip on a sheet that is used more than once or shared with another project.

### Let the router choose pins

**SharedCopper Router** can move a chip's signals to the pins that make the board easiest to route, as long as each new
pin can do the same job:

1. In the **Pin Planner**, turn on **May Move** for each signal the router may move, then click **Apply**. All other
   signals stay on their pins.
2. If the board's nets differ from the schematic's, run
   [**Update PCB from Schematic**](sync.md#update-pcb-from-schematic).
3. Run [**Autoroute**](board-editor.md#autoroute) on the board with **SharedCopper Router** selected (**Freerouting**
   can't move pins).

The router can use free pins too, and it keeps the signals of a use on one peripheral: SCK, MISO, and MOSI are always on
the same SPI, wherever they move. Pads that already have tracks keep their nets. When the run ends, the **Inspector**
lists what moved, and the schematic, the board, and the plan all have the new pins. One undo takes it all back.

If the chip also has a [`Swap` field](sync.md#swap-pins-while-routing), the pins it lists may trade nets too, but a
signal in the plan only goes to a pin that can do its job. The router stays off pins the planner warns about, unless the
`Swap` field lists them. If the plan on the schematic doesn't fit, the router leaves the chip's pins alone, and the
**Inspector** says why.

### Pin map for the firmware

The pin map is a file that tells the firmware which signal is on which pin of each microcontroller. It covers every chip
the planner knows, on the whole schematic: signals in a plan come with their function, and other pins with the name of
their net. It comes in two forms:

- **C header** (`pin-map.h`): a few lines per signal, such as `#define U1_FLASH_SCK_PORT GPIOA`,
  `#define U1_FLASH_SCK_PIN 5`, and `#define U1_FLASH_SCK_AF 5` on an STM32, or `#define U2_LED_OUT_GPIO 25` on an
  RP2040 or ESP32. An nRF has `_PORT` and `_PIN`, as numbers. A name starts with the chip's reference. Then come the use and the signal, or the net's name for a pin
  that is in no use.
- **JSON** (`pin-map.json`): the same with pin numbers, pads, nets, and functions, for your own scripts.

To publish the pin map of a board you are having made, [name that version](history.md#naming-versions) of the board in
**History**, for example `Rev A`. Its pin map then stays as the design was when you named it, so the firmware for Rev A
can go on using it while you work on Rev B.

- **To see what the firmware has to change**, open the chip in the **Pin Planner** and look under **Firmware**. It lists
  what has changed on that chip since the newest named version, such as
  `flash.SCK PA5 · SPI1_SCK (AF5) → PB3 · SPI1_SCK (AF5)`.
- **To get the pin map**, click **Pin Map** there. **Download Current C Header** and **Download Current JSON** give you
  the design as it is now, and **Copy Link to Rev A (C Header)** copies a link to the newest named version's. For any
  other named version, choose **Download pin map** in its `⋯` menu in **History**.

A build script can fetch the link each time. For a private project, send an
[API token](accounts.md#api-tokens-for-git-and-scripts):

```bash
curl -fsS -H "Authorization: Bearer $SHAREDCOPPER_TOKEN" -o pin-map.h "<the copied link>"
```

Change `version=` in the link to get another named version, or use `version=latest` for the newest one. Without it, you
get the design as it is now. For JSON, change `pin-map.h` to `pin-map.json`.

If the project has a [mirror](git.md#generated-readme-section-and-renders-branch) on GitHub or another Git host, both
files are also on its `sharedcopper/renders` branch, for the design as it was at the last sync.

If a chip isn't on the board, its nets there aren't the same as on the schematic, or its plan doesn't fit, the JSON says
so under `problems`, and the C header has a `#warning` that shows when you compile the firmware.

### Add a chip module

A chip module tells the planner what each pin of a chip can do. If the planner doesn't know your chip, or you want to
replace its own module for one, add a module to the project:

1. Write the module as a `.js` or `.json` file, or get one from someone else. [Writing a module](https://github.com/sharedcopper/sharedcopper/blob/master/chips/README.md#writing-a-module)
   has a complete example, explains the rules a module can describe, and shows how to make a file of it.
2. In the **Pin Planner**, under **Chip Modules**, click **Add Chip Module…** and choose the file. The planner shows the
   chip's name and packages, and which chips on the schematic it is for. If something is wrong with the file, it says what.
3. Click **Add to Project**. Everyone in the project can now plan that chip, **May Move** and the pin map included.

SharedCopper checks a module's format, but not its pins: compare them with the datasheet before you rely on a plan. A
`.js` file runs once, in your browser, when you add it. It runs in a sandbox with no network and no access to your
project, and has 10 seconds to finish. Your teammates and the server never run it: the project keeps only the resulting
data, as a file in the `chips/` folder of its [Git repository](git.md). You can also add, change, or remove these files
with a push. A project can have up to 50 modules.

A chip belongs to a module when the symbol's **Value** or its name in the library matches one of the module's part
numbers. The project's own modules come before SharedCopper's. To remove one, click **×** beside it, then **Remove**.
Plans already saved with a symbol stay there, but the planner can't show or change them without a module for that chip.

## Design Variants

Click **Design Variants** in the schematic toolbar to manage KiCad 10 design variants:

- **Showing**: choose `<Default>` or any project variant to view and edit in your browser (remembered per project in
  your browser, independent of what teammates view). Any **Do not Populate**, exclude flags, or symbol field edits
  made while viewing a variant apply only to that variant.
- **Variants**: click **Add Variant…** or use a variant row's **Rename…**, **Copy…**, **Edit Description…**, and
  **Delete…** buttons (saved to the project as one edit for everyone).
- **Another symbol in a variant**: while you view the variant, right-click a symbol and choose **Set Variant Symbol…**.
  The symbol you pick needs the same pins in the same places. The sheet, BOM, and netlist then use its drawing, value,
  and footprint in that variant. **Clear Variant Symbol** goes back to the symbol's own.

BOM exports respect variants just as `kicad-cli sch export bom --variant` does.

[Update PCB from Schematic](sync.md#update-pcb-from-schematic) brings the variants to the board, and both editors then
show the same variant. See [Design Variants](board-editor.md#design-variants) in the board editor.

## Net chains

A net chain is one signal that runs through several nets, such as a clock with a series resistor in it. Parts with two
pins join the nets on their two sides, and you can then highlight those nets, check their length, and give them a net
class together.

To create one, right-click a part, pin, or wire that is in series between two nets (or select two pins) and choose **Net
Chain** > **Create Net Chain…**. **Schematic Setup** > **Net Chains** has the same button. The **Net Chains** panel
lists the chains that could be made there:

1. To look elsewhere, enter a part (`R1`) or a pin (`R1.2`) under **From**, and another under **To** to see only what is
   between them. With both empty, the list has every chain that could be made.
2. Click a chain to highlight all of its nets. The pins at its two ends are boxed.
3. Change its name if you like, and press `Enter` or click **Create Net Chain**.

If no part joins the two pins you entered, you can still make a chain of their two nets. It is marked **By hand**.

With a chain in place:

- **Highlight it**: click it in the panel, right-click one of its wires or pins and choose **Net Chain** >
  **Highlight**, or click one of its wires and then **Highlight Net Chain** in the right sidebar. Its nets are
  highlighted on the board too.
- **Change where it starts or ends**: right-click another pin on it and choose **Net Chain** > **Start at This Pin** or
  **End at This Pin**.
- **Take a net out**: right-click its wire or pin and choose **Net Chain** > **Remove from Net Chain**. The parts that
  joined that net to the chain get **Passthrough** set to **Block**. If that splits the chain, the larger side stays; if
  only one net is left, the chain is deleted.
- **Choose which parts join nets**: select a symbol with two pins and set **Passthrough** in the Properties panel.
  **Default** joins its nets when the wires at both pins are in one line and neither is a power pin. **Force** always
  joins them, and **Block** never does.
- **Rename or delete it, or set its class and color**: click **Edit Names and Classes…** in the panel.

[Update PCB from Schematic](sync.md#update-pcb-from-schematic) brings net chains to the board, where
[the same menu](board-editor.md#net-chains) highlights them.

## Schematic Setup

Click **Schematic Setup** in the schematic toolbar to edit schematic and project settings across KiCad's pages:

- **Schematic pages**: **Formatting**, **Annotation**, **Field Name Templates**, **Violation Severity**, **Compare
  Symbol with Library**, and **Pin Conflicts Map**.
- **Project pages**: **Net Classes** (wire and bus thickness in mils, color as `#rrggbb` or `rgb(r, g, b)`, line
  style, priority order via **Move Up** / **Move Down**, and net assignment patterns), **Bus Alias Definitions**,
  **Net Chains** (rename, delete, or set the chain class, net class, or color; see [Net chains](#net-chains)), **Text
  Variables** (`${NAME}` substitutions), and **Embedded Files** (added files save immediately; removals and **Embed
  fonts** apply on **Apply**).

Changes stay local in the panel until you click **Apply** (**Revert** discards unapplied edits; **Reset to Defaults**
loads KiCad's defaults without saving). Only changed settings are sent, so concurrent edits to different settings on
the same page merge cleanly. In a project with a board, applying **Net Classes** or **Text Variables** updates the
board for everyone as well.

## Page Settings

Click **Page Settings** in the schematic toolbar to set the paper and title block of the sheet you're on, and the
drawing sheet of the whole schematic. It works like the board's
[Page Settings](board-editor.md#page-settings), including the live preview.

In a schematic with several sheets, the paper and each title block field have a button under **All sheets**. Turn it on for
the company name, for example, and **OK** changes that field on every sheet, while the title changes only on this one.

## Find and Replace and Net Navigator

- **Find and Replace** (`Ctrl+F`; `F3` finds the next match): enter **Search for** and optionally **Replace with**,
  toggle KiCad's search options (**Match case**, **Whole words only**, **Regular Expression**, **Search pin names
  and numbers**, **Include hidden fields**, **Search the current sheet only**, **Search the current selection only**,
  **Replace matches in reference designators**, **Search net names**; saved in your browser), and click **Find**,
  **Replace**, or **Replace All**. **Replace** and **Replace All** each apply as one undoable edit for everyone.
- **Net Navigator**: click **Net Navigator** in the schematic toolbar to list every net in the schematic. Type under
  **Filter** (supports `*` and `?` wildcards) and click a net to highlight it and list its pins, labels, and sheet
  pins grouped by sheet. Click any listed item to jump to its sheet, center on it, and select it.
- **From item to item**: with a net highlighted (click one of its wires), press `Tab` to go to the next item on the net,
  on whichever sheet it is, and `Shift+Tab` to go back. **Next Item** and **Previous Item** in the right sidebar do the
  same.

## Plots and netlists

To save one sheet as a `.kicad_sch` file, right-click an empty spot on it and choose **Download This Sheet**. The file is
in the format chosen next to **Export** and has only that sheet: the sheets below it are files of their own.

To paste a sheet into a document or a chat, right-click an empty spot on it and choose **Copy as Image**. The picture has
the whole page with its drawing sheet, at 300 DPI.

Both exports run KiCad's exporters on the server against the live schematic (including your latest synced edits):

- **Plot**: click **Plot** in the schematic toolbar, choose **PDF**, **SVG**, **DXF**, **Postscript**, or **PNG**, set
  options (**Plot drawing sheet**, **Color** or **Black and White**, **Color theme** (including your own), **Draw
  hop-overs**, **Plot background color**, and PDF or PNG options), and click **Plot Current Page** or **Plot All Pages**
  (multi-file plots download as a `.zip`).
- **Export Netlist**: click **Export Netlist** in the schematic toolbar, choose **KiCad**, **KiCad XML**, **OrcadPCB2**,
  **Allegro**, **PADS**, **CadStar**, **SPICE**, or **SPICE Model**, and click **Export Netlist**.

Click **Add to Jobset** in either to save the export and its options in a jobset, and run it with others in one click.
See [Jobsets](projects.md#jobsets).

## Undo and redo

Press `Ctrl+Z` to undo your last schematic edit and `Ctrl+Shift+Z` (or `Ctrl+Y`) to redo it. Undo is per user: you
revert only your own edits while teammates' changes remain intact.
