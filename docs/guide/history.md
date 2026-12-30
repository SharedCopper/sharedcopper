# History

This page explains how to inspect earlier versions of a board in the **History** panel, name versions, download the
fabrication files of a named version, compare versions visually, restore all or part of a board, revert or replay edits, and review the automatic DRC check that
runs after history operations.

## Opening the History panel

Open the **History** section in the board editor's right dock (it starts collapsed to leave room for the **Layers**
list).

The list shows every version of the board, newest first, with:

- The author's name and color swatch, timestamp (local time; click the timestamp in the preview bar to toggle UTC),
  summary of what changed, and version number (`Version N · live` for the newest).
- Consecutive edits by the same person within five minutes are grouped into one row; click **Show all N versions** (or
  **Hide earlier versions**) to expand them. Named versions, upload version 0, and history operations always appear on
  their own rows.
- Click **Show older versions** at the bottom of the list to load older pages (50 versions per page).

The server keeps permanent gzipped checkpoints automatically (every 200 edits by default, or sooner once replaying
edits takes about a second), so rebuilding an older version stays fast even on large boards.

## Viewing a version read-only

Click any version row (or open its `⋯` menu and click **View this version**) to view the board exactly as it was at
that version:

- The canvas switches to that version in read-only mode, with a banner at the top reading `Viewing version N
  (read-only, only you see this)`.
- Only you see the historical version. Collaborators continue editing the live board uninterrupted, and your browser
  keeps receiving live updates in the background.
- You can pan, zoom, and toggle layers while inspecting the version. Press `Esc` or click **Back to live** in the
  banner to return to live editing.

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

Removing the name deletes these files. To export the live board with your own options, use [Fabrication
Outputs](board-editor.md#fabrication-outputs).

## Restoring a whole version

1. Click the target version in **History** to inspect it read-only.
2. Click **Restore** in the preview banner.
3. Confirm with **Restore for everyone** (or **Cancel**).

Restoring does not erase history. It applies the differences needed to match that version as a new version on the live
board for every collaborator, and you can undo the entire restore in one step with `Ctrl+Z`.

## Partial restore (area or selection)

You can restore only a region of the board or only specific items back to an earlier version without touching the rest
of the board:

- **Restore an area**: left-drag a selection box on the live board over the area you want to restore, right-click
  inside that area, and choose **Restore Area to Version…**.
- **Restore selected items**: select one or more items on the live board (selecting a pad or field targets its parent
  footprint), right-click, and choose **Restore Selection to Version…**.

The **History** panel opens in picker mode (`Pick the version to restore the area to.` or `Pick the version to restore
N selected items to.`). Click the version you want to restore to. SharedCopper computes the changes and opens the
visual diff preview before anything is applied; click **Restore for everyone** to commit (or **Cancel** / `Esc`).

## Comparing, reverting, and replaying versions

Open the `⋯` menu on any version row in **History** for three additional operations:

- **Compare with live** (also available from the read-only preview banner): highlights everything added, removed, or
  changed between that version and the live board, read-only for you alone. Click **Zoom to changes** to frame the
  modified region, or **Back to live** / `Esc` to exit.
- **Revert this version's changes…**: undoes the changes made in that single version against the live board. Any item
  that was modified again in a later version is skipped rather than overwritten, and listed under **N items skipped**
  in the panel. Review the visual diff preview and click **Revert for everyone** (or **Cancel**).
- **Choose versions to replay…**: switches the **History** list into multi-select mode so you can re-apply changes
  from one or more past versions onto the live board.
  1. Click each version you want to replay to toggle it on (version 0, the initial upload, cannot be replayed).
  2. Click **Preview replay (N)**.
  3. If a replayed item was changed on the live board since the chosen version, it appears under **N conflicts** with
     a **Keep live** / **Apply replay** toggle per item. Changing any toggle recalculates the preview automatically.
  4. Click **Replay for everyone** to commit the result as one undoable version.

If the live board changes while you are reviewing a preview in a way that alters what the operation would do,
SharedCopper pauses instead of applying blindly, refreshes the preview, and asks you to review again.

## Visual diff preview and DRC

Every partial restore, revert, replay, and compare shows a private visual diff on your canvas before anything touches
the live board:

- The canvas draws the resulting board in KiCad's diff colors, with removed items rendered as ghosts.
- The **History** panel lists counts and names for **Added**, **Removed**, and **Changed** items, any **net changes**
  assigned by KiCad's connectivity update, and any skipped items or conflicts.
- Click **Zoom to changes** in the top banner to center on the diff bounding box.

Immediately after you apply any full restore, partial restore, revert, or replay, SharedCopper automatically runs
server-side DRC on the new board state. A **DRC** report card appears at the top of the **History** panel summarizing
any dangling tracks, unconnected items, other violations, and net changes left in the affected area, and rings those
markers on the canvas until you click **Dismiss**.
