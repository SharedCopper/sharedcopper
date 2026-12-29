# Gerber viewer

The Gerber viewer shows the files a board is made from: Gerber files (RS-274X and X2), Excellon drill files, and the job file (`.gbrjob`) that goes with them. It runs KiCad's own viewer in your browser, so you see what KiCad would show. Use it to check your files before you order boards, or to look into files from any other design tool.

Open it at `/gerbers`, or with **Gerber viewer** at the top of the home page and the guide (at the bottom on a phone). You don't need an account. The files you open stay on your computer: they're read in your browser and never uploaded.

## Open files

Drop files anywhere on the page, or click **Open Files…**. You can drop single files, a folder, or a `.zip` file as you'd send it to a manufacturer. Opening more files adds them to the view. A file with the same name replaces the existing one.

After your design tool writes the files again, choose **Reload Files** from the `⋯` menu (`Ctrl+Shift+R`). This needs a browser that lets a page read a file again, such as Chrome or Edge. In others, drop the files again.

To check a SharedCopper board, choose **Fabrication Outputs…** from the board editor's `⋯` menu, and click **Open in Gerber Viewer** under **Gerbers** or **Drill Files**. The viewer opens in a new tab with the files as they'd be made now. After you change the board, choose **Reload From Board** from the viewer's `⋯` menu.

## Navigate and view

- **Pan**: drag the canvas, or hold `Shift` and scroll to pan horizontally.
- **Zoom**: scroll, or pinch on a touchscreen. `Home` fits all the layers in view.
- **Look from the back** (`F`): mirrors the board, as you'd see it when you turn it over.

On a phone, **Layers**, **Inspect**, and **Display** under the canvas switch between the panels. **Inspect** is the left panel on a larger screen.

## Layers

The right panel lists the layers, with the one drawn on top first. Each is named by what it is on the board when the file or its name says so, with the file's name below.

- Click the eye to show or hide a layer. `Alt+Click` shows only that one. **All**, **Front**, **Back**, and **None** choose several at once.
- Click a layer's name to make it the active layer. It's drawn on top, the others are dimmed, and the left panel shows the details of its file. Click it again to go back.
- Click the color to change it.
- Drag a layer by its name to move it up or down. **Sort Layers by Board Order** in the `⋯` menu restores the order.
- Right-click a layer, or click its `⋯`, for its other actions: **Position…**, **Save as Image…**, **Compare With…**, and **Close File**.

A warning sign on a layer means that its file has problems. Make the layer active to read them.

**Position…** moves or rotates a layer on the screen, for a file that was made with another origin. It doesn't change the file.

## Look at what's in the files

Click anything on the canvas. The left panel shows its layer, net, part, pin, size, and position, and lists everything else at that point, on every layer that's shown. Click one of those to see its details instead.

Click a net, a part, a use, or an aperture to highlight everything that has it. **In These Files** lists all of them: choose **Nets**, **Parts**, **Uses**, or **Apertures**, and type to find one. `Ctrl+F` starts a search for a net. Press `Esc` to end the highlight, or click **Clear** above the canvas.

Nets, parts, and uses come from Gerber X2 attributes. Files without them, which includes most drill files, show only shapes and sizes.

## Measure

Click **Measure** (`Ctrl+Shift+M`), then click two points or drag between them. The ends snap to the centers of pads and holes, the ends of lines, and corners. Hold `Ctrl` to measure from anywhere, and `Shift` to measure at 0°, 45°, or 90°. The left panel shows the distance, its X and Y parts, and the angle. `Ctrl+C` copies them.

## Display options

- **Inactive layers** sets how the layers other than the active one are drawn: **Normal**, **Dim**, or **Hide**.
- **Fill pads**, **Fill lines**, and **Fill areas**: turn one off to see only the outlines.
- **Show cleared areas** shows the shapes that remove copper or ink from what's below them.
- **Show D-codes** writes each pad's aperture number on it.
- **Cancel out overlaps (XOR)** hides what two layers have in common, so only their differences are left.
- **Background** and **Units** apply to the whole page.

Your browser remembers these options.

## Compare two layers

To see what changed between two versions of a board, open both sets of files, choose **Compare Two Layers…** from the `⋯` menu, and pick the **Before** and **After** layers. What was added is green, what was removed is red, and what didn't change is gray. The bar at the top says how much area was added and removed.

If the two sets were made with different origins, turn on **Line up the layers first**.

## Save a layer as an image

Right-click a layer and choose **Save as Image…** for a PNG file of it, black on white, white on black, or in the layer's color on a transparent background. The dialog says how many pixels the image will have at the resolution you choose.

## Make a board from Gerber files

**Make a Board…** in the `⋯` menu saves the open layers as a KiCad board file (`.kicad_pcb`), for boards whose design files are lost. Choose the board layer for each file, or leave it out. You can upload the new file to SharedCopper or open it in KiCad.

The board has tracks, vias, and shapes. It has no footprints, nets, or schematic.

## Drill file format

Some drill files leave out the unit, the decimal point, or which zeros they skip. If the holes have the wrong size or are in the wrong place, right-click the layer, choose **Drill File Format…**, and enter what your design tool uses. The action is there only for files that leave something out.
