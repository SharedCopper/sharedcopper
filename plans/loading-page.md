# Loading page

## Goal

User, 2026-12-20: "loading page should show progress bar. also other meta data and the latest rendering while it's
loading." The editor's page showed only "Loading…" on the stage while the core (about 9.7 MB compressed) downloaded
and the document opened.

## Environment

Worktree `.claude/worktrees/loading-page` (branch `loading-page`); builds and browser tests on sentinel through `rbuild`.

## Decisions (Claude's, from the code)

- **Where**: the board stage's placeholder (`app/src/loading.ts`, `loading.css`), on every page that opens something
  itself (repo pages, `?doc=`, `?board=`). The bare viewer (`/view`) keeps its open-or-drop hint.
- **Picture**: the project's thumbnail, the same one the lists show (the viewer's own kind, else the project's choice).
  It's the server's latest drawing; a board uploaded alone has none, so no frame.
- **Details**: name, the repo's description, sheets, symbols, PCB if it has one, KiCad release, last change (else when it was
  added), and who has the board open.
- **Bar**: real steps with fixed shares: download 60, start 10, receive 10, open 15, draw 5. Only the download has bytes
  to count; the others move the bar when they finish.
- **Counting bytes**: the Worker fetches the `.wasm` and gives it to the module (`instantiateWasm`); the bytes are counted
  on a clone, and the original goes straight to `instantiateStreaming`, so the browser's compiled-code cache still
  works. Pages see decoded bytes but the encoded `Content-Length`, so the server sends `X-Decoded-Length` with
  precompressed files.
- **API**: `GET /api/projects/<id>` gains `lastChange` (schematic or board, the later one); `GET /api/boards/<id>`'s
  `lastChange` now counts changes from before the document was opened.

## Progress

- [x] Server, Worker, page, unit tests
- [x] Browser check on sentinel (`scripts/loading-test.sh`, 7/7): project page, schematic-only, board alone, failure, phone width; code cache still hit; project (Cairo) and thumbnail suites pass
- [x] Copy and visual review (Gemini 4 Neon)
- [x] Merged to `master` (a9ccd1fa), image build green; the deploy follows on its own (Renovate)

## Findings / gotchas

- The browser's compiled-code cache still works with the bytes counted on a clone: on sentinel (headless Chromium, a disk
  profile), repeat visits trace `wasm.Deserialize` and `wasm.GetNativeModuleFromCache`, lazy compiles 4516 -> 44.
- Gemini 4 Neon's review: taken: hover box on the time, hierarchy, description clamp, motion at 0%, frame and fade, the
  viewers' list, no "No PCB". Not taken: "Updated" (the lists say "Changed"), "Downloading project" (reads like
  the user's own Download; "Getting the project" stays).

## Things not to do

- Don't hand `instantiateStreaming` a wrapped `Response`: the browser's compiled-code cache is keyed to the network one.
