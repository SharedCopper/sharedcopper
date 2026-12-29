# Gerber viewer

The Gerber viewer shows the files a board is made from: Gerber files (RS-274X and X2), Excellon drill files, and the job file (`.gbrjob`) that goes with them. It runs KiCad's own viewer in your browser, so you see what KiCad would show. Use it to check your files before you order boards, or to look into files from any other design tool.

Open it at `/gerbers`, or with **Gerber viewer** at the top of the home page and the guide (at the bottom on a phone). You don't need an account. The files you open stay on your computer: they're read in your browser and never uploaded.

## Open files

Drop files anywhere on the page, or click **Open Files…**. You can drop single files, a folder, or a `.zip` file as you'd send it to a manufacturer. More files join the ones already open, and a file with the same name takes the place of the one before.

After your design tool writes the files again, choose **Reload Files** from the `⋯` menu (`Ctrl+Shift+R`). This needs a browser that lets a page read a file again, such as Chrome or Edge. In others, drop the files again.

To check a SharedCopper board, open **Fabrication Outputs…** in the board editor, and click **Open in Gerber Viewer** under **Gerbers** or **Drill Files**. The viewer opens in a new tab with the files as they'd be made now. After you change the board, choose **Update From the Board** from the `⋯` menu.

## Layers

The panel on the right lists the layers, the one drawn on top first. Each is named by what it is on the board when the file or its name says so, with the file's name below.

- Click the eye to show or hide a layer. `Alt+Click` shows only that one. **All**, **Front**, **Back**, and **None** choose several at once.
- Click a layer's name to make it the active layer: it's drawn on top, the others are dimmed, and the panel on the left shows the details of its file. Click it again to go back.
- Click the color to change it.
- Drag a layer by its name to move it up or down. **Sort Layers as on the Board** in the `⋯` menu restores the order.
- Right-click a layer, or click its `⋯`, for its other actions: **Position…**, **Save as Image…**, **Compare With…**, and **Close File**.

A warning sign on a layer means that its file has problems. Click the layer's name to read them.

**Position…** moves or rotates a layer on the screen, for a file that was made with another origin. It doesn't change the file.

## Look at what's in the files

Click anything on the canvas. The panel on the left shows its layer, net, part, pin, size, and position, and lists everything else at that point, on every layer that's shown. Click one of those to see its details instead.

Click a net, a part, a use, or an aperture to highlight everything that has it. **In These Files** lists all of them: choose **Nets**, **Parts**, **Uses**, or **Apertures**, and type to find one. `Ctrl+F` starts a search for a net. Press `Esc` to end the highlight.

Nets, parts, and uses come from Gerber X2 attributes. Files without them, which includes most drill files, show only shapes and sizes.

**Look from the back** (`F`) mirrors the board, as you'd see it when you turn it over.

## Display options

- **Other layers** says how layers other than the active one are drawn: as usual, dimmed, or not at all.
- **Fill pads**, **Fill lines**, and **Fill areas**: turn one off to see only the outlines.
- **Show cleared areas** shows the shapes that remove copper or ink from what's below them.
- **Show D-codes** writes each pad's aperture number on it.
- **Cancel out overlaps (XOR)** hides what two layers have in common, so only their differences are left.
- **Background** and **Units** apply to the whole page. Your browser remembers these options.

## Measure

Click **Measure** (`Ctrl+Shift+M`), then click two points or drag between them. The ends snap to the centers of pads and holes, the ends of lines, and corners. Hold `Ctrl` to measure from anywhere, and `Shift` to measure at 0°, 45°, or 90°. The panel on the left shows the distance, its X and Y parts, and the angle. `Ctrl+C` copies them.

## Compare two layers

To see what changed between two versions of a board, open both sets of files, and choose **Compare Two Layers…** from the `⋯` menu. What only the second layer has is green, what only the first has is red, and what they share is gray. The bar at the top says how much area was added and removed.

If the two sets were made with different origins, turn on **Line up the layers first**.

## Drill file format

Some drill files leave out the unit, the decimal point, or which zeros they skip. If the holes have the wrong size or are in the wrong place, right-click the layer, choose **Drill File Format…**, and enter what your design tool uses. The action is there only for files that leave something out.

## Save a layer as an image

Right-click a layer and choose **Save as Image…** for a PNG file of it, black on white, white on black, or in the layer's color on a transparent background. The dialog says how many pixels the image will have at the resolution you choose.

## Make a board from Gerber files

**Make a Board From These…** in the `⋯` menu saves the open layers as a KiCad board file (`.kicad_pcb`), for boards whose design files are lost. Choose the board layer for each file, or leave it out. You can upload the new file to SharedCopper or open it in KiCad.

The board has tracks, vias, and shapes. It has no schematic, parts, or nets.
