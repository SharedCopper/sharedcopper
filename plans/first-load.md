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
`~/build/KiCadWeb-1e89324e` (rbuild's, from a cold build started 2026-12-07 8:16 PM PST).

## Plan

### 1. Fonts on demand (current)

- `web/font/fontconfig_web.cpp`: with `$KICAD_WEB_FONT_INDEX`, the face list comes from an index file
  (one face per line: file, face index, family, style, as FreeType reports them) instead of opening
  every font. `FindFont` chooses exactly as before (same list, same order); only when the chosen face's
  file is missing does it fetch it, through the host's `Module.kicadWebFetchFont`, on the main runtime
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

### 2. A smaller core per page (next)

Project pages (`/p/<id>`) use the board and the schematic engines together, so a split saves bytes
only where a page uses one of them, or where a feature is rare (exporters, plotters). Measure first:

- Live code for a board-only page (no schematic entry points) and with no export/plot entry points,
  with `scripts/wasm/why-live.sh --cut-obj ...` on the built core.
- Mechanism, standard first: separate link targets from the same objects (as `kicad-web-import`
  already is), the page choosing its module before it loads; Emscripten's dynamic linking or
  `wasm-split` only if the measurements show a separate target can't get the saving.

## Progress

- [x] Font code: core (`fontconfig_web.cpp`, `fontIndex()`), server route, workers, test servers
- [ ] Baseline core built on sentinel; sizes recorded
- [ ] Font build + tests (browser: requests and pixels), gate, merge
- [ ] Split: measurements
- [ ] Split: build, tests, gate, merge

## Findings

## Open questions

## Things not to do

- Don't subset or re-encode the font files (the core would measure different glyphs than kicad-cli).
- Don't make fonts optional when the index can't be fetched: fail the start loudly.
