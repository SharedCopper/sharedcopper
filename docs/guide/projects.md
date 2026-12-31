# Projects, uploads, and downloads

This page explains how to start an empty KiCad project, or one from a template or a Git repository, upload KiCad projects and standalone boards, convert designs
from other tools and older KiCad versions, make a copy of a project or a board, download designs back to desktop KiCad,
bring in desktop edits with **Update Files…**, add the board or the schematic a design is missing, manage all of a
project's files in **Project Files**, and delete items to the server trash.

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

## Starting from a template

KiCad's project templates give you a board outline with its connectors and mounting holes in place, for boards such as
Arduino shields, Raspberry Pi HATs, and Eurocards:

1. On the **New repository** page, choose **Template** under **Start from**.
2. Click a template to see what it's for and who made it.
3. Change the **Project name** if you like. The project's files are named after it.
4. Click **Create and open**.

The project is a copy of the template, and yours to change.

## Starting from a Git repository

Bring in a design that is on GitHub, GitLab, Codeberg, or any other Git host:

1. On the **New repository** page, choose **Git repository** under **Start from**.
2. Paste the **Repository address**, such as `https://github.com/owner/name`. An SSH address or the address of a
   branch's page works too.
3. For anything but the default branch, enter the **Branch**, also when its name has a `/` in it. For a private
   repository, enter an **Access token** that can read it. SharedCopper uses the token for this download, and doesn't
   save it.
4. Click **Download and open**.

If the repository has several KiCad projects, choose the one to add, then click **Open project**. For a design from
[another tool](#converting-designs-from-other-tools-and-older-kicad) or an older KiCad, click **Convert and open**.

This makes a one-time copy of the latest files, without their history, and it doesn't stay in sync with the repository.
To keep a project in sync with a Git host, see [Git](git.md). Submodules and Git LFS files aren't included. The server's
upload size limit applies to the whole repository. For a larger one, download it yourself, and [upload the project's
folder](#uploading-a-kicad-project-or-standalone-board).

To link to this form from a README or a web page, use `/new?git=<repository address>`, with `&branch=<name>` for another
branch.

## Making a copy

Copy a project to try something without touching the original, to start a variant, or to work on a public project that
you can view but not change:

1. Open the project or board, and choose **Make a Copy** from the `⋯` menu. You need the **Editor** or **Owner** role in
   at least one organization or folder.
2. Choose where the copy goes under **Organization** (or **Organization or folder**), and give it a **Project name** (a
   **Board name** for a board alone). The **Title** starts as the original's.
3. Click **Copy and open**.

The copy is a new repository with everything as it is now: the schematic and the board with everyone's latest edits, the
project's libraries, settings, and 3D models, and the repository's other files, such as documents and firmware. The
original's history, members, and mirror aren't copied. A copy of a private repository is private, and a copy of a public
one gets the visibility your organization gives new repositories.

To copy the project from an earlier version, open **History** and choose **Make a copy from this version** from a version's `⋯` menu.
The copy has the schematic, the board, the libraries, and the settings as they were when that version was made. The
repository's other files are copied as they are now.

### Merging changes with the original

You can merge changes in either direction between a copy and its original. In the copy, open the `⋯` menu:

- **Merge into Original…** opens the original and shows what the copy would change in it. You need edit access to the
  original.
- **Merge from Original…** shows what changed in the original since you made the copy, or since the last merge.

Both show a private preview of the schematic and the board before anything changes. Click **Merge for everyone** in each
editor whose changes you want to apply. Each merge is one new version that you can undo with `Ctrl+Z`.

If the copy and the original changed different properties of the same item, such as its position and its value, both
changes are kept. If both changed the same property, or one deleted what the other changed, the item is listed under **N
conflicts** in the **History** panel with a **Keep live** / **Use copy** (or **Use original**) toggle, and stays as it is
unless you choose otherwise.

Libraries, 3D models, and the repository's other files aren't merged.

### Names and libraries in a copy

If you give the copy a different project name, its files are renamed just as KiCad's **File → Save As…** does. Its
libraries keep their names, so nothing that uses them breaks. Libraries that belong to the original's organization aren't
copied: the symbols and footprints already in the design stay as they are, but if the copy is in another organization, you
can't place new ones from them.

## Uploading a KiCad project or standalone board

You need editor or owner access in at least one organization to upload. Click **New repository** on the home page
(`/`), on an organization's page, or in the account menu. Each opens `/new`:

1. Select the target organization under **Organization** (remembered in your browser).
2. Under **Start from**, keep **Upload files** selected.
3. Add your files by dropping them onto the drop zone, clicking **Choose a folder…** for a project directory, or
   clicking **Choose files…** for a `.zip` archive or individual board files.
4. Optionally enter a **Title**.
5. Click **Upload and open**. If a `.zip` has several KiCad projects, choose one first.

Each upload creates a new repository in the selected organization. The server loads the schematic and board in KiCad's
core before accepting the upload and refuses files KiCad cannot read. Uploads (including unpacked `.zip` archives)
are subject to the server's upload size limit (100 MB by default).

### What a KiCad project upload keeps

Upload either a folder containing a `.kicad_pro` and `.kicad_sch` files (and optionally the matching `.kicad_pcb`) or
a `.zip` containing them, such as the one KiCad's **File → Archive Project** makes. SharedCopper keeps what KiCad opens:

- The `.kicad_pro` project file and every `.kicad_sch` sheet in the hierarchy.
- The matching `.kicad_pcb` board file, if present.
- The project's own symbol, footprint, and design block libraries, library tables (`sym-lib-table`, `fp-lib-table`,
  `design-block-lib-table`), settings, `.kicad_dru` custom rules, drawing sheets, and simulation workbooks.
- 3D models of up to 50 MB each (STEP, IGES, VRML, and X3D), for the [3D view](board-editor.md#3d-view).
- Simulation models of up to 50 MB each (SPICE's `.lib`, `.sub`, `.mod`, `.cir`, and the like, and IBIS's `.ibs`), and
  any other file that a symbol or a model names for a simulation.

Backups and generated outputs are skipped. On the home page, each project card displays its sheet
count, symbol count, and an expandable sheet hierarchy where every sheet links straight into that sheet.

### Standalone boards

To upload a board without a schematic, choose a `.kicad_pcb` file and, optionally, its `.kicad_pro` file for design
rules and net classes. Without a `.kicad_pro`, SharedCopper uses KiCad's default design rules. Standalone boards
appear under **Boards** on the home page.

You can also view a local `.kicad_pcb` (with optional `.kicad_pro`) without uploading by dropping it onto the canvas
in standalone viewer mode (`/view`) or clicking **Open board…** there.

## Converting designs from other tools and older KiCad

SharedCopper converts a schematic, a board, or a whole project from another tool to KiCad, with KiCad's own importers.
A project from KiCad 5 or earlier is converted to the current KiCad the same way.

1. On `/new`, add the design's files: drop them or their folder onto the drop zone, or use **Choose files…** or
   **Choose a folder…**. A `.zip` of the design works too. For a project with several files, add its whole folder, so
   that sheets and libraries come along.
2. Under **Convert to KiCad** (**Convert to the current KiCad** for an older KiCad project), choose where to convert.
   Your browser remembers the choice:
   - **In this browser** (default): the original files never leave your computer. Only the converted KiCad files are
     uploaded. The first conversion downloads the converter and the fonts your files use.
   - **On the server**: the files are uploaded and converted in memory. Only the converted KiCad files are kept. Use it
     on a phone or a slow connection, or when a large design doesn't convert in the browser.
3. Click **Convert and open**.
4. If the files hold several designs, choose the one to convert and click **Convert and open** again. Each design gets
   its own repository, so repeat this for the others.

A design with a schematic becomes a project. A board alone becomes a [standalone board](#standalone-boards).

A summary opens before the design when there is something to know: a warning from KiCad, a schematic or board that
couldn't be converted, a library or sheet that wasn't among the files, or files that belong to another design. The
repository is made by then, and the summary is shown only once. **Open the project** or **Open the board** continues.

### After converting

Other tools don't work exactly as KiCad does, so check the design before you order boards:

- Run [ERC](schematic-editor.md#electrical-rules-checker-erc-and-exclusions) and
  [DRC](board-editor.md#design-rule-check-drc).
- Compare the design rules and net classes in [Board Setup](board-editor.md#board-setup) with the original's.
- Run [Update PCB from Schematic](sync.md#update-pcb-from-schematic). It lists where the board and the schematic differ.
- Refill the zones and compare the copper with the original's.

### Which files to add

Add everything the project has. SharedCopper picks out what belongs together:

- **With a project file**: Altium (`.PrjPcb`), Easy-PC, and gEDA or Lepton EDA (`.prj`) projects name the files that
  belong to them. If one of those isn't there, the summary says so. An Altium project's symbol and footprint libraries
  (`.SchLib` and `.PcbLib`) come along too.
- **Without one**: a schematic and a board with the same name go together. Several Altium sheets in one folder become
  one project.
- **Everything in one file**: EasyEDA Pro and TARGET 3001! keep the schematic and the board in one file.

The schematic is converted first. The board then takes its net names from the schematic, and each footprint is linked to
its symbol, so [Update PCB from Schematic](sync.md#update-pcb-from-schematic) works from the start. The design's
symbols and footprints go into libraries in the project.

### Supported files

| Tool | Schematic | Board |
| --- | --- | --- |
| Altium Designer, CircuitStudio, and CircuitMaker | `.SchDoc`, `.PrjPcb` | `.PcbDoc`, `.CSPcbDoc`, `.CMPcbDoc` |
| CADSTAR | `.csa` | `.cpa` |
| DipTrace | `.dch` | `.dip` |
| Eagle | `.sch` | `.brd` |
| EasyEDA Standard | `.json` | `.json` |
| EasyEDA Pro | `.epro`, `.epro2` | `.epro`, `.epro2` |
| Easy-PC and DesignSpark | `.sch`, `.prj` | `.pcb` |
| gEDA and Lepton EDA | `.sch`, `.prj` | `.pcb` |
| OrCAD Capture and Cadence Allegro | `.dsn` | `.brd`, `.mdd` |
| P-CAD | `.sch` | `.pcb` |
| PADS | `.asc`, `.txt`, `.sch` | `.asc`, `.pcb` |
| TARGET 3001! | `.T3001` | `.T3001` |
| LTspice | `.asc` | |
| Fabmaster | | `.txt`, `.fab` |
| Protel Autotrax and Easytrax | | `.pcb` |
| SolidWorks PCB | | `.SWPcbDoc` |
| Sprint Layout | | `.lay`, `.lay6` |

A `.zip` can hold up to 1 GB of files.

### Projects from KiCad 5 and earlier

Add the project's folder or its files: the `.pro`, every `.sch` sheet, the `.kicad_pcb` or older `.brd`, the project's
libraries (`.lib` and `.pretty`), its `sym-lib-table` and `fp-lib-table`, and the symbol cache, `<name>-cache.lib`.

The symbol cache holds the graphics of every symbol the schematic uses. Without it, symbols from KiCad's libraries have
no graphics until you run [Update Symbols from Library](schematic-editor.md#update-symbols-from-library-and-change-symbols).

Net classes, design rules, and text settings move into the new project file. In projects from before KiCad 5, symbols
don't say which library they came from, so they go into a library in the project. The oldest boards' footprints do too.

Projects from KiCad 6 and later need no conversion. Upload them as they are.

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

## Jobsets

A jobset makes a project's files in one go: Gerbers and drill files, a BOM, PDFs, a 3D model, and the checks to pass
before them. It's KiCad's own `.kicad_jobset` file, so one made here runs in desktop KiCad too, and the other way around.

In a project, open the `⋯` (**More actions**) menu and click **Jobsets…**. A jobset has two lists:

- **Jobs**, which run from top to bottom. Each makes one kind of output, or checks the board or the schematic.
- **Downloads**, which each get the files of all the jobs, or of the ones you choose.

### Making a jobset

1. Click **New Jobset**. It starts with one download: a `.zip` named after the project.
2. Add jobs with the options you want:
   - In the export's own dialog, such as **Fabrication Outputs**, **Export 3D**, **Plot**, **Export Netlist**, or the
     **Export** tab of the Symbol Fields Table, set the options and click **Add to Jobset**. **Add Job** in the Jobsets
     dialog opens these for you.
   - **Perform DRC**, **Perform ERC**, and **Archive Project** (a `.zip` of the project's files) are in the **Add Job**
     menu itself.
3. Click a job's pencil to rename it, change its file name or folder under **Save as**, move it, or remove it. To change
   its other options, add it again from its dialog and remove the old one.
4. Click a download's pencil to rename it, change its file or folder name, choose its jobs, or remove it. **Add Download**
   adds another, such as one for the fab and one for the assembly house.

Changes save automatically in the project's files. If somebody else changed the same jobset in the meantime, your last
change isn't saved, and the dialog shows their version.

### Running a jobset

Click **Run** to run all of it, or **Run** beside a download for only its jobs. Every job sees the same version of the
project, even if somebody edits it meanwhile. You can close the dialog while the jobs run.

- When you run one download, its file saves automatically when the jobs are done. When you run several, click
  **Download** beside each.
- If a job fails, the downloads that include it have no files, and the job says why.
- A check that finds violations doesn't hold back its report or the other files. With **Warn when it finds violations**
  on, the job shows a warning here, and counts as failed in desktop KiCad.
- An **Execute Command** job runs a command on your computer, so it's skipped here. A **Copy Files** job can copy only the
  project's own files.

Anyone who can view a project can run its jobsets. Changing them takes the **Editor** or **Owner** role.

## Updating files edited in desktop KiCad

If you edit schematic sheets, the PCB, libraries, or `.kicad_pro` locally in desktop KiCad, you can import those
changes back into a live SharedCopper project without replacing the repository:

1. Open the project page (`/<org>/<repo>`) and click the `⋯` (**More actions**) button in the toolbar.
2. Click **Update Files…** to open the **Update Files** dialog.
3. Drop your modified files or the whole project folder onto the drop area, or click **Choose Files…** or **Choose
   Folder…**.
4. If the project changed since you downloaded it, check **Based on**. It starts at your last download in this browser. If
   you started from an earlier download or in another browser, choose that download or a named version instead.
   SharedCopper compares your files with that version, so edits made in SharedCopper since then stay. **Current version**
   compares them with the live project, so edits that your files don't have are undone.
5. SharedCopper automatically checks the files (**Checking…**) and previews what will change:
   - **Schematic**: summarizes added, removed, and edited symbols and wires. All `.kicad_sch` changes apply as a
     single version in schematic history. Sheets not included stay untouched; sheets removed from the
     hierarchy are removed, and new sheets are added.
   - **PCB**: summarizes board changes, applied as a single version in board history (restorable from the [History
     panel](history.md)).
   - **Libraries and settings**: lists added, replaced, or removed `.kicad_sym`, `.pretty/*.kicad_mod`, library
     tables, `.kicad_dru`, and `.kicad_pro` files. Older copies of replaced files are preserved on the server.
     Changes to `.kicad_pro` design rules and net classes apply immediately to the live board and schematic.
6. If your files and the live project both changed the same item, it is listed as a conflict. Choose **Keep live** or
   **Use files** for each one.
7. Click **Update Files** to apply the changes.

Changed libraries reach everyone who has the project open right away. If settings changed, such as `.kicad_dru` rules or
a drawing sheet, SharedCopper reloads their pages. To add or edit libraries in SharedCopper itself, see [Symbol and
footprint libraries](libraries.md). After the import finishes (and after any reload), the dialog offers an **Update PCB
from Schematic…** button if schematic sheets or libraries changed on a project that has a board.

Paths are matched relative to the `.kicad_pro` directory. Sending a single file by name alone (for example,
`MyLib.kicad_sym`) resolves automatically if the project has a unique file with that name, with a warning in the
preview.

For automated imports or Git-based workflows, see [Git and mirrors](git.md) and the HTTP API documentation in
[Running SharedCopper as a service](../deploy.md#importing-files-into-a-project-b3a).

## Adding the board or the schematic later

A project uploaded without a board opens with its schematic. To add the board, switch to **Board** in the toolbar:

- **Create Board** adds an empty board with the project's design rules and net classes. If the schematic has parts, [Update
  PCB from Schematic](sync.md#update-pcb-from-schematic) opens to place them.
- If you already have the board, drop its `.kicad_pcb` file there. It gets the project's name.

You can also add `<name>.kicad_pcb` with **Update Files…**, in [Project Files](#project-files), or with a [git
push](git.md).

To add a schematic to a [standalone board](#standalone-boards), open the board and choose **Add a Schematic…** from the
`⋯` menu. The board becomes a project with an empty schematic, and keeps its address, its history, and its design rules.
KiCad can't draw a schematic from a board, so you add the symbols yourself. From then on, the project also has a [Git
repository](git.md).

Either way, everyone who has the design open sees both after an automatic reload. Adding a board or a schematic takes the
**Editor** or **Owner** role.

## Project Files

**Project Files** lists everything in a project's repository as it is now: the schematic sheets, the board, libraries, 3D
models, and any other files, such as a README, firmware, or datasheets. Open it from the project's `⋯` (**More actions**)
menu, or with **Files** in the repository's settings.

- **Open a file** by clicking its name. Sheets, the board, symbol libraries, footprints, and drawing sheets open in their
  editors. A `.pretty` or `.kicad_symdir` folder opens its list of files; **Open in Footprint Editor** or **Open in Symbol
  Editor** beside it opens the library. Files that aren't KiCad's open in a new tab, as Git has them.
- **Download** is at the right of each file. Sheets, the board, and the project file download in KiCad 10's format, with
  everyone's latest edits.
- **Add files** from the **Add files** menu (**Choose files…** or **Choose a folder…**), or drop them anywhere on the page.
  They go into the folder you're looking at. If they would replace a file, change the schematic or the board, or reload
  open pages, SharedCopper shows the changes first, and nothing happens until you click **Update files**. At the top of the
  repository, dropping the project's own folder updates the project instead of putting a second copy in it.
- **Delete** removes a library, a 3D or simulation model, a settings file, or a file that isn't KiCad's, or a folder of them. Parts
  already placed from a library stay. A sheet's file goes when you delete the sheet in the schematic, and the board and
  the project file go with the project.

Adding and deleting files takes the **Editor** or **Owner** role. Files that aren't KiCad's change in a commit under your
name.

A symbol or footprint library you add here also needs a line in the project's library table before you can place parts from
it: use [Manage Symbol Libraries… or Manage Footprint Libraries…](libraries.md), which can also upload the library for you.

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
or the equivalent for a project) with an **All repositories** link.

Deleted items go to the server's trash rather than being erased; ask your server administrator to restore one.
