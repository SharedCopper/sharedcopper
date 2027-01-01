# Libraries and design blocks

SharedCopper finds libraries the way KiCad does, through library tables that give each library a nickname. A symbol
`Parts:LM358` is the symbol `LM358` in the library nicknamed `Parts`. Besides symbols and footprints, libraries can hold
[design blocks](#design-blocks): pieces of a schematic or a board to use again.

Libraries come from four places:

- **The project's own**, in its `sym-lib-table`, `fp-lib-table`, and `design-block-lib-table`. They are stored with the project, so everyone who
  opens it has them. Lists mark them **project**.
- **The organization's**, kept with the [organization](accounts.md#organizations-and-personal-organizations) and available in every project in it.
  Everyone in the organization has them. Projects in your personal organization have none:
  use your own libraries there. Lists mark them
  **organization**.
- **Your own**, kept with your account and available in every project you open. Nobody else has them. They are desktop
  KiCad's Global Libraries. You need to be signed in to have any. Lists mark them **yours**.
- **KiCad's official libraries**, at the release named in **Add Symbol** and **Add Footprint**. Everyone has them.

When libraries have the same nickname, the project's is used first, then the organization's, then yours or KiCad's.
Between yours and KiCad's, the one later in your table is used. As in KiCad, a library turned off in one table still
hides the ones with that nickname that come after it.

## Manage libraries

Open a project, click the `⋯` (**More actions**) button in the toolbar, and choose **Manage Symbol Libraries…** or
**Manage Footprint Libraries…**. **Manage Design Block Libraries…** is there too. Each opens on the project's table (**This Project**). Choose the organization's name for
the libraries of the organization, or **All My Projects** for your own.

Each row is one library:

- **Enabled**: turn a library off without removing it.
- **Show in chooser** (symbols only): turn it off to leave a library out of **Add Symbol** and **Add Power Symbol**. It
  still works for symbols already placed from it.
- **Nickname**: the name symbols and footprints refer to. Placed items keep the old name if you change it.
- **Path**: where the library is. `${KIPRJMOD}` is the project's folder, `${SHAREDCOPPER_ORG_LIBS}` is where the
  organization's libraries are kept, and `${SHAREDCOPPER_USER_LIBS}` is where your own are.
- **Description and options**: KiCad's other two columns.
- The arrows move a row up or down. In **All My Projects**, put a row below **KiCad** to use your library instead of
  KiCad's with the same nickname.
- **×** removes a row. If its library's files are stored here, **Delete its files too** also deletes them when you save:
  it starts on for your own libraries and off for the others. **Undo** brings such a row back.

**Add Empty Row** is for typing a path yourself. A row without a path isn't saved.

A row whose library is missing or can't be read says why. If the whole table can't be read, **Start a New Table**
replaces it with a new one.

Nothing changes until you click **Save**, which saves all the tables.

### Add a library

1. Choose **This Project** to share the library with everyone in the project, the organization's name to share it with
   everyone in the organization, or **All My Projects** to keep it for yourself.
2. For symbols, click **Add Libraries…** and choose `.kicad_sym` files. For footprints, click **Add Library Folder…** and
   choose a `.pretty` folder, or a folder with several in it. For design blocks, choose a `.kicad_blocks` folder. You can also drop them on the dialog.
3. Click **Save**.

SharedCopper checks that KiCad can read each library before adding it.

- Under **This Project**, files go in the project's `libs` folder, next to the table. They are in the project's
  [download](projects.md) and its [Git repository](git.md), and work in desktop KiCad as they are.
- Under the organization's name, files are kept with the organization and count toward its storage. They aren't in any
  project's download or Git repository.
- Under **All My Projects**, files are kept with your account. They aren't in any project's download or Git repository
  either.

To update a library, add its new version with the same file or folder name. It replaces the old one.

**Add from KiCad's Catalog…** lists the symbol and footprint libraries in the catalog of KiCad's Plugin and Content
Manager.

1. Choose a package to see its libraries, and turn on the ones you want. Everyone who opens a project with them loads
   all of them, so choose only what you need from a large package.
2. Click **Add Libraries**. If you chose both symbols and footprints, each kind goes to its own table.
3. Click **Save**.

As in KiCad, these libraries get `PCM_` in front of their names, which is how their symbols find their footprints. To
update one, add it again from the package's newer version.

A package's 3D models aren't added to the project, but the 3D view and 3D exports have them. Desktop KiCad needs the
package installed to show them.

If there are library files that aren't in the table, the dialog lists them with a button to add each one.

### Open a library

In **Manage Symbol Libraries** or **Manage Footprint Libraries**, click **Open** in a row to open that library in the
[symbol editor](#symbol-editor) or the [footprint editor](#footprint-editor), in a new tab. Add and save a new library
before you open it.

- The project's libraries are under **This Project**.
- The organization's libraries are under its name. Everyone in the organization can open them.
- Your own libraries are under **All My Projects**. Only you can open them.
- KiCad's official libraries are under **All My Projects**, in **KiCad's libraries**. They open read-only.

You can also open a library from **Add Symbol** or **Add Footprint**: pick a symbol or footprint, and click **Open in
Symbol Editor** or **Open in Footprint Editor** under its preview. For a symbol or footprint that's already placed,
select it and press `Ctrl+Shift+E`.

### Browse all libraries

The library browsers show every symbol or footprint library in one place, to look through without placing anything. In a project, click `⋯` (**More actions**) and choose **Symbol Library Browser** or **Footprint Library
Browser**. From a library that's open, click **Symbols** or **Footprints** at the top of the page.

The list has the project's libraries first, then the organization's, your own, and KiCad's. Click a library to see what's in it, or type in
the search box to search all of them at once. The arrow keys go from one part to the next, and each shows on the canvas
with its details.

You can only look at parts here. To change one, click **Open in Symbol Editor** or **Open in Footprint Editor** if it's in
one of the project's, the organization's, or your own libraries, or [**Save a Copy…**](#save-a-copy-in-another-library) if it's KiCad's.

### Pin a library

Pin the libraries you use all the time, and they stay at the top of your lists. Sign in first: pins are kept with your
account.

- Where you choose a symbol or a footprint, such as **Add Symbol**, **Add Footprint**, or **Change Footprint**, pick one and
  click **Pin Library** under its preview.
- In a library browser, click the pin at the end of a library's row, or select the row and press `P`.

Pinned libraries, marked with a pin, come first in the choosers, the library browsers, and the library list in **Assign
Footprints**. In a search, their parts come before similar matches from other libraries, but not before a part whose
exact name you typed. To unpin a library, click **Unpin Library** or the pin again, or press `P` on its row.

Your pins work in every project you open, and nobody else sees them. A project can pin libraries too, in desktop KiCad,
which writes them to the project file (`.kicad_pro`). Those are pinned for everyone, beside your own, and can only be
unpinned in desktop KiCad.

### Save a copy in another library

**Save a Copy…**, in the library browsers and editors, puts a copy of the symbol or footprint you're looking at
into another library, or into a new one. It's how to start from one of KiCad's own parts and change it.

1. Pick the symbol or footprint and click **Save a Copy…**.
2. Give the copy a name, and choose a library. For a new one, choose **New library…**, enter its name, and choose where
   it's available: **This Project**, the organization, or **All My Projects**. It's added to that library table for you.
3. Click **Save and Open** to open the copy in its editor, or **Save** to stay where you are.

### Save a design's parts

**Save Symbols to Library…** and **Save Footprints to Library…**, on the `⋯` (**More actions**) menu, put the parts a
schematic or board already uses into a library: to use them in other projects, or to keep the ones that came with a
design. Each part is saved once, however often it's used, without its reference, nets, and extra fields.

1. To save only some parts, select them first.
2. On the `⋯` menu, choose **Save Symbols to Library…** or **Save Footprints to Library…**.
3. If you selected parts first, choose **Selected** or **All Symbols** (**All Footprints** on a board). A schematic's
   power symbols are left out unless you turn on **Power symbols too**.
4. Choose a library, or **New library…**, and click **Save**.

If the library has a different part of the same name, you choose whether to **Keep Them** or **Replace Them**. If parts of
the same name differ within the design, the version used most is saved, and the dialog lists the others.

**Link the schematic's symbols to this library** (or **the board's footprints**) makes the design use the new library
from then on, for example when you update from the library. One undo takes the links back, but not what was saved or
replaced in the library.

A 3D model embedded in the board is saved with its footprint. A model that is a file of the project isn't copied, so other
projects can't show it. [Embed it](board-editor.md#embed-every-3d-model) first if they should.

### Compare a library with a file

**Compare with File…**, under the list in a library's editor, shows how the library differs from another copy of it: an
older one, or one that someone sent back.

1. Click **Compare with File…** and choose the other copy. For symbols, that's a `.kicad_sym` file. For footprints, it's
   a `.pretty` folder or one or more `.kicad_mod` files. A `.zip` works for both.
2. Pick a symbol or footprint in the list. They're grouped into changed, only in this library, and only in the file.
3. Compare the two drawings, side by side or one at a time (press `/` to switch), and the table of differences.

A `.zip` can hold several libraries: the one with this library's name is used. If you choose `.kicad_mod` files on their
own, only those footprints are compared.

Nothing in the library changes, and the file isn't uploaded. If someone edits the library while you compare, the
comparison follows. You only need to be able to view a library to compare it, so it also works with KiCad's own.

### Update a board or schematic from the library editor

Parts already placed don't change when their library does. While a board or schematic that uses the part you're looking
at is open in another tab, **In use** in the editor lists it and how many it has. **Update All** updates them all from
the library.

If you opened the editor from a placed part (select it and press `Ctrl+Shift+E`), you can also update only that one, such
as with **Update C104**. If you then look at a different part, or save a copy and open it, **Use for C104** switches C104
to what you're looking at. All units of a symbol change together.

Each update is one change in the board or schematic: undo it there. It uses the options that **Update Symbols from
Library** and **Update Footprint** start with. If you can only view a board or schematic, you see what it uses, but can't update it.

### Who can change an organization's libraries

Everyone with a role in the organization, or in one of its folders, can use its libraries. The organization's editors
and owners can change them; for everyone else the table is read-only. Making a project public doesn't make the
organization's libraries public.

### Edit a table together

Saved changes to the project's or the organization's libraries reach everyone who has a project open that uses them
right away, without a reload. If someone else saved the same table
while you were editing it, your changes to it aren't saved. Choose **Discard Mine and Load** to drop your edits and
start from theirs, or **Overwrite with Mine** to replace theirs. The same question appears if your own table changed
elsewhere, such as in another tab.

People who can only view a project see its table but can't change it. They can still edit their own.

### Turn off KiCad's libraries

Under **All My Projects**, open **KiCad's libraries** to turn single libraries off. For symbols, turn off **Show in
chooser** to leave a library out of **Add Symbol** without turning it off. Turn off the **KiCad** row to turn all of
them off; the list of single libraries is then hidden too.

**Reset to Default** removes your own rows and turns all of KiCad's libraries back on. Your uploaded files are kept.

These are your own settings. They don't change what others see.

## Symbol editor

The symbol editor shows one library: its symbols on the left, the symbol you pick on the canvas, and its details on the
right. Type in **Filter symbols** to search names, descriptions, and keywords. If a symbol has several units or body
styles, choose which to show above the canvas. Scroll to zoom, drag with the right or middle mouse button to pan, and
press `Home` (or click the button at the top right) to fit the symbol.

The arrow keys move what you selected by one grid step, or by 10 if you hold `Shift`, and `Esc` right after puts it
back. While you draw, place, or move something, they move the pointer, and `Enter` clicks there. With nothing selected,
they pan. `Alt+4` switches between the last two grids you used.

You can edit a symbol's [pins](#edit-pins), [graphics, and text](#draw-and-edit-graphics), move and change its fields,
and work with whole symbols:

- **New Symbol…** makes an empty symbol with the name and reference designator you enter.
- **Symbol Properties…** has [everything about the symbol as a whole](#symbol-properties): fields, units, body styles,
  footprint filters, and more.
- **Symbol Checker** lists problems, such as two pins with the same number or a pin that's off the grid.
- **Derive Symbol…** makes a [derived symbol](#derived-symbols) from this one.
- **Duplicate** copies a symbol with everything in it, under the same name with a number added.
- **Copy** (`Ctrl+C` in the list) puts a symbol on the clipboard. **Paste Symbol** (`Ctrl+V` in the list) adds it to the
  library that's open. It works between projects and with desktop KiCad. A derived symbol's copy has its parent's pins
  and graphics, and isn't derived anymore.
- **Save a Copy…** puts a copy [in another library](#save-a-copy-in-another-library).
- **Export Image…** saves the symbol as an SVG or PNG file, or copies it as an image to paste into a document. For a symbol
  with several units or body styles, you get the one that's shown.
- **Rename…** changes a symbol's name in the library. Symbols derived from it stay linked to it. Symbols already placed
  on schematics keep the old name.
- **Delete…** removes a symbol and any symbols derived from it.

Everyone with the library open sees each change as it happens, and a colored mark in the list shows which symbol each
person is looking at. **Undo** (`Ctrl+Z`) undoes your own changes only. **History** lists the library's versions, and
**Restore…** brings one back for everyone.

There is no Save button: each change is saved as you make it. The library's file in the project is updated about 20
seconds after the last change, and always before anyone downloads the project or uses its Git repository. If someone
adds a new version of the library, or pushes one with Git, its changes appear in the editor.

Your own libraries work the same way in all your open tabs, and have **History** too. Changes show in **Add Symbol** a
few seconds later.

Symbols already on a schematic don't change when their library does. Update them
[from here](#update-a-board-or-schematic-from-the-library-editor), or with
[Update Symbols from Library](schematic-editor.md#update-symbols-from-library-and-change-symbols) in the schematic.

People who can only view a project can open its libraries, but can't change them.

### Edit pins

Click a pin to select it, or drag a box around several. `Shift` adds to the selection. The panel on the right shows the
selected pin's properties and what you can do with it. Most keys are KiCad's:

- `P`: **Draw Pins**. Fill in **New Pin**, click **Place Pin**, then click where the pin goes. Click again to add the
  next pin, or press `Esc` to stop.
- `Insert`: add another pin next to the last one, with the next number.
- `M`, or drag: move the selection. Hold `Shift` (not `Ctrl`, as in KiCad) to move off the grid.
- `R` and `Shift+R`: rotate. `X` and `Y`: mirror. They also work while you move or place a pin.
- `Alt+S`: swap the positions of the selected pins.
- `E`, or a double click: **Pin Properties**, with the pin's electrical type, graphic style, text sizes, and alternate
  functions.
- `Delete`: delete the selection.

The [shortcuts page](shortcuts.md#symbol-editor) has all of them.

The panel can also copy a pin's length or text size to all the symbol's pins (**Push Pin Length**, **Push Pin Name
Size**, and **Push Pin Number Size**), put pins back on the grid (**Align to Grid**), and turn several pins in the same
place into one with several numbers (**Convert Stacked Pins**) or back (**Explode Stacked Pin**).

A derived symbol has its parent's pins. Edit them in the parent.

**Sync Pins** appears for symbols with several interchangeable units. While it's on, an edit to a pin also changes the
matching pin in the other units: the one in the same place. A new pin is added to every unit, and in the other units its
number gets a suffix, such as `9-UB` in unit B, for you to replace. Turn **Sync Pins** off to change one unit alone.

### Draw and edit graphics

The toolbar above the canvas has KiCad's drawing tools: rectangles, circles, ellipses, arcs, elliptical arcs, Bézier
curves, lines, polygons, text, and text boxes. Bézier curves, ellipses, and elliptical arcs share a button. A hint card at
the bottom of the canvas says what the next click does. A tool stays on until you press `Esc`.

- To finish lines or a polygon, double-click, press `End`, or click **Finish**.
- `Backspace` (or **Delete Last Point**) removes the last point of an arc or a Bézier curve. `Esc` or `Ctrl+Z` cancels
  the shape you're drawing.
- Arcs have five modes, such as center, start, and end. Pick one with **Mode**, or press `Alt+/` for the next. Press `/`
  or click **Switch Direction** to draw the arc the other way round.
- Text and text boxes ask for their text. Set the size, style, and alignment in the panel afterward.

Select a shape to see its points, and drag one to reshape it. Right-click a line or a polygon's edge for **Create
Corner**, or a corner for **Remove Corner**. With an arc selected, the panel sets what dragging a point keeps: the arc's
center, its endpoints, or its radius.

Right-click for the other commands on the selection. **Copy**, **Cut**, **Paste**, and **Duplicate** work between symbols,
libraries, and desktop KiCad: what you paste follows the pointer until you click.

**Import Graphics…** (`Ctrl+Shift+F`) adds the shapes of a DXF or SVG drawing, or an image traced to filled shapes. They
follow the pointer until you click, or go to **X** and **Y** at once if you turn on **Place at**. [Importing
graphics](board-editor.md#importing-graphics) explains the dialog's options.

**Delete Items** (the eraser) deletes each item you click. What a click would delete lights up under the pointer. `Esc` or
**Done** ends the tool.

**Move Symbol Anchor** changes the symbol's origin, the point that places it on a schematic. You can move and rotate
fields, such as the reference designator and the value, like anything else, and change their text in the panel. In a
derived symbol, you can change only the fields.

**View** shows or hides the pins' electrical types, hidden pins, and hidden fields, and sets the grid. Whatever grid
you set, pins snap to the 50 mil grid, so that wires can connect to them. Hold `Shift` to ignore the grid.

### Pin table

**Pin Table…** lists the symbol's pins in rows. Double-click a cell (or press `Enter`) to edit it, and click a heading
to sort. With **Group by name** on, pins with the same name share a row, so one edit changes them all. Edit such a row's
**Number**, such as `2, 3, 7`, to add or remove pins. To put pins with different names in one row, check them and click
**Group Selected Pins**. You can also paste cells from a spreadsheet.

**Import and export** reads and writes the pins as CSV, in the format of desktop KiCad's pin table.

Nothing changes in the symbol until you click **OK**, and one undo takes it all back. If someone else edits the symbol
while your table is open, their changes stay, except in cells you changed too.

### Symbol Properties

- **General** has the symbol's name and keywords, how its pin numbers and names are drawn, whether it's a power symbol,
  and what to exclude it from: simulation, the bill of materials, the board, and position files.
- **Fields** lists the fields with their values. Add your own, such as a part number, and choose which ones show on the
  schematic. The magnifying glass in the **Footprint** field lists the footprints that
  fit the symbol.
- **Units** sets how many units the symbol has, their names, whether they're interchangeable, and its body styles. A new
  unit starts as a copy of unit A. A lower number deletes the last units and everything in them.
- **Footprints** has the footprint filters, which decide what footprints are offered for the symbol, and jumper groups:
  pins that are connected inside the part.
- **Pin Map** maps pins to pads, for a footprint whose pad numbers don't match the pin numbers.
- **Files** embeds files in the symbol, such as a datasheet, and the fonts it uses.

**OK** saves everything as one change, so one undo takes it all back. If someone else changes the symbol while your
dialog is open, their changes stay, except for values you changed too.

### Derived symbols

A derived symbol shares the pins, graphics, units, and attributes of another symbol, its parent. Its name, fields,
keywords, footprint filters, pin maps, and embedded files are its own. Use one for a part that differs from another only
in its value or footprint. When the parent changes, so do all symbols derived from it.

In **Symbol Properties…**, a field marked **From** with the parent's name follows the parent until you change it. To
give a derived symbol another parent, type part of the new parent's name in **Derived from**, under **General**.

- **Update Symbol Fields…** copies fields from the parent again. Choose the fields and what to copy: the text, the
  visibility, the size and style, and the position. It can also remove fields that the parent doesn't have.
- **Flatten Symbol** gives the symbol its own copy of the parent's pins and graphics. It isn't derived anymore, and
  later changes to the parent don't affect it.

## Footprint editor

The footprint editor shows one library: its footprints on the left, the footprint you pick on the canvas, and its
details on the right. Finding, zooming, the arrow keys, saving, **Undo**, and **History** work as in the
[symbol editor](#symbol-editor), and everyone with the library open sees each change as it happens. The lines
through the canvas cross at the footprint's anchor, the point that places it on a board.

With whole footprints, you can do this:

- **New Footprint…** makes an empty footprint with the name you enter.
- **Footprint Wizard…** makes one [from the sizes in a datasheet](#make-a-footprint-with-the-wizard).
- **Duplicate** copies a footprint with everything in it, under the same name with `_copy` added.
- **Copy** (`Ctrl+C` in the list) puts a footprint on the clipboard. **Paste Footprint** (`Ctrl+V`) adds it to the library that's
  open, with `_copy` added to its name if the library already has one with that name. It works between projects. In
  desktop KiCad you can paste it on a board, and a footprint you copy from a board there can be pasted here.
- **Save a Copy…** puts a copy [in another library](#save-a-copy-in-another-library).
- **Export Image…** saves the footprint as an SVG or PNG file, or copies it as an image to paste into a document. The SVG
  is at 1:1 scale.
- **Rename…** changes a footprint's name in the library. Footprints already placed on boards, and footprints assigned
  to symbols in schematics, keep the old name.
- **Delete…** removes a footprint. A library needs at least one, so you can't delete the last one.

Two footprints can't have names that differ only in upper and lower case, because Windows and macOS can't keep both
files.

Each footprint is a `.kicad_mod` file in the library's `.pretty` folder. Only the files of footprints you change are
written again.

Footprints already on a board don't change when their library does. Update them
[from here](#update-a-board-or-schematic-from-the-library-editor), or select one on the board and click
[**Update**](board-editor.md#updating-and-changing-footprints) in the **Inspector**.

### Make a footprint with the wizard

For a standard package, you don't need to place the pads yourself. Click **Footprint Wizard…** under the list, pick the
kind of package, and enter its sizes:

- Surface-mount: **Chip**, **SOIC, SOP, and TSSOP**, **QFP**, **QFN and DFN**, **BGA**, and **FPC connector**. Packages
  with leads or contacts on two or four sides can have an exposed pad with thermal vias.
- Through-hole: **DIP**, **Pin header**, and **Circle of pads**, which can also be surface-mount.
- Copper of the board itself: **Edge connector** and **Touch slider**.

The preview changes as you type, and a dimension line on it shows the size you're editing. You can enter a size in another
unit, such as `50mil`. The name follows the sizes until you type your own. **Add to Library** adds the footprint with its pads,
silkscreen, fabrication outline, and courtyard, and with a mark at pin 1 where the package needs one. It's an ordinary
footprint from then on, so you can edit everything in it.

Pad sizes aren't worked out from the body, so take them from the land pattern in the datasheet. The sizes that the
wizard starts with are only an example.

### Edit pads

The toolbar above the canvas adds pads: **Add Through-Hole Pad**, **Add SMD Pad**, **Add NPTH Pad** (a hole without
plating), and **Add Paste Aperture Pad** (an opening in the paste stencil, without copper). **Add Pad** repeats the last
pad you placed or copied to the defaults (see below). The new pad follows the pointer, with the next free number. Click
to place it, and click again for the next one. Press `Esc` when you're done.

Click a pad to select it, or drag a box around several. `Shift` adds to the selection. **Lasso Select** draws an outline
around them instead: clockwise to select what is inside, or counterclockwise to select everything it touches. Press
`Esc` to go back to boxes.

The panel on the right shows the properties of what's selected. With several pads selected, a change there goes to all of
them. Right-click for the commands. Most keys are KiCad's:

- `M`, or drag: move the selection. It snaps to the grid, and to pads and graphics. Hold `Shift` to snap only to the grid,
  or `Ctrl` to move off the grid. **Move** in the right-click menu also has **Move with Reference…** and **Move
  Individually** (see [Move](board-editor.md#move)).
- `R` and `Shift+R`: rotate. `F` (**Change Side / Flip**): flip to the other side. They also work while you move or
  place a pad.
- `E`, or a double click: [**Pad Properties**](board-editor.md#pad-properties), as on a board, but without a net.
- **Increase Number** and **Decrease Number**, in the right-click menu: change the numbers of the selected pads, or
  the last number in the selected texts, by one.
- `Ctrl+D` (**Duplicate**): copy the selection. The copies keep their numbers.
- `Ctrl+Shift+D` (**Duplicate and Increment**): the same, but the copies get the next free numbers.
- `Ctrl+G` and `Ctrl+Shift+G`: group the selection, or ungroup it. Double-click a group to work inside it, and press
  `Esc` to go back out.
- `Delete` or `Backspace`: delete the selection.

The [shortcuts page](shortcuts.md#footprint-editor) has all of them.

Drag a corner or an edge of a selected pad to resize it. [Graphics and text](#draw-in-a-footprint) can be selected, moved,
copied, and deleted the same way.

To give several pads the properties of another, such as its shape and size, select that pad and choose **Copy Pad
Properties to Default** in the panel. Then select the others and choose **Paste Default Pad Properties to Selected**.

**Push Pad Properties to Other Pads…** does it for all pads of the footprint at once. It skips pads that differ in
shape, size, layers, orientation, or type. To change those pads too, turn off the switch for what differs.

What you copy can go into another footprint, another library, or desktop KiCad. Pasted items follow the pointer until you
click. A whole footprint, copied from the list, is pasted into the library as a new one.

The button with the grid's size sets the grid, and `N` switches to the next one. **Custom…** there adds a
[size of your own](board-editor.md#grids).

**Delete Items** (the eraser) deletes each item you click. What a click would delete lights up under the pointer. `Esc` or
**Done** ends the tool.

**Measure Tool** (`Ctrl+Shift+M`) measures between two points: click both, or drag. Hold `Shift` to measure in 45° steps.
Press `Esc` to clear the ruler, and again to stop.

### Draw in a footprint

The toolbar also has the board's [drawing tools](board-editor.md#drawing-graphic-shapes-and-editing-handles): lines, arcs, circles, polygons, text,
tables, reference images, dimensions, [barcodes](board-editor.md#barcodes), and more. A hint card at the bottom of the
canvas says what the next click does. A tool stays on until you press `Esc`.

New graphics go on the active layer: click a layer's name under **Layers**, on the right, to make it the active one. The
eye next to a name shows or hides that layer, for you only. **Flip View** shows the footprint from the back, and
**Draw as outlines** draws pads, graphics, or text as outlines. **Pad numbers** shows or hides the numbers on the pads.
These change only your own view too.

- Select a shape to see its points, and drag one to reshape it.
- `E`, or a double click, opens the properties of text, a table, a dimension, a barcode, an image, or a rule area. Anything
  else has its properties in the panel. Fields, such as the reference designator, are text too.
- **Modify Shapes** in the toolbar has **Trim Shape** and **Extend Line or Arc**.
- **Place Point** adds a point that other items snap to.
- The right-click menu has the board's commands for shapes, such as **Mirror Horizontally**, **Modify Shapes**,
  **Create from Selection**, and **Copy as Text**. **Modify Shapes > Edit Corners** opens a table of a polygon's or a rule
  area's corners in the panel. See [Change what is selected](board-editor.md#change-what-is-selected). `Alt+S` swaps the
  positions of two pads.
- **Import Graphics…** places the shapes of a DXF or SVG drawing, or an image traced to filled shapes. See [Importing
  graphics](board-editor.md#importing-graphics).
- **Convert to Outlines…**, on a selected image, replaces it with a group of filled shapes. See [Reference
  images](board-editor.md#reference-images).
- **Draw Rule Areas** keeps things out of an area, such as copper under an antenna. The first click opens **Rule Area
  Properties**. Choose the layers and what to keep out, click **OK**, and then click the other corners. Click the first
  corner again, or double-click, to close the outline. As on a board, the hint card has the angles its sides can have:
  **45°**, **90°**, or **Any**.
- **Place the Footprint Anchor** moves the footprint's origin, the point that places it on a board, to where you click.

### Make a pad with its own shape

1. Select a pad and choose **Edit Pad as Graphic Shapes** in the panel, or press `Ctrl+E`. Everything else is dimmed, and
   the pad's copper layer becomes the active one.
2. Draw copper shapes that touch the pad. If the pad already has its own shape, you can move, reshape, or delete the
   shapes it's made of.
3. Click **Finish Pad Edit**, or press `Ctrl+E` again. The shapes that touch the pad become part of it.

If you pick another footprint before you finish, the edit is finished for you. If you close the page before you finish,
the shapes stay in the footprint as graphics. To merge them into the pad, select the pad and press `Ctrl+E` twice.

### Renumber pads

1. Click **Renumber Pads…**.
2. Enter a **Pad name prefix** if you want one (such as `A` for `A1`, `A2`, and so on), the **First pad number**, and the
   **Numbering step**. Click **Start**.
3. Click the pads in order, or drag over them. Click a numbered pad again to free its number for the next pad.
4. Press `Enter`, double-click, or click **Done** to apply the numbers. Starting another tool applies them too. `Esc` or
   **Cancel** leaves the pads as they were.

### Pad table

**Pad Table…** lists the footprint's pads in rows, with their type, shape, position, size, and hole. Double-click a cell
(or press `Enter`) to edit it, and click a heading to sort. **Add Pad** adds a row, and **Delete Pad** deletes the rows
you check. You can also paste cells from a spreadsheet. **Columns** shows or hides columns, such as the pad-to-die length.

**Import and export** reads and writes the pads as CSV, in the format of desktop KiCad's pad table. An import adds pads
to those in the table. To replace them, turn on **Replace all pads** first.

Nothing changes in the footprint until you click **OK**, and one undo takes it all back. If someone else edits the
footprint while your table is open, their changes stay, except in cells you changed too.

### Footprint Properties

Click **Footprint Properties…** for everything about the footprint as a whole:

- **General** has the name, description, keywords, component type, and component height. It also has **Do not populate**,
  and what to exclude the footprint from: the schematic, position files, the bill of materials, and simulation.
- **Fields** lists the fields with their values. Add your own, and choose which ones show. **Details** has a field's
  layer, text size, and position.
- **Clearances** has the pad clearance, solder mask, and solder paste values, and how pads connect to zones. They
  apply to pads that have no values of their own. Leave a field empty to use the net class or board setting. The page
  also has the exceptions for bridged solder mask apertures and a missing courtyard.
- **Pads** has net ties, which are pads that the footprint's own copper connects, and jumper groups, which are pads
  connected inside the part. Enter the pad numbers with commas, such as `1, 2`.
- **Layers** sets a custom stackup (for a footprint that needs certain copper or user layers) and private layers.
  What's on a private layer shows only in the footprint editor, not on boards.
- **3D Models** lists the models with their offset, scale, rotation, and opacity, and shows the footprint with them in
  3D. **Add from Library…** searches KiCad's 3D model library and the project's own model files, and **Embed Model
  File…** keeps a file of yours inside the footprint. If you don't have a model, **Extrude a body from the footprint**
  makes a simple one from its outline. A [part on a board](board-editor.md#a-parts-3d-models) has the same controls.
- **Files** embeds files in the footprint (such as a datasheet) and the fonts it uses.

**OK** saves everything as one change, so one undo takes it all back. If someone else changes the footprint while your
dialog is open, their changes stay, except for values you changed too.

### Check a footprint and clean up its graphics

**Footprint Checker** lists what's wrong with the footprint, such as pads that touch or a component type that doesn't
match its pads. Click an issue to see it on the canvas. While the list is open, it follows your changes and everyone
else's.

**Cleanup Graphics…** can do three things, and lists each change before you click **Update Footprint**:

- **Merge lines into rectangles** turns four lines that form a rectangle into one.
- **Delete redundant graphics** deletes duplicate shapes and shapes with no size.
- **Merge overlapping graphics into pads** makes copper shapes part of the pad they touch.

## Edit every part's fields in a table

To see and edit the fields of all the parts in a library at once, click **Symbol Fields Table** or **Footprint Fields
Table** under the list of parts. Each part has a row. Click a row to show its part on the canvas. The table works like the
schematic's [Symbol Fields Table](schematic-editor.md#symbol-fields-table-and-bom-export), with the same filtering,
grouping, and presets. Here's what is different in a library:

- **Scope** can be **Related Symbols Only** in a symbol library: the symbol on the canvas, the symbol at the root
  of its family, and every symbol derived from that one.
- A value in gray italics comes from the symbol's parent. Type over it to give the derived symbol its own, or empty the
  cell to use the parent's again. Attributes, such as **Exclude From BOM**, can only be changed on the root
  symbol.
- **Add Field…** adds the field to every part in the library. The new field doesn't show on the drawing. To show it for a
  part, open the part's properties.
- **Export** downloads the table as a file, such as a CSV, including the parts that are excluded from the BOM.
- Presets you save are yours, and you have them in every symbol library, or in every footprint library.

Your changes wait in the table until you click **Apply**, which makes them one undoable edit for everyone. If someone
else edits the library while your changes wait, the table shows their updates and keeps yours.

You can open the table in a library you can't change, such as one of KiCad's, to look through it and export it.

## Find the symbols that can use a footprint

**Find Symbols…**, beside a footprint in the footprint editor and the footprint browser, lists the symbols that can use
it, from all the libraries enabled here. A symbol is listed if:

- one of its footprint filters matches the footprint,
- its Footprint field names the footprint, or
- one of its pin maps is for the footprint.

Turn each of these on or off above the list. Filters are often broad, so the symbols with as many pins as the footprint
has numbered pads come first. A switch such as **8 pins only** leaves out the rest.

Pick a symbol to see it. **Open in Symbol Editor** opens it in a new tab, and **Copy Name** copies its full name
(`Library:Symbol`). Desktop KiCad calls this Footprint Users.

## Share a project that uses your own or an organization's libraries

A symbol or footprint placed from your own library, or an organization's, is stored in the schematic or board, so others see it, edit it, and
check it as usual. They can't place another one or update it from its library if they don't have the library.
**Update Symbols from Library** then reports that the library isn't found, and so does **Update PCB from Schematic** for
a footprint that isn't on the board yet.

To fix that, add the library under **This Project** with the same nickname, or under the organization's name if
everyone who needs it is in the organization.

## Design blocks

A design block is a piece of a design to use again: part of a schematic, its board layout, or both. Blocks are kept in
design block libraries, in the project (**This Project**), with its organization, or with your account (**All My
Projects**), like symbols and footprints. KiCad comes with none.

### Save a design block

1. Select the items on a sheet or a board, right-click, and choose **Save as Design Block…**. On a sheet, the button is
   also in the **Selection** group of the right dock. To save a whole sheet or board, open
   [**Place Design Block**](#place-a-design-block) with nothing selected and click **Save as Design Block…** there.
2. Give it a name and choose a library, or **New library…**. The description and keywords help to find it later. **Sheet
   fields** are the fields a sheet gets when you place the block as one.
3. Click **Save**.

A block can't have sheets in it, so a sheet that contains other sheets can't be saved as one.

To give a block both a schematic and a layout, save one, then save the other in the same library under the same name, with
**Add to Block**.
Saving the same half again replaces it (**Replace**); blocks you already placed don't change.

### Update a design block

A group placed from a block, or saved as one, stays linked to it. To save your changes to the group back to its block,
right-click the group and choose **Update “Name”…**. On a board, it is under **Design Block**. Check the details and
click **Replace**.

To update a block from any selection, a whole sheet, or a whole board, pick it in
[**Place Design Block**](#place-a-design-block) and click **Replace Schematic…** or **Replace Layout…**. If the block
doesn't have that half yet, the button is **Add Schematic…** or **Add Layout…**.

### Place a design block

1. On a schematic, click **Place Design Block** in the toolbar. On a board, choose **Design Block…** in the **Draw**
   menu.
2. Search, and pick a block to see it. A schematic places a block's schematic, and a board its layout.
3. Under **Place as**, choose **Group** to keep its items together, or **Separate Items**. On a schematic, **Sheet**
   places it as a hierarchical sheet of its own.
4. Click **Place**, then click where it goes. Press `R` to rotate it first, or `Esc` to cancel. Turn on **Place more than
   one** to keep placing copies until you press `Esc`.

On a schematic, symbols get new reference designators unless **Keep reference designators** is on.

To place the block of a linked group again, right-click the group and choose **Place Another “Name”** (on a board, under
**Design Block**).

### Use a block's layout for parts already on the board

To arrange a linked group as in its block again, right-click it on the board and choose **Design Block** > **Apply
Layout**. The group's first footprint stays where it is, the others are arranged around it, and the block's tracks and
graphics replace the group's. The parts and connections must match the block's, and nothing in the group can be locked.

To give new parts their block's layout as they arrive from the schematic, turn on **Group footprints based on symbol
group** and **Apply design block layouts to new groups** in
[Update PCB from Schematic](sync.md#update-pcb-from-schematic).

### Change or delete a design block

In **Place Design Block**, pick a block and click **Edit Details…** to change its name, description, keywords, or sheet
fields.
**Delete…** removes it from its library; what was placed from it stays.

To add a library from desktop KiCad (a `.kicad_blocks` folder), use **Manage Design Block Libraries…** in the `⋯`
(**More actions**) menu.

## Paths that work here

A path can name a library in the project (`${KIPRJMOD}/…`), in the organization's libraries
(`${SHAREDCOPPER_ORG_LIBS}/…`), in your own (`${SHAREDCOPPER_USER_LIBS}/…`), or in KiCad's official ones (`${KICAD10_SYMBOL_DIR}/…`, `${KICAD10_FOOTPRINT_DIR}/…`, and the equivalent variables from
earlier KiCad versions). Other paths, such as a folder on your computer or a web address, can't be opened here. Their
rows stay in the table for desktop KiCad. To use such a library in SharedCopper, add its files under **This Project**,
the organization's name, or **All My Projects**. If the old row is in the project's table, remove it first: it would still hide yours, and a table
can't have the same nickname twice.

Libraries must be in KiCad's own format. Open a library in another format in desktop KiCad and save it as a KiCad
library first.