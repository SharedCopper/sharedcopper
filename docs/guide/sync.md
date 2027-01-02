# Schematic and board sync

This page covers working with a project's schematic and PCB together: cross-probing, **Update PCB from Schematic**,
**Update Schematic from PCB**, pin swaps while routing, **Assign Footprints**, and placement links across both editors.

## Cross-probing

When a project has both a schematic and a board, open **Split** view (available on screens wider than 900 px) or
switch between **Board** and **Schematic** in the toolbar:

- **Schematic to board**: clicking a non-power symbol on the schematic selects its matching footprint on the board and
  centers and zooms the board view onto it (when the board is visible). You can also click **Show on Board** in the
  schematic item card under **Sheets**.
- **Board to schematic**: selecting a footprint (or one of its pads or fields) on the board switches the schematic to
  a sheet containing that symbol (the current sheet if it has one of its units), selects its units there, and centers
  and zooms onto them (when the schematic is visible).
- **Net highlighting**: clicking a wire, pin, or label on the schematic highlights its net on both the schematic and
  the board; highlighting a net on the board (with `` ` `` or right-click **Highlight Net “…”**) highlights that net on
  the schematic as well.

## Update PCB from Schematic

Forward annotation runs KiCad's own update code (`F8` when the schematic canvas is active, or click **Update PCB from
Schematic** in the schematic edit toolbar):

1. Open the **Update PCB from Schematic** panel in the right dock.
2. Configure KiCad's update options as needed:
   - **Re-link footprints to schematic symbols based on their reference designators**
   - **Group footprints based on symbol group**
   - **Apply design block layouts to new groups**: arranges and routes a group placed from a
     [design block](libraries.md#design-blocks) as in the block (needs the option above)
   - **Replace footprints with those specified by symbols** (on by default)
   - **Delete footprints with no symbols**
   - **Override locks**
   - **Update footprint fields from symbols** (on by default)
   - **Remove footprint fields not found in symbols**
3. Review the dry-run preview in the report below the options. Use the **Errors**, **Warnings**, **Actions**, and
   **Infos** chips to filter report lines. If the schematic isn't fully annotated, the panel says so and offers an
   **Annotate…** button.
4. Click **Update PCB**.

SharedCopper waits briefly for your pending schematic edits to reach the server (if they haven't after a few seconds,
it asks you to try again), loads any newly referenced footprints from the project's
[libraries](libraries.md), yours, or KiCad's, and applies all board changes as a single undoable edit for every
collaborator. Newly added footprints are packed together starting at the board's coordinate
origin (the top-left corner of the drawing sheet) and selected so you can move them into place. Board history lists
each update as **Update PCB from Schematic** and stores the schematic revision it came from.

## Update Schematic from PCB

Back annotation brings board edits (such as changed reference designators, values, footprints, net names, attributes,
or fields) back into the schematic:

1. Click **Update Schematic from PCB** in the schematic edit toolbar.
2. Choose **Re-link footprints to schematic symbols based on their reference designators** if needed (enabling this
   disables **Reference designators**).
3. Choose which categories to update under **Update**: **Reference designators**, **Footprint assignments**,
   **Values**, **Net names**, **Prefer symbol unit swaps over label swaps**, **Prefer symbol pin swaps over label
   swaps**, **Attributes**, and **Other fields**.
4. Inspect the **Changes to Be Applied** preview report, filtering by severity chips as needed.
5. Click **Update Schematic**.

The schematic updates as one undoable edit for everyone. If re-linking was enabled, the board's footprint links are
also updated in a single edit.

## Swap pins while routing

Often it doesn't matter which pin of a symbol a signal uses: the pins of a connector, the inputs of a gate, or the I/O
pins of an FPGA. Mark them on the schematic, and **SharedCopper Router** may swap those pins' nets where that makes the
board easier to route, updating the schematic to match.

1. Select the symbol on the schematic and add a field named `Swap` in its properties:
   - `2 3 4 5; 33 34 35`: pin numbers separated by spaces. Pins swap nets only within their own group, and a semicolon
     starts another group. A group needs at least two pins, all in the same unit.
   - `units`: the symbol's identical units (such as the four gates of a 74LS125) may trade places as a whole.
2. If the board and the schematic differ, run **Update PCB from Schematic** or **Update Schematic from PCB**.
3. Run [**Autoroute**](board-editor.md#autoroute) with **SharedCopper Router** selected, in a project with both a
   schematic and a board.

A microcontroller with a plan in the [**Pin Planner**](schematic-editor.md#let-the-router-choose-pins) doesn't need the
field. Turn on **May Move** for its signals there, and the router moves them only to pins that can do the same job.

The field and **May Move** are your permission: what they mark is moved without asking, and nothing else ever is. When
the run ends, the **Inspector** lists what moved: `U1 A3→B4` means the net from pin A3 is now on pin B4, and `U1 A3↔B4`
that the two traded. On the board, the pads take the swapped nets. On the schematic, the pins trade places on the
symbol, or the units trade letters (`U1A` and `U1B`), and wires and labels stay as they are.

When the router swaps pins of a microcontroller, its firmware has to change too. If the chip has a plan in the **Pin
Planner**, the plan follows the swap: each signal gets the function of its new pin. Open the chip in the **Pin Planner**
and look under **Firmware** to see what moved since the newest named version (see [Pin map for the
firmware](schematic-editor.md#pin-map-for-the-firmware)). If the plan doesn't fit before the run, the router leaves the
chip's pins alone, and the **Inspector** says why. If it no longer fits after the run (someone changed it meanwhile, for
example), the **Inspector** says so: undo the run, or fix the plan in the **Pin Planner**.

The new routes, pad nets, and schematic swaps are one undoable edit: undo on either side, and both revert together. If
you edited the other side since, undo those edits first.

- An invalid `Swap` field (a missing pin or one listed twice, for example) stops the run before routing starts, and the
  message names the problem.
- If the schematic can't take the swaps (someone deleted the symbol during the run, for example), the run fails and
  neither side changes.
- Symbols on a sheet that is used more than once or shared with another project, and symbols whose nets differ between
  board and schematic, aren't swapped. The **Inspector** says why.
- Pads with existing tracks keep their nets.
- **Freerouting** can't swap pins. With it, `Swap` and **May Move** have no effect on routing.

`Swap` is an ordinary symbol field, so the files open in KiCad as before, and KiCad keeps it.

## Assign Footprints

Click **Assign Footprints** in the schematic edit toolbar to open KiCad's CvPcb workflow inside the right dock:

1. Select a symbol in the **Symbols** list (shows reference, value, and current footprint; symbols without a footprint
   are tagged **No footprint**, footprints not found in any library are tagged **Not in any library**, and staged
   assignments are tagged **Not applied**).
2. Filter the **Footprints** list (which includes the project's own [libraries](libraries.md), yours, and KiCad's
   official footprint libraries) using any combination of:
   - **Use symbol footprint filters**
   - **Filter by pin count**
   - **Filter by library** (pick a library under **Libraries**; project libraries are tagged `Project`, your own `Yours`)
   - **Filter footprints** search box
3. Click a footprint in **Footprints** to preview it in the footprint viewer below the list (click **Show More** if
   more than 300 footprints match).
4. Click **Assign Footprint** (or double-click a footprint, or press `Enter`) to stage the assignment, or **Delete
   Footprint Assignment** to clear it.
5. Repeat for as many symbols as needed, then click **Apply** to write all staged assignments to the schematic as one
   undoable edit for everyone (or **Discard Changes** to drop them).

**Import File…** stages footprint assignments from a file for you to check in the **Symbols** list before you click **Apply**:

- A footprint association file (`.cmp`), such as one exported with [Footprint
  Associations](board-editor.md#fabrication-outputs) or from desktop KiCad. Symbols are matched by reference.
- An equivalence file (`.equ`), which lists a footprint for each value, one per line:
  `'100nF' 'Capacitor_SMD:C_0603_1608Metric'`. Only symbols without a footprint get one. If a value is listed more than
  once, the symbol's own footprint filters decide.

After applying footprint assignments, run **Update PCB from Schematic** (`F8`) to push the footprints onto the board.

## Placement links across schematic and board

Placement links show which pin a part should sit next to, as a dashed line on both the schematic and the board: amber
from a bypass capacitor to the part it decouples, blue for anything else. Each comes from the part's `Decouples` or
`Near` field (for example, `U1` or `U1:7`): the symbol's, or else its footprint's.

1. On the schematic, click **Placement Links** in the edit toolbar to open the **Placement Links** panel.
2. Toggle **Show on schematic** to show or hide the dashed lines. A link between two sheets is listed in the panel but
   not drawn. Click a row to go to the part.
3. To add a link, click **Link Part**, click the part, and then click the pin it belongs next to (or the other part,
   for its nearest pin). Press `Esc` or click **Cancel** to stop. A capacitor gets the `Decouples` field, unless you
   link it to a crystal. Everything else gets `Near`.
4. Click **Remove** to clear a link kept on the symbol. A link kept only on the footprint is edited on the board, or
   brought over with **Update Schematic from PCB** and **Other fields** on.

Adding or removing a link is one undoable edit. Run **Update PCB from Schematic** (`F8`) with **Update footprint
fields from symbols** on to copy the fields to the board. If a `Decouples` field names only a part (such as `U1`), the
board pairs small capacitors (below 1 µF) one-to-one with supply pins by shortest total distance, and points larger ones
to the nearest supply pin.

On the board, **Arrange ▸ Placement Links…** suggests links for you (see [Board
editor](board-editor.md#placement-links)).
