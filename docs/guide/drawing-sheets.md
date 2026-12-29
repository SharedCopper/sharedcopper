# Drawing sheet editor

A drawing sheet is the border and title block around a board or schematic, stored as a `.kicad_wks` file. In the drawing
sheet editor you change one of your project's, together with everyone else who has it open. It runs the code of KiCad's
own Drawing Sheet Editor, so desktop KiCad shows the file the same way.

Your edits are saved as you make them. Boards and schematics that use the drawing sheet show the changes about 20 seconds
after your last edit.

## Open a drawing sheet

1. Open the project's board or schematic, and then [Page Settings](board-editor.md#page-settings).
2. Next to the **Drawing sheet** menu, click:
   - **Edit** if the project's own `.kicad_wks` file is chosen. The editor opens in a new tab.
   - **Edit a Copy…** if anything else is chosen, such as KiCad's default. Name the new file and click **Create**: the
     project gets its own copy, and **Edit** opens it. Click **OK** in Page Settings to use the copy.

To start with an empty page, choose **None** before you click **Edit a Copy…**. A board without a project has no place for
the file, so its drawing sheet can only be chosen, not edited.

## Add and arrange items

The toolbar on the left of the canvas has:

- **Draw Lines** and **Draw Rectangles**: click twice, or drag.
- **Add Text**: click where it goes, then type in **Text** on the right.
- **Add an Image…**: a PNG, JPEG, BMP, or GIF, such as a logo. You can also drop it on the page or paste it.
- **Import Graphics…** (`Ctrl+Shift+F`): the shapes of a DXF or SVG file, or of an image traced in black and white.
- **Add Another Drawing Sheet's Items…**: everything in another `.kicad_wks` file, in the same places.

Drag an item to move it, or press `M`, and click where it goes. Drag the ends of a line, the corners of a rectangle, or the
corners of an image to change its size. Items keep to the grid. Hold `Shift` to place them freely, and choose another size
under **Grid**.

Drag over an empty part of the page to select several items. The list on the left has every item, including those that
aren't on the page shown. When items overlap, hold `Alt` and click again to select the next one below.

`Ctrl+C` and `Ctrl+V` also copy items to and from another drawing sheet, in SharedCopper or desktop KiCad.

## Properties

The panel on the right has the properties of what is selected. The page follows as you type. Press `Enter` or leave the
field to save, or `Esc` to go back. With several items selected, **Mixed** marks what differs, and a new value goes to all
of them.

- **Measured from**: which corner of the page's margins a position counts from. An item keeps its distance from that corner
  when the paper is larger or smaller. A border that starts at the top left and ends at the bottom right fits every
  paper. New items use the nearest corner.
- **Show on**: all pages, only the first, or all but the first.
- **Repeat**: draws the item several times, each a step further, until the margin. The letters and numbers along a border
  are one text each: **Add to number** is what each repeat adds.
- **Shrink to fit** (texts): a text that is wider or taller than this is drawn smaller.
- **Insert variable** (texts): puts in something that differs from page to page, such as `${TITLE}`, `${REVISION}`, or
  `${#}`, the page number. The project's own text variables work too.
- **Comment**: a note for whoever edits the drawing sheet. It isn't drawn.

With nothing selected, the panel has the margins, and the line width and text size that items set to 0 use.

## Try it on another page

These change only what you see, not the drawing sheet:

- **First page** or **Other pages** shows what each of them has.
- **Values** or **Variables** shows texts as they're printed, or as they're written, such as `${TITLE}`.
- The button with the paper's name, such as **A4 landscape…**, opens **Preview Page**, where you can try another paper or
  title block. If you come from Page Settings, it starts with that page.

## History

**History** on the right lists the versions of the drawing sheet. You can look at an older one and restore it. Restoring is
an edit like any other, so you can undo it. See [History](history.md).

Press `?` for the [keyboard shortcuts](shortcuts.md#drawing-sheet-editor).
