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
3. **A user's tables are stored with their account** (`user_library_files`, blobs under `users/<id>/blobs/`): `sym-lib-table` and `fp-lib-table` in KiCad's format, the libraries they uploaded, and the switches
   for single official libraries (KiCad's `m_LibOverrides`). Files count in their personal storage quota, and their rows go
   with the account. The page takes them in one request (`GET /api/me/libraries?contents=1`), when it first uses a
   library. No table yet: KiCad's default global table (one nested row "KiCad" naming the stock table).
4. **Precedence is KiCad's** (`LIBRARY_MANAGER::listRows`): the user's rows in order, the nested KiCad table, then the
   project's rows replacing a global one of the same nickname, disabled or not. Only then is a disabled row dropped.
   Since M12 f an organization's rows come between the two ([roadmap-push.md](roadmap-push.md)).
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

- [x] KiCad patch 0142: `LIB_TABLE_GRID_TRICKS::VerifyTable`'s checks as `LIBRARY_TABLE::Verify` (no GUI)
- [x] Core: `lib_tables.{h,cpp}` (the one resolver; parse, verify and format, row status), both callers moved to it,
      `fp_catalog`, symbol catalog, cache reset, upload check
- [x] Smoke `scripts/library-tables/smoke.sh`: precedence, refusals, pristine kicad-cli finds the same libraries;
      native == wasm. `scripts/project-libs-test.sh` (its script moved to the new calls)
- [x] Server: `expect` on imports; users' libraries (`owned-libs.ts`, `/api/me/libraries`, quota); unit tests
- [x] `scripts/import-test.sh`, every step (three `expect` checks in it)
- [x] App written: `libraries.ts`, `collab/library-tables-dialog.ts`, choosers and panels, in-place updates
- [x] `scripts/library-tables-test.sh cairo webgpu` (T1-T12); `update-files` (no reload for libraries now)
- [x] Guide page `libraries.md`; deploy, protocol, build, and upstream docs
- [x] Gemini 4 Neon review of the dialogs' text, the screenshots, and the guide (2026-12-19, three passes). Applied: most of its
      rewrites and guide fixes, and Save waits while a conflict is unanswered. Not applied: rewording "The library table is
      of wrong type" and "Symbol library '%s' not found." (KiCad's own messages); "only yours" for **yours**; moving
      **KiCad's libraries** next to the **KiCad** row
- [x] Full gate (every step; base `6956cec7`): on `c1742caf`, 2026-12-18 8:05-10:38 PM PST (04:05-06:38Z), all green but
      convert-test C6 (master's, ISSUES.md), project-sync-oracle, sch-collab, project, layout, and exchange. Those five, with
      jobs, library-tables, app, image, and deploy, are green on the branch rebased on master's `f1ed48b5`, 10:38-10:54 PM PST
      (06:38-06:54Z); the core's inputs are the same in both
- [x] Rerun after the review, on master's `f941b87d`, 2026-12-19 5:39-6:55 PM PST (2026-12-20 01:39-02:55Z): 43 steps and
      `import-test.sh store flow cairo webgpu`, all green. The steps are what `gate-steps.py` maps the wording commits to,
      but for `update-files.ts`, whose two changed messages `import-test.sh` covers. `library-tables` T5 was red once on WebGPU
      (the test read a row's first message too early) and green with the test corrected
- [x] Merged as `b3abd9d1`; CI's "Build image" green 2026-12-19 7:37 PM PST (2026-12-20 03:37Z); parity.md

## Findings

- The first smoke run (2026-12-18) failed 71 of 992 checks, with native == wasm and the pristine kicad-cli's ERC
  agreeing: an unknown nickname came back as an official library when KiCad's own table was in the core.
  `LIBRARIES::Find()` now guesses an official library from its name only while that table isn't there, and a page loads
  KiCad's two tables before it reads any library, so "isn't in the project's library table or yours" is right.
- KiCad's demo `simulation/amplifier-ac` has a `sym-lib-table` without rows: a table may be empty.
- `gate-steps.py` picks every step for this change (`cli_main.cpp`, embind, `project_libs`), so its gate is the full suite.
- `app/src/collab/session.ts` also runs in Node (`update-pcb.ts`), so it may import only types: an extensionless runtime
  import fails there (`ERR_MODULE_NOT_FOUND`) while the app builds. `scripts/import-test.sh flow text annotation` catches it;
  the gate doesn't run it.
- `scripts/testboards/esp-xb2-import.sh` makes a `new/` without the project file and Castellated_1x1, so import-test's
  store, flow and browser steps fail on it (fixed 2026-12-31: the script adds both).
- Full gate on `c1742caf` (2026-12-18 8:05 PM PST): `project-sync-oracle` and `sch-collab` S2 went red with this change, both
  in the tests. KiCad's `video` demo names the official footprint libraries through `${KICAD6_FOOTPRINT_DIR}`; KiCad expands
  that to the installed version's folder (`common.cpp`, `KICAD*_FOOTPRINT_DIR`) and so do we now (before, those rows
  weren't found). The oracle's KiCad had no such folder set. S2 compared P's list with KiCad's index only; the chooser now
  lists the project's own power symbols too.
- parity.md's list of steps red on master is out of date: `project-sync-oracle` has been green since placement-p1-undo.
- The gate's `layout` F1 found a real bug: a board without a project loads the smaller `kicad-web-board`, which has no
  `libFilesChanged` (it's in the schematic half), so the footprint chooser didn't open there ("libFilesChanged is not a
  function"). The worker calls it only where it exists; T12 tests such a board.
- `exchange` failed on the same missing `libFilesChanged` as `layout`. Then `layout` F2 called `fplib.has`, which went away with
  `LibraryList`: the test now looks in the chooser's index.
- Master gained two migrations meanwhile (AI credits). After the rebase `user_library_files` was generated again
  (`20261219063253`, the same SQL), so its snapshot follows theirs; `drizzle-kit check` is clean.
- sentinel's disk cleanup removed this worktree's tree between 2026-12-18 and 2026-12-19, with the fixtures in its
  `.cache/testboards`: the rerun built both cores again.
- A cold tree needs `build-native.sh oracle` and `oracle-det` before the smokes: they link the host's shared `kicad-cli` in
  seconds. Without the link every smoke fails at once with "missing .../oracle-install/bin/kicad-cli".
