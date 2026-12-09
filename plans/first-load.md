# First load: fonts on demand, a smaller core per page

## Goal

Make a first visit download less. Measured 2026-12-07: about 16 MB on a first visit, of which the core
is 8.58 MiB (brotli) and the pinned fonts 7.4 MB (brotli), all fetched before anything shows
([core-size.md](core-size.md) has the core's breakdown). User, 2026-12-07, on the two proposed fixes:

1. Fonts only when a text uses them: **"good plan"**.
2. Split the core so a page loads only what it uses (board, schematic, exporters): **"sure. do it"**.

## Decisions already made (don't re-ask)

- Order: fonts first (its own increment, merged on its own), then the split.
- Push to `master` and deploy without asking (repo `CLAUDE.md`). CI is off while the repo is private:
  verify on sentinel, don't re-enable Actions.
- Fonts: the same pinned set, the same matching, byte-for-byte the same results; only *when* a file is
  downloaded changes. No font subsetting (a subset would change what the core measures).

## Environment

Worktree `.claude/worktrees/first-load` (branch `first-load`), sentinel checkout
sentinel tree `1e89324e` (rbuild's, from a cold build started 2026-12-07 8:16 PM PST).

## Plan

### 1. Fonts on demand (done)

- `web/font/fontconfig_web.cpp`: with `$KICAD_WEB_FONT_INDEX`, the face list comes from an index file
  (one face per line: file, face index, family, style, as FreeType reports them) instead of opening
  every font. `FindFont` chooses exactly as before (same list, same order); only when the chosen face's
  file is missing does it fetch it, through the host's `Module.sharedCopperFetchFont`, on the main runtime
  thread (`MAIN_THREAD_EM_ASM`, where the virtual filesystem lives), a synchronous request (the core
  runs in a worker, so that's allowed; the HTTP cache keeps the file).
- The index is the server core's own scan (`fontIndex()` in Embind), served at `/fonts/index.tsv`, so
  it's identical to what a full scan gives by construction. The tests' file servers and
  `scripts/app-assets.sh` make it with `server/scripts/font-index.mjs`.
- Pages: `app/src/fonts.ts` (index up front, files on demand), used by the core worker and the list
  page's importer worker. The server's own cores keep reading every file from disk.
- Tests: a board with no outline text fetches no font file; a board whose text uses an outline font
  fetches only that face's file, and draws as before; a font set mid-session (Edit Text and Graphics)
  fetches then; the importer converting in the browser. Then the usual gate.

### 2. A smaller core per page (done)

Chosen (the −41% below): **`kicad-web-board`**, a second link target from the same objects, without
eeschema. How:

- `embind.cpp` split: the schematic's calls moved to `embind_sch.cpp` (only `kicad-web-core` links it);
  shared helpers in `embind_util.h`. The `viewer*` calls reach the schematic viewer through
  `SchViewerCalls()`, which `embind_sch.cpp`'s bindings set; without it a schematic handle throws.
- The remaining references to eeschema from board code go through `HEADLESS_FACES` (`headless_app.h`):
  `schProject` (footprint exchange's project), `schSelfCheck` and `schBoardChanged` (the viewer's
  commit hook redraws the schematic's decoupling links).
- Objects of their own, so a board link doesn't pull the schematic in with them: `project_libs.cpp`
  (`LIBRARY_SOURCE`, out of `project_sync.cpp`) and `project_decoupling.cpp` (`ProjectDecouplingAttach`,
  out of `decoupling.cpp`). `board_faces.cpp` is the board
  module's faces: none, no jobs.
- The page picks its module before Init (`app/src/main.ts` `coreModule()`): `/p/<id>` and a board with
  a project → full core; a board alone, `/view`, `?board=` → board module; `?core=full` forces the full
  one (`app/test/sch-compare.mjs`). The server keeps the full core.
- Shipped by `scripts/app-assets.sh` and the Dockerfile's core stage (precompressed with the rest).
- Check: `kicad-web-board.why-extract.txt` has no eeschema member; sizes; the browser tests (board pages
  on the board module, project pages on the full one).

Measurements that chose it:

Project pages (`/p/<id>`) use the board and the schematic engines together, so a split saves bytes
only where a page uses one of them, or where a feature is rare (exporters, plotters). Measure first:

- Live code for a board-only page (no schematic entry points) and with no export/plot entry points,
  with `scripts/wasm/why-live.sh --cut-obj ...` on the built core.
- Mechanism, standard first: separate link targets from the same objects (as `kicad-web-import`
  already is), the page choosing its module before it loads; Emscripten's dynamic linking or
  `wasm-split` only if the measurements show a separate target can't get the saving.

## Progress

- [x] Font code: core (`fontconfig_web.cpp`, `fontIndex()`), server route, workers, test servers
- [x] Baseline core built on sentinel; sizes recorded
- [x] Font build; `convert-test` and `item-properties` pass (browser and server identical; I9b fetches the font)
- [x] Font tests: `m0`, `plotrefs`, `app`, `app-webgpu` pass; merged to `master`
- [x] Split: measurements
- [x] Split: code (embind split, faces, page choice, shipping)
- [x] Split: build, why-extract (no `libeeschema` member), sizes
- [x] Split: gate (`m10-all`) passes; merged to `master`

## Findings

### Baseline (master `5a7a745`, built on sentinel 2026-12-07)

- `kicad-web-core.wasm`: 46,842,552 raw, 13,982,658 gzip, **9,011,471 brotli** (q11). `.mjs`: 59,106
  brotli. Importer module: 4,698,129 brotli.
- Pinned fonts: 28 files, 17,249,428 raw (FreeSerif alone 3.3 MB, FreeSans 1.6 MB).

### Fonts on demand (sentinel, 2026-12-07)

- `app/test/run.mjs` on 10 boards: every layer's pixel counts, IoU and mismatches identical to the
  2026-11-30 results; the same 30 console errors (KiCad asserts: `SyncWorld` on `PCB_DRILL_MAP`,
  `PCB_GROUP::GetLayer`), so none new.
- Start fetches no font file (`initFontFiles` empty). Only `tinytapeout-demo` uses outline faces
  (Liberation Mono, FreeMono): it fetched `LiberationMono-Regular.ttf` and `FreeMonoBold.ttf`, nothing else.

### Board module (sentinel, 2026-12-07)

- First link: 37.8 MB, only −19%. `--why-extract` showed board code still pulling the schematic:
  `decoupling.cpp` → `SchDecouplingSetBoard` (232 objects, 221 of them eeschema), `project_sync.cpp`
  (for `LIBRARY_SOURCE`) → `SchNetlistForPcb`, then `viewer.cpp` → `SchDecouplingBoardChanged`. Listing
  every undefined symbol of `libcore_harness_common.a` defined in `libcore_harness_sch.a` (`llvm-nm`)
  finds them all at once; that's how the last one turned up.
- After: no `libeeschema*` member. Still pulled from `libcore_harness_sch.a`, all board-side and small:
  `decoupling_common.cpp`, `embedded_piece.cpp`, `project_pieces.cpp`, `command_export_bom.cpp` (the PCB BOM).

| Module | Raw | gzip -9 | brotli q11 |
|---|---|---|---|
| `kicad-web-core.wasm` | 46,854,229 | 13,989,733 | 9,015,356 |
| `kicad-web-board.wasm` | 31,309,066 | 10,165,257 | **6,711,835** (−26%) |

- Gate (`m10-all`, 2026-12-08): all 55 steps pass. The first run failed 15: 12 because the fresh
  sentinel checkout lacked `.cache/testboards` (copied from sentinel tree `563fe3c3`; no script makes it),
  and 3 single-renderer UI flakes (`project-sync` U4/U5 on WebGPU, `sch-find` E1 on Cairo), which passed
  on the rerun. `app/test/run.mjs` now checks a board alone fetches only `kicad-web-board`: it did.
- Brotli saves less than the live-code estimate (−41%): eeschema compresses better than the board
  code that stays. Next cut, if wanted: the plotters and exporters the browser never calls (server-only).

### Split estimates (`scripts/wasm/why-live.sh --group .`, live code in object bytes, 2026-12-07)

| Cut | Live code | vs full |
|---|---|---|
| Full core | 51,660,586 | |
| Browser: no server-only entry points (35 of 269: exports, plots, netlist and BOM jobs, DRC job, DSN/SES, save-for-older-KiCad) | 49,014,396 | −5% |
| Board page: also no eeschema (`libeeschema_core`, `libcore_harness_sch`) | 30,337,818 | **−41%** |
| Schematic only: no pcbnew, router, connectivity | 40,860,958 | −21% |

- The server-only entry points barely matter: ODB++, IPC-2581, zint and the plotters stay live through
  other roots (static registrations), so "exporters out" needs more than dropping their entry points.
- eeschema is 18.5 MB of the 51.7: a page that shows only a board would save about 41%, roughly 9.0 to
  5.3 MB brotli if compression scales. Project pages need both engines, so they save nothing from this.
- `why_live.py` crashed on type-index relocations (call_indirect types); fixed (`R_TYPE_INDEX` skipped).

## Open questions

## Things not to do

- Don't subset or re-encode the font files (the core would measure different glyphs than kicad-cli).
- Don't make fonts optional when the index can't be fetched: fail the start loudly.
