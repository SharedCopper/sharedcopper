# Symbol and footprint libraries

SharedCopper finds libraries the way KiCad does, through library tables that give each library a nickname. A symbol
`Parts:LM358` is the symbol `LM358` in the library nicknamed `Parts`.

Libraries come from three places:

- **The project's own**, in its `sym-lib-table` and `fp-lib-table`. They are stored with the project, so everyone who
  opens it has them. Lists mark them **project**.
- **Your own**, kept with your account and available in every project you open. Nobody else has them. Lists mark them
  **yours**.
- **KiCad's official libraries**, at the release named in **Add Symbol** and **Add Footprint**. Everyone has them.

When two libraries have the same nickname, the project's is used, then yours or KiCad's, whichever is later in your
table. As in KiCad, a library turned off in the project's table also hides the one of that name in yours.

## Manage libraries

Open a project, click the `⋯` (**More actions**) button in the toolbar, and choose **Manage Symbol Libraries…** or
**Manage Footprint Libraries…**. Each opens on the project's table (**This Project**). Choose **All My Projects** for
your own.

Each row is one library:

- **Enabled**: turn a library off without removing it.
- **Show in chooser** (symbols only): a library that isn't shown still works for symbols already placed from it.
- **Nickname**: the name symbols and footprints refer to. Placed items keep the old name if you change it.
- **Path**: where the library is. `${KIPRJMOD}` is the project's folder.
- The arrows move a row up or down, and **×** removes it.

A row whose library is missing or can't be read says why. Nothing changes until you click **Save**.

### Add a library

1. Choose **This Project** to share the library with everyone in the project, or **All My Projects** to keep it for
   yourself.
2. For symbols, click **Add Libraries…** and choose `.kicad_sym` files. For footprints, click **Add Library Folder…** and
   choose a `.pretty` folder, or a folder with several in it. You can also drop them on the dialog.
3. Click **Save**.

SharedCopper checks that KiCad can read each library before adding it. Files go in the project's `libs` folder, next to
the table, so they are in the project's [download](projects.md) and its [Git repository](git.md), and work in desktop
KiCad as they are.

To update a library, add its new version with the same file name. It replaces the old one.

If the project has library files that aren't in its table, the dialog lists them with a button to add each one.

### Edit a table together

Saved changes reach everyone who has the project open right away, without a reload. If someone else saved the same
table while you were editing it, nothing of yours is saved yet. Choose **Load the New Version** to start from theirs, or
**Save Mine Instead** to replace it.

People who can only view a project see its table but can't change it.

### Turn off KiCad's libraries

Under **All My Projects**, open **KiCad's libraries** to turn single libraries off, or hide them from **Add Symbol**.
Turn off the **KiCad** row to turn all of them off. **Reset to Default** goes back to KiCad's libraries alone.

These are your own settings. They don't change what others see.

## Share a project that uses your own libraries

A symbol or footprint placed from your own library is stored in the schematic or board, so others see it, edit it, and
check it as usual. They can't update it from its library, because they don't have the library. **Update Symbols from
Library** and **Update PCB from Schematic** then report that the library isn't found.

To fix that, add the library under **This Project** with the same nickname. ERC and DRC read only the project's
libraries and KiCad's, so everyone gets the same results.

## Paths that work here

A path can name a library in the project (`${KIPRJMOD}/…`), in your own libraries, or in KiCad's official ones
(`${KICAD10_SYMBOL_DIR}/…`, `${KICAD10_FOOTPRINT_DIR}/…`, and the same variables of earlier versions). Other paths, such
as a folder on your computer or a web address, can't be opened here. Their rows stay in the table for desktop KiCad. To
use such a library in SharedCopper, add its files to the project.

Libraries must be in KiCad's own format. Open a library in another format in desktop KiCad and save it as a KiCad library
first.
