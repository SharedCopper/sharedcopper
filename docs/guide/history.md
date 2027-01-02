# History

This page explains how to inspect earlier versions of a schematic or a board in the **History** panel, name versions,
download the fabrication files of a named version, see what happened to a single item, compare versions and files visually,
restore all or part of a version, revert or replay edits, and review the automatic DRC or ERC check that runs after history
operations.

## Opening the History panel

Open the **History** section in the editor's right dock (it starts collapsed to leave room for the lists above it). The
schematic and the board each have their own history: the section shows whichever canvas is on screen. In **Split**,
choose with **Board** / **Schematic** at the top of the section.

The list shows every version, newest first, with:

- The author's name and color swatch, timestamp (local time; click the timestamp in the preview bar to toggle UTC),
  summary of what changed, and version number (`Version N · live` for the newest).
- Consecutive edits by the same person within five minutes are grouped into one row; click **Show all N versions** to
  expand them (or **Hide earlier versions** to collapse them). Named versions, upload version 0, and history operations always appear on
  their own rows.
- Click **Show older versions** at the bottom of the list to load older pages (50 versions per page).

The server keeps permanent gzipped checkpoints automatically (every 200 edits by default, or sooner once replaying
edits takes about a second), so rebuilding an older version stays fast even in large designs.

## Viewing a version read-only

Click any version row (or open its `⋯` menu and click **View this version**) to view the board or the schematic exactly
as it was at that version:

- The canvas switches to that version in read-only mode, with a banner at the top reading `Viewing version N
  (read-only, only you see this)`.
- Only you see the historical version. Collaborators continue editing the live design uninterrupted, and your browser
  keeps receiving live updates in the background.
- You can pan, zoom, toggle layers, and go from sheet to sheet while inspecting the version. A schematic shows the sheets
  that it had then. Press `Esc` or click **Back to live** in the banner to return to live editing.

To continue from an earlier version without changing the live design, choose **Make a copy from this version** from its
`⋯` menu. The copy is a new project with the schematic and the board as they were then (see [Making a
copy](projects.md#making-a-copy)).

## Seeing what happened to one item

Right-click an item on the board or the schematic, such as a footprint, a symbol, or a track, and choose **Show History**.
The list then shows only the versions that changed it, each with what changed: `Moved`, `Value: 10k → 22k`, or `Deleted`.
Select several items first to see the versions that changed any of them.

Open a version from this list and click **Restore R5…** (the item's name, or **Restore N items…**) in the preview banner to
preview and restore only that selection. Click **Show full history** to go back to the full list.

## Naming versions

Named versions stand out in the **History** list, appear as Git tags on the project's Git remote (see [Git and
mirrors](git.md#commits-and-tags)), and trigger a mirror sync shortly after naming.

1. Click a version in **History** to open it in the preview banner.
2. Click **Add name** (or **Rename** on a version that already has a name).
3. Enter a name (for example, `Rev A` or `Sent to fab`) and press `Enter` or click **Save**.
4. To clear a name later, click **Remove name**.

Naming or removing a name requires editor or owner access in the organization.

### Fabrication files of a named version

Naming a version of a board also saves its fabrication files, so anyone who can view the board can download or inspect them
at any time, even after the board changes. Open the named version's `⋯` menu:

- **Download fabrication files** downloads a ZIP file with two folders. `gerbers` has the Gerbers, with the board's own plot
  settings and out-of-date zones refilled, and the Excellon drill files in mm. `assembly` has the component placement as CSV,
  in mm, for both sides and without DNP parts, and the BOM as CSV, grouped by value, footprint, and DNP.
- **Open in Gerber viewer** opens the `gerbers` folder in the [Gerber viewer](gerber-viewer.md).
- **Download pin map** (for a board in a project) downloads a C header for the firmware, with the pins of each
  microcontroller the **Pin Planner** knows, as they were when you named the version (see [Pin map for the
  firmware](schematic-editor.md#pin-map-for-the-firmware)).

Removing the name deletes these files, and links to the version's pin map stop working. To export the live board with your
own options, use [Fabrication Outputs](board-editor.md#fabrication-outputs).

## Restoring a whole version

1. Click the target version in **History** to inspect it read-only.
2. Click **Restore** in the preview banner.
3. Confirm with **Restore for everyone** (or **Cancel**).

Restoring does not erase history. It applies the differences needed to match that version as a new version of the live
board or schematic for every collaborator, and you can undo the entire restore in one step with `Ctrl+Z`.

## Partial restore (area or selection)

You can restore only a region of the board or only specific items back to an earlier version without touching the rest:

- **Restore an area** (board only): left-drag a selection box on the live board over the area you want to restore,
  right-click inside that area, and choose **Restore Area to Version…**.
- **Restore selected items**: select one or more items on the live board or schematic (selecting a pad, a pin, or a field
  targets its footprint or symbol), right-click, and choose **Restore Selection to Version…**.

The **History** panel opens in picker mode (`Pick the version to restore the area to.` or `Pick the version to restore
N selected items to.`). Click the version you want to restore to. SharedCopper computes the changes and opens the
visual diff preview before anything is applied; click **Restore for everyone** to commit (or **Cancel** / `Esc`).

## Comparing, reverting, and replaying versions

Open the `⋯` menu on any version row in **History** for three additional operations:

- **Compare with live** (also available from the read-only preview banner): highlights everything added, removed, or
  changed between that version and live, read-only for you alone. Click **Zoom to changes** to frame the modified
  region (in a schematic, click it again for the next sheet with changes), or **Back to live** / `Esc` to exit.
- **Revert this version's changes…**: undoes the changes made in that single version against the live design. Any item
  that was modified again in a later version is skipped rather than overwritten, and listed under **N items skipped**
  in the panel. Review the visual diff preview and click **Revert for everyone** (or **Cancel**).
- **Choose versions to replay…**: switches the **History** list into multi-select mode so you can re-apply changes
  from one or more past versions onto the live design.
  1. Click each version you want to replay to toggle it on (version 0, the initial upload, cannot be replayed).
  2. Click **Preview replay (N)**.
  3. If a replayed item was changed in the live design since the chosen version, it appears under **N conflicts** with
     a **Keep live** / **Apply replay** toggle per item. Changing any toggle recalculates the preview automatically.
  4. Click **Replay for everyone** to commit the result as one undoable version.

If the live design changes while you are reviewing a preview in a way that alters what the operation would do,
SharedCopper pauses instead of applying blindly, refreshes the preview, and asks you to review again.

## Comparing with a file

To see how the live design differs from a file you have, such as a board someone sent back or an older copy of the project,
open the `⋯` (**More actions**) menu in the toolbar and click **Compare with File…**. Choose one of these:

- A `.kicad_pcb` file.
- One or more `.kicad_sch` files. Each one is matched to a sheet by its name, or by its sheet ID if it was renamed. Sheets
  you don't choose count as unchanged.
- A `.zip` of the project. If the board and the schematic both differ, both open side by side.

The canvas compares the live design to the file: **Added** items are only in the live design, and **Removed** items are
only in the file. Only you see the comparison, and the file isn't kept. Click **Back to live** or press `Esc` to exit.

To bring the file's changes into the project instead, use [Update Files](projects.md#updating-files-edited-in-desktop-kicad).

## Visual diff preview, DRC, and ERC

Every partial restore, revert, replay, [merge](projects.md#merging-changes-with-the-original), and compare shows a private
visual diff on your canvas before anything touches the live design:

- The canvas draws the result in KiCad's diff colors, with removed items rendered as ghosts.
- The **History** panel lists counts and names for **Added**, **Removed**, and **Changed** items, any **net changes**
  assigned by KiCad's connectivity update, and any skipped items or conflicts. A schematic's changes are listed by sheet:
  click one to go to it.
- Click **Zoom to changes** in the top banner to center on the diff bounding box.

Immediately after you apply any full restore, partial restore, revert, replay, or merge, SharedCopper automatically runs
DRC on the new board, or ERC on the new schematic. A report card appears at the top of the **History** panel summarizing
what it found in the affected area, such as dangling tracks, unconnected items, and other violations, and rings those
markers on the canvas until you click **Dismiss**.
