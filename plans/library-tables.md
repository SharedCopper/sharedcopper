# M12 a: library tables per project and per user, project libraries

Branch `m12-a` (KiCad patches: `m12a-web` in `upstream/kicad`, on `m11h-web2`). Roadmap: [parity.md](parity.md) M12 a.

## Goal

KiCad's Manage Symbol Libraries and Manage Footprint Libraries, for the project's tables and for each user's own
(global) tables: view, add (by upload), remove, reorder, enable, edit. Libraries in a project are stored with it. Every
feature that reads a library finds it through both tables, with KiCad's precedence. Not here: symbol and footprint
editors, browsers, design blocks, team libraries (b-f).

## What existed already (checked 2026-12-18)

- The pinned kicad-symbols are served like `fplib.lock`, since M9: `symlib.lock`, `scripts/symlib/`, `/symlib/`
  (with KiCad's own `sym-lib-table`). Nothing left of that part.
- Project tables are project files: imported, in the download, in git commits, in the import log. The core reads their
  enabled rows for Update PCB, Assign Footprints, Change/Update Symbols and Footprints, and the footprint chooser
  (`project_libs.cpp`, `sch_symbol_edits.cpp`).

Left: any way to see or edit a table; a user's own table and libraries; the symbol chooser listing anything but the
official libraries; one resolver (there were two, and a disabled project row fell back to the official library, where
KiCad's hides it); a library change reaching open pages without reloading them.

## Decisions

1. **Project table edits go through the project's files path** (`POST /api/projects/<id>/files`), not collaboration
   ops. The tables and libraries are already project files there: one truth, in the download and git, in the import log,
   and a library's files and its row land in one import. A second copy in an op journal would have to be kept equal to
   them. KiCad's tables aren't in the schematic's or board's undo either.
   `expect` (path -> SHA-256 or null) makes a save fail with 409 when someone else changed the table since it was
   opened: KiCad's "changed on disk" question (`ConfirmOverwrite`), asked inline.
2. **Open pages take the new files in place.** An import that only changes libraries and library tables sends the files
   into each page's core and drops its library caches; anything else reloads the page, as before.
3. **A user's tables are stored with their account** (`user_library_tables`, `user_library_files`, blobs under
   `users/<id>/`): `sym-lib-table` and `fp-lib-table` in KiCad's format, the libraries they uploaded, and the switches
   for single official libraries (KiCad's `m_LibOverrides`). Files count in their personal storage quota and go with the
   account. No table yet: KiCad's default global table (one nested row "KiCad" naming the stock table).
4. **Precedence is KiCad's** (`LIBRARY_MANAGER::listRows`): the user's rows in order, the nested KiCad table, then the
   project's rows replacing a global one of the same nickname, disabled or not. Only then is a disabled row dropped.
5. **A project opened by someone without the library** (its row is only in another user's table): as desktop KiCad.
   Placed symbols and footprints are in the documents and show and edit as usual; Update from Library, Change and
   Update PCB say the library isn't found for them. The guide says to add the library to the project when it is shared.
6. **URIs are untrusted.** After expansion a path must be inside the project's folder, the served libraries, or the
   user's own libraries (`${SHAREDCOPPER_USER_LIBS}`), in the core's in-memory filesystem; anything else (absolute paths,
   `..` out of the project, http, other variables) is refused with a status. Only KiCad's own formats load. The server
   never opens a URI: it stores tables as text, and its core has no network (`web/stubs/curl_stub.c`).
7. **ERC and DRC don't read the user's table.** Their results are shared (the server runs them for everyone), so they
   keep seeing the project's tables only, as now.

## Steps

- [ ] KiCad patch 0142: `LIB_TABLE_GRID_TRICKS::VerifyTable`'s checks as `LIBRARY_TABLE::Verify` (no GUI)
- [ ] Core: `lib_tables.{h,cpp}` (the one resolver; parse, verify and format, row status), both callers moved to it,
      symbol catalog, cache reset, files into an open project
- [ ] Smoke: precedence, refusals, KiCad's round trip of a saved table; native == wasm
- [ ] Server: `expect` on imports; users' libraries (API, quota, account deletion); tests
- [ ] App: Manage Symbol Libraries…, Manage Footprint Libraries…; in-place library updates; choosers read every scope
- [ ] Two-client test on Cairo and WebGPU; gate steps and map
- [ ] Gemini 4 Neon review; guide, deploy and protocol docs
- [ ] Tiered gate, merge, CI image build, parity.md

## Findings
