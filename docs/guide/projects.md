# Projects, uploads, and downloads

This page explains how to start an empty KiCad project, upload KiCad projects and standalone boards, import boards
from other EDA tools, download designs back to desktop KiCad, bring in desktop edits with **Update Files…**, and
delete items to the server trash.

## Starting an empty project

To start a project from scratch without KiCad installed:

1. Click **New repository** (it opens `/new`), select the organization under **Organization**, and choose
   **Empty project** under **Start from**.
2. Enter a **Project name**. It names the project's files (`<name>.kicad_pro`, `<name>.kicad_sch`, and
   `<name>.kicad_pcb`), so use letters, digits, spaces, dots, underscores, and hyphens (no leading dot).
3. Optionally enter a **Title**.
4. Click **Create and open**.

The project contains the same files that KiCad's **File → New Project** creates: a project file from KiCad's default
template, an empty A4 root sheet, and an empty board with KiCad's default design rules. It opens ready to edit, with
the schematic and board side by side on screens wider than 900 px. Download it any time to continue in desktop KiCad.

## Uploading a KiCad project or standalone board

You need editor or owner access in at least one organization to upload. Click **New repository** on the home page
(`/`), on an organization's page, or in the account menu. Each opens `/new`:

1. Select the target organization under **Organization** (remembered in your browser).
2. Under **Start from**, keep **Upload files** selected.
3. Add your files by dropping them onto the drop zone, clicking **Choose a folder…** for a project directory, or
   clicking **Choose files…** for a `.zip` archive or individual board files.
4. Optionally enter a **Title**.
5. Click **Upload and open**.

Each upload creates a new repository in the selected organization. The server loads the schematic and board in KiCad's
core before accepting the upload and refuses files KiCad cannot read. Uploads (including unpacked `.zip` archives)
are subject to the server's upload size limit (100 MB by default).

### What a KiCad project upload keeps

Upload either a folder containing a `.kicad_pro` and `.kicad_sch` files (and optionally the matching `.kicad_pcb`) or
a `.zip` containing them. SharedCopper keeps what KiCad opens:

- The `.kicad_pro` project file and every `.kicad_sch` sheet in the hierarchy.
- The matching `.kicad_pcb` board file, if present.
- The project's own symbol, footprint, and design block libraries, library tables (`sym-lib-table`, `fp-lib-table`,
  `design-block-lib-table`), settings, `.kicad_dru` custom rules, and drawing sheets.
- 3D models of up to 50 MB each (STEP, IGES, VRML, and X3D), for the [3D view](board-editor.md#3d-view).

Backups and generated outputs are skipped. On the home page, each project card displays its sheet
count, symbol count, and an expandable sheet hierarchy where every sheet links straight into that sheet.

### Standalone boards

To upload a board without a schematic, choose a `.kicad_pcb` file and, optionally, its `.kicad_pro` file for design
rules and net classes. Without a `.kicad_pro`, SharedCopper uses KiCad's default design rules. Standalone boards
appear under **Boards** on the home page.

You can also view a local `.kicad_pcb` (with optional `.kicad_pro`) without uploading by dropping it onto the canvas
in standalone viewer mode (`/view`) or clicking **Open board…** there.

## Importing boards from other EDA tools

SharedCopper can convert boards from other EDA tools into KiCad boards using KiCad's own importers (the same code as
`kicad-cli pcb import`), preserving the net classes and custom rules the importer reads.

1. On `/` or `/new`, drop a single board file from another tool or select it with **Choose files…**.
2. Under **Convert to KiCad**, choose where to run the conversion (remembered in your browser):
   - **In this browser** (default): converts the file locally in a Web Worker. The original file is never uploaded;
     only the converted KiCad board, `.kicad_pro`, and `.kicad_dru` are uploaded. The first conversion downloads
     KiCad's importer module and fonts as needed.
   - **On the server**: uploads the file and converts it in memory; only the resulting KiCad board is saved.
3. Click **Convert and open**.

If KiCad reports warnings during import, SharedCopper lists the source format, footprint and track counts, and every
warning before opening the board, with an **Open the board** link.

Supported board formats and extensions:

- Altium Designer / CircuitStudio / CircuitMaker (`.PcbDoc`, `.CSPcbDoc`, `.CMPcbDoc`)
- SolidWorks PCB (`.SWPcbDoc`)
- Eagle (`.brd`, XML and binary)
- PADS (`.asc`, `.pcb`)
- Cadence Allegro (`.brd`)
- CADSTAR (`.cpa`)
- EasyEDA (`.json`, `.epro`, `.epro2`)
- KiCad legacy (`.brd`)
- P-CAD, gEDA, Protel Autotrax, Sprint Layout (`.lay`, `.lay6`), DipTrace (`.dip`), Fabmaster (`.fab`),
  TARGET 3001 (`.t3001`), Easy-PC, and other KiCad-supported extensions (`.mdd`, `.txt`)

A `.zip` file is always treated as a KiCad project archive, not as another tool's board file.

## Project thumbnails

Each KiCad project has a thumbnail in project lists (the home page, organization pages, and folder pages). With a
PCB, it shows a 3D view of the PCB's front, with its components. A project with only a schematic shows its root
sheet, zoomed to the part with the most pins. This default is **Automatic**.

- **For a project**: an owner picks its thumbnail in **Repository settings** (`/<org>/<repo>/-/settings`) under
  **Thumbnail**: **Automatic**, **3D front**, **3D back**, **PCB top**, **PCB bottom**, **Main part**, **Root sheet**,
  or **Uploaded image** (PNG, JPEG, or WebP, up to 2 MB).
- **For you**: in **Settings** (`/settings`) under **Thumbnails**, pick a view to override every project's thumbnail
  in your lists (including uploaded images), or keep **Each project's choice**.

A 3D or PCB view of a project without a PCB shows **Main part** instead. Generated thumbnails update about a minute after
the project's last change (at most 10 minutes behind while people keep editing); an uploaded image stays as it is. The
server generates one thumbnail at a time. A tile shows **Generating** if its thumbnail takes more than a few seconds
to generate, and **No preview** if it couldn't be generated.

## Downloading projects and boards

SharedCopper runs a KiCad nightly core internally, and exports files in **KiCad 10.0** format by default using
KiCad's own "Export for Older KiCad Version" path. You can also download in the nightly core's native format (which
KiCad 10 cannot open).

### From the home page

- **Projects**: open a project's **Download** menu and choose **Project zip, KiCad 10** or **Project zip, KiCad
  nightly** to download a `.zip` containing the live board, every live `.kicad_sch` sheet, `.kicad_pro`, libraries,
  and settings.
- **Standalone boards**: open the board's **Download** menu and choose **Board, KiCad 10** or **Board, KiCad
  nightly** to download the `.kicad_pcb`.

### From the editor

- **Board file**: in the top-right toolbar, pick **KiCad 10** or **Nightly** in the format selector next to
  **Export**, then click **Export**. If exporting to KiCad 10.0 would approximate or drop features from the nightly
  format, SharedCopper displays the compatibility report and asks before downloading (or blocks export if a feature
  cannot be downgraded).
- **Project file for a standalone board**: if a standalone board was uploaded with a `.kicad_pro`, open the `⋯`
  (**More actions**) menu in the toolbar and click **Download Project File**. This downloads the `.kicad_pro`
  (including **Board Setup** changes) in the format chosen beside **Export**, or a `.zip` containing both
  `.kicad_pro` and `.kicad_dru` when the board has custom rules.

## Updating files edited in desktop KiCad

If you edit schematic sheets, the PCB, libraries, or `.kicad_pro` locally in desktop KiCad, you can import those
changes back into a live SharedCopper project without replacing the repository:

1. Open the project page (`/<org>/<repo>`) and click the `⋯` (**More actions**) button in the toolbar.
2. Click **Update Files…** to open the **Update Files** dialog.
3. Drop your modified files or the whole project folder onto the drop area, or click **Choose Files…** or **Choose
   Folder…**.
4. SharedCopper automatically runs a dry run (**Checking…**) and previews what will change:
   - **Schematic**: summarizes added, removed, and edited symbols and wires. All `.kicad_sch` changes apply as a
     single version in schematic history. Sheets omitted from the drop stay untouched; sheets removed from the
     hierarchy are removed, and new sheets are added.
   - **PCB**: summarizes board changes, applied as a single version in board history (restorable from the [History
     panel](history.md)).
   - **Libraries and settings**: lists added, replaced, or removed `.kicad_sym`, `.pretty/*.kicad_mod`, library
     tables, `.kicad_dru`, and `.kicad_pro` files. Older copies of replaced files are preserved on the server.
     Changes to `.kicad_pro` design rules and net classes apply immediately to the live board and schematic.
5. Click **Update Files** to apply the import.

Changed libraries reach everyone who has the project open right away. If settings changed, such as `.kicad_dru` rules or
a drawing sheet, SharedCopper reloads their pages. To add or edit libraries in SharedCopper itself, see [Symbol and
footprint libraries](libraries.md). After the import finishes (and after any reload), the dialog offers an **Update PCB
from Schematic…** button if schematic sheets or libraries changed on a project that has a board.

Paths are matched relative to the `.kicad_pro` directory. Sending a single file by name alone (for example,
`MyLib.kicad_sym`) resolves automatically if the project has a unique file with that name, with a warning in the
preview.

For automated imports or Git-based workflows, see [Git and mirrors](git.md) and the HTTP API documentation in
[Running SharedCopper as a service](../deploy.md#importing-files-into-a-project-b3a).

## Deleting and the trash

Deleting a board, project, or repository requires **Owner** access in its organization.

- **From the home page**: click **Delete** in a project card or standalone board row, then confirm inline with
  **Delete** (or **Cancel** / `Esc`). A board that belongs to a project cannot be deleted on its own; deleting the
  project deletes both its schematic and its board.
- **From the editor**: open the `⋯` (**More actions**) menu and click **Delete board…** or **Delete project…**, then
  confirm with **Delete board** or **Delete project**.
- **From repository settings**: on `/<org>/<repo>/-/settings`, click **Delete this repository…** under **Delete** and
  confirm with **Delete** followed by the repository's URL name (for example, **Delete my-board**).

Open collaborator tabs immediately stop editing and show a notice (`This board was deleted. An admin can restore it.`
or the equivalent for a project) with an **All boards** link.

Deleted items go to the server's trash rather than being erased; ask your server administrator to restore one.
