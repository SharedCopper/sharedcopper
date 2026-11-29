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
`worktree-agent-a27aaa44165c2d5b9`), own sentinel checkout `~/build/KiCadWeb-6d3d6c0a` (and
`~/build/KiCadWeb-cs2` for development beside a running gate; remove it when done), detached runs
through `~/build/core-size-run.sh <name> "<command>"` (status `~/build/core-size-status/<name>`, holds
rbuild's lock for this checkout). Gate: `~/build/core-size-gate.sh` (build, `m10-all.sh`, then the
server suites outside it); it also takes the M11 thread's `~/build/.m10-run.lock` (both gates build
`sharedcopper:m10` and use port 19083).

## Measured (`scripts/wasm/size-report.sh`; MiB = 1,048,576 bytes; gzip -9, brotli q11)

| | raw | gzip | brotli |
|---|---|---|---|
| `kicad-web-core.wasm`, before (`912620a`) | 54,176,940 (51.67 MiB) | 16,181,432 | 10,890,150 (10.39 MiB) |
| `kicad-web-core.wasm`, after 1 (wx GUI) | 51,022,632 (48.66 MiB) | 15,254,979 | 10,212,519 (9.74 MiB) |
| `kicad-web-core.mjs`, before | 314,603 | 76,266 | 65,675 |
| `kicad-web-core.mjs`, after 1 | 280,401 | 68,434 | 59,139 |

Baseline groups (MiB of code): KiCad 32.73 (eeschema_core 11.72), third-party 2.73, **wx GUI 2.36**,
harness/registrars 2.11, wx base 0.90, system 0.27.

## Steps

1. [x] Baseline size report of `origin/master`
2. [x] wx GUI: find what keeps it linked, cut it (`web/wx-headless/`)
3. [x] wx GUI: gate, merge — **CI running**
4. [ ] Importers: out of the core, `kicad-web-import` module, harness `pcb import`, comparison suite
5. [ ] Importers: upload/convert flow (browser or server, user's choice), browser test
6. [ ] Importers: copy review, docs, gate, merge, CI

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
- Gate on `8c56d39` (sentinel, 2026-11-29): `m10-all.sh` 49/49 (M0 verdicts as before), mirror, git,
  import, autoroute, browser, git-image, history (26/26, 39/39) and hosting unload (16/16) pass;
  hosting migrate fails the same with the core from before this change (ISSUES.md).

## Where to resume

Increment 1 pushed; watch its CI. Increment 2 is developed uncommitted in the worktree (KiCad
patches 0085–0089, `core-harness/src/import_*`, `server/src/convert*`, `app/src/convert*`,
`scripts/convert/`, copy reviewed by Gemini 4 Neon); its conversion suite (27/27) and browser test
(33/33) passed in `~/build/KiCadWeb-cs2`. Next: commit, full gate, push.
