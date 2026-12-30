# Core size: no wx GUI, no foreign importers in the core everyone loads

## Goal

Make the wasm core every browser downloads smaller. User, 2026-11-28 (comments in another thread):

1. On the wxWidgets GUI code in the core (then measured 2.35 MB, "which a web interface shouldn't
   need"): **"cut it"**.
2. On other tools' board importers (Altium, PADS, Allegro, and others, about 2.5 MB): **"I want both
   options eventually - converting on browser or on server. user choice."**

## Decisions already made (don't re-ask)

- Order: this plan, then 1 (wx GUI), then 2 (importers), each merged to `master` on its own.
- Importers: a lazy-loaded module for in-browser conversion, plus server-side conversion, the user
  picks which. The core everyone loads no longer carries the importers.
- KiCad's own importers, compared with the pinned `kicad-cli pcb import`.
- If part of wx GUI can't be unlinked without large KiCad patches: remove what can be, record exactly
  what remains and why.
- Fixtures: KiCad's own test data (in the fetched source, `build/src/kicad/qa/data`); no third-party
  files of unclear license committed.
- Push and deploy without asking (repo `CLAUDE.md`). CI is billed (private repo): one push per
  finished increment; dependency-build changes all in one push.

## Environment

As `plans/prototype.md`. Worktree `.claude/worktrees/agent-a27aaa44165c2d5b9` (branch
`worktree-agent-a27aaa44165c2d5b9`), own sentinel checkout `6d3d6c0a` (and
sentinel tree `cs2` for development beside a running gate; remove it when done), detached runs
through `~/build/core-size-run.sh <name> "<command>"` (status `~/build/core-size-status/<name>`, holds
rbuild's lock for this checkout). Gate: `~/build/core-size-gate.sh` (build, `m10-all.sh`, then the
server suites outside it); it also takes the M11 thread's `~/build/.m10-run.lock` (both gates build
`sharedcopper:m10` and use port 19083).

## Measured (`scripts/wasm/size-report.sh`; MiB = 1,048,576 bytes; gzip -9, brotli q11)

| | raw | gzip | brotli |
|---|---|---|---|
| `kicad-web-core.wasm`, before (`a41db99`) | 54,176,940 (51.67 MiB) | 16,181,432 | 10,890,150 (10.39 MiB) |
| `kicad-web-core.wasm`, after 1 (wx GUI) | 51,022,632 (48.66 MiB) | 15,254,979 | 10,212,519 (9.74 MiB) |
| `kicad-web-core.wasm`, after 2 (importers out, merged with M11 e3a) | 44,951,615 (42.87 MiB) | 13,412,332 | 8,996,585 (8.58 MiB) |
| `kicad-web-import.wasm` (only to convert in the browser) | 20,548,389 (19.60 MiB) | 6,840,440 | 4,786,933 (4.57 MiB) |
| `kicad-web-core.mjs`, before | 314,603 | 76,266 | 65,675 |
| `kicad-web-core.mjs`, after 1 and 2 | 280,401 | 68,425 | 59,133 |
| `kicad-web-import.mjs` | 216,791 | 53,411 | 46,522 |

The browser converting also fetches the pinned fonts (17.2 MB raw, 7.4 MB brotli) unless a board page
already cached them.

Baseline groups (MiB of code): KiCad 32.73 (eeschema_core 11.72), third-party 2.73, **wx GUI 2.36**,
harness/registrars 2.11, wx base 0.90, system 0.27.

## Steps

1. [x] Baseline size report of `origin/master`
2. [x] wx GUI: find what keeps it linked, cut it (`web/wx-headless/`)
3. [x] wx GUI: gate, merge (`9e7d123`); CI run 46241110146 failed on an Ubuntu mirror (below)
4. [x] Importers: out of the core, `kicad-web-import` module, harness `pcb import`, comparison suite
5. [x] Importers: upload/convert flow (browser or server, user's choice), browser test
6. [x] Importers: copy review, docs, gate, merge (`651d73f`), CI (46274862618)

## Findings

### wx GUI (2026-11-28)

- `scripts/wasm/why-live.sh` redoes wasm-ld's garbage collection on the relocatable inputs. The
  roots that keep wx's GUI: **wx's own static initialisers** (event tables and
  `wxIMPLEMENT_DYNAMIC_CLASS` in every extracted GUI object keep each class's vtable and handlers;
  without them alone wx GUI code would drop ~44%), the DOM port's `EMSCRIPTEN_KEEPALIVE` event entry
  points, and **KiCad's GUI reached through virtual functions of model classes**: e.g.
  `PGM_BASE::AskUserForPreferredEditor` -> `wxFileSelector`, `ZONE_FILLER_TOOL`'s infobar link ->
  preferences dialogs, `SCH_COMMIT::revertLibEdit` -> the symbol editor frame,
  `PROJECT_SCH::LegacySchLibs` -> `HTML_MESSAGE_BOX`, generator property dialogs, `wxMessageBox`
  from `FIELD_VALIDATOR`. Removing KiCad's GUI sources alone cuts wx GUI only ~10%: the long tail of
  such paths would need dozens of KiCad patches, and dropping static initialisers breaks globals.
- What works: replace the **bodies** of wx's GUI functions with `unreachable` at configure time
  (`web/wx-headless/gut.py` + `members.txt`, through `web/cmake/FindwxWidgets.cmake`). A gutted
  function drops its references, so wasm-ld removes what only it used; no wx rebuild (the
  dependency stage is untouched), no KiCad patch, globals still initialised. A gutted function
  called anyway traps; wasm-opt merges the identical stubs, so debug with `GUT_DISTINCT=1`.
- What must be kept (each found by a trap or the caller list): weak/COMDAT functions; static
  initialisers and `wxModule`s with what they call; wxPGChoices data; grid table base and cell
  attributes (the Symbol Fields Table's data model); the data view model base; key/mouse state and
  window lookup queries; `wxLogGui`'s collecting (KiCad's `LIB_LOGGER`); `wxAuiPaneInfo` and
  `wxDataFormat` values built by KiCad statics.
- Result: wx GUI group 2.36 -> 0.77 MiB of code; module sizes in the table above.
- **What remains of the "wx GUI" group** and why (from the linked module): image codecs (png, jpeg,
  bmp, svg, gif, tiff..., ~250 KB): KiCad's `wxInitAllImageHandlers()` and reference images; image,
  colour, font, DC, bitmap and stock-object classes: KiCad's model and plot code use them;
  wxPGChoices / property classes: the property system; menus (`wxMenu`): KiCad's tools build
  `ACTION_MENU`s; `wxApp`, events, config, art provider registry, wxModules.
- Not touched: KiCad's own GUI code (dialogs, frames) is still linked; it is KiCad code, not wx.
- Gate on `6ce4337` (sentinel, 2026-11-29): `m10-all.sh` 49/49 (M0 verdicts as before), mirror, git,
  import, autoroute, browser, git-image, history (26/26, 39/39) and hosting unload (16/16) pass;
  hosting migrate fails the same with the core from before this change (ISSUES.md).

### Importers (2026-11-29)

- Core: KiCad patch 0085 moves the board importers' registrations to `pcb_io_mgr_importers.h`, which
  under `KICAD_WEB_CORE` only `pcbnew_core_importers` (an object library) includes; 0087 leaves
  eeschema's other-tool schematic plugins out of the web core (nothing in the app used them; the
  native harness, built the same way, loses them too). A project's library table naming a non-KiCad
  library (Eagle, Altium, gEDA, ...) no longer resolves in the core. IPC-2581 and ODB++ stay (they
  are exporters; their importer classes are export-only).
- Module `kicad-web-import` (`import_embind.cpp`, then `import_board.cpp`, since M17 `import_sources.cpp` and `import_project.cpp`): kicad-cli's command object and
  `pcb import` job (0086, `RunPcbImportJob`) through a KIWAY of its own; also writes the
  `.kicad_pro` (kicad-cli doesn't: net classes and design settings would be lost). It links
  `drc_test_provider_library_parity.cpp` alone for `FOOTPRINT::FootprintNeedsUpdate()`. Building
  `kicad-web-core` builds it.
- Determinism: Allegro's user layers numbered by `unordered_map` order (0088), and outline chaining
  started from a `std::set` of pointers (0089: an EasyEDA board end 61 nm apart between two wasm
  programs). Both are in `oracle-det` now. Legacy boards' nil-UUID footprints can be written in
  memory-address order: compared canonically.
- The web font lookup knows only the pinned fonts: kicad-cli comparison leaves out `render_cache`.
- Suite (`scripts/convert/suite.sh`): 27 files of KiCad's importer test data, 13 formats: native ==
  wasm == module byte for byte (one legacy board canonically); == kicad-cli canonically on 25, ==
  `oracle-det` on the two the patches change. No fixtures for Easy-PC, TARGET 3001!, SolidWorks.
- Not offered: schematic import (the core never had a UI for it); EasyEDA `.zip` exports (a `.zip`
  is a KiCad project); a converted board's footprint library (the board embeds its footprints).
- CI run 46241110146 (increment 1) failed in the `fonts` stage: Ubuntu's mirror unreachable, after
  the dated snapshot was skipped as always (ISSUES.md). Not re-run (billed); increment 2's push
  builds both.
- Gate on increment 2 before the M11 e3a merge (2026-11-29): `m10-all.sh` all 0 but the WebGPU flakes
  project-sync U4 (green on rerun) and sch-symbols G6 (ISSUES.md: also without the gut); deploy test
  with the server converting; extras as increment 1's.
- Gate on the tree merged with M11 e3a (`dd06c1c`, finished 2026-11-29 6:43 AM PST): `m10-all.sh`
  every step 0, no flakes; M0 verdicts as before; conversion 27/27, browser conversion 33/33; mirror,
  git, import, history (26/26, 39/39), autoroute, browser, git-image and hosting unload (16/16)
  pass; hosting migrate fails as before this work (ISSUES.md).

## Where to resume

Done. Increment 2 is on `master` (`651d73f`); its CI run
[46274862618](https://github.com/cinderblock/SharedCopper/actions/runs/46274862618) built and
smoke-tested the image with both increments. The ops repo's Renovate deploys it. The second sentinel
checkout and the helper scripts are removed.
